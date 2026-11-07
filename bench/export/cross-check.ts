/** Cross-check the derived summary against DB-derived cells, preserving token provenance. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../catalog/load.ts";
import type { ConditionSummary } from "../format/conditions.ts";
import type {
	FormatGroupSummary,
	FormatRepairSummary,
	FormatRestoreSummary,
	FormatNormalizeSummary,
	RepairVerdict,
} from "../format/types.ts";
import type { RunExport, ExportCell, SummaryCrossCheck } from "./types.ts";
type SummaryCell = {
	caseId: string;
	format: string;
	status: string;
	authoringOk?: boolean;
	passed?: boolean;
	syntaxRestored?: boolean;
	idsNormalized?: boolean;
	promptTokens: number | null;
	outputTokens: number | null;
	repair?: {
		status: string;
		before: RepairVerdict;
		after?: RepairVerdict;
		syntaxRestored?: boolean;
		idsNormalized?: boolean;
		promptTokens: number | null;
		outputTokens: number | null;
	};
};

type SessionSummary = {
	runId: string;
	condition: ConditionSummary;
	byFormat: RunExport["byFormat"];
	totals: FormatGroupSummary;
	repair?: FormatRepairSummary;
	restore?: FormatRestoreSummary;
	normalize?: FormatNormalizeSummary;
	cells: SummaryCell[];
};

export function crossCheckSummary(input: {
	runId: string;
	session: string | null;
	runsRoot: string;
	cells: ExportCell[];
	byFormat: RunExport["byFormat"];
	totals: FormatGroupSummary;
	restoreSummary?: FormatRestoreSummary;
	normalizeSummary?: FormatNormalizeSummary;
}) {
	const {
		session,
		runsRoot,
		cells,
		byFormat,
		totals,
		restoreSummary,
		normalizeSummary,
	} = input;

	// The session summary: token source and cross-check target, when it is this run's.
	const cross: SummaryCrossCheck = {
		session,
		summaryFound: false,
		summaryRunId: null,
		runMatches: false,
		totalsEqual: null,
		cellsEqual: null,
		repairEqual: null,
		restoreEqual: null,
		normalizeEqual: null,
		differences: [],
	};
	let repairSummary: FormatRepairSummary | undefined;
	const summaryPath = session ? join(runsRoot, session, "summary.json") : null;
	if (summaryPath && existsSync(summaryPath)) {
		const summary = JSON.parse(
			readFileSync(summaryPath, "utf8"),
		) as SessionSummary;
		cross.summaryFound = true;
		cross.summaryRunId = summary.runId;
		cross.runMatches = summary.runId === input.runId;
		if (cross.runMatches) {
			let cellDiffs = 0;
			let repairDiffs = 0;
			const summaryCell = new Map(
				summary.cells.map((c) => [`${c.caseId}\0${c.format}`, c]),
			);
			for (const cell of cells) {
				const s = summaryCell.get(`${cell.caseId}\0${cell.format}`);
				if (!s) {
					cellDiffs += 1;
					cross.differences.push(
						`cell ${cell.caseId}/${cell.format}: in db, not in summary`,
					);
					continue;
				}
				cell.promptTokens = s.promptTokens;
				cell.outputTokens = s.outputTokens;
				if (s.status !== cell.status) {
					cellDiffs += 1;
					cross.differences.push(
						`cell ${cell.caseId}/${cell.format}: status summary=${s.status} db=${cell.status}`,
					);
				}
				if ((s.authoringOk ?? null) !== cell.authoringOk) {
					cellDiffs += 1;
					cross.differences.push(
						`cell ${cell.caseId}/${cell.format}: authoringOk summary=${s.authoringOk ?? null} db=${cell.authoringOk}`,
					);
				}
				if ((s.passed ?? null) !== cell.passed) {
					cellDiffs += 1;
					cross.differences.push(
						`cell ${cell.caseId}/${cell.format}: passed summary=${s.passed ?? null} db=${cell.passed}`,
					);
				}
				if ((s.syntaxRestored ?? null) !== cell.syntaxRestored) {
					cellDiffs += 1;
					cross.differences.push(
						`cell ${cell.caseId}/${cell.format}: syntaxRestored summary=${s.syntaxRestored ?? null} db=${cell.syntaxRestored}`,
					);
				}
				if ((s.idsNormalized ?? null) !== cell.idsNormalized) {
					cellDiffs += 1;
					cross.differences.push(
						`cell ${cell.caseId}/${cell.format}: idsNormalized summary=${s.idsNormalized ?? null} db=${cell.idsNormalized}`,
					);
				}
				if (s.repair || cell.repair) {
					if (!s.repair || !cell.repair) {
						repairDiffs += 1;
						cross.differences.push(
							`cell ${cell.caseId}/${cell.format}: repair present on one side only`,
						);
					} else {
						cell.repair.promptTokens = s.repair.promptTokens;
						cell.repair.outputTokens = s.repair.outputTokens;
						if (s.repair.status !== cell.repair.status) {
							repairDiffs += 1;
							cross.differences.push(
								`cell ${cell.caseId}/${cell.format}: repair status summary=${s.repair.status} db=${cell.repair.status}`,
							);
						}
						if (
							canonicalJson(s.repair.before) !==
							canonicalJson(cell.repair.before)
						) {
							repairDiffs += 1;
							cross.differences.push(
								`cell ${cell.caseId}/${cell.format}: repair before-verdict differs`,
							);
						}
						if (
							canonicalJson(s.repair.after ?? null) !==
							canonicalJson(cell.repair.after)
						) {
							repairDiffs += 1;
							cross.differences.push(
								`cell ${cell.caseId}/${cell.format}: repair after-verdict differs`,
							);
						}
						if (
							(s.repair.syntaxRestored ?? null) !== cell.repair.syntaxRestored
						) {
							repairDiffs += 1;
							cross.differences.push(
								`cell ${cell.caseId}/${cell.format}: repair syntaxRestored summary=${s.repair.syntaxRestored ?? null} db=${cell.repair.syntaxRestored}`,
							);
						}
						if (
							(s.repair.idsNormalized ?? null) !== cell.repair.idsNormalized
						) {
							repairDiffs += 1;
							cross.differences.push(
								`cell ${cell.caseId}/${cell.format}: repair idsNormalized summary=${s.repair.idsNormalized ?? null} db=${cell.repair.idsNormalized}`,
							);
						}
					}
				}
			}
			if (summary.cells.length !== cells.length) {
				cellDiffs += 1;
				cross.differences.push(
					`cell count summary=${summary.cells.length} db=${cells.length}`,
				);
			}
			cross.totalsEqual =
				canonicalJson(summary.totals) === canonicalJson(totals) &&
				canonicalJson(summary.byFormat) === canonicalJson(byFormat);
			if (!cross.totalsEqual)
				cross.differences.push("totals/byFormat differ from the summary");
			cross.cellsEqual = cellDiffs === 0;
			cross.repairEqual = repairDiffs === 0;
			if (summary.repair) {
				// Token totals exist only in the summary; verdict counts are recomputed.
				const attempted = cells.filter((c) => c.repair);
				const recomputed: FormatRepairSummary = {
					attempted: attempted.length,
					scored: attempted.filter((c) => c.repair?.status === "scored").length,
					missing: attempted.filter((c) => c.repair?.status === "missing")
						.length,
					digestMismatch: attempted.filter(
						(c) => c.repair?.status === "digest-mismatch",
					).length,
					inferenceErrors: attempted.filter(
						(c) => c.repair?.status === "inference-error",
					).length,
					passedBefore: attempted.filter((c) => c.repair?.before.passed).length,
					passedAfter: attempted.filter((c) => c.repair?.after?.passed).length,
					promptTokens: summary.repair.promptTokens,
					outputTokens: summary.repair.outputTokens,
				};
				if (canonicalJson(recomputed) !== canonicalJson(summary.repair)) {
					cross.repairEqual = false;
					cross.differences.push("repair totals differ from the summary");
				}
				repairSummary = recomputed;
			}
			if (summary.restore) {
				cross.restoreEqual =
					restoreSummary !== undefined &&
					canonicalJson(restoreSummary) === canonicalJson(summary.restore);
				if (!cross.restoreEqual)
					cross.differences.push("restore totals differ from the summary");
			}
			if (summary.normalize) {
				cross.normalizeEqual =
					normalizeSummary !== undefined &&
					canonicalJson(normalizeSummary) === canonicalJson(summary.normalize);
				if (!cross.normalizeEqual)
					cross.differences.push("normalize totals differ from the summary");
			}
		}
	}

	return { cross, repairSummary };
}
