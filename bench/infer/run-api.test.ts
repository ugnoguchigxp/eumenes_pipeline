import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
	createEvidenceBundle,
	verifyEvidenceBundle,
} from "../export/bundle.ts";
import { verifyApiRecording } from "./provenance.ts";
import { RecordedInference } from "./recorded.ts";
import { freezeEvaluation } from "../cases/freeze.ts";
import { BASELINE_CONDITION, CONDITIONS } from "../format/conditions.ts";
import {
	mkdtempSync,
	readFileSync,
	writeFileSync,
	unlinkSync,
	mkdirSync,
	copyFileSync,
	rmdirSync,
	readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFormat } from "../format/run.ts";
import { SYNTHETIC_OUTPUTS } from "../format/synthetic.ts";
import { buildRunExport } from "../export/export.ts";
import { runApiInference } from "./run-api.ts";
import { inspectApiRun } from "./recovery.ts";
import { openWorkDb } from "../store/work-db.ts";

test("API repair preserves legacy composition provenance and requires its own manifest", async () => {
	const root = mkdtempSync(join(tmpdir(), "api-repair-mixed-"));
	const runsRoot = join(root, "runs");
	const dbPath = join(root, "work.sqlite3");
	const budgetPath = join(root, "policy.json");
	const session = "mixed-repair";
	writePolicy(budgetPath);
	const options = {
		session,
		runsRoot,
		dbPath,
		caseIds: ["prime-count"],
		formats: ["json"] as const,
		repair: true,
	};
	await runFormat(options);
	const request = JSON.parse(
		readFileSync(
			join(runsRoot, session, "requests/prime-count--json.json"),
			"utf8",
		),
	);
	const correct = SYNTHETIC_OUTPUTS.find(
		(x) => x.caseId === "prime-count" && x.format === "json",
	)!.output;
	const bad = JSON.parse(correct);
	bad.steps[0].from = ["missing"];
	const path = join(runsRoot, session, "recordings/prime-count--json.json");
	writeFileSync(
		path,
		JSON.stringify({
			promptDigest: request.promptDigest,
			output: JSON.stringify(bad),
		}),
	);
	const before = readFileSync(path, "utf8");
	const casesDir = join(root, "cases");
	mkdirSync(casesDir);
	copyFileSync(
		"data/cases/prime-count.json",
		join(casesDir, "prime-count.json"),
	);
	const freezePath = join(root, "freeze.json");
	freezeEvaluation({
		path: freezePath,
		id: "repair-fixture",
		casesDir,
		policyPath: budgetPath,
		sessions: [session],
		protocol: {
			intent: "recording-regrade",
			formatMethod: {
				condition: BASELINE_CONDITION,
				formats: ["json"],
				repair: true,
				restoreSyntax: false,
				normalizeIds: false,
				triage: false,
				staged: false,
				coverageRepair: false,
				candidates: null,
			},
			apiSessions: {
				[session]: {
					provider: "openai",
					model: "fixture",
					phase: "repair",
					requestCount: 1,
				},
			},
		},
	});
	const failed = await runFormat({ ...options, casesDir, freezePath });
	expect(failed.repair?.missing).toBe(1);
	let calls = 0;
	const repaired = await runApiInference({
		session,
		runsRoot,
		dbPath,
		budgetPath,
		provider: "openai",
		model: "fixture",
		phase: "repair",
		freezePath,
		env: { OPEN_AI_API_KEY: "fake-key" },
		fetcher: async () => {
			calls++;
			return Response.json({
				model: "fixture",
				status: "completed",
				usage: { input_tokens: 10, output_tokens: 20 },
				output: [
					{
						type: "message",
						content: [{ type: "output_text", text: correct }],
					},
				],
			});
		},
	});
	expect(repaired.completed).toBe(true);
	const scored = await runFormat(options);
	expect(scored.repair?.passedAfter).toBe(1);
	expect(calls).toBe(1);
	expect(readFileSync(path, "utf8")).toBe(before);
	const exported = buildRunExport({ runId: scored.runId, dbPath, runsRoot });
	expect(exported.config.evidence).toBe("agent-model");
	expect(exported.config.repairEvidence).toBe("api-replay");
	expect(exported.inputs.apiRepairSources).toBeObject();
	unlinkSync(
		join(
			runsRoot,
			session,
			"api-provenance/repair-recordings/prime-count--json.json",
		),
	);
	await expect(runFormat(options)).rejects.toThrow("provenance missing");
});

