import { prepareRunInputs, prepareRunCells } from "./prepare.ts";
export { DEFAULT_RUNS_ROOT } from "./prepare.ts";
import { summarizeFormatRun, writeFormatSummary } from "./report.ts";
export { emptyGroup, addCell } from "./report.ts";
import {
	recordPreparedRequests,
	type PreparedApiRequest,
} from "../infer/prepared.ts";
/**
 * bench:format — the format comparison runner (plan §10 P0c/P0d).
 *
 * One invocation = one work-db run over (case × format) cells under ONE prompt condition
 * (`conditions.ts`: which cards are offered, how they are rendered, whether the prompt
 * carries a worked example; the `baseline` condition is every offered card, full rendering,
 * no example). Inference uses recorded files (`bench/infer/recorded.ts`), with legacy or
 * verified API provenance: this runner never calls a model. It builds and digests each prompt,
 * then looks for the recording the
 * generation step prepared; a cell without a recording gets a request file under
 * `<session>/requests/` and is counted as missing — never skipped silently, never filled in.
 * A recording whose digest does not match the current prompt is refused, not used.
 * Prompts and outputs are also counted with the target model family's tokenizer
 * (`bench/tokens.ts`); where no tokenizer is available the counts stay null.
 *
 * Present recordings run the whole evaluator path: parse (format parser) → authoring
 * validation (the P0b `AuthoringOutcome` contract) → `checkDefinition` → mock execution →
 * `scoreCase`. Trials, model calls, check issues, mock calls and score rows are recorded in
 * the work db; the run finishes `completed` when the sweep itself ran to completion (cell
 * outcomes are data, recorded per cell), `failed` on bench errors.
 *
 * Sessions: `--session <name>` names `data/runs/format/<name>/` holding `requests/` and
 * `recordings/`. Re-running a session after recordings arrive is a NEW work-db run (append-
 * only: finished trials are never rewritten), exactly like a resumed experiment (plan §10).
 * Reporting splits fixture-dependent cases (`usesFixtureContracts`) from catalog-only cases
 * in every count (plan §4).
 *
 * Repair (opt-in, `repair: true`): after the composing sweep, a cell that failed
 * MECHANICALLY — parse failure, authoring-contract failure, or `checkDefinition` errors —
 * gets exactly one repair call. The repair prompt carries only what the machine produced:
 * the original system + prompt, the model's original output, and the error locations and
 * messages of the parser / authoring schema / checker, verbatim. No gold, no case data,
 * no scores reach it (the builder below never sees the case's `expected`). Semantic
 * failures (state, bundles, materials, execution, artifact) are NOT repaired: they are
 * judgment, and feeding them back would teach to the gold. Repair traffic lives apart
 * from composing traffic — requests under `<session>/repair-requests/`, recordings under
 * `<session>/repair-recordings/`, keyed by the repair prompt's own digest, replayed
 * through the same recorded adapter, recorded in the work db as attempt 2 / phase
 * `repair`. A repaired output runs the same parse → authoring → check → mock → score
 * path; the summary records before/after verdicts and the repair calls' token cost.
 * A cell that stays failed after repair stays failed.
 *
 * Syntax restore (opt-in, `restoreSyntax: true`): a `json` output the strict parser
 * rejects gets one deterministic restore (`bench/formats/restore.ts`, engine recorded
 * in the run config), and the restored text must pass the same strict parser —
 * duplicates and every other strictness rule still apply. This is a different failure
 * class from repair: restore undoes surface syntax damage (trailing commas, fences,
 * truncation) with no model call, while repair returns semantic machine errors
 * (schema / check) to the model. Recordings are never rewritten; restore happens in
 * memory at evaluation time. Each attempt records whether restore was offered and
 * whether it recovered the parse (cell flag + run totals + a `syntax_restored` score
 * criterion), so the raw parse rate stays separable. Off by default: a run without
 * it is byte-for-byte the pre-restore bench.
 *
 * Step-id normalization (opt-in, `normalizeIds: true`): a parsed `ready` outcome that
 * fails the authoring gate ONLY on step-id shape (the contract pattern — snake_case
 * above all) gets one deterministic rewrite of the offending ids and their references
 * (`bench/formats/normalize-ids.ts`), then the same gate again. It is the same family
 * as syntax restore — a mechanical failure class removed without a model call — one
 * level up: where restore fixes the text's syntax, normalization fixes the parsed
 * definition's id shape, and only when the rewrite is injective (a collision, or a
 * landing on the reserved `request` reference, leaves the original failure standing,
 * errors unchanged, so a later repair round still sees the model's own mistake).
 * Each attempt records whether normalization was offered and whether it recovered
 * the gate (cell flag + run totals + an `ids_normalized` score criterion), so the
 * raw authoring rate stays separable. Off by default: a run without it is
 * byte-for-byte the pre-normalization bench.
 *
 * Triage (opt-in, `triage: true`): before composing, one short recorded call per
 * case judges only whether the request's information is sufficient
 * (`bench/format/triage.ts`); its conclusion is appended to the composing prompt
 * as an advisory section, and the composer keeps the final judgment. Triage has
 * its own traffic — requests under `<session>/triage-requests/`, recordings under
 * `<session>/triage-recordings/`, trials recorded as phase `triage` — and a case
 * without a usable triage conclusion blocks its composing cells (reported
 * missing / digest-mismatch / inference-error, exactly like a missing composing
 * recording) rather than composing without the pre-pass the condition promises.
 * Off by default: a run without it is byte-for-byte the pre-triage bench.
 *
 * Staged generation (opt-in, `staged: true`): long workflows are generated in
 * stages, never one-shot (the user's direction, 2026-11-04). Stage A enumerates
 * the request's work items (`bench/format/enumerate.ts`) in its own recorded
 * call per case — traffic under `<session>/enum-requests/` and
 * `<session>/enum-recordings/`, trials as phase `enum`, blocking semantics
 * exactly like triage — and the composing prompt carries the item list plus the
 * marker convention (each step's `task` head cites the item ids it covers).
 * The evaluator computes the deterministic coverage (enumerated ids minus cited
 * ids) from the raw parse and strips the markers before authoring, checking and
 * scoring: the markers are a bench-side auxiliary channel, never part of the
 * definition contract. The cell report and summary carry the coverage counts.
 * Coverage repair (opt-in, `coverageRepair: true`, requires `staged`): a
 * mechanically sound staged cell whose steps leave enumerated items uncovered
 * gets the one repair round with the uncovered items as machine errors
 * (`[coverage] w5: <item text>`), and the repair may INSERT steps to cover them.
 * It shares the repair traffic and machinery; a mechanically failed cell is
 * never coverage-repaired (the mechanical class keeps its own round, when
 * enabled). Off by default: a run without them is byte-for-byte the pre-staged
 * bench.
 */
