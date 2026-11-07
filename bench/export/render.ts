import type { RunExport } from "./types.ts";
import type { FormatGroupSummary } from "../format/types.ts";
/** A compact human-readable rendering of an export: identity, totals, failures, checks. */
export function renderExportMarkdown(exp: RunExport): string {
	const lines: string[] = [];
	const yn = (v: boolean | null) => (v === null ? "n/a" : v ? "yes" : "NO");
	lines.push(`# Run export ${exp.run.runId}`);
	lines.push("");
	lines.push(
		`- kind: ${exp.run.kind} / status: ${exp.run.status} / parent: ${exp.run.parentRunId ?? "none"}`,
	);
	lines.push(
		`- session: ${exp.summaryCrossCheck.session ?? "n/a"} / condition: ${exp.condition?.id ?? "n/a"} (cardSet ${exp.condition?.cardSet ?? "n/a"}, style ${exp.condition?.cardStyle ?? "n/a"}, shots ${exp.condition?.shots ?? "n/a"}, output ${exp.condition?.outputStyle ?? "n/a"})`,
	);
	lines.push(
		`- created: ${exp.run.createdAt} / finished: ${exp.run.finishedAt ?? "n/a"} / exported: ${exp.exportedAt}`,
	);
	lines.push(
		`- catalog: ${exp.provenance.catalogVersion ?? "n/a"} / snapshot: ${exp.provenance.snapshotSha256 ?? "n/a"} / contracts: ${exp.provenance.contractsSha256 ?? "n/a"} / fixtures: ${exp.provenance.fixturesSha256 ?? "n/a"}`,
	);
	lines.push(
		`- contract version recorded by the run: ${exp.provenance.contractVersion ?? "none (pre-P3 run; the digests above are its pins)"} / at export: ${exp.provenance.contractVersionAtExport}`,
	);
	lines.push(
		"- definitions: cells that authored a valid definition carry it in the JSON export in saved form (pretty-printed JSON, even when the model wrote minified output); raw outputs stay in the work db and recordings",
	);
	lines.push("");
	lines.push("## Totals (recomputed from the work db)");
	lines.push("");
	lines.push(
		"| scope | cells | scored | parse | authoring | check | state | bundles | mock | passed |",
	);
	lines.push(
		"| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
	);
	const row = (label: string, g: FormatGroupSummary) =>
		`| ${label} | ${g.cells} | ${g.scored} | ${g.parseOk} | ${g.authoringOk} | ${g.checkOk}/${g.checkAttempts} | ${g.stateMatch} | ${g.bundlesOk} | ${g.mockCompleted}/${g.mockAttempts} | ${g.passed} |`;
	for (const [format, groups] of Object.entries(exp.byFormat)) {
		lines.push(row(`${format} catalog-only`, groups.catalogOnly));
		lines.push(row(`${format} fixture-dependent`, groups.fixtureDependent));
		lines.push(row(`${format} total`, groups.total));
	}
	lines.push(row("ALL", exp.totals));
	lines.push("");
	const promptTotal = exp.cells.reduce((a, c) => a + (c.promptTokens ?? 0), 0);
	const outputTotal = exp.cells.reduce((a, c) => a + (c.outputTokens ?? 0), 0);
	const counted = exp.cells.filter((c) => c.promptTokens !== null).length;
	lines.push(
		`Tokens (from the session summary; ${counted}/${exp.cells.length} cells counted): prompt ${counted ? promptTotal : "n/a"}, output ${counted ? outputTotal : "n/a"}.`,
	);
	if (exp.repair) {
		const r = exp.repair;
		lines.push("");
		lines.push("## Repair");
		lines.push("");
		lines.push(
			`attempted ${r.attempted} (scored ${r.scored}, missing ${r.missing}, digest-mismatch ${r.digestMismatch}, inference-error ${r.inferenceErrors}); passed ${r.passedBefore} -> ${r.passedAfter}; repair tokens prompt ${r.promptTokens ?? "n/a"}, output ${r.outputTokens ?? "n/a"}.`,
		);
	}
	if (exp.restore) {
		lines.push("");
		lines.push("## Syntax restore");
		lines.push("");
		lines.push(
			`attempted ${exp.restore.attempted} composing cells, recovered ${exp.restore.recovered}; per-cell flags are in the JSON export (raw outputs unchanged in the work db).`,
		);
	}
	if (exp.normalize) {
		lines.push("");
		lines.push("## Step-id normalization");
		lines.push("");
		lines.push(
			`attempted ${exp.normalize.attempted} composing cells, recovered ${exp.normalize.recovered}; per-cell flags are in the JSON export (raw outputs unchanged in the work db).`,
		);
	}
	lines.push("");
	lines.push("## Cases (gold provenance)");
	lines.push("");
	lines.push("| case | split | group | expected | fixture | gold sha256 |");
	lines.push("| --- | --- | --- | --- | --- | --- |");
	for (const c of exp.cases)
		lines.push(
			`| ${c.id} | ${c.split} | ${c.group ?? "-"} | ${c.expectedKind} | ${c.usesFixtureContracts ? "yes" : "no"} | ${c.goldSha256.slice(0, 12)}… |`,
		);
	lines.push("");
	lines.push("## Failed and unscored cells");
	lines.push("");
	const failed = exp.cells.filter((c) => c.status !== "scored" || !c.passed);
	if (!failed.length) lines.push("none");
	for (const c of failed) {
		const aspects = c.score
			? Object.entries(c.score.score)
					.filter(([, v]) => !v)
					.map(([k]) => k)
					.join(", ")
			: "";
		lines.push(
			`- ${c.caseId} / ${c.format}: status ${c.status}${c.status === "scored" ? `, failing: ${aspects || "authoring"}` : `, error: ${c.error ?? "n/a"}`}`,
		);
	}
	lines.push("");
	lines.push("## Summary cross-check");
	lines.push("");
	const cross = exp.summaryCrossCheck;
	lines.push(
		`- summary found: ${cross.summaryFound ? "yes" : "no"} / belongs to this run: ${cross.runMatches ? "yes" : `no (summary run: ${cross.summaryRunId ?? "n/a"})`}`,
	);
	lines.push(
		`- totals equal: ${yn(cross.totalsEqual)} / cells equal: ${yn(cross.cellsEqual)} / repair equal: ${yn(cross.repairEqual)} / restore equal: ${yn(cross.restoreEqual)} / normalize equal: ${yn(cross.normalizeEqual)}`,
	);
	for (const d of cross.differences) lines.push(`- difference: ${d}`);
	lines.push("");
	return `${lines.join("\n")}`;
}
