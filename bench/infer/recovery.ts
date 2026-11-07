/** Offline diagnosis and repair from confirmed DB results. Never infers success or sends requests. */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../catalog/load.ts";
import { openWorkDb } from "../store/work-db.ts";
import { writeFileAtomic } from "../store/files.ts";
import { apiRecording } from "./api-recording.ts";
import { apiRecordingSource, inferenceDigest } from "./recorded.ts";
import { verifyApiRecording } from "./provenance.ts";

type Trial = {
	trial_id: string;
	case_id: string;
	status: string;
	output_text: string | null;
	output_digest: string | null;
};
const phaseDirectories = {
	compose: ["requests", "recordings"],
	repair: ["repair-requests", "repair-recordings"],
	judge: ["judge-requests", "judge-recordings"],
} as const;

export function inspectApiRun(options: {
	dbPath: string;
	runId: string;
	runsRoot: string;
	restore?: boolean;
	/** Operator assertion: the original process has exited. Never inferred from elapsed time. */
	confirmStopped?: boolean;
}) {
	const db = new Database(options.dbPath, { readonly: true, strict: true });
	try {
		const run = db
			.query<
				{
					kind: string;
					status: string;
					config_json: string;
					inputs_json: string;
				},
				[string]
			>("SELECT kind,status,config_json,inputs_json FROM runs WHERE run_id=?")
			.get(options.runId);
		if (!run || run.kind !== "api-inference")
			throw new Error("not an API inference run");
		if (options.restore && run.status === "running" && !options.confirmStopped)
			throw new Error(
				"original run may still be active; confirm its process has ended before restoration",
			);
		const config = JSON.parse(run.config_json);
		const inputs = JSON.parse(run.inputs_json);
		const phase = config.phase as keyof typeof phaseDirectories;
		if (
			!Object.hasOwn(phaseDirectories, phase) ||
			!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(config.session)
		)
			throw new Error("invalid recorded API path");
		const session = join(options.runsRoot, config.session);
		const writes: { path: string; content: string }[] = [];
		const trials = db
			.query<Trial, [string]>(
				"SELECT trial_id,case_id,status,output_text,output_digest FROM trials WHERE run_id=? ORDER BY rowid",
			)
			.all(options.runId)
			.map((trial) => {
				if (!/^[a-z0-9][a-z0-9._-]{0,99}\.json$/.test(trial.case_id))
					throw new Error("invalid recorded request name");
				const reservations = db
					.query<{ request_id: string; settled: number }, [string]>(
						"SELECT r.request_id, EXISTS(SELECT 1 FROM api_budget_events s WHERE s.budget_id=r.budget_id AND s.request_id=r.request_id AND s.event='settle') AS settled FROM api_budget_events r WHERE r.event='reserve' AND json_extract(r.metadata_json,'$.trialId')=?",
					)
					.all(trial.trial_id);
				const base = {
					trialId: trial.trial_id,
					file: trial.case_id,
					status: trial.status,
					reservations: reservations.length,
					unsettledReservations: reservations.filter((r) => !r.settled).length,
				};
				if (trial.status !== "completed" || trial.output_text === null)
					return {
						...base,
						state:
							config.requestOwnershipVersion === 1 && reservations.length === 0
								? "not_sent"
								: "unconfirmed",
						nextAction: "new_session_requires_explicit_decision",
						retryAllowed: false,
					};
				const name = trial.case_id;
				const original = inputs.requests?.find(
					(r: { name: string }) => r.name === name,
				);
				const requestText = readFileSync(
					join(session, phaseDirectories[phase][0], name),
					"utf8",
				);
				const request = JSON.parse(requestText);
				if (
					!original ||
					original.sha256 !== sha256(requestText) ||
					original.promptDigest !== inferenceDigest(request)
				)
					throw new Error("source request changed; cannot restore evidence");
				const calls = db
					.query<
						{
							model: string;
							ok: number;
							input_tokens: number | null;
							cached_tokens: number | null;
							output_tokens: number | null;
							reasoning_tokens: number | null;
							calls: number | null;
							duration_ms: number;
						},
						[string]
					>(
						"SELECT model,ok,input_tokens,cached_tokens,output_tokens,reasoning_tokens,calls,duration_ms FROM model_calls WHERE trial_id=?",
					)
					.all(trial.trial_id);
				if (calls.length !== 1 || !calls[0]?.ok)
					throw new Error("confirmed result has no unique successful call");
				const call = calls[0];
				const files = apiRecording(
					{
						runId: options.runId,
						trialId: trial.trial_id,
						provider: config.provider,
						model: call.model,
						usage: {
							inputTokens: call.input_tokens,
							cachedTokens: call.cached_tokens,
							outputTokens: call.output_tokens,
							reasoningTokens: call.reasoning_tokens,
							calls: call.calls,
						},
						durationMs: call.duration_ms,
						promptDigest: original.promptDigest,
						output: trial.output_text,
						requestId:
							reservations.length === 1 ? reservations[0]!.request_id : null,
					},
					request,
				);
				const recordPath = join(session, phaseDirectories[phase][1], name);
				const sourcePath = join(
					session,
					"api-provenance",
					phaseDirectories[phase][1],
					name,
				);
				// Preserve an existing valid legacy sidecar's exact duration/request ID.
				const source = existsSync(sourcePath)
					? apiRecordingSource.parse(
							JSON.parse(readFileSync(sourcePath, "utf8")),
						)
					: files.source;
				verifyApiRecording({
					db,
					runsRoot: options.runsRoot,
					file: name,
					source,
					recording: files.record,
					provider: config.provider,
					model: config.model,
					phase,
				});
				for (const [path, value] of [
					[sourcePath, source],
					[recordPath, files.record],
				] as const) {
					if (existsSync(path)) {
						if (
							canonicalJson(JSON.parse(readFileSync(path, "utf8"))) !==
							canonicalJson(value)
						)
							throw new Error(
								"existing evidence differs; refusing to overwrite",
							);
					} else writes.push({ path, content: canonicalJson(value) });
				}
				return {
					...base,
					state: "confirmed",
					nextAction: "restore_files_without_resending",
					retryAllowed: false,
				};
			});
		let recoveryRunId: string | null = null;
		let status = run.status;
		if (options.restore && (writes.length || run.status === "running")) {
			const work = openWorkDb(options.dbPath);
			try {
				if (run.status === "running") {
					for (const row of work.db
						.query<{ trial_id: string }, [string]>(
							"SELECT trial_id FROM trials WHERE run_id=? AND status='running'",
						)
						.all(options.runId))
						work.finishTrial(row.trial_id, {
							status: "interrupted",
							error: "operator confirmed original process ended",
						});
					work.finishRun(options.runId, "interrupted");
					status = "interrupted";
				}
				recoveryRunId = work.startRun({
					kind: "api-recording-recovery",
					parentRunId: options.runId,
					config: { offline: true },
					inputs: {
						files: writes.map((w) => ({
							path: w.path,
							sha256: sha256(w.content),
						})),
					},
				});
				let completed = false;
				try {
					for (const write of writes) {
						mkdirSync(dirname(write.path), { recursive: true });
						writeFileAtomic(write.path, write.content);
					}
					completed = true;
				} finally {
					work.finishRun(recoveryRunId, completed ? "completed" : "failed");
				}
			} finally {
				work.close();
			}
		}
		return {
			runId: options.runId,
			status,
			trials: trials.map((trial) => ({
				...trial,
				status: db
					.query<{ status: string }, [string]>(
						"SELECT status FROM trials WHERE trial_id=?",
					)
					.get(trial.trialId)!.status,
			})),
			missingFiles: writes.map((w) => w.path),
			restored: options.restore ? writes.length : 0,
			recoveryRunId,
			modelCalls: 0,
		};
	} finally {
		db.close();
	}
}
