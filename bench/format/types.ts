/** Bench record and option contracts, independent of runtime orchestration. */
import type { CheckResult } from "../../src/check.ts";
import type { AuthoringOutcome } from "../../src/contracts/authoring.ts";
import type { FormatId } from "../formats/index.ts";
import type { ParseResult } from "../formats/outcome.ts";
import type { CaseScore } from "../scoring/score.ts";
import type { TokenizerProvenance } from "../tokens.ts";
import type { ConditionSummary, FormatCondition } from "./conditions.ts";
import type { CoverageResult } from "./enumerate.ts";
import type { TriageVerdict } from "./triage.ts";
export const FORMAT_SCORER = "bench-format-v3";
export type FormatCellStatus =
	"scored" | "missing" | "digest-mismatch" | "inference-error";

export type FormatCellReport = {
	caseId: string;
	format: FormatId;
	fixtureDependent: boolean;
	status: FormatCellStatus;
	/** The parsed outcome satisfied the P0b `AuthoringOutcome` contract. */
	authoringOk?: boolean;
	/** The cell verdict: the scorer's `passed` gated by the authoring contract. */
	passed?: boolean;
	score?: CaseScore;
	/** Tokens of system + prompt under the target family's tokenizer; null if unavailable. */
	promptTokens: number | null;
	/** Tokens of the recorded output; null when there is no output or no tokenizer. */
	outputTokens: number | null;
	/**
	 * The composing attempt's parse was recovered by the syntax-restore stage.
	 * Present only in restore runs (for scored cells); the raw output is unchanged.
	 */
	syntaxRestored?: boolean;
	/**
	 * The composing attempt's authoring gate was recovered by step-id normalization.
	 * Present only in normalization runs (for scored cells); the raw output is unchanged.
	 */
	idsNormalized?: boolean;
	/** The triage pre-pass conclusion this cell's prompt carried; present only in triage runs. */
	triage?: { verdict: TriageVerdict; questions: string[] };
	/**
	 * Stage-A item coverage of the composing attempt (staged runs, ready
	 * definitions only): how many enumerated items the steps cite, and which
	 * item ids no step cites.
	 */
	coverage?: { total: number; covered: number; uncovered: string[] };
	/** The one repair round of a mechanically failed cell; present only in repair runs. */
	repair?: FormatCellRepair;
};

/** Run totals of the triage pre-pass; present only in triage runs. Counts are per case. */
export type FormatTriageSummary = {
	/** Cases the run covers (one triage call each). */
	cases: number;
	/** Cases whose triage call produced a usable conclusion. */
	concluded: number;
	proceed: number;
	needsInput: number;
	/** Cases with no triage recording (their composing cells are blocked as missing). */
	missing: number;
	digestMismatch: number;
	/** Cases whose triage output was served but is not a valid verdict document. */
	invalid: number;
	/** Total triage prompt tokens over concluded/missing-counted calls; null when any could not be counted. */
	promptTokens: number | null;
	/** Total triage output tokens over the calls that produced an output; null likewise. */
	outputTokens: number | null;
};

/** Run totals of the stage-A enumeration; present only in staged runs. Counts are per case. */
export type FormatEnumSummary = {
	/** Cases the run covers (one enumeration call each). */
	cases: number;
	/** Cases whose enumeration produced a usable item list. */
	concluded: number;
	/** Cases with no enumeration recording (their composing cells are blocked as missing). */
	missing: number;
	digestMismatch: number;
	/** Cases whose enumeration output was served but is not a valid item list. */
	invalid: number;
	/** Enumerated items over the concluded cases. */
	items: number;
	/** Total enumeration prompt tokens; null when any could not be counted. */
	promptTokens: number | null;
	/** Total enumeration output tokens over the calls that produced an output; null likewise. */
	outputTokens: number | null;
};

