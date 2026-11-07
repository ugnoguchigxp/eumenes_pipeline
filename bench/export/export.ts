/**
 * Run export (plan §10 P3): one work-db run rewritten as a single self-describing JSON
 * document a third party can verify without opening the database.
 *
 * The export joins three sources, all read-only:
 * - the work db (runs / trials / model_calls / checks / scores — the append-only record);
 * - the case files (gold provenance: each case's split, group, expected kind and fixture
 *   flag, plus the SHA-256 of the case file itself, so the gold a score was computed
 *   against can be pinned byte-for-byte);
 * - the session's `summary.json` (the only place per-cell token counts live: the recorded
 *   inference adapter reports no usage, so tokens exist solely as the runner's tokenizer
 *   counts recorded in the summary).
 *
 * Totals are RECOMPUTED from the db's score rows, never copied from the summary; when the
 * session summary belongs to the exported run, the export cross-checks the recomputation
 * against it (totals, per-cell status / verdicts / token counts, repair verdicts) and
 * reports every difference. A summary left behind by a later re-run of the same session is
 * reported as superseded, not as an inconsistency. Values the sources do not hold stay
 * null — never 0, never estimated (plan §10).
 *
 * Contract-version recording starts with P3: older runs carry the catalog version and
 * the snapshot / contracts / fixtures digests in their inputs, but no contract version
 * in their config. The export reports the recorded `contractVersion` when the run has
 * one (null for the older runs — never back-filled) and, separately, the exporting code's
 * `CONTRACT_VERSION`, labelled as export-time.
 *
 * Saved form of definitions (user decision, 2026-11-04): generation may be minified to
 * save tokens, but a definition is SAVED in pretty-printed JSON. The export is the
 * bench's saved artifact, so each cell that authored a valid definition carries it here
 * as structured data — the CLI writes this document with indentation, which makes the
 * saved form pretty regardless of how compact the model's raw output was (and whatever
 * wire format it used). The raw outputs themselves stay untouched in the work db and
 * the session recordings: they are evidence, not the saved form. The same rule binds
 * the host at integration time (the persisted `DocumentRecord` is pretty JSON).
 *
 * Syntax restore (opt-in runner stage): a restore run records a `syntax_restored`
 * criterion per trial and `restoreSyntax` / `restoreEngine` in its config. The export
 * surfaces both as per-cell flags (null for runs that recorded no criterion) and as
 * recomputed run totals, cross-checked against the summary's `restore` block when it
 * belongs to the run. A restored cell's saved definition is re-derived through the
 * same restore the runner applied, so the export shows the definition the runner
 * actually scored — the raw output in the db stays untouched either way.
 *
 * Step-id normalization (opt-in runner stage) is surfaced the same way: an
 * `ids_normalized` criterion per trial and `normalizeIds` / `normalizeVersion` in
 * the config become per-cell flags and recomputed totals (the recompute re-runs
 * the deterministic gate over the recorded outputs), cross-checked against the
 * summary's `normalize` block. A normalized cell's saved definition is re-derived
 * through the same gate, so it shows the rewritten ids the runner scored.
 */
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineDefinition } from "../../src/contracts/definition.ts";
import { CONTRACT_VERSION } from "../../src/contracts/record.ts";
import { sha256 } from "../catalog/load.ts";
import { DEFAULT_CASES_DIR, loadCases } from "../cases/cases.ts";
import type { ConditionSummary } from "../format/conditions.ts";
import { captureCases, readCaseSnapshot } from "../cases/provenance.ts";
import { addCell, emptyGroup } from "../format/report.ts";
import { DEFAULT_RUNS_ROOT } from "../format/prepare.ts";
import { rederiveAuthoring } from "../format/derive.ts";
import type {
	FormatNormalizeSummary,
	FormatRestoreSummary,
	RepairVerdict,
} from "../format/types.ts";
import type { CaseScore } from "../scoring/score.ts";
import { crossCheckSummary } from "./cross-check.ts";
import { DEFAULT_WORK_DB } from "../store/work-db.ts";

export const EXPORT_VERSION = 1;
export const DEFAULT_EXPORTS_DIR = "data/runs/exports";

import type {
	ExportCellStatus,
	ExportCase,
	ExportCell,
	ExportRepair,
	RunExport,
} from "./types.ts";
export type * from "./types.ts";
type TrialRow = {
	trial_id: string;
	case_id: string;
	condition: string;
	attempt: number;
	phase: string;
	status: string;
	output_text: string | null;
	output_digest: string | null;
	error: string | null;
};

