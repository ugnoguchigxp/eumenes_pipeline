/** One derivation for live publication and offline restoration of confirmed DB results. */
import type { InferenceRequest, InferenceUsage } from "../../src/ports.ts";
import { canonicalJson, sha256 } from "../catalog/load.ts";
import type { ApiProvider } from "./api-config.ts";
import { apiRecordingSource } from "./recorded.ts";

export function apiRecording(
	input: {
		runId: string;
		trialId: string;
		provider: ApiProvider;
		model: string;
		usage: InferenceUsage;
		durationMs: number;
		promptDigest: string;
		output: string;
		requestId: string | null;
	},
	request: InferenceRequest,
) {
	const { output, ...source } = input;
	return {
		record: {
			evidence: "api" as const,
			promptDigest: input.promptDigest,
			output,
		},
		source: apiRecordingSource.parse({
			...source,
			version: 1,
			evidence: "api",
			outputDigest: sha256(output),
			outputSchemaDigest:
				request.outputSchema === undefined
					? null
					: sha256(canonicalJson(request.outputSchema)),
		}),
	};
}
