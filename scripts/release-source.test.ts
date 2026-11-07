import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	assertReleaseSource,
	captureReleaseSource,
	publishRelease,
	stageReleaseSource,
} from "./release-source.ts";

test("staged release input is detached and source drift or symlink input is refused", () => {
	const root = mkdtempSync(join(tmpdir(), "release-source-"));
	const original = resolve(import.meta.dir, "..");
	const snapshot = captureReleaseSource(original);
	stageReleaseSource(snapshot, root);
	assertReleaseSource(root, snapshot);
	writeFileSync(join(root, "src/index.ts"), "changed");
	expect(() => assertReleaseSource(root, snapshot)).toThrow("changed");
	expect(snapshot.contents["src/index.ts"]!.toString()).toContain("export");
	symlinkSync(join(original, "src/index.ts"), join(root, "src/alias.ts"));
	expect(() => captureReleaseSource(root)).toThrow("symlink");
});

test("a release appears as one complete directory and an existing empty target is preserved", () => {
	const dir = mkdtempSync(join(tmpdir(), "release-publish-"));
	const target = publishRelease(dir, "package-v1", {
		"package.tgz": "bytes",
		"package.sha256": "hash",
		"manifest.json": "{}",
	});
	expect(readdirSync(target).sort()).toEqual([
		"manifest.json",
		"package.sha256",
		"package.tgz",
	]);
	expect(readdirSync(dir)).toEqual(["package-v1"]);
	expect(() =>
		publishRelease(dir, "package-v1", { "package.tgz": "changed" }),
	).toThrow("exists");
	expect(readFileSync(join(target, "package.tgz"), "utf8")).toBe("bytes");
	mkdirSync(join(dir, "empty"));
	expect(() => publishRelease(dir, "empty", { "manifest.json": "{}" })).toThrow(
		"exists",
	);
	expect(readdirSync(join(dir, "empty"))).toEqual([]);
	expect(() => publishRelease(dir, "bad", { "../escape": "no" })).toThrow(
		"invalid",
	);
	expect(existsSync(join(dir, "bad"))).toBe(false);
});
