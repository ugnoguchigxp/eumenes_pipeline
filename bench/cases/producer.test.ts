import { expect, test } from "bun:test";
import { loadCases } from "./cases.ts";
import { producerInput } from "./producer.ts";
import {
	buildHostPrompt,
	eumenesCard,
	loadHostPrompt,
} from "../format/host-prompt.ts";
import { buildFormatPrompt } from "../format/prompt.ts";
import { loadBenchCatalog } from "../catalog/load.ts";
import { buildRecordedJudgeRequest } from "../scoring/judge.ts";

test("gold-only changes leave producer bytes identical and are not read by the input boundary", () => {
	const original = loadCases()[0]!;
	const visible = producerInput(original);
	expect(Object.keys(visible)).toEqual(["request", "providedMaterials"]);
	const altered = {
		...original,
		expected: { kind: "unsupported" as const },
		notes: "gold-canary",
		model: "secret-model",
		cost: 999,
	};
	expect(producerInput(altered)).toEqual(visible);
	const catalog = loadBenchCatalog();
	try {
		expect(
			buildFormatPrompt({
				evalCase: altered,
				format: "json",
				cards: catalog.cards,
			}),
		).toEqual(
			buildFormatPrompt({
				evalCase: original,
				format: "json",
				cards: catalog.cards,
			}),
		);
		Object.defineProperty(altered, "expected", {
			get() {
				throw new Error("gold was read");
			},
		});
		expect(() => producerInput(altered)).not.toThrow();
	} finally {
		catalog.close();
	}
});

test("fixed host messages retain exact material previews and answers and reject another catalog", () => {
	const catalog = loadBenchCatalog();
	try {
		const host = loadHostPrompt();
		const message = {
			request: "request",
			providedMaterials: [
				{
					ref: "resource:fixed",
					label: "input",
					kind: "resource",
					preview: "material content",
				},
			],
			answers: [{ questionId: "q", answer: "15" }],
			cards: catalog.cards.map(eumenesCard),
		};
		const hostMessage = JSON.stringify(message, null, 2);
		const evalCase = { request: "request", providedMaterials: [], hostMessage };
		expect(
			buildHostPrompt({ evalCase, cards: catalog.cards, host }).prompt,
		).toBe(hostMessage);
		const judge = buildRecordedJudgeRequest({
			...evalCase,
			cards: catalog.cards,
			catalog: catalog.view,
			output: '{"status":"needs_input","questions":["which?"]}',
			nativeSchema: true,
			hostReading: true,
		});
		expect(JSON.parse(judge.prompt).hostContext).toEqual({
			providedMaterials: message.providedMaterials,
			answers: message.answers,
		});
		expect(() =>
			buildHostPrompt({
				evalCase: { ...evalCase, request: "other" },
				cards: catalog.cards,
				host,
			}),
		).toThrow("request differs");
		expect(() => buildHostPrompt({ evalCase, cards: [], host })).toThrow(
			"cards differ",
		);
		expect(() =>
			buildFormatPrompt({ evalCase, cards: catalog.cards, format: "json" }),
		).toThrow("requires");
	} finally {
		catalog.close();
	}
});