import type { InferenceResult } from "../../src/ports.ts";
import { CONTRACT_VERSION } from "../../src/contracts/record.ts";
import type { loadBenchCatalog } from "../catalog/load.ts";
import type { EvalCase } from "../cases/cases.ts";
import { captureCases } from "../cases/provenance.ts";
import { type FormatId } from "../formats/index.ts";
import { ID_NORMALIZE_VERSION } from "../formats/normalize-ids.ts";
import { RESTORE_ENGINE } from "../formats/restore.ts";
import {
	COMPOSE_PURPOSE,
	ENUM_PURPOSE,
	inferenceDigest,
	RecordedInference,
	REPAIR_PURPOSE,
	TRIAGE_PURPOSE,
	type RecordingFile,
} from "../infer/recorded.ts";
import { openWorkDb, DEFAULT_WORK_DB } from "../store/work-db.ts";
import { CARDS_RENDERING, PROMPT_TEMPLATE_VERSION } from "./prompt.ts";
import {
	coverageErrorLine,
	ENUM_TEMPLATE_VERSION,
	type EnumConclusion,
	type WorkItem,
} from "./enumerate.ts";
import { TRIAGE_TEMPLATE_VERSION } from "./triage.ts";
import { resolveRecordedCall } from "./recorded-call.ts";

