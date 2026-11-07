import { expect, test } from "bun:test";
import { validateAgainst } from "./contracts.ts";
import { withoutDefaults } from "../../src/internal/json-schema.ts";

test("JSON Schema defaults are annotations and never change contract values", () => {
	const schema = {
		type: "object",
		properties: { n: { type: "number", default: 1 } },
	};
	expect(validateAgainst(schema, {})).toEqual({ ok: true, value: {} });
	expect(validateAgainst({ ...schema, required: ["n"] }, {}).ok).toBe(false);
});

test("defaults in nested and referenced schemas remain annotations without erasing data or property names", () => {
	const leaf = {
		type: "object",
		properties: { default: { type: "string", default: "annotation" } },
		required: ["default"],
		additionalProperties: false,
	};
	for (const schema of [
		{ type: "object", properties: { child: leaf }, required: ["child"] },
		{
			type: "object",
			properties: { child: { $ref: "#/$defs/leaf" } },
			required: ["child"],
			$defs: { leaf },
		},
		{
			type: "object",
			properties: { child: { allOf: [leaf] } },
			required: ["child"],
		},
	]) {
		expect(validateAgainst(schema, { child: {} }).ok).toBe(false);
		expect(validateAgainst(schema, { child: { default: "literal" } })).toEqual({
			ok: true,
			value: { child: { default: "literal" } },
		});
	}
	const array = { type: "array", items: leaf };
	expect(validateAgainst(array, [{}]).ok).toBe(false);
	expect(validateAgainst(array, [{ default: "literal" }]).ok).toBe(true);
	const literal = { type: "object", const: { default: "data" } };
	// Object-valued const is outside the converter's supported literals. Verify the
	// annotation adapter preserves its data rather than claiming extra validation support.
	expect(withoutDefaults(literal)).toEqual(literal);
	const enumeration = { enum: [{ default: 1 }, { nested: { default: 2 } }] };
	expect(withoutDefaults(enumeration)).toEqual(enumeration);
});
