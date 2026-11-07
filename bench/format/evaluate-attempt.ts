/** One parse → check → mock → score evaluation, shared by composition and repair. */
import { checkDefinition, type CheckResult } from "../../src/check.ts";
import type { EvalCase } from "../cases/cases.ts";
import type { FormatId } from "../formats/index.ts";
import { canonicalJson, type loadBenchCatalog } from "../catalog/load.ts";
import type { openWorkDb } from "../store/work-db.ts";
import { runPlan } from "../mock/driver.ts";
import { MockHost } from "../mock/host.ts";
import type { AttemptResults } from "../scoring/evaluate.ts";
import { scoreCase } from "../scoring/score.ts";
import { computeCoverage, type WorkItem } from "./enumerate.ts";
import { FORMAT_SCORER, type EvaluatedAttempt } from "./types.ts";
import { rederiveAuthoring } from "./derive.ts";
export async function evaluateAttempt(ctx: {
	evalCase: EvalCase;
	format: FormatId;
	catalog: ReturnType<typeof loadBenchCatalog>;
	work: ReturnType<typeof openWorkDb>;
	runId: string;
	seed: string;
	trialId: string;
	/** Mock run namespace: the composing attempt's, with `:repair` appended for repairs. */
	mockRunId: string;
	text: string;
	/** Offer the deterministic syntax-restore stage to a failed strict parse (`json` only). */
	restoreSyntax: boolean;
	/** Offer the deterministic step-id normalization stage to an id-only authoring failure. */
	normalizeIds: boolean;
	/**
	 * Read the output as Eumenes does (host-prompt condition): the strict reader on the raw text
	 * (no trimming), an explicit `status` required, and the original request bound before the
	 * check, a differing copy recorded as a non-blocking `request_mismatch` warning.
	 */
	hostReading?: boolean;
	/**
	 * The case's stage-A items (staged runs). When present and the parse is a
	 * ready outcome, coverage is computed from the raw parse and the markers are
	 * stripped from the definition every later stage sees.
	 */
	enumItems?: readonly WorkItem[];
}): Promise<EvaluatedAttempt> {
	const { evalCase, format } = ctx;
	const derived = rederiveAuthoring(format, ctx.text, {
		restored: ctx.restoreSyntax,
		normalizeIds: ctx.normalizeIds,
		hostReading: ctx.hostReading,
		stripMarkers: ctx.enumItems !== undefined,
		sourceRequest: evalCase.request,
	});
	if (!derived) throw new Error(`unsupported output format: ${format}`);
	const {
		parse,
		rawParse,
		outcome: authored,
		issues: authoringIssues,
		normalizeAttempted,
		idsNormalized,
		restoreAttempted,
		syntaxRestored,
		requestMatched,
	} = derived;
	const coverage =
		ctx.enumItems && rawParse.ok && rawParse.outcome.kind === "ready"
			? computeCoverage(ctx.enumItems, rawParse.outcome.definition)
			: undefined;
	const attempt: AttemptResults = { parse };
	let check: CheckResult | undefined;
	if (authored?.status === "ready") {
		check = checkDefinition(authored.definition, ctx.catalog.view, {
			sourceRequest: evalCase.request,
		});
		if (requestMatched === false)
			check = {
				...check,
				issues: [
					{
						code: "request_mismatch",
						path: "request",
						message:
							"the model's request differed from the original; bound to the original as the host does",
						severity: "warning",
					},
					...check.issues,
				],
			};
		attempt.check = check;
		ctx.work.recordChecks(ctx.trialId, check.issues);
		if (check.ok) {
			const host = new MockHost({
				catalog: ctx.catalog.view,
				contracts: ctx.catalog.contracts,
				seed: ctx.seed,
				onCall: (call) => ctx.work.recordMockCall(ctx.runId, ctx.trialId, call),
			});
			attempt.run = await runPlan(check.plan, host, {
				runId: ctx.mockRunId,
				validateOutput: ctx.catalog.contracts.validate,
			});
		}
	}
	const score = scoreCase(evalCase, attempt, ctx.catalog.view);
	const passed = score.score.passed && authored !== null;
	const breakdown = {
		authoring: authored !== null,
		structure: score.score.structure,
		state: score.score.state,
		bundles: score.score.bundles,
		materials: score.score.materials,
		execution: score.score.execution,
		artifact: score.score.artifact,
		wiring: score.score.wiring,
		delivery: score.score.delivery,
		passed,
	};
	for (const [criterion, value] of Object.entries(breakdown))
		ctx.work.recordScore(ctx.trialId, {
			scorer: FORMAT_SCORER,
			criterion,
			value: value ? 1 : 0,
			...(criterion === "passed" ? { rationale: canonicalJson(score) } : {}),
		});
	// Restore runs record the restore fact as its own criterion, apart from the
	// verdict criteria, so a reader can separate the raw parse rate from the
	// restored one. Non-restore runs record nothing extra (pre-restore shape).
	if (ctx.restoreSyntax)
		ctx.work.recordScore(ctx.trialId, {
			scorer: FORMAT_SCORER,
			criterion: "syntax_restored",
			value: syntaxRestored ? 1 : 0,
		});
	// Normalization runs likewise record the normalization fact as its own
	// criterion, so the raw authoring rate stays separable from the normalized one.
	if (ctx.normalizeIds)
		ctx.work.recordScore(ctx.trialId, {
			scorer: FORMAT_SCORER,
			criterion: "ids_normalized",
			value: idsNormalized ? 1 : 0,
		});
	return {
		parse,
		authored,
		authoringIssues,
		...(check ? { check } : {}),
		score,
		passed,
		restoreAttempted,
		syntaxRestored,
		normalizeAttempted,
		idsNormalized,
		...(coverage ? { coverage } : {}),
	};
}