import {
	type FormatCellReport,
	type FormatCellRepair,
	type FormatRunOptions,
	type FormatRunReport,
	type EvaluatedAttempt,
	type RepairVerdict,
} from "./types.ts";
export { FORMAT_SCORER } from "./types.ts";
export type * from "./types.ts";

/**
 * The machine errors of an attempt, one line each, locations and messages verbatim from
 * the parser / authoring schema / checker — or null when the attempt did not fail
 * mechanically. Semantic failures return null: they are never repair material.
 */
function machineErrorLines(attempt: EvaluatedAttempt): string[] | null {
	if (!attempt.parse.ok)
		return attempt.parse.errors.map(
			(error) =>
				`[parse] ${error.code}: ${error.message}${error.position !== undefined ? ` (position ${error.position})` : ""}`,
		);
	if (!attempt.authored)
		return attempt.authoringIssues.map((issue) => `[schema] ${issue}`);
	if (attempt.authored.status === "ready" && attempt.check && !attempt.check.ok)
		return attempt.check.issues
			.filter((issue) => issue.severity === "error")
			.map(
				(issue) =>
					`[check] ${issue.code} at ${issue.path}: ${issue.message}${issue.candidates ? ` (candidates: ${issue.candidates.join(", ")})` : ""}`,
			);
	return null;
}

import {
	REPAIR_TEMPLATE_VERSION,
	COVERAGE_REPAIR_TEMPLATE_VERSION,
	buildRepairPrompt,
	buildCoverageRepairPrompt,
} from "./repair-prompt.ts";
export {
	REPAIR_TEMPLATE_VERSION,
	COVERAGE_REPAIR_TEMPLATE_VERSION,
	buildRepairPrompt,
	buildCoverageRepairPrompt,
} from "./repair-prompt.ts";

const verdictOf = (
	attempt: EvaluatedAttempt,
	authoringOk: boolean,
): RepairVerdict => ({
	authoringOk,
	passed: attempt.passed,
	state: attempt.score.score.state,
	bundles: attempt.score.score.bundles,
	materials: attempt.score.score.materials,
});

