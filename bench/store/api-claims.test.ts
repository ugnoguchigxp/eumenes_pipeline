import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { openWorkDb } from "./work-db.ts";
import { claimApiRequest } from "./api-claims.ts";
import { apiBudget } from "./api-budget.ts";

test("claims survive reopening, cannot be changed, and exclude another work DB", () => {
	const namespace = mkdtempSync(join(tmpdir(), "claims-"));
	const dbPath = join(namespace, "work.sqlite3");
	const first = openWorkDb(dbPath);
	const runId = first.startRun({
		kind: "api-inference",
		config: {},
		inputs: {},
	});
	const trialId = first.startTrial({
		runId,
		caseId: "case.json",
		condition: "fixture",
		attempt: 1,
		phase: "compose",
	});
	const claim = {
		namespace,
		phase: "compose" as const,
		name: "case.json",
		promptDigest: "a".repeat(64),
		runId,
		trialId,
	};
	claimApiRequest(first, claim);
	apiBudget(first.db, "test", 1).reserve(0.4, { trialId });
	const marker = readFileSync(
		join(namespace, "api-claims/compose/case.json"),
		"utf8",
	);
	expect(() => first.db.run("DELETE FROM api_request_claims")).toThrow(
		"append-only",
	);
	expect(() =>
		first.db.run("UPDATE api_request_claims SET name='changed.json'"),
	).toThrow("append-only");
	expect(() =>
		first.db.run(
			"INSERT OR REPLACE INTO api_request_claims SELECT * FROM api_request_claims",
		),
	).toThrow("append-only");
	first.close();
	const reopened = openWorkDb(dbPath);
	try {
		expect(() => claimApiRequest(reopened, claim)).toThrow("claimed");
		expect(
			apiBudget(reopened.db, "test", 1).status().committedCostCeilingUsd,
		).toBe(0.4);
	} finally {
		reopened.close();
	}
	const other = openWorkDb(join(namespace, "other.sqlite3"));
	try {
		const otherRun = other.startRun({
			kind: "api-inference",
			config: {},
			inputs: {},
		});
		const otherTrial = other.startTrial({
			runId: otherRun,
			caseId: "case.json",
			condition: "fixture",
			attempt: 1,
			phase: "compose",
		});
		expect(() =>
			claimApiRequest(other, {
				...claim,
				runId: otherRun,
				trialId: otherTrial,
			}),
		).toThrow("claimed");
		expect(
			readFileSync(join(namespace, "api-claims/compose/case.json"), "utf8"),
		).toBe(marker);
	} finally {
		other.close();
	}
});

test("version-two migration preserves data and adds ownership without rewriting completed runs", () => {
	const namespace = mkdtempSync(join(tmpdir(), "claims-v2-"));
	const path = join(namespace, "work.sqlite3");
	const work = openWorkDb(path);
	const id = work.startRun({ kind: "legacy", config: {}, inputs: {} });
	work.finishRun(id, "completed");
	work.close();
	const old = new Database(path);
	old.run("DROP TABLE api_request_claims");
	old.run("PRAGMA user_version=2");
	old.close();
	const migrated = openWorkDb(path);
	try {
		expect(
			migrated.db.query("SELECT status FROM runs WHERE run_id=?").get(id),
		).toEqual({ status: "completed" });
		expect(migrated.db.query("PRAGMA user_version").get()).toEqual({
			user_version: 3,
		});
		expect(() =>
			migrated.db.run("UPDATE runs SET note='changed' WHERE run_id=?", [id]),
		).toThrow("finished");
	} finally {
		migrated.close();
	}
});
