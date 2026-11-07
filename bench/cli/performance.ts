/** Offline structural cost only; these timings do not represent inference or real tool execution. */
import { checkDefinition } from "../../src/check.ts";
import { loadBenchCatalog } from "../catalog/load.ts";
import { openWorkDb } from "../store/work-db.ts";
import { installGuard } from "../mock/guard.ts";
import { parseArgs } from "node:util";
import { createCatalogView } from "../../src/catalog.ts";

installGuard();
const { values } = parseArgs({ options: { db: { type: "string" } } });
const budget = {
	p95Ms: 5,
	callsPerCell: 1000,
	warmups: 100,
	boundaryP95Ms: 100,
	sampledPeakRssBytes: 512 * 1024 * 1024,
	scope:
		"checkDefinition with the real offered catalog, 1/8 steps, short/maximum task text",
};
const catalog = loadBenchCatalog();
const work = openWorkDb(values.db);
const runId = work.startRun({
	kind: "performance",
	config: { budget },
	inputs: { catalogVersion: catalog.view.version },
});
let passed = true;
try {
	for (const steps of [1, 8])
		for (const taskLength of [20, 2000]) {
			const request = "許可された合成データの構造検査";
			const input = {
				request,
				steps: Array.from({ length: steps }, (_, i) => ({
					id: `s${i}`,
					bundle: "compute.python",
					task: "a".repeat(taskLength),
					result: "計算結果",
					from: i ? ["request", `s${i - 1}`] : ["request"],
				})),
				output: { from: [`s${steps - 1}`], deliver: "結果を示す" },
			};
			for (let i = 0; i < budget.warmups; i++)
				checkDefinition(input, catalog.view, { sourceRequest: request });
			const heapBefore = process.memoryUsage().heapUsed;
			const samples: number[] = [];
			for (let i = 0; i < budget.callsPerCell; i++) {
				const start = performance.now();
				const checked = checkDefinition(input, catalog.view, {
					sourceRequest: request,
				});
				samples.push(performance.now() - start);
				if (!checked.ok)
					throw new Error("performance fixture did not pass structure checks");
			}
			samples.sort((a, b) => a - b);
			const p95Ms = samples[Math.ceil(samples.length * 0.95) - 1]!;
			const result = {
				steps,
				taskLength,
				offeredCards: catalog.cards.length,
				samples: samples.length,
				medianMs: samples[Math.floor(samples.length / 2)],
				p95Ms,
				maxMs: samples.at(-1),
				heapDeltaBytes: process.memoryUsage().heapUsed - heapBefore,
				actualBilledUsd: null,
				apiCalls: 0,
				passed: p95Ms <= budget.p95Ms,
			};
			const trialId = work.startTrial({
				runId,
				caseId: `${steps}-${taskLength}`,
				condition: "structure",
				attempt: 1,
				phase: "measure",
			});
			work.finishTrial(trialId, {
				status: "completed",
				outputText: JSON.stringify(result),
			});
			console.log(JSON.stringify(result));
			passed &&= result.passed;
		}
	// Additional limits are fixed before the run. These are structural stress cases, not model throughput.
	for (const scenario of [
		"maximum-arguments",
		"schema-width",
		"catalog-growth",
	] as const) {
		const args =
			scenario === "maximum-arguments"
				? { n: Array(9997).fill(0) }
				: Object.fromEntries(
						Array.from({ length: 32 }, (_, i) => [`p${i}`, i]),
					);
		const schema =
			scenario === "maximum-arguments"
				? {
						type: "object",
						properties: { n: { type: "array", items: { type: "number" } } },
						required: ["n"],
						additionalProperties: false,
					}
				: {
						type: "object",
						properties: Object.fromEntries(
							Object.keys(args).map((k) => [k, { type: "number" }]),
						),
						required: Object.keys(args),
						additionalProperties: false,
					};
		const template = catalog.records[0]!;
		const buildStart = performance.now();
		const view = createCatalogView(
			Array.from(
				{ length: scenario === "catalog-growth" ? 1000 : 1 },
				(_, i) => ({
					...template,
					enabled: true,
					support: "partial" as const,
					execution: "instant" as const,
					card: {
						...template.card,
						entry: `perf.${i}`,
						bundle: `perf.${i}`,
						arguments: schema,
					},
					evidence: {
						...template.evidence,
						toolchainRevisionId: `toolchain:perf.${i}@1`,
					},
				}),
			),
			{ version: scenario, offer: () => true },
		);
		const catalogBuildMs = performance.now() - buildStart;
		const request = "r".repeat(8000);
		const input = {
			request,
			steps: Array.from({ length: 8 }, (_, i) => ({
				id: `s${i}`,
				bundle: "perf.0",
				task: "t".repeat(2000),
				from: [i ? `s${i - 1}` : "request"],
				result: "r",
				arguments: args,
			})),
			output: { from: ["s7"], deliver: "d" },
		};
		for (let i = 0; i < 20; i++)
			checkDefinition(input, view, { sourceRequest: request });
		const samples = [];
		let sampledPeakRssBytes = process.memoryUsage().rss;
		for (let i = 0; i < 200; i++) {
			const start = performance.now();
			const checked = checkDefinition(input, view, { sourceRequest: request });
			samples.push(performance.now() - start);
			if (!checked.ok)
				throw new Error(`boundary fixture ${scenario} is invalid`);
			sampledPeakRssBytes = Math.max(
				sampledPeakRssBytes,
				process.memoryUsage().rss,
			);
		}
		samples.sort((a, b) => a - b);
		const p95Ms = samples[Math.ceil(samples.length * 0.95) - 1]!;
		const result = {
			scenario,
			offeredCards: view.offered.length,
			steps: 8,
			samples: samples.length,
			catalogBuildMs,
			p95Ms,
			maxMs: samples.at(-1),
			sampledPeakRssBytes,
			apiCalls: 0,
			passed:
				p95Ms <= budget.boundaryP95Ms &&
				sampledPeakRssBytes <= budget.sampledPeakRssBytes,
		};
		const trialId = work.startTrial({
			runId,
			caseId: scenario,
			condition: "boundary",
			attempt: 1,
			phase: "measure",
		});
		work.finishTrial(trialId, {
			status: "completed",
			outputText: JSON.stringify(result),
		});
		console.log(JSON.stringify(result));
		passed &&= result.passed;
	}
	work.finishRun(runId, passed ? "completed" : "failed");
	console.log(JSON.stringify({ runId, budget, passed }));
} catch (error) {
	work.finishRun(runId, "failed");
	throw error;
} finally {
	catalog.close();
	work.close();
}
if (!passed) process.exitCode = 1;