function recordPrePassTrials(
	work: ReturnType<typeof openWorkDb>,
	runId: string,
	resolutions: Iterable<{
		evalCase: { id: string };
		state:
			| "concluded"
			| "missing"
			| "digest-mismatch"
			| "invalid"
			| "inference-error";
		result?: InferenceResult;
		error?: string;
	}>,
	spec: { condition: string; phase: string; purpose: string },
): void {
	for (const resolution of resolutions) {
		const trialId = work.startTrial({
			runId,
			caseId: resolution.evalCase.id,
			condition: spec.condition,
			attempt: 1,
			phase: spec.phase,
		});
		if (resolution.result)
			work.recordModelCall(trialId, spec.purpose, resolution.result);
		if (resolution.state === "concluded")
			work.finishTrial(trialId, {
				status: "completed",
				outputText: resolution.result?.ok ? resolution.result.text : undefined,
			});
		else if (resolution.state === "missing")
			work.finishTrial(trialId, {
				status: "interrupted",
				error: resolution.error,
			});
		else
			work.finishTrial(trialId, {
				status: "failed",
				error: resolution.error,
			});
	}
}
/** Persist the fixed run inputs before recording any trials. */
function startFormatRun(
	options: FormatRunOptions,
	input: ReturnType<typeof prepareRunInputs>,
	preparedRun: Awaited<ReturnType<typeof prepareRunCells>>,
) {
	const {
		frozen,
		catalog,
		cases,
		formats,
		seed,
		condition,
		conditionInfo,
		provenance,
		hostPrompt,
	} = input;
	const { composeRecordings, preparedRepairRecordings } = preparedRun;
	const apiSources = Object.fromEntries(composeRecordings.provenance);
	const work = openWorkDb(options.dbPath ?? DEFAULT_WORK_DB);
	try {
		const runId = work.startRun({
			kind: "format",
			config: {
				...(frozen ? { freezeDigest: frozen.digest } : {}),
				...(preparedRepairRecordings
					? {
							repairEvidence:
								preparedRepairRecordings.provenance.size > 0
									? "api-replay"
									: "agent-model",
						}
					: {}),
				evidence:
					composeRecordings.provenance.size > 0
						? composeRecordings.provenance.size === composeRecordings.files.size
							? "api-replay"
							: "mixed-recordings"
						: "agent-model",
				contractVersion: CONTRACT_VERSION,
				formats,
				promptTemplate: PROMPT_TEMPLATE_VERSION,
				cardsRendering: CARDS_RENDERING,
				cards: catalog.cards.length,
				policy: catalog.policy,
				seed,
				session: options.session,
				condition: conditionInfo,
				conditionDefinition: condition,
				tokenizer: provenance,
				...(options.repair
					? { repair: true, repairTemplate: REPAIR_TEMPLATE_VERSION }
					: {}),
				...(options.restoreSyntax
					? { restoreSyntax: true, restoreEngine: RESTORE_ENGINE }
					: {}),
				...(options.normalizeIds
					? { normalizeIds: true, normalizeVersion: ID_NORMALIZE_VERSION }
					: {}),
				...(options.triage
					? { triage: true, triageTemplate: TRIAGE_TEMPLATE_VERSION }
					: {}),
				...(options.staged
					? { staged: true, enumTemplate: ENUM_TEMPLATE_VERSION }
					: {}),
				...(options.coverageRepair
					? {
							coverageRepair: true,
							coverageRepairTemplate: COVERAGE_REPAIR_TEMPLATE_VERSION,
						}
					: {}),
			},
			inputs: {
				...(hostPrompt ? { hostPromptSnapshot: hostPrompt.snapshotText } : {}),
				snapshotSha256: catalog.snapshot.sha256,
				contractsSha256: catalog.contracts.contractsSha256,
				fixturesSha256: catalog.contracts.fixturesSha256,
				catalogVersion: catalog.view.version,
				caseIds: cases.map((c) => c.id),
				caseSnapshot: captureCases(cases, options.casesDir),
				...(options.candidates ? { candidates: options.candidates } : {}),
				...(composeRecordings.provenance.size > 0 ? { apiSources } : {}),
				...(preparedRepairRecordings?.provenance.size
					? {
							apiRepairSources: Object.fromEntries(
								preparedRepairRecordings.provenance,
							),
						}
					: {}),
			},
		});

		return { work, runId };
	} catch (error) {
		work.close();
		throw error;
	}
}

