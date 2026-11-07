/** Release input identity and one-directory publication. No model or host execution. */
import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../bench/store/files.ts";

const sha256 = (value: Uint8Array | string) =>
	createHash("sha256").update(value).digest("hex");
export function captureReleaseSource(root: string) {
	const files = (dir: string): string[] =>
		readdirSync(join(root, dir)).flatMap((name) => {
			const path = join(dir, name),
				stat = lstatSync(join(root, path));
			if (stat.isSymbolicLink())
				throw new Error(`release source is a symlink: ${path}`);
			return stat.isDirectory() ? files(path) : [path];
		});
	const paths = [
		...files("src").filter(
			(p) => !p.endsWith(".test.ts") && !p.endsWith("test-support.ts"),
		),
		"package.json",
		"bun.lock",
		"bunfig.toml",
		"tsconfig.json",
		"tsconfig.build.json",
		"README.md",
		"LICENSE",
		"scripts/pack.ts",
		"scripts/release-source.ts",
		"scripts/contract-corpus.ts",
		"scripts/consumer.ts",
		"bench/store/files.ts",
	].sort();
	const contents = Object.fromEntries(
		paths.map((path) => {
			if (lstatSync(join(root, path)).isSymbolicLink())
				throw new Error(`release source is a symlink: ${path}`);
			return [path, readFileSync(join(root, path))];
		}),
	);
	return {
		contents,
		digest: sha256(
			paths.map((p) => `${p}\0${sha256(contents[p]!)}`).join("\n"),
		),
	};
}

export function stageReleaseSource(
	snapshot: ReturnType<typeof captureReleaseSource>,
	directory: string,
) {
	for (const [path, content] of Object.entries(snapshot.contents)) {
		mkdirSync(dirname(join(directory, path)), { recursive: true });
		writeFileSync(join(directory, path), content, { flag: "wx" });
	}
}

export function assertReleaseSource(
	root: string,
	snapshot: ReturnType<typeof captureReleaseSource>,
) {
	if (captureReleaseSource(root).digest !== snapshot.digest)
		throw new Error(
			"release source changed during verification; no artifact published",
		);
}

export function publishRelease(
	parent: string,
	name: string,
	files: Record<string, Uint8Array | string>,
) {
	if (
		!/^[a-z0-9][a-z0-9._-]*$/.test(name) ||
		Object.keys(files).some((file) => !/^[a-z0-9][a-z0-9._-]*$/.test(file))
	)
		throw new Error("invalid release file name");
	mkdirSync(parent, { recursive: true });
	const target = join(parent, name);
	if (existsSync(target))
		throw new Error("release already exists; refusing replacement");
	const lock = join(parent, `.${name}.lock`);
	const fd = openSync(lock, "wx", 0o600);
	let staging: string | undefined;
	try {
		if (existsSync(target))
			throw new Error("release already exists; refusing replacement");
		staging = mkdtempSync(join(parent, `.pending-${name}-`));
		for (const [file, content] of Object.entries(files))
			writeFileAtomic(join(staging, file), content);
		renameSync(staging, target);
		return target;
	} finally {
		closeSync(fd);
		unlinkSync(lock);
		if (staging && existsSync(staging)) rmSync(staging, { recursive: true });
	}
}