function writePolicy(budgetPath: string) {
	writeFileSync(
		budgetPath,
		JSON.stringify({
			id: "test",
			ceilingUsd: 1,
			approvedCeilingUsd: 1,
			maxOutputTokens: 100,
			timeoutMs: 1000,
			note: "fixture",
			profiles: [
				{
					provider: "openai",
					model: "fixture",
					contextTokensCeiling: 1000,
					inputUsdPerMillionCeiling: 1,
					outputUsdPerMillionCeiling: 1,
					pricingSource: "https://example.test",
					pricingCheckedAt: "fixture",
					settings: {},
				},
			],
		}),
	);
}

test("a competing session is refused before a second provider call", async () => {
	const root = mkdtempSync(join(tmpdir(), "api-concurrent-"));
	const runsRoot = join(root, "runs");
	const dbPath = join(root, "work.sqlite3");
	const budgetPath = join(root, "policy.json");
	writePolicy(budgetPath);
	await runFormat({
		session: "concurrent",
		runsRoot,
		dbPath,
		caseIds: ["prime-count"],
		formats: ["json"],
	});
	let started!: () => void;
	let release!: () => void;
	const ready = new Promise<void>((r) => {
		started = r;
	});
	const held = new Promise<void>((r) => {
		release = r;
	});
	let calls = 0;
	const options = {
		session: "concurrent",
		runsRoot,
		dbPath,
		budgetPath,
		provider: "openai" as const,
		model: "fixture",
		env: { OPEN_AI_API_KEY: "fake-key" },
		fetcher: async () => {
			calls++;
			if (calls === 1) {
				started();
				await held;
			}
			return Response.json({
				model: "fixture",
				status: "completed",
				usage: { input_tokens: 10, output_tokens: 20 },
				output: [
					{ type: "message", content: [{ type: "output_text", text: "{}" }] },
				],
			});
		},
	};
	const first = runApiInference(options);
	await ready;
	try {
		await expect(runApiInference(options)).rejects.toThrow("claimed");
		expect(calls).toBe(1);
		const requestPath = join(
			runsRoot,
			options.session,
			"requests/prime-count--json.json",
		);
		const originalRequest = readFileSync(requestPath, "utf8");
		await expect(
			runFormat({
				session: options.session,
				runsRoot,
				dbPath,
				caseIds: ["prime-count"],
				formats: ["json"],
				condition: CONDITIONS.compact,
			}),
		).rejects.toThrow("different");
		expect(readFileSync(requestPath, "utf8")).toBe(originalRequest);
		const work = openWorkDb(dbPath);
		try {
			expect(
				work.db
					.query(
						"SELECT count(*) AS n FROM trials t JOIN runs r USING(run_id) WHERE r.status='failed' AND t.status='running'",
					)
					.get(),
			).toEqual({ n: 0 });
		} finally {
			work.close();
		}
	} finally {
		release();
		await first;
	}
	const replay = await runFormat({
		session: options.session,
		runsRoot,
		dbPath,
		caseIds: ["prime-count"],
		formats: ["json"],
	});
	expect(replay.totals.scored).toBe(1);
});