export async function runFormat(
	options: FormatRunOptions,
): Promise<FormatRunReport> {
	const input = prepareRunInputs(options);
	const {
		requestsDir,
		repairRequestsDir,
		repairRecordingsDir,
		frozen,
		catalog,
		seed,
		condition,
		hostPrompt,
	} = input;
	const preparedRun = await prepareRunCells(options, input).catch((error) => {
		catalog.close();
		throw error;
	});
	const {
		prepared,
		triageResolutions,
		enumResolutions,
		composeRecordings,
		preparedRepairRecordings,
	} = preparedRun;

	let started: ReturnType<typeof startFormatRun>;
	try {
		started = startFormatRun(options, input, preparedRun);
	} catch (error) {
		catalog.close();
		throw error;
	}
	const { work, runId } = started;

	const cells: FormatCellReport[] = [];
	const outputs = new Map<string, string>();
	const evaluations = new Map<string, EvaluatedAttempt>();
	const repairPromptTexts = new Map<string, string>();
	const repairOutputTexts = new Map<string, string>();
	const cellKey = (cell: { caseId: string; format: FormatId }) =>
		`${cell.caseId}\0${cell.format}`;
	const preparedRequests: PreparedApiRequest[] = prepared
		.filter((c) => !c.triageBlocked && !c.enumBlocked)
		.map((c) => ({
			phase: "compose",
			name: `${c.evalCase.id}--${c.format}.json`,
			promptDigest: inferenceDigest({
				purpose: COMPOSE_PURPOSE,
				system: c.system,
				prompt: c.prompt,
			}),
		}));
	let sweepDone = false;
	try {
		// Record the triage calls as this run's trials (phase `triage`, one per case).
		if (options.triage)
			recordPrePassTrials(work, runId, triageResolutions.values(), {
				condition: "triage",
				phase: "triage",
				purpose: TRIAGE_PURPOSE,
			});
		// Record the enumeration calls as this run's trials (phase `enum`, one per case).
		if (options.staged)
			recordPrePassTrials(work, runId, enumResolutions.values(), {
				condition: "enum",
				phase: "enum",
				purpose: ENUM_PURPOSE,
			});
		const { inference, files } = composeRecordings;
		for (const cell of prepared) {
			const blocked = cell.triageBlocked ?? cell.enumBlocked;
			if (blocked) {
				// No usable pre-pass conclusion: the composing cell is blocked, recorded
				// as its own interrupted/failed trial, never silently composed.
				const trialId = work.startTrial({
					runId,
					caseId: cell.evalCase.id,
					condition: cell.format,
					attempt: 1,
					phase: "compose",
				});
				work.finishTrial(trialId, {
					status: blocked.status === "missing" ? "interrupted" : "failed",
					error: blocked.error,
				});
				cells.push({
					caseId: cell.evalCase.id,
					format: cell.format,
					fixtureDependent: cell.evalCase.usesFixtureContracts,
					status: blocked.status,
					promptTokens: cell.promptTokens,
					outputTokens: null,
				});
				continue;
			}
			const report = await runCell({
				...cell,
				files,
				inference,
				requestsDir,
				catalog,
				work,
				runId,
				seed,
				outputs,
				evaluations,
				restoreSyntax: options.restoreSyntax === true,
				normalizeIds: options.normalizeIds === true,
				hostReading: hostPrompt !== undefined,
				...(cell.enumConclusion
					? { enumItems: cell.enumConclusion.items }
					: {}),
			});
			if (cell.triageConclusion)
				report.triage = {
					verdict: cell.triageConclusion.verdict,
					questions: cell.triageConclusion.questions,
				};
			cells.push(report);
		}
		if (options.repair || options.coverageRepair) {
			const repairRecordings =
				preparedRepairRecordings ??
				RecordedInference.fromDirectory(repairRecordingsDir);
			for (const [index, cell] of prepared.entries()) {
				await runRepair({
					preparedRequests,
					cell,
					report: cells[index] as FormatCellReport,
					files: repairRecordings.files,
					inference: repairRecordings.inference,
					requestsDir: repairRequestsDir,
					catalog,
					work,
					runId,
					seed,
					outputs,
					evaluations,
					repairPromptTexts,
					repairOutputTexts,
					restoreSyntax: options.restoreSyntax === true,
					normalizeIds: options.normalizeIds === true,
					mechanicalRepair: options.repair === true,
					coverageRepair: options.coverageRepair === true,
					cellKey: cellKey({ caseId: cell.evalCase.id, format: cell.format }),
				});
			}
		}
		if (frozen)
			recordPreparedRequests(work, {
				session: options.session,
				freezeDigest: frozen.digest,
				requests: preparedRequests,
				parentRunId: runId,
			});
		const report = summarizeFormatRun({
			runId,
			input,
			preparedRun,
			options,
			cells,
			outputs,
			evaluations,
			repairPromptTexts,
			repairOutputTexts,
		});
		writeFormatSummary(report, condition);
		sweepDone = true;
		return report;
	} finally {
		try {
			work.finishRun(runId, sweepDone ? "completed" : "failed");
		} finally {
			try {
				work.close();
			} finally {
				catalog.close();
			}
		}
	}
}

