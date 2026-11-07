/** Real process exit/reopen checks, separate from the zero-process offline test lane. */
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installGuard } from "../bench/mock/guard.ts";
import { inspectApiRun } from "../bench/infer/recovery.ts";
import { RecordedInference } from "../bench/infer/recorded.ts";
const root = mkdtempSync(join(tmpdir(), "pipeline-recovery-"));
const child = resolve(import.meta.dir, "fixtures/api-crash-child.ts");
const stages = [
	"before_reserve",
	"after_reserve",
	"after_confirm",
	"after_record",
	"after_source",
	"success",
];
installGuard({
	allowProcess: (cmd) =>
		cmd.length === 4 &&
		cmd[0] === process.execPath &&
		cmd[1] === child &&
		cmd[2]!.startsWith(`${root}/`) &&
		(stages.includes(cmd[3]!) || cmd[3] === "concurrent"),
});
const results = [];
for (const stage of stages) {
	const directory = join(root, stage);
	const processResult = Bun.spawnSync(
		[process.execPath, child, directory, stage],
		{ env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" },
	);
	if (processResult.exitCode !== (stage === "success" ? 0 : 23))
		throw new Error(
			`fixture ${stage} failed: ${processResult.stderr.toString()}`,
		);
	const dbPath = join(directory, "work.sqlite3");
	const db = new Database(dbPath, { readonly: true });
	const run = db
		.query<{ run_id: string }, []>(
			"SELECT run_id FROM runs WHERE kind='api-inference'",
		)
		.get()!;
	const budgetBefore = JSON.stringify(
		db.query("SELECT * FROM api_budget_events").all(),
	);
	db.close();
	const runsRoot = join(directory, "runs");
	const before = inspectApiRun({ dbPath, runId: run.run_id, runsRoot });
	if (
		stage === "after_source" &&
		RecordedInference.fromDirectory(join(runsRoot, "fixture/recordings")).files
			.size !== 0
	)
		throw new Error("recording became visible before complete publication");
	const expected =
		stage === "before_reserve"
			? "not_sent"
			: stage === "after_reserve"
				? "unconfirmed"
				: "confirmed";
	if (before.trials[0]?.state !== expected || before.trials[0].retryAllowed)
		throw new Error(`incorrect recovery classification: ${stage}`);
	if (stage !== "success") {
		let refused = false;
		try {
			inspectApiRun({ dbPath, runId: run.run_id, runsRoot, restore: true });
		} catch {
			refused = true;
		}
		if (!refused)
			throw new Error(
				"running owner restored without explicit stopped-process assertion",
			);
	}
	const after = inspectApiRun({
		dbPath,
		runId: run.run_id,
		runsRoot,
		restore: true,
		confirmStopped: true,
	});
	const check = new Database(dbPath, { readonly: true });
	if (
		JSON.stringify(check.query("SELECT * FROM api_budget_events").all()) !==
		budgetBefore
	)
		throw new Error("recovery changed cost evidence");
	check.close();
	const callsPath = join(directory, "provider-calls");
	const calls = existsSync(callsPath)
		? readFileSync(callsPath, "utf8").trim().split("\n").length
		: 0;
	if (calls !== (stage === "before_reserve" ? 0 : 1))
		throw new Error("unexpected provider call count");
	results.push({
		stage,
		exit: processResult.exitCode,
		state: before.trials[0]!.state,
		restored: after.restored,
		calls,
		budgetUnchanged: true,
	});
}
const concurrentRoot = join(root, "concurrent");
const first = Bun.spawn(
	[process.execPath, child, concurrentRoot, "concurrent"],
	{ env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" },
);
try {
	for (let i = 0; !existsSync(join(concurrentRoot, "provider-calls")); i++) {
		if (i > 200) throw new Error("concurrent fixture did not reach provider");
		await new Promise((done) => setTimeout(done, 5));
	}
	const second = Bun.spawn(
		[process.execPath, child, concurrentRoot, "concurrent"],
		{ env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" },
	);
	const stderr = await new Response(second.stderr).text();
	if ((await second.exited) === 0 || !stderr.includes("claimed"))
		throw new Error("competing process was not refused");
} finally {
	writeFileSync(join(concurrentRoot, "release"), "release");
}
if ((await first.exited) !== 0) throw new Error("owning process failed");
if (
	readFileSync(join(concurrentRoot, "provider-calls"), "utf8")
		.trim()
		.split("\n").length !== 1
)
	throw new Error("two provider calls escaped ownership");
results.push({
	stage: "concurrent",
	exit: 0,
	state: "confirmed",
	restored: 0,
	calls: 1,
	budgetUnchanged: true,
});
console.log(
	JSON.stringify({
		passed: true,
		apiCalls: 0,
		temporaryEvidence: root,
		results,
	}),
);
