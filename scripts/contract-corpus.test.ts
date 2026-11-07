import { expect, test } from "bun:test";
import * as api from "../src/index.ts";
import { runContractCorpus } from "./contract-corpus.ts";

test("contract corpus preserves valid transformations and detects removed safety checks", () => {
	expect(runContractCorpus(api).assertions).toBeGreaterThan(80);
	expect(() => runContractCorpus({ ...api, isAdoptable: () => true })).toThrow(
		"only confirmed",
	);
	expect(() =>
		runContractCorpus({
			...api,
			parseJsonStrict: (text) => ({
				ok: true as const,
				value: JSON.parse(text),
			}),
		}),
	).toThrow("strict JSON");
	const unsafe = {
		...api,
		checkDefinition: (...args: Parameters<typeof api.checkDefinition>) =>
			api.checkDefinition(args[0], args[1]),
	};
	expect(() => runContractCorpus(unsafe)).toThrow("reject source");
});