/**
 * The definition a trial authored, in its saved form: re-derive it exactly the way the
 * runner did (format parser → `AuthoringOutcome` contract) and keep it only when the
 * outcome is a valid `ready`. Anything else — unparseable, needs_input, unsupported,
 * contract violation — has no saved definition (null), however suggestive the raw text.
 * When the trial's authoring gate was recovered by step-id normalization
 * (`idsNormalized`), the derivation runs the same gate with the stage on, so the
 * saved form carries the rewritten ids the runner scored.
 */
function savedDefinition(
	format: string,
	outputText: string | null,
	flags: Parameters<typeof rederiveAuthoring>[2],
): PipelineDefinition | null {
	const gate = rederiveAuthoring(format, outputText, flags);
	if (!gate || !gate.outcome || gate.outcome.status !== "ready") return null;
	return gate.outcome.definition;
}

/** A trial's cell status, derived the way the runner assigned it. */
function cellStatus(trial: TrialRow): ExportCellStatus {
	if (trial.status === "completed") return "scored";
	if (trial.status === "interrupted") return "missing";
	if (trial.status === "failed")
		return trial.error?.includes("digest mismatch")
			? "digest-mismatch"
			: "inference-error";
	return "incomplete";
}

function verdictOf(
	score: CaseScore | null,
	authoringOk: boolean | null,
	/** The gated cell verdict (scorer's `passed` AND the authoring contract). */
	passed: boolean | null,
): RepairVerdict {
	return {
		authoringOk: authoringOk ?? false,
		passed: passed ?? false,
		state: score?.score.state ?? false,
		bundles: score?.score.bundles ?? false,
		materials: score?.score.materials ?? false,
	};
}

