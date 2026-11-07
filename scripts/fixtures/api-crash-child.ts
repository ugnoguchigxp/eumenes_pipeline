/** Isolated fault injector. All provider calls are synthetic; the process exits itself. */
import fs from "node:fs";
import { join } from "node:path";
import { mock } from "bun:test";
import { installGuard } from "../../bench/mock/guard.ts";
import { inferenceDigest } from "../../bench/infer/recorded.ts";
installGuard();
const [root, stage] = Bun.argv.slice(2);
if (!root || !stage) throw new Error("missing fixture arguments");
const nativeLink = fs.linkSync;
mock.module("node:fs", () => ({
	...fs,
	linkSync(source: string, target: string) {
		if (
			stage === "after_confirm" &&
			target.endsWith("/api-provenance/recordings/case.json")
		)
			process.exit(23);
		nativeLink(source, target);
		if (
			(stage === "before_reserve" &&
				target.endsWith("/api-claims/compose/case.json")) ||
			(stage === "after_record" &&
				target.endsWith("/recordings/case.json") &&
				!target.includes("api-provenance")) ||
			(stage === "after_source" &&
				target.endsWith("/api-provenance/recordings/case.json"))
		)
			process.exit(23);
	},
}));
const { runApiInference } = await import("../../bench/infer/run-api.ts");
const runsRoot = join(root, "runs");
const requests = join(runsRoot, "fixture", "requests");
fs.mkdirSync(requests, { recursive: true });
const request = { purpose: "compose", prompt: "synthetic public request" };
fs.writeFileSync(
	join(requests, "case.json"),
	JSON.stringify({ ...request, promptDigest: inferenceDigest(request) }),
);
const budgetPath = join(root, "policy.json");
fs.writeFileSync(
	budgetPath,
	JSON.stringify({
		id: "fixture",
		ceilingUsd: 1,
		approvedCeilingUsd: 1,
		maxOutputTokens: 100,
		timeoutMs: 1000,
		note: "offline fixture",
		profiles: [
			{
				provider: "openai",
				model: "fixture",
				contextTokensCeiling: 1000,
				inputUsdPerMillionCeiling: 1,
				outputUsdPerMillionCeiling: 1,
				pricingSource: "https://example.test/fixture",
				pricingCheckedAt: "fixture",
				settings: {},
			},
		],
	}),
);
const report = await runApiInference({
	session: "fixture",
	runsRoot,
	dbPath: join(root, "work.sqlite3"),
	budgetPath,
	provider: "openai",
	model: "fixture",
	env: { OPEN_AI_API_KEY: "fixture-only" },
	fetcher: async () => {
		fs.appendFileSync(join(root, "provider-calls"), "call\n");
		if (stage === "after_reserve") process.exit(23);
		if (stage === "concurrent") {
			const deadline = Date.now() + 5000;
			while (!fs.existsSync(join(root, "release"))) {
				if (Date.now() > deadline) throw new Error("fixture barrier timed out");
				await new Promise((done) => setTimeout(done, 5));
			}
		}
		return Response.json({
			model: "fixture",
			status: "completed",
			usage: { input_tokens: 10, output_tokens: 20 },
			output: [
				{ type: "message", content: [{ type: "output_text", text: "{}" }] },
			],
		});
	},
});
if (!report.completed) throw new Error("fixture did not complete");