type CellContext = {
	evalCase: EvalCase;
	format: FormatId;
	/** The cell's prompt, built once by the run under its condition. */
	system: string;
	prompt: string;
	promptTokens: number | null;
	files: Map<string, RecordingFile>;
	inference: RecordedInference;
	requestsDir: string;
	catalog: ReturnType<typeof loadBenchCatalog>;
	work: ReturnType<typeof openWorkDb>;
	runId: string;
	seed: string;
	/** Recorded outputs by `${caseId}\0${format}`, for the run's output token counting. */
	outputs: Map<string, string>;
	/** Evaluated composing attempts by the same key, kept for the repair phase. */
	evaluations: Map<string, EvaluatedAttempt>;
	/** Offer the syntax-restore stage to failed strict parses (restore runs only). */
	restoreSyntax: boolean;
	/** Offer the step-id normalization stage to id-only authoring failures (normalization runs only). */
	normalizeIds: boolean;
	/** Read the output as the host does (host-prompt condition): see `evaluateAttempt`. */
	hostReading: boolean;
	/** The case's stage-A items (staged runs, concluded cases). */
	enumItems?: readonly WorkItem[];
};

/**
 * Read one model output with the format parser, or with json restore when
 * `restore` is set. Callers that already know a trial was recovered pass true;
 * the runner passes true only when the restore stage is offered to json.
 */
export { readFormatOutput, rederiveAuthoring } from "./derive.ts";
/**
 * The evaluator path of one output text — parse → authoring → check → mock → score —
 * shared by the composing attempt and its repair. Checks, mock calls and score rows are
 * recorded under the given trial; the caller owns the trial's lifecycle.
 */
import { evaluateAttempt } from "./evaluate-attempt.ts";

async function runCell(ctx: CellContext): Promise<FormatCellReport> {
	const { evalCase, format } = ctx;
	const base: FormatCellReport = {
		caseId: evalCase.id,
		format,
		fixtureDependent: evalCase.usesFixtureContracts,
		status: "missing",
		promptTokens: ctx.promptTokens,
		outputTokens: null,
	};
	const { system, prompt } = ctx;
	const request = { purpose: COMPOSE_PURPOSE, system, prompt };
	const digest = inferenceDigest(request);
	const fileName = `${evalCase.id}--${format}.json`;
	const trialId = ctx.work.startTrial({
		runId: ctx.runId,
		caseId: evalCase.id,
		condition: format,
		attempt: 1,
		phase: "compose",
	});

	const call = await resolveRecordedCall({
		files: ctx.files,
		complete: (request) => ctx.inference.complete(request),
		request,
		digest,
		fileName,
		requestsDir: ctx.requestsDir,
		missingBody: {
			caseId: evalCase.id,
			format,
			purpose: COMPOSE_PURPOSE,
			system,
			prompt,
			promptDigest: digest,
		},
		missingError: `missing recording; request written to requests/${fileName}`,
		mismatchError: (claimed) =>
			`recording digest mismatch: prompt digest is ${digest}, recording claims ${claimed}; recording refused`,
	});
	if (call.state === "missing") {
		ctx.work.finishTrial(trialId, {
			status: "interrupted",
			error: call.error,
		});
		return base;
	}
	if (call.state === "digest-mismatch") {
		ctx.work.finishTrial(trialId, { status: "failed", error: call.error });
		return { ...base, status: "digest-mismatch" };
	}
	if (call.state === "inference-error") {
		ctx.work.recordModelCall(trialId, COMPOSE_PURPOSE, call.result);
		ctx.work.finishTrial(trialId, { status: "failed", error: call.error });
		return { ...base, status: "inference-error" };
	}
	ctx.work.recordModelCall(trialId, COMPOSE_PURPOSE, call.result);
	ctx.outputs.set(`${evalCase.id}\0${format}`, call.result.text);

	const evaluated = await evaluateAttempt({
		evalCase,
		format,
		catalog: ctx.catalog,
		work: ctx.work,
		runId: ctx.runId,
		seed: ctx.seed,
		trialId,
		mockRunId: `${ctx.runId}:${evalCase.id}:${format}`,
		text: call.result.text,
		restoreSyntax: ctx.restoreSyntax,
		normalizeIds: ctx.normalizeIds,
		hostReading: ctx.hostReading,
		...(ctx.enumItems ? { enumItems: ctx.enumItems } : {}),
	});
	ctx.evaluations.set(`${evalCase.id}\0${format}`, evaluated);
	ctx.work.finishTrial(trialId, {
		status: "completed",
		outputText: call.result.text,
	});
	return {
		...base,
		status: "scored",
		authoringOk: evaluated.authored !== null,
		passed: evaluated.passed,
		score: evaluated.score,
		...(ctx.restoreSyntax ? { syntaxRestored: evaluated.syntaxRestored } : {}),
		...(ctx.normalizeIds ? { idsNormalized: evaluated.idsNormalized } : {}),
		...(evaluated.coverage
			? {
					coverage: {
						total: evaluated.coverage.total,
						covered: evaluated.coverage.coveredIds.length,
						uncovered: evaluated.coverage.uncovered.map((i) => i.id),
					},
				}
			: {}),
	};
}

