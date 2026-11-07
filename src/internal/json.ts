/** Literal JSON with bounded validation work; no application meaning is inferred here. */
import type { JsonValue } from "../contracts/definition.ts";
import { MAX_JSON_DEPTH } from "../contracts/limits.ts";

/** Own plain data only; metadata snapshots and validated arguments share the same hook-free copy. */
export function copyJsonData<T>(value: T, freeze = false): T {
	const active = new Set<object>();
	const copy = (input: unknown, depth: number): unknown => {
		if (depth > MAX_JSON_DEPTH)
			throw new TypeError("data nesting exceeds limit");
		if (
			input === null ||
			input === undefined ||
			typeof input === "string" ||
			typeof input === "boolean"
		)
			return input;
		if (typeof input === "number" && Number.isFinite(input))
			return input === 0 ? 0 : input;
		if (typeof input !== "object" || active.has(input))
			throw new TypeError("expected acyclic plain data");
		if (
			!Array.isArray(input) &&
			Object.getPrototypeOf(input) !== Object.prototype &&
			Object.getPrototypeOf(input) !== null
		)
			throw new TypeError("expected plain data");
		active.add(input);
		const output: unknown[] | Record<string, unknown> = Array.isArray(input)
			? []
			: {};
		for (const key of Object.keys(input)) {
			const property = Object.getOwnPropertyDescriptor(input, key);
			if (!property || !("value" in property))
				throw new TypeError("data accessors are not supported");
			Object.defineProperty(output, key, {
				value: copy(property.value, depth + 1),
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
		active.delete(input);
		return freeze ? Object.freeze(output) : output;
	};
	return copy(value, 0) as T;
}

/** Copy validated JSON data without consulting toJSON, getters, or inherited setters. */
export function copyArguments(
	value: Record<string, JsonValue>,
): Record<string, JsonValue> {
	return copyJsonData(value);
}

export function boundedArguments(value: unknown): boolean {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.keys(value).length > 32
	)
		return false;
	const active = new Set<object>();
	const pending: { value: unknown; depth: number; leave?: boolean }[] = [
		{ value, depth: 0 },
	];
	let nodes = 0;
	let queuedNodes = 1;
	let textUnits = 0;
	while (pending.length) {
		const current = pending.pop()!;
		const v = current.value;
		if (current.leave) {
			active.delete(v as object);
			continue;
		}
		queuedNodes--;
		if (++nodes > 10_000 || current.depth > 64) return false;
		if (v === null || typeof v === "boolean") continue;
		if (typeof v === "number") {
			if (!Number.isFinite(v)) return false;
			continue;
		}
		if (typeof v === "string") {
			textUnits += v.length;
			if (textUnits > 100_000) return false;
			continue;
		}
		if (!v || typeof v !== "object" || active.has(v)) return false;
		if (
			!Array.isArray(v) &&
			Object.getPrototypeOf(v) !== Object.prototype &&
			Object.getPrototypeOf(v) !== null
		)
			return false;
		const keys = Object.keys(v);
		if (nodes + queuedNodes + keys.length > 10_000) return false;
		if (
			Array.isArray(v) &&
			(keys.length !== v.length ||
				keys.some((key, index) => key !== String(index)))
		)
			return false;
		active.add(v);
		pending.push({ value: v, depth: current.depth, leave: true });
		for (const key of keys) {
			textUnits += key.length;
			if (textUnits > 100_000) return false;
			const property = Object.getOwnPropertyDescriptor(v, key);
			if (!property || !("value" in property)) return false;
			pending.push({ value: property.value, depth: current.depth + 1 });
			queuedNodes++;
		}
	}
	return true;
}
