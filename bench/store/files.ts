/** Publish complete local records; immutable evidence is never overwritten. */
import {
	closeSync,
	existsSync,
	fsyncSync,
	linkSync,
	lstatSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** Repeated preparation may reuse identical bytes, but may never replace the original request. */
export function writeFileUnchanged(path: string, contents: string): void {
	try {
		writeFileAtomic(path, contents);
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!("code" in error) ||
			error.code !== "EEXIST"
		)
			throw error;
		if (readFileSync(path, "utf8") === contents) return;
		throw new Error(
			`file already contains different data: ${path}; use a new session`,
			{ cause: error },
		);
	}
}

export function writeFileAtomic(
	path: string,
	contents: string | Uint8Array,
	replace = false,
): void {
	const parent = dirname(path);
	if (lstatSync(parent).isSymbolicLink())
		throw new Error("refusing a symlink output directory");
	const temporary = join(parent, `.pending-${crypto.randomUUID()}`);
	const fd = openSync(temporary, "wx", 0o600);
	try {
		try {
			writeFileSync(fd, contents);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		if (replace) renameSync(temporary, path);
		else linkSync(temporary, path);
		const directory = openSync(parent, "r");
		try {
			fsyncSync(directory);
		} finally {
			closeSync(directory);
		}
	} finally {
		// Only this invocation's private staging file is removed.
		if (existsSync(temporary)) unlinkSync(temporary);
	}
}