export function buildRunExport(options: {
	runId: string;
	dbPath?: string;
	casesDir?: string;
	runsRoot?: string;
}): RunExport {
	const dbPath = options.dbPath ?? DEFAULT_WORK_DB;
	const casesDir = options.casesDir ?? DEFAULT_CASES_DIR;
	const runsRoot = options.runsRoot ?? DEFAULT_RUNS_ROOT;
	const db = new Database(dbPath, { readonly: true, strict: true });
	try {
		const run = db
			.query<
				{
					run_id: string;
					kind: string;
					parent_run_id: string | null;
					created_at: string;
					status: string;
					finished_at: string | null;
					note: string | null;
					config_json: string;
					config_digest: string;
					inputs_json: string;
				},
				[string]
			>(
				"SELECT run_id, kind, parent_run_id, created_at, status, finished_at, note, config_json, config_digest, inputs_json FROM runs WHERE run_id = ?",
			)
			.get(options.runId);
		if (!run) throw new Error(`export: no run ${options.runId} in ${dbPath}`);
		const config = JSON.parse(run.config_json) as Record<string, unknown>;
		const inputs = JSON.parse(run.inputs_json) as Record<string, unknown>;
		const caseIds = Array.isArray(inputs.caseIds)
			? inputs.caseIds.filter((v): v is string => typeof v === "string")
			: [];

		// Gold provenance: the case files, digested byte-for-byte.
		const pinned =
			inputs.caseSnapshot === undefined
				? null
				: readCaseSnapshot(inputs.caseSnapshot);
		const allCases = pinned?.cases ?? loadCases(casesDir);
		if (pinned && options.casesDir) {
			const supplied = loadCases(casesDir).filter((c) =>
				caseIds.includes(c.id),
			);
			const observed = captureCases(supplied, casesDir);
			if (observed.digest !== pinned.snapshot.digest)
				throw new Error(
					"export: case snapshot drift; use the run's pinned cases",
				);
		}
		const caseById = new Map(allCases.map((c) => [c.id, c]));
		const cases: ExportCase[] = caseIds.map((id) => {
			const found = caseById.get(id);
			if (!found) throw new Error(`export: run names unknown case "${id}"`);
			const raw = pinned
				? pinned.snapshot.files.find((f) => f.id === id)?.content
				: readFileSync(join(casesDir, `${id}.json`), "utf8");
			if (raw === undefined)
				throw new Error(`export: pinned case missing: ${id}`);
			return {
				id,
				split: found.split,
				group: found.group ?? null,
				expectedKind: found.expected.kind,
				usesFixtureContracts: found.usesFixtureContracts,
				goldSource: pinned
					? `run:${run.run_id}/cases/${id}.json`
					: `${casesDir}/${id}.json`,
				goldSha256: sha256(raw),
			};
		});
		const fixtureByCase = new Map(
			cases.map((c) => [c.id, c.usesFixtureContracts]),
		);

		// Trials and their recorded detail.
		const trials = db
			.query<TrialRow, [string]>(
				"SELECT trial_id, case_id, condition, attempt, phase, status, output_text, output_digest, error FROM trials WHERE run_id = ? ORDER BY case_id, condition, attempt",
			)
			.all(options.runId);
		const scoresOf = (trialId: string) =>
			db
				.query<
					{ criterion: string; value: number | null; rationale: string | null },
					[string]
				>(
					"SELECT criterion, value, rationale FROM scores WHERE trial_id = ? ORDER BY criterion",
				)
				.all(trialId);
		const detailOf = (trial: TrialRow) => {
			const criteria: Record<string, number | null> = {};
			let score: CaseScore | null = null;
			for (const row of scoresOf(trial.trial_id)) {
				criteria[row.criterion] = row.value;
				if (row.criterion === "passed" && row.rationale)
					score = JSON.parse(row.rationale) as CaseScore;
			}
			const checks = db
				.query<
					{ code: string; path: string; severity: string; message: string },
					[string]
				>(
					"SELECT code, path, severity, message FROM checks WHERE trial_id = ? ORDER BY id",
				)
				.all(trial.trial_id);
			const modelCall = db
				.query<{ model: string | null }, [string]>(
					"SELECT model FROM model_calls WHERE trial_id = ? ORDER BY id LIMIT 1",
				)
				.get(trial.trial_id);
			return { criteria, score, checks, model: modelCall?.model ?? null };
		};

		const composeTrials = trials.filter(
			(t) => t.phase === "compose" && t.attempt === 1,
		);
		const repairTrials = new Map<string, TrialRow>();
		for (const t of trials)
			if (t.phase === "repair")
				repairTrials.set(`${t.case_id}\0${t.condition}`, t);

		// Syntax restore: the run's config says whether the stage was on; each trial's
		// `syntax_restored` criterion says whether it recovered that trial's parse
		// (absent criterion → null: the run recorded nothing about restore).
		const restoreRun = config.restoreSyntax === true;
		const restoredOf = (
			criteria: Record<string, number | null>,
		): boolean | null =>
			"syntax_restored" in criteria ? criteria.syntax_restored === 1 : null;

		// Step-id normalization, likewise: config flag + the `ids_normalized` criterion.
		const normalizeRun = config.normalizeIds === true;
		const normalizedOf = (
			criteria: Record<string, number | null>,
		): boolean | null =>
			"ids_normalized" in criteria ? criteria.ids_normalized === 1 : null;
		const derivationFlags = (
			trial: TrialRow,
			restored: boolean,
			normalizeIds: boolean,
		) => ({
			restored,
			normalizeIds,
			hostReading:
				(config.condition as ConditionSummary | undefined)?.promptStyle ===
				"eumenes-p0-3",
			stripMarkers: config.staged === true,
			sourceRequest: caseById.get(trial.case_id)?.request,
		});

		const cells: ExportCell[] = composeTrials.map((trial) => {
			const { criteria, score, checks, model } = detailOf(trial);
			const status = cellStatus(trial);
			const scored = status === "scored";
			const syntaxRestored = scored ? restoredOf(criteria) : null;
			const idsNormalized = scored ? normalizedOf(criteria) : null;
			return {
				caseId: trial.case_id,
				format: trial.condition,
				trialId: trial.trial_id,
				status,
				authoringOk: scored ? criteria.authoring === 1 : null,
				passed: scored ? criteria.passed === 1 : null,
				score,
				criteria,
				checks,
				model,
				definition: scored
					? savedDefinition(
							trial.condition,
							trial.output_text,
							derivationFlags(
								trial,
								syntaxRestored === true,
								idsNormalized === true,
							),
						)
					: null,
				syntaxRestored,
				idsNormalized,
				outputDigest: trial.output_digest,
				error: trial.error,
				promptTokens: null,
				outputTokens: null,
			};
		});

		// Repair attempts, rebuilt from their own trials (verdicts), not from the summary.
		const repairByCell = new Map<string, ExportRepair>();
		for (const cell of cells) {
			const key = `${cell.caseId}\0${cell.format}`;
			const trial = repairTrials.get(key);
			if (!trial) continue;
			const { criteria, score } = detailOf(trial);
			const status = cellStatus(trial);
			const syntaxRestored = status === "scored" ? restoredOf(criteria) : null;
			const idsNormalized = status === "scored" ? normalizedOf(criteria) : null;
			repairByCell.set(key, {
				status,
				trialId: trial.trial_id,
				before: verdictOf(cell.score, cell.authoringOk, cell.passed),
				after:
					status === "scored"
						? verdictOf(score, criteria.authoring === 1, criteria.passed === 1)
						: null,
				definition:
					status === "scored"
						? savedDefinition(
								trial.condition,
								trial.output_text,
								derivationFlags(
									trial,
									syntaxRestored === true,
									idsNormalized === true,
								),
							)
						: null,
				syntaxRestored,
				idsNormalized,
				promptTokens: null,
				outputTokens: null,
			});
		}
		for (const cell of cells) {
			const repair = repairByCell.get(`${cell.caseId}\0${cell.format}`);
			if (repair) cell.repair = repair;
		}

		// Totals recomputed from the db alone.
		const byFormat: RunExport["byFormat"] = {};
		for (const cell of cells) {
			const group = (byFormat[cell.format] ??= {
				catalogOnly: emptyGroup(),
				fixtureDependent: emptyGroup(),
				total: emptyGroup(),
			});
			addCell(
				fixtureByCase.get(cell.caseId)
					? group.fixtureDependent
					: group.catalogOnly,
				cell,
			);
			addCell(group.total, cell);
		}
		const totals = emptyGroup();
		for (const cell of cells) addCell(totals, cell);

		// Restore totals recomputed from the criteria: a composing cell was offered
		// restore exactly when its recorded parse (post-restore) failed or its parse
		// was recovered by restore — the raw parse rate stays separable either way.
		let restoreSummary: FormatRestoreSummary | undefined;
		if (restoreRun) {
			const offered = cells.filter(
				(cell) =>
					cell.format === "json" &&
					cell.syntaxRestored !== null &&
					(cell.syntaxRestored || cell.score?.parseOk === false),
			);
			restoreSummary = {
				attempted: offered.length,
				recovered: offered.filter((cell) => cell.syntaxRestored).length,
			};
		}

		// Normalization totals recomputed exactly: the gate is deterministic, so
		// re-running it over each scored composing trial's recorded output (through
		// the same restore the runner applied, when it did) reproduces the runner's
		// attempted / recovered counts without trusting the summary.
		let normalizeSummary: FormatNormalizeSummary | undefined;
		if (normalizeRun) {
			let attempted = 0;
			let recovered = 0;
			for (const trial of composeTrials) {
				if (cellStatus(trial) !== "scored") continue;
				const { criteria } = detailOf(trial);
				const gate = rederiveAuthoring(
					trial.condition,
					trial.output_text,
					derivationFlags(trial, restoredOf(criteria) === true, true),
				);
				if (!gate) continue;
				if (gate.normalizeAttempted) attempted += 1;
				if (gate.idsNormalized) recovered += 1;
			}
			normalizeSummary = { attempted, recovered };
		}

		const { cross, repairSummary } = crossCheckSummary({
			runId: options.runId,
			session: typeof config.session === "string" ? config.session : null,
			runsRoot,
			cells,
			byFormat,
			totals,
			restoreSummary,
			normalizeSummary,
		});

		const str = (v: unknown) => (typeof v === "string" ? v : null);
		return {
			exportVersion: EXPORT_VERSION,
			exportedAt: new Date().toISOString(),
			run: {
				runId: run.run_id,
				kind: run.kind,
				parentRunId: run.parent_run_id,
				status: run.status,
				createdAt: run.created_at,
				finishedAt: run.finished_at,
				note: run.note,
				configDigest: run.config_digest,
			},
			config,
			inputs,
			provenance: {
				catalogVersion: str(inputs.catalogVersion),
				snapshotSha256: str(inputs.snapshotSha256),
				contractsSha256: str(inputs.contractsSha256),
				fixturesSha256: str(inputs.fixturesSha256),
				contractVersion: str(config.contractVersion),
				contractVersionAtExport: CONTRACT_VERSION,
				casesPinned: pinned !== null,
				caseSetSha256: pinned?.snapshot.digest ?? null,
			},
			condition:
				config.condition && typeof config.condition === "object"
					? (config.condition as ConditionSummary)
					: null,
			cases,
			cells,
			byFormat,
			totals,
			...(repairSummary ? { repair: repairSummary } : {}),
			...(restoreSummary ? { restore: restoreSummary } : {}),
			...(normalizeSummary ? { normalize: normalizeSummary } : {}),
			summaryCrossCheck: cross,
		};
	} finally {
		db.close();
	}
}

export { renderExportMarkdown } from "./render.ts";
