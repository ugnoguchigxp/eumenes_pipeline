/** Export data contracts, without database or formatting dependencies. */
import type { PipelineDefinition } from "../../src/contracts/definition.ts";
import type { ConditionSummary } from "../format/conditions.ts";
import type {
	FormatGroupSummary,
	FormatNormalizeSummary,
	FormatRepairSummary,
	FormatRestoreSummary,
	RepairVerdict,
} from "../format/types.ts";
import type { CaseScore } from "../scoring/score.ts";
export type ExportCellStatus =
	"scored" | "missing" | "digest-mismatch" | "inference-error" | "incomplete";

export type ExportCase = {
	id: string;
	split: "dev" | "holdout";
	group: string | null;
	expectedKind: "pipeline" | "needs_input" | "unsupported";
	usesFixtureContracts: boolean;
	/** The evaluator-only file the gold lives in; its digest pins the gold bytes. */
	goldSource: string;
	goldSha256: string;
};

export type ExportCell = {
	caseId: string;
	format: string;
	trialId: string;
	status: ExportCellStatus;
	/** Whether the attempt satisfied the `AuthoringOutcome` contract; null unless scored. */
	authoringOk: boolean | null;
	/** The cell verdict (scorer's `passed` gated by the authoring contract). */
	passed: boolean | null;
	/** The full deterministic score record, recovered from the score row's rationale. */
	score: CaseScore | null;
	/** The recorded criterion values (0/1) exactly as stored in the work db. */
	criteria: Record<string, number | null>;
	checks: { code: string; path: string; severity: string; message: string }[];
	/** The recorded inference's model name (`agent-model` for recorded replay). */
	model: string | null;
	/**
	 * The authored definition in its saved form, when the cell's output parsed and
	 * satisfied the `AuthoringOutcome` contract as `ready`; null otherwise (the raw
	 * output remains in the work db). Serialized by the CLI as pretty-printed JSON
	 * even when the model wrote minified output (see the module header).
	 */
	definition: PipelineDefinition | null;
	/**
	 * The composing attempt's parse was recovered by the syntax-restore stage;
	 * null when the run recorded no `syntax_restored` criterion (non-restore runs).
	 */
	syntaxRestored: boolean | null;
	/**
	 * The composing attempt's authoring gate was recovered by step-id normalization;
	 * null when the run recorded no `ids_normalized` criterion (non-normalization runs).
	 */
	idsNormalized: boolean | null;
	outputDigest: string | null;
	error: string | null;
	/** Tokenizer counts from the session summary; null when no matching summary exists. */
	promptTokens: number | null;
	outputTokens: number | null;
	repair?: ExportRepair;
};

export type ExportRepair = {
	status: ExportCellStatus;
	trialId: string;
	before: RepairVerdict;
	after: RepairVerdict | null;
	/** The repaired definition in its saved form, under the same rule as cells. */
	definition: PipelineDefinition | null;
	/** The repair attempt's parse was recovered by syntax restore; null as on cells. */
	syntaxRestored: boolean | null;
	/** The repair attempt's authoring gate was recovered by step-id normalization; null as on cells. */
	idsNormalized: boolean | null;
	promptTokens: number | null;
	outputTokens: number | null;
};

export type SummaryCrossCheck = {
	session: string | null;
	summaryFound: boolean;
	summaryRunId: string | null;
	/** The session summary on disk belongs to the exported run. */
	runMatches: boolean;
	/** Recomputed totals vs the summary's, when comparable (else null). */
	totalsEqual: boolean | null;
	cellsEqual: boolean | null;
	repairEqual: boolean | null;
	restoreEqual: boolean | null;
	normalizeEqual: boolean | null;
	differences: string[];
};

export type RunExport = {
	exportVersion: number;
	exportedAt: string;
	run: {
		runId: string;
		kind: string;
		parentRunId: string | null;
		status: string;
		createdAt: string;
		finishedAt: string | null;
		note: string | null;
		configDigest: string;
	};
	/** The run's recorded config, verbatim (condition, formats, templates, tokenizer…). */
	config: Record<string, unknown>;
	/** The run's recorded inputs, verbatim (snapshot / contracts / fixtures digests…). */
	inputs: Record<string, unknown>;
	provenance: {
		catalogVersion: string | null;
		snapshotSha256: string | null;
		contractsSha256: string | null;
		fixturesSha256: string | null;
		/** The contract version the run itself recorded (P3 onward); null for older runs. */
		contractVersion: string | null;
		/** The definition contract version of the code performing this export. */
		contractVersionAtExport: string;
		casesPinned: boolean;
		caseSetSha256: string | null;
	};
	condition: ConditionSummary | null;
	cases: ExportCase[];
	cells: ExportCell[];
	byFormat: Record<
		string,
		{
			catalogOnly: FormatGroupSummary;
			fixtureDependent: FormatGroupSummary;
			total: FormatGroupSummary;
		}
	>;
	totals: FormatGroupSummary;
	repair?: FormatRepairSummary;
	/** Syntax-restore totals recomputed from the trials' criteria; restore runs only. */
	restore?: FormatRestoreSummary;
	/** Step-id normalization totals recomputed by re-running the gate; normalization runs only. */
	normalize?: FormatNormalizeSummary;
	summaryCrossCheck: SummaryCrossCheck;
};
