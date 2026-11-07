/** Actual SDK installation/update checks, shared by pack and the lifecycle verifier. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const basicSmoke = (
	name: string,
) => `declare const console: { log(message: string): void };
import { CONTRACT_VERSION, checkDefinition, createCatalogView, isAdoptable, pipelineDefinition, type ComponentRecord, type Schema, type PipelineDefinition } from "${name}";
function requireContract(expected: string) { if (CONTRACT_VERSION !== expected) throw new Error("pipeline contract mismatch"); }
requireContract("p0-3");
const card = (entry: string): ComponentRecord => ({
	card: { entry, bundle: entry, title: entry, summary: "", useWhen: [], avoidWhen: [], output: { schemaRef: null, origin: "missing" }, effects: [], mayAskUser: false },
	execution: "command", enabled: true, support: "ready", reasons: [],
	evidence: { toolchainRevisionId: entry + "@1", definitionHash: null, packageRevisionId: null, bindingRevisionId: null, bindingDigest: null, adapterRef: null, bundleSource: null, toolRevisionIds: [], inputSchemaRefs: [], outputSchemaRef: null, inputOrigin: "missing" },
});
const view = createCatalogView([card("a")], { version: "v", offer: () => true });
const result = checkDefinition({ request: "r", steps: [{ id: "s", bundle: "a", task: "t", from: ["request"], result: "x" }], output: { from: ["s"], deliver: "d" } }, view);
if (!result.ok || result.plan.steps[0]?.entry !== "a") throw new Error("checkDefinition failed in the consumer");
if (isAdoptable({ state: "failed", summary: "", references: [], modelCalls: 0 })) throw new Error("isAdoptable");
const schema: Schema<PipelineDefinition> = pipelineDefinition;
if (!schema.safeParse(result.definition).success) throw new Error("public validator");
if (checkDefinition(result.definition, view, { sourceRequest: "changed" }).ok) throw new Error("source request boundary");
console.log("consumer smoke ok");
`;
const CONSUMER_TSCONFIG = {
	compilerOptions: {
		target: "ES2022",
		module: "ESNext",
		moduleResolution: "Bundler",
		lib: ["ES2022"],
		strict: true,
		noEmit: true,
		types: [],
	},
	include: ["smoke.ts"],
};

export function checkConsumer(
	steps: readonly { tarball: string; corpus: boolean }[],
	options: {
		packageName: string;
		compiler: string;
		corpusSource: string;
		expectedCorpus: unknown;
	},
) {
	const consumer = mkdtempSync(join(tmpdir(), "eumenes-pipeline-consumer-"));
	const run = (command: string[]) => {
		const result = Bun.spawnSync(command, {
			cwd: consumer,
			env: { PATH: process.env.PATH ?? "" },
			stdout: "pipe",
			stderr: "pipe",
		});
		if (result.exitCode !== 0)
			throw new Error(
				`consumer check failed: ${result.stderr.toString()}${result.stdout.toString()}`,
			);
		return result.stdout.toString();
	};
	const results = [];
	try {
		writeFileSync(
			join(consumer, "bunfig.toml"),
			"[install]\npeer = false\nminimumReleaseAge = 604800\n",
		);
		writeFileSync(
			join(consumer, "tsconfig.json"),
			JSON.stringify(CONSUMER_TSCONFIG),
		);
		writeFileSync(
			join(consumer, "contract-corpus.ts"),
			options.corpusSource.replace(
				'"../src/index.ts"',
				JSON.stringify(options.packageName),
			),
		);
		for (const step of steps) {
			writeFileSync(
				join(consumer, "package.json"),
				JSON.stringify({
					name: "consumer",
					private: true,
					type: "module",
					dependencies: { [options.packageName]: `file:${step.tarball}` },
				}),
			);
			const smoke =
				basicSmoke(options.packageName) +
				(step.corpus
					? `\nimport * as packageApi from "${options.packageName}";\nimport {runContractCorpus} from "./contract-corpus";\nconsole.log("consumer corpus " + JSON.stringify(runContractCorpus(packageApi)));`
					: "");
			writeFileSync(join(consumer, "smoke.ts"), smoke);
			run(["bun", "install", "--ignore-scripts"]);
			run([options.compiler, "-p", "tsconfig.json"]);
			const output = run(["bun", "smoke.ts"]);
			if (!output.includes("consumer smoke ok"))
				throw new Error("consumer did not finish");
			if (step.corpus) {
				const corpus = output
					.split("\n")
					.find((line) => line.startsWith("consumer corpus "))
					?.slice("consumer corpus ".length);
				if (corpus !== JSON.stringify(options.expectedCorpus))
					throw new Error("source and tarball contract results differ");
			}
			writeFileSync(
				join(consumer, "smoke.ts"),
				smoke + '\nrequireContract("unsupported-contract");',
			);
			const incompatible = Bun.spawnSync(["bun", "smoke.ts"], {
				cwd: consumer,
				env: { PATH: process.env.PATH ?? "" },
				stdout: "pipe",
				stderr: "pipe",
			});
			if (
				incompatible.exitCode === 0 ||
				!incompatible.stderr.toString().includes("pipeline contract mismatch")
			)
				throw new Error(
					"consumer contract guard did not reject incompatible requirement",
				);
			results.push({
				tarball: step.tarball,
				installed: true,
				typecheck: true,
				execution: true,
				corpus: step.corpus,
				incompatibleContractRejected: true,
			});
		}
		return results;
	} finally {
		rmSync(consumer, { recursive: true, force: true });
	}
}
