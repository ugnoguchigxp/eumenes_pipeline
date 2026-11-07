import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCases } from "../cases/cases.ts";
import { loadBenchCatalog } from "../catalog/load.ts";
import {
	createEvidenceBundle,
	verifyEvidenceBundle,
} from "../export/bundle.ts";
import { buildRunExport } from "../export/export.ts";
import { prepareJudgements } from "../scoring/prepare-judge.ts";
import { CONDITIONS } from "./conditions.ts";
import { eumenesCard } from "./host-prompt.ts";
import { runFormat } from "./run.ts";
import { SYNTHETIC_OUTPUTS } from "./synthetic.ts";

test("fixed host input retains public materials and answers through preparation, judge and bundle", async () => {
	const root = mkdtempSync(join(tmpdir(), "native-input-"));
	const casesDir = join(root, "cases"),
		runsRoot = join(root, "runs"),
		dbPath = join(root, "work.sqlite3");
	mkdirSync(casesDir);
	const original = loadCases().find((c) => c.id === "prime-count")!;
	const catalog = loadBenchCatalog();
	const message = {
		request: original.request,
		providedMaterials: [
			{
				ref: "resource:fixture",
				label: "fixture",
				kind: "resource",
				preview: "public source material",
			},
		],
		answers: [{ questionId: "fixture-question", text: "public user answer" }],
		cards: catalog.cards.map(eumenesCard),
	};
	catalog.close();
	const hostMessage = JSON.stringify(message, null, 2);
	writeFileSync(
		join(casesDir, "prime-count.json"),
		JSON.stringify({ ...original, hostMessage }),
	);
	const options = {
		session: "native",
		casesDir,
		runsRoot,
		dbPath,
		formats: ["json"] as const,
		condition: CONDITIONS.eumenes,
	};
	const prepared = await runFormat(options);
	expect(prepared.condition.hostPrompt?.inputMode).toBe("fixed-host-message");
	const request = JSON.parse(
		readFileSync(
			join(runsRoot, "native/requests/prime-count--json.json"),
			"utf8",
		),
	);
	expect(request.prompt).toBe(hostMessage);
	const definition = JSON.parse(
		SYNTHETIC_OUTPUTS.find(
			(c) => c.caseId === "prime-count" && c.format === "json",
		)!.output,
	);
	writeFileSync(
		join(runsRoot, "native/recordings/prime-count--json.json"),
		JSON.stringify({
			promptDigest: request.promptDigest,
			output: JSON.stringify({ status: "ready", definition }),
		}),
	);
	const scored = await runFormat(options);
	expect(scored.totals.passed).toBe(1);
	prepareJudgements({
		source: "native",
		session: "judge",
		casesDir,
		runsRoot,
		dbPath,
		nativeSchema: true,
	});
	const judge = JSON.parse(
		readFileSync(
			join(runsRoot, "judge/judge-requests/prime-count--json.json"),
			"utf8",
		),
	);
	expect(JSON.parse(judge.prompt).hostContext).toEqual({
		providedMaterials: message.providedMaterials,
		answers: message.answers,
	});
	const exported = buildRunExport({ runId: scored.runId, runsRoot, dbPath });
	expect(exported.cells[0]?.definition?.request).toBe(original.request);
	const bundle = join(root, "bundle");
	createEvidenceBundle({
		runId: scored.runId,
		dbPath,
		runsRoot,
		target: bundle,
	});
	expect(verifyEvidenceBundle(bundle).runId).toBe(scored.runId);
	expect(
		JSON.parse(
			readFileSync(join(bundle, "data/replay-cases/prime-count.json"), "utf8"),
		).hostMessage,
	).toBe(hostMessage);
});

test("a derived summary publication failure leaves the format run failed", async () => {
	const root = mkdtempSync(join(tmpdir(), "format-summary-failure-"));
	const runsRoot = join(root, "runs"),
		dbPath = join(root, "work.sqlite3");
	mkdirSync(join(runsRoot, "failure/summary.json"), { recursive: true });
	await expect(
		runFormat({
			session: "failure",
			runsRoot,
			dbPath,
			formats: ["json"],
			caseIds: ["prime-count"],
		}),
	).rejects.toThrow();
	const db = new Database(dbPath, { readonly: true });
	try {
		expect(
			db.query("SELECT status FROM runs WHERE kind='format'").get(),
		).toEqual({ status: "failed" });
	} finally {
		db.close();
	}
});
