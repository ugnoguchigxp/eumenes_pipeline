import { expect, test } from "bun:test";
import { createCatalogView } from "./catalog.ts";
import { checkDefinition } from "./check.ts";
import { record } from "./test-support.ts";

test("a catalog version owns its records, nested schemas and read-only collection", () => {
	const input = record("unit.work", {
		argumentsSchema: { type: "object", properties: { n: { type: "number" } } },
	});
	const view = createCatalogView([input], {
		version: "fixed",
		offer: () => true,
	});
	const definition = {
		request: "r",
		steps: [
			{
				id: "s",
				bundle: "unit.work",
				task: "t",
				from: ["request"],
				result: "x",
				arguments: { n: 1 },
			},
		],
		output: { from: ["s"], deliver: "d" },
	};
	const before = checkDefinition(definition, view, { sourceRequest: "r" });
	input.evidence.toolchainRevisionId = "toolchain:unit.work@2";
	input.card.arguments!.properties = { n: { type: "string" } };
	input.card.useWhen.push("changed");
	input.enabled = false;
	expect(checkDefinition(definition, view, { sourceRequest: "r" })).toEqual(
		before,
	);
	expect(view.offered[0]!.card.useWhen).toEqual([]);
	expect(() => {
		view.offered[0]!.evidence.toolchainRevisionId = "changed";
	}).toThrow();
	expect(() => {
		view.offered[0]!.card.arguments!.properties = {};
	}).toThrow();
	expect("set" in view.all).toBe(false);
	view.all.forEach((value, key, map) => {
		expect(map).toBe(view.all);
		expect(value).toBe(map.get(key)!);
	});
	expect([...view.all.keys()]).toEqual(["unit.work"]);
	const next = createCatalogView([input], {
		version: "next",
		offer: () => true,
	});
	expect(next.offered).toEqual([]);
});

test("snapshotting refuses accessors without executing them and retains special own keys", () => {
	let reads = 0;
	const input = record("unit.work");
	Object.defineProperty(input.card, "summary", {
		enumerable: true,
		get() {
			reads++;
			return "changed";
		},
	});
	expect(() =>
		createCatalogView([input], { version: "v", offer: () => true }),
	).toThrow("accessors");
	expect(reads).toBe(0);
	const schema = JSON.parse('{"__proto__":{"safe":true},"type":"object"}');
	const view = createCatalogView(
		[record("unit.work", { argumentsSchema: schema })],
		{ version: "v", offer: () => true },
	);
	expect(Object.hasOwn(view.offered[0]!.card.arguments!, "__proto__")).toBe(
		true,
	);
	expect(Object.getPrototypeOf(view.offered[0]!.card.arguments!)).toBe(
		Object.prototype,
	);
});
