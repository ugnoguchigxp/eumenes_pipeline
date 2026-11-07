/** Install → update → return to an explicitly chosen, checksum-verified earlier package. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkConsumer } from "./consumer.ts";
import { runContractCorpus } from "./contract-corpus.ts";
import * as api from "../src/index.ts";
const { values } = parseArgs({
	options: { current: { type: "string" }, previous: { type: "string" } },
});
if (!values.current || !values.previous)
	throw new Error(
		"verify:lifecycle requires --current MANIFEST --previous MANIFEST",
	);
const packageName = JSON.parse(
	readFileSync(resolve(import.meta.dir, "../package.json"), "utf8"),
).name;
function verifiedManifest(path: string) {
	const manifest = JSON.parse(readFileSync(path, "utf8"));
	if (
		manifest.package !== packageName ||
		typeof manifest.artifact !== "string" ||
		basename(manifest.artifact) !== manifest.artifact ||
		!/^[a-z0-9][a-z0-9._-]*\.tgz$/.test(manifest.artifact) ||
		!/^[a-f0-9]{64}$/.test(manifest.sha256)
	)
		throw new Error("invalid package manifest");
	const tarball = resolve(dirname(path), manifest.artifact);
	if (
		createHash("sha256").update(readFileSync(tarball)).digest("hex") !==
		manifest.sha256
	)
		throw new Error("package checksum mismatch");
	return { tarball, sha256: manifest.sha256, version: manifest.version };
}
const current = verifiedManifest(values.current),
	previous = verifiedManifest(values.previous);
const results = checkConsumer(
	[
		{ tarball: previous.tarball, corpus: false },
		{ tarball: current.tarball, corpus: true },
		{ tarball: previous.tarball, corpus: false },
	],
	{
		packageName,
		compiler: resolve(import.meta.dir, "../node_modules/.bin/tsc"),
		corpusSource: readFileSync(
			join(import.meta.dir, "contract-corpus.ts"),
			"utf8",
		),
		expectedCorpus: runContractCorpus(api),
	},
);
console.log(
	JSON.stringify({ passed: true, apiCalls: 0, current, previous, results }),
);
