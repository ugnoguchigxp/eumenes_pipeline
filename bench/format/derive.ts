/** Shared deterministic reading and authoring; no run lifecycle, DB or gold access. */
import { FORMAT_PARSERS, type FormatId } from "../formats/index.ts";
import type { ParseResult } from "../formats/outcome.ts";
import { parseJsonWithRestore } from "../formats/restore.ts";
import { validateAuthoring } from "../formats/normalize-ids.ts";
import { parseHostOutput } from "./host-prompt.ts";
import { stripItemMarkers } from "./enumerate.ts";
import { bindSourceRequest } from "../../src/source-request.ts";
export function readFormatOutput(
	text: string,
	format: FormatId,
	restore: boolean,
): {
	parse: ParseResult;
	restoreAttempted: boolean;
	syntaxRestored: boolean;
} {
	if (restore && format === "json") {
		const composed = parseJsonWithRestore(text);
		return {
			parse: composed.result,
			restoreAttempted: composed.attempted,
			syntaxRestored: composed.restored,
		};
	}
	return {
		parse: FORMAT_PARSERS[format](text),
		restoreAttempted: false,
		syntaxRestored: false,
	};
}

/**
 * The deterministic derivation shared by scoring and export. Coverage uses the
 * raw parse; authoring sees stripped markers and the checker sees the host-bound
 * request. Raw model text is never changed. Export supplies the run's recorded
 * conditions and original request, including for repair attempts.
 */
export function rederiveAuthoring(
	format: string,
	outputText: string | null,
	flags: {
		restored: boolean;
		normalizeIds: boolean;
		hostReading?: boolean;
		stripMarkers?: boolean;
		sourceRequest?: string;
	},
) {
	if (outputText === null || !Object.hasOwn(FORMAT_PARSERS, format))
		return null;
	if (flags.hostReading && flags.sourceRequest === undefined)
		throw new Error("host derivation requires the original request");
	const read = flags.hostReading
		? {
				parse: parseHostOutput(outputText),
				restoreAttempted: false,
				syntaxRestored: false,
			}
		: readFormatOutput(outputText, format as FormatId, flags.restored);
	const rawParse = read.parse;
	const parse: ParseResult =
		flags.stripMarkers && rawParse.ok && rawParse.outcome.kind === "ready"
			? {
					ok: true,
					outcome: {
						kind: "ready",
						definition: stripItemMarkers(rawParse.outcome.definition),
					},
				}
			: rawParse;
	const gate = validateAuthoring(parse, { normalizeIds: flags.normalizeIds });
	const bound =
		flags.hostReading && gate.outcome?.status === "ready"
			? bindSourceRequest(gate.outcome.definition, flags.sourceRequest!)
			: undefined;
	return {
		...read,
		...gate,
		parse,
		rawParse,
		outcome: bound
			? { status: "ready" as const, definition: bound.definition }
			: gate.outcome,
		requestMatched: bound?.matched,
	};
}
