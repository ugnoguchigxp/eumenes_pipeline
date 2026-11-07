/** JSON Schema annotations must not turn validation into argument synthesis. */
import { z } from "zod";

const schemaMaps = new Set([
	"$defs",
	"definitions",
	"properties",
	"patternProperties",
	"dependentSchemas",
	"dependencies",
]);
const schemaArrays = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const schemaValues = new Set([
	"additionalProperties",
	"unevaluatedProperties",
	"propertyNames",
	"contains",
	"additionalItems",
	"unevaluatedItems",
	"not",
	"if",
	"then",
	"else",
	"contentSchema",
]);
const isObject = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);

/** Only schema positions are walked: property names and const/enum/default data are not keywords. */
export function withoutDefaults(schema: unknown): unknown {
	if (!isObject(schema)) return schema;
	return Object.fromEntries(
		Object.entries(schema)
			.filter(([key]) => key !== "default")
			.map(([key, value]) => {
				if (schemaMaps.has(key) && isObject(value))
					return [
						key,
						Object.fromEntries(
							Object.entries(value).map(([name, child]) => [
								name,
								withoutDefaults(child),
							]),
						),
					];
				if ((schemaArrays.has(key) || key === "items") && Array.isArray(value))
					return [key, value.map(withoutDefaults)];
				return [
					key,
					schemaValues.has(key) || key === "items"
						? withoutDefaults(value)
						: value,
				];
			}),
	);
}

/** JSON Schema `default` describes a value; it does not satisfy `required` or fill absent fields.
 * https://json-schema.org/understanding-json-schema/reference/annotations
 * Zod's converter applies .default(), so neutralize this annotation before reusing its validator.
 */
export function jsonSchemaValidator(
	schema: Record<string, unknown>,
): z.ZodType {
	return z.fromJSONSchema(
		withoutDefaults(schema) as Parameters<typeof z.fromJSONSchema>[0],
	);
}