type RepairContext = {
	preparedRequests: PreparedApiRequest[];
	/** The prepared composing cell (its system + prompt are the repair's raw material). */
	cell: {
		evalCase: EvalCase;
		format: FormatId;
		system: string;
		prompt: string;
		/** The case's stage-A conclusion (staged runs), for coverage evaluation. */
		enumConclusion?: EnumConclusion;
	};
	/** The cell's report, mutated in place when the cell is repair-eligible. */
	report: FormatCellReport;
	files: Map<string, RecordingFile>;
	inference: RecordedInference;
	/** The session's `repair-requests/` directory. */
	requestsDir: string;
	catalog: ReturnType<typeof loadBenchCatalog>;
	work: ReturnType<typeof openWorkDb>;
	runId: string;
	seed: string;
	outputs: Map<string, string>;
	evaluations: Map<string, EvaluatedAttempt>;
	/** Repair prompt texts by cell key, for the run's token counting. */
	repairPromptTexts: Map<string, string>;
	repairOutputTexts: Map<string, string>;
	/** Offer the syntax-restore stage to the repair attempt's parse as well. */
	restoreSyntax: boolean;
	/** Offer the step-id normalization stage to the repair attempt's authoring gate as well. */
	normalizeIds: boolean;
	/** The mechanical repair round is enabled (parse / authoring / check failures). */
	mechanicalRepair: boolean;
	/** The coverage review round is enabled (stage C; mechanically sound staged cells only). */
	coverageRepair: boolean;
	cellKey: string;
};

/**
 * The one repair round of one cell. A cell is eligible only when its composing
 * attempt was scored AND either failed mechanically (the mechanical round) or —
 * in staged runs with the coverage review on — is mechanically sound but leaves
 * enumerated items uncovered (the coverage round); anything else returns
 * without touching the report. The two classes never share a cell's one round:
 * mechanical failure takes the round when its class is enabled, and a
 * mechanically failed cell is never coverage-repaired. The repair is recorded
 * as its own trial (attempt 2, phase `repair`) and its output runs the same
 * evaluator path as a composing output.
 */