test.each(["recording", "api-evidence"])(
	"%s publication failure keeps the confirmed DB result and restores files without another call",
	async (failureAt) => {
		const root = mkdtempSync(join(tmpdir(), "api-publication-"));
		const runsRoot = join(root, "runs"),
			dbPath = join(root, "work.sqlite3"),
			budgetPath = join(root, "policy.json"),
			session = "publication";
		writePolicy(budgetPath);
		await runFormat({
			session,
			runsRoot,
			dbPath,
			caseIds: ["prime-count"],
			formats: ["json"],
		});
		let obstruction = join(
			runsRoot,
			session,
			"recordings/prime-count--json.json",
		);
		let calls = 0;
		const output = SYNTHETIC_OUTPUTS.find(
			(x) => x.caseId === "prime-count" && x.format === "json",
		)!.output;
		const result = await runApiInference({
			session,
			runsRoot,
			dbPath,
			budgetPath,
			provider: "openai",
			model: "fixture",
			env: { OPEN_AI_API_KEY: "fake" },
			fetcher: async () => {
				calls++;
				if (failureAt === "api-evidence") {
					const evidenceRoot = join(runsRoot, session, "api-evidence");
					obstruction = join(
						evidenceRoot,
						readdirSync(evidenceRoot)[0]!,
						"prime-count--json.json",
					);
				}
				mkdirSync(obstruction);
				return Response.json({
					model: "fixture",
					status: "completed",
					usage: { input_tokens: 10, output_tokens: 20 },
					output: [
						{
							type: "message",
							content: [{ type: "output_text", text: output }],
						},
					],
				});
			},
		});
		expect(result.completed).toBe(false);
		rmdirSync(obstruction);
		const diagnosis = inspectApiRun({ dbPath, runId: result.runId, runsRoot });
		expect(diagnosis.status).toBe("failed");
		expect(diagnosis.trials[0]!.state).toBe("confirmed");
		const missing = failureAt === "recording" ? 1 : 2;
		expect(diagnosis.missingFiles).toHaveLength(missing);
		const restored = inspectApiRun({
			dbPath,
			runId: result.runId,
			runsRoot,
			restore: true,
		});
		expect(restored.restored).toBe(missing);
		expect(restored.recoveryRunId).toBeString();
		expect(calls).toBe(1);
		const replay = await runFormat({
			session,
			runsRoot,
			dbPath,
			caseIds: ["prime-count"],
			formats: ["json"],
		});
		expect(replay.totals.passed).toBe(1);
		expect(
			inspectApiRun({ dbPath, runId: result.runId, runsRoot }).status,
		).toBe("failed");
	},
);

test("unknown provider outcome keeps its reservation and ownership after reopening", async () => {
	const root = mkdtempSync(join(tmpdir(), "api-unknown-"));
	const runsRoot = join(root, "runs"),
		dbPath = join(root, "work.sqlite3"),
		budgetPath = join(root, "policy.json"),
		session = "unknown";
	writePolicy(budgetPath);
	await runFormat({
		session,
		runsRoot,
		dbPath,
		caseIds: ["prime-count"],
		formats: ["json"],
	});
	let calls = 0;
	const options = {
		session,
		runsRoot,
		dbPath,
		budgetPath,
		provider: "openai" as const,
		model: "fixture",
		env: { OPEN_AI_API_KEY: "fake" },
		fetcher: async (): Promise<Response> => {
			calls++;
			throw new Error("connection lost");
		},
	};
	const result = await runApiInference(options);
	const diagnosis = inspectApiRun({ dbPath, runId: result.runId, runsRoot });
	expect(diagnosis.trials[0]).toMatchObject({
		state: "unconfirmed",
		retryAllowed: false,
		reservations: 1,
		unsettledReservations: 1,
	});
	await expect(runApiInference(options)).rejects.toThrow("claimed");
	expect(calls).toBe(1);
});

test("a report write failure never finishes the API run as completed", async () => {
	const root = mkdtempSync(join(tmpdir(), "api-report-failure-"));
	const runsRoot = join(root, "runs"),
		dbPath = join(root, "work.sqlite3"),
		budgetPath = join(root, "policy.json"),
		session = "report-failure";
	writePolicy(budgetPath);
	await runFormat({
		session,
		runsRoot,
		dbPath,
		caseIds: ["prime-count"],
		formats: ["json"],
	});
	await expect(
		runApiInference({
			session,
			runsRoot,
			dbPath,
			budgetPath,
			provider: "openai",
			model: "fixture",
			env: { OPEN_AI_API_KEY: "fake" },
			fetcher: async () => {
				const evidenceRoot = join(runsRoot, session, "api-evidence");
				mkdirSync(
					join(evidenceRoot, readdirSync(evidenceRoot)[0]!, "report.json"),
				);
				return Response.json({
					model: "fixture",
					status: "completed",
					usage: { input_tokens: 10, output_tokens: 20 },
					output: [
						{ type: "message", content: [{ type: "output_text", text: "{}" }] },
					],
				});
			},
		}),
	).rejects.toThrow();
	const work = openWorkDb(dbPath);
	try {
		expect(
			work.db.query("SELECT status FROM runs WHERE kind='api-inference'").get(),
		).toEqual({ status: "failed" });
	} finally {
		work.close();
	}
});