/** Run totals of the syntax-restore stage; present only in restore runs. */
export type FormatRestoreSummary = {
	/** Composing cells whose raw output failed the strict parser and were offered restore. */
	attempted: number;
	/** Of those, cells whose parse the restored text recovered. */
	recovered: number;
};

/** Run totals of the step-id normalization stage; present only in normalization runs. */
export type FormatNormalizeSummary = {
	/** Composing cells whose authoring gate failed on step-id shape alone and were offered normalization. */
	attempted: number;
	/** Of those, cells whose gate the rewritten definition recovered. */
	recovered: number;
};

/** The score aspects a repair round is compared on, before and after. */
export type RepairVerdict = {
	authoringOk: boolean;
	passed: boolean;
	state: boolean;
	bundles: boolean;
	materials: boolean;
};

export type FormatCellRepair = {
	status: FormatCellStatus;
	/** The composing attempt's verdict (mechanically failed by construction). */
	before: RepairVerdict;
	/** The repaired attempt's verdict; absent until a repair recording is scored. */
	after?: RepairVerdict;
	/** Tokens of the repair system + prompt; null if unavailable. */
	promptTokens: number | null;
	/** Tokens of the recorded repair output; null when there is none or no tokenizer. */
	outputTokens: number | null;
	/** The repair attempt's parse was recovered by syntax restore; present only in restore runs. */
	syntaxRestored?: boolean;
	/** The repair attempt's authoring gate was recovered by step-id normalization; present only in normalization runs. */
	idsNormalized?: boolean;
	/** Item coverage of the repaired attempt (staged runs); present when it was computed. */
	coverageAfter?: { total: number; covered: number };
};

export type FormatRepairSummary = {
	/** Mechanically failed cells that were offered one repair call. */
	attempted: number;
	scored: number;
	missing: number;
	digestMismatch: number;
	inferenceErrors: number;
	/** Passed count over the attempted cells, before and after repair. */
	passedBefore: number;
	passedAfter: number;
	/** Total repair prompt tokens; null when any attempted cell could not be counted. */
	promptTokens: number | null;
	/** Total repair output tokens; null likewise. */
	outputTokens: number | null;
};

export type FormatGroupSummary = {
	cells: number;
	scored: number;
	missing: number;
	digestMismatch: number;
	inferenceErrors: number;
	parseOk: number;
	authoringOk: number;
	/** Ready cells that reached `checkDefinition`, and how many passed it. */
	checkAttempts: number;
	checkOk: number;
	stateMatch: number;
	bundlesOk: number;
	/** Cells whose plan ran on the mock, and how many completed with every step adopted. */
	mockAttempts: number;
	mockCompleted: number;
	passed: number;
};

export type FormatRunReport = {
	runId: string;
	sessionDir: string;
	/** The prompt condition the whole run was executed under. */
	condition: ConditionSummary;
	/** Where the run's token counts came from (never a model name baked into code). */
	tokenizer: TokenizerProvenance;
	cells: FormatCellReport[];
	byFormat: Record<
		FormatId,
		{
			catalogOnly: FormatGroupSummary;
			fixtureDependent: FormatGroupSummary;
			total: FormatGroupSummary;
		}
	>;
	totals: FormatGroupSummary;
	/** Repair totals over the attempted cells; present only in repair runs. */
	repair?: FormatRepairSummary;
	/** Syntax-restore totals over the composing cells; present only in restore runs. */
	restore?: FormatRestoreSummary;
	/** Step-id normalization totals over the composing cells; present only in normalization runs. */
	normalize?: FormatNormalizeSummary;
	/** Triage pre-pass totals; present only in triage runs. */
	triage?: FormatTriageSummary;
	/** Stage-A enumeration totals; present only in staged runs. */
	staged?: FormatEnumSummary;
};