async function runRepair(ctx: RepairContext): Promise<void> {
	const { evalCase, format } = ctx.cell;
	const evaluated = ctx.evaluations.get(ctx.cellKey);
	const original = ctx.outputs.get(ctx.cellKey);
	if (!evaluated || original === undefined) return;
	const mechanical = machineErrorLines(evaluated);
	let built: { system: string; prompt: string };
	if (mechanical && ctx.mechanicalRepair) {
		built = buildRepairPrompt({
			system: ctx.cell.system,
			prompt: ctx.cell.prompt,
			output: original,
			errors: mechanical,
		});
	} else if (
		!mechanical &&
		ctx.coverageRepair &&
		evaluated.coverage &&
		evaluated.coverage.uncovered.length > 0
	) {
		built = buildCoverageRepairPrompt({
			system: ctx.cell.system,
			prompt: ctx.cell.prompt,
			output: original,
			errors: evaluated.coverage.uncovered.map(coverageErrorLine),
		});
	} else return;
	const request = {
		purpose: REPAIR_PURPOSE,
		system: built.system,
		prompt: built.prompt,
	};
	const digest = inferenceDigest(request);
	const fileName = `${evalCase.id}--${format}.json`;
	const repair: FormatCellRepair = {
		status: "missing",
		before: verdictOf(evaluated, evaluated.authored !== null),
		promptTokens: null,
		outputTokens: null,
	};
	ctx.preparedRequests.push({
		phase: "repair",
		name: fileName,
		promptDigest: digest,
	});
	ctx.report.repair = repair;
	ctx.repairPromptTexts.set(ctx.cellKey, `${built.system}\n${built.prompt}`);
	const trialId = ctx.work.startTrial({
		runId: ctx.runId,
		caseId: evalCase.id,
		condition: format,
		attempt: 2,
		phase: "repair",
	});

	const call = await resolveRecordedCall({
		files: ctx.files,
		complete: (request) => ctx.inference.complete(request),
		request,
		digest,
		fileName,
		requestsDir: ctx.requestsDir,
		missingBody: {
			caseId: evalCase.id,
			format,
			purpose: REPAIR_PURPOSE,
			system: built.system,
			prompt: built.prompt,
			promptDigest: digest,
		},
		missingError: `missing repair recording; request written to repair-requests/${fileName}`,
		mismatchError: (claimed) =>
			`repair recording digest mismatch: prompt digest is ${digest}, recording claims ${claimed}; recording refused`,
	});
	if (call.state === "missing") {
		ctx.work.finishTrial(trialId, {
			status: "interrupted",
			error: call.error,
		});
		return;
	}
	if (call.state === "digest-mismatch") {
		ctx.work.finishTrial(trialId, { status: "failed", error: call.error });
		repair.status = "digest-mismatch";
		return;
	}
	if (call.state === "inference-error") {
		ctx.work.recordModelCall(trialId, REPAIR_PURPOSE, call.result);
		ctx.work.finishTrial(trialId, { status: "failed", error: call.error });
		repair.status = "inference-error";
		return;
	}
	ctx.work.recordModelCall(trialId, REPAIR_PURPOSE, call.result);
	ctx.repairOutputTexts.set(ctx.cellKey, call.result.text);
	const after = await evaluateAttempt({
		evalCase,
		format,
		catalog: ctx.catalog,
		work: ctx.work,
		runId: ctx.runId,
		seed: ctx.seed,
		trialId,
		mockRunId: `${ctx.runId}:${evalCase.id}:${format}:repair`,
		text: call.result.text,
		restoreSyntax: ctx.restoreSyntax,
		normalizeIds: ctx.normalizeIds,
		...(ctx.cell.enumConclusion
			? { enumItems: ctx.cell.enumConclusion.items }
			: {}),
	});
	if (ctx.restoreSyntax) repair.syntaxRestored = after.syntaxRestored;
	if (ctx.normalizeIds) repair.idsNormalized = after.idsNormalized;
	if (after.coverage)
		repair.coverageAfter = {
			total: after.coverage.total,
			covered: after.coverage.coveredIds.length,
		};
	ctx.work.finishTrial(trialId, {
		status: "completed",
		outputText: call.result.text,
	});
	repair.status = "scored";
	repair.after = verdictOf(after, after.authored !== null);
}
