import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileAtomic, writeFileUnchanged } from "./files.ts";

test("immutable publication is complete, exclusive and leaves no private staging files", () => {
	const dir = mkdtempSync(join(tmpdir(), "atomic-record-"));
	const path = join(dir, "record.json");
	writeFileAtomic(path, '{"complete":true}');
	expect(() => writeFileAtomic(path, "changed")).toThrow();
	expect(() => writeFileUnchanged(path, '{"complete":true}')).not.toThrow();
	expect(() => writeFileUnchanged(path, "changed")).toThrow("different data");
	expect(readFileSync(path, "utf8")).toBe('{"complete":true}');
	expect(readdirSync(dir)).toEqual(["record.json"]);
	writeFileAtomic(path, '{"derived":true}', true);
	expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ derived: true });
	const alias = join(dir, "alias");
	symlinkSync(dir, alias);
	expect(() => writeFileAtomic(join(alias, "other.json"), "{}")).toThrow(
		"symlink",
	);
	expect(() =>
		writeFileUnchanged(join(alias, "record.json"), '{"derived":true}'),
	).toThrow("symlink");
});