/**
 * The P0b contract gate lives in `bench/formats/normalize-ids.ts`
 * (`validateAuthoring`): a parsed outcome still has to be a valid
 * `AuthoringOutcome`, and — in normalization runs — a failure on step-id shape
 * alone gets the one deterministic rewrite described in the module header. On
 * failure the schema's own issues are kept (path + message, verbatim) — they are
 * the machine errors a repair round may be shown.
 */

/** One evaluated attempt: everything the evaluator path produced for one output text. */
export type EvaluatedAttempt = {
	parse: ParseResult;
	authored: AuthoringOutcome | null;
	/** Authoring-schema issues (path + message) when the contract gate failed. */
	authoringIssues: string[];
	check?: CheckResult;
	score: CaseScore;
	/** The attempt verdict: the scorer's `passed` gated by the authoring contract. */
	passed: boolean;
	/** The strict parser failed on the raw text and syntax restore was offered (restore runs only). */
	restoreAttempted: boolean;
	/** The restored text recovered the parse; `parse` is the restored parse. */
	syntaxRestored: boolean;
	/** The authoring gate failed on step-id shape alone and normalization was offered (normalization runs only). */
	normalizeAttempted: boolean;
	/** The rewritten definition recovered the authoring gate; `authored` is the normalized outcome. */
	idsNormalized: boolean;
	/**
	 * Stage-A item coverage of this attempt (staged runs, ready outcomes only),
	 * computed from the raw parse BEFORE the markers were stripped for scoring.
	 */
	coverage?: CoverageResult;
};

export type FormatRunOptions = {
	session: string;
	/** Explicit instruction snapshot for the eumenes condition; historical files are retained. */
	hostPromptPath?: string;
	/** Refuse a snapshot from another host revision rather than silently measuring it. */
	hostToolchainRevisionId?: string;
	freezePath?: string;
	runsRoot?: string;
	dbPath?: string;
	casesDir?: string;
	formats?: readonly FormatId[];
	caseIds?: readonly string[];
	seed?: string;
	/** Prompt condition of the run (default: the registry's `baseline`). */
	condition?: FormatCondition;
	/**
	 * Per-case offered-entry subsets (Router or oracle candidates): a case listed here is
	 * offered exactly the named entries; a case not listed falls back to the condition's
	 * card set. Entry ids and case ids are validated before the run starts.
	 */
	candidates?: Readonly<Record<string, readonly string[]>>;
	/**
	 * One repair round for mechanically failed cells (see the module header). Off by
	 * default: a run without it is byte-for-byte the pre-repair bench — same prompts,
	 * same digests, same summary shape.
	 */
	repair?: boolean;
	/**
	 * One deterministic syntax-restore stage in front of the strict parser, `json`
	 * format only (see the module header). Off by default: a run without it is
	 * byte-for-byte the pre-restore bench — same prompts, same digests, same summary
	 * shape, same recorded criteria.
	 */
	restoreSyntax?: boolean;
	/**
	 * One deterministic step-id normalization stage at the authoring gate (see the
	 * module header). Off by default: a run without it is byte-for-byte the
	 * pre-normalization bench — same prompts, same digests, same summary shape,
	 * same recorded criteria.
	 */
	normalizeIds?: boolean;
	/**
	 * One triage pre-pass per case whose conclusion the composing prompt carries
	 * (see the module header). Off by default: a run without it is byte-for-byte
	 * the pre-triage bench.
	 */
	triage?: boolean;
	/**
	 * Staged generation (see the module header): one enumeration pre-pass per
	 * case, the item list and marker convention in the composing prompt, and
	 * deterministic item coverage on every ready attempt. Off by default: a run
	 * without it is byte-for-byte the pre-staged bench.
	 */
	staged?: boolean;
	/**
	 * The coverage review (stage C): one repair round for mechanically sound
	 * staged cells that leave enumerated items uncovered, fed the uncovered
	 * items as machine errors, with step insertion allowed (see the module
	 * header). Requires `staged`. Off by default.
	 */
	coverageRepair?: boolean;
};