test("API calls and offline replay retain their separate provenance and never overwrite a recording", async () => {
	const root = mkdtempSync(join(tmpdir(), "api-replay-test-"));
	const runsRoot = join(root, "runs");
	const dbPath = join(root, "bench.sqlite3");
	const session = "fixture-api";
	const budgetPath = join(root, "policy.json");
	writePolicy(budgetPath);
	await runFormat({
		session,
		runsRoot,
		dbPath,
		caseIds: ["prime-count"],
		formats: ["json"],
	});
	const output = SYNTHETIC_OUTPUTS.find(
		(c) => c.caseId === "prime-count" && c.format === "json",
	)?.output;
	if (!output) throw new Error("fixture missing");
	let calls = 0;
	const options = {
		session,
		runsRoot,
		dbPath,
		budgetPath,
		provider: "openai" as const,
		model: "fixture",
		env: { OPEN_AI_API_KEY: "secret-sample" },
		fetcher: async () => {
			calls++;
			return Response.json({
				model: "fixture",
				status: "completed",
				usage: { input_tokens: 10, output_tokens: 20 },
				output: [
					{ type: "message", content: [{ type: "output_text", text: output }] },
				],
			});
		},
	};
	const api = await runApiInference(options);
	expect(api.completed).toBe(true);
	expect(calls).toBe(1);
	const scored = await runFormat({
		session,
		runsRoot,
		dbPath,
		caseIds: ["prime-count"],
		formats: ["json"],
	});
	expect(scored.totals.passed).toBe(1);
	const exp = buildRunExport({ runId: scored.runId, runsRoot, dbPath });
	expect(exp.config.evidence).toBe("api-replay");
	expect(exp.cells[0]?.model).toBe("fixture");
	expect(exp.inputs.apiSources).toBeObject();
	// The derived session contains no original API request of its own.
	for (const dir of ["recordings", "api-provenance/recordings"]) {
		mkdirSync(join(runsRoot, "derived", dir), { recursive: true });
		copyFileSync(
			join(runsRoot, session, dir, "prime-count--json.json"),
			join(runsRoot, "derived", dir, "prime-count--json.json"),
		);
	}
	const derived = await runFormat({
		session: "derived",
		runsRoot,
		dbPath,
		caseIds: ["prime-count"],
		formats: ["json"],
	});
	const target = join(root, "portable");
	const manifest = createEvidenceBundle({
		runId: derived.runId,
		dbPath,
		runsRoot,
		target,
	});
	expect(
		manifest.files[
			`data/runs/format/${session}/requests/prime-count--json.json`
		],
	).toBeString();
	verifyEvidenceBundle(target);
	const records = RecordedInference.fromDirectory(
		join(target, "data/runs/format/derived/recordings"),
	);
	const db = new Database(join(target, "data/replay-source.sqlite3"), {
		readonly: true,
	});
	try {
		expect(() =>
			verifyApiRecording({
				db,
				runsRoot: join(target, "data/runs/format"),
				file: "prime-count--json.json",
				source: records.provenance.get("prime-count--json.json")!,
				recording: records.files.get("prime-count--json.json")!,
				provider: "openai",
				model: "fixture",
				phase: "compose",
			}),
		).not.toThrow();
	} finally {
		db.close();
	}

	await expect(runApiInference(options)).rejects.toThrow("already exists");
	expect(calls).toBe(1);
	const path = join(runsRoot, session, "recordings", "prime-count--json.json");
	const saved = JSON.parse(readFileSync(path, "utf8"));
	saved.output = "tampered";
	writeFileSync(path, JSON.stringify(saved));
	await expect(
		runFormat({
			session,
			runsRoot,
			dbPath,
			caseIds: ["prime-count"],
			formats: ["json"],
		}),
	).rejects.toThrow("provenance mismatch");
});
