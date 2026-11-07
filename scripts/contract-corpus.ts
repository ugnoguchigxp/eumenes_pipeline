/** Structural invariants, independent of task words and model quality. Also copied into the tarball consumer. */
import type * as Pipeline from "../src/index.ts";

type Library = typeof Pipeline;
export function runContractCorpus(api: Library) {
	let assertions = 0;
	const assert = (condition: boolean, code: string) => {
		assertions++;
		if (!condition) throw new Error(`contract corpus: ${code}`);
	};
	const record = (): Pipeline.ComponentRecord => ({
		card: {
			entry: "unit.work",
			bundle: "unit",
			title: "unit",
			summary: "public contract",
			useWhen: [],
			avoidWhen: [],
			arguments: {
				type: "object",
				properties: { n: { type: "number" } },
				required: ["n"],
				additionalProperties: false,
			},
			output: { schemaRef: null, origin: "missing" },
			effects: ["read"],
			mayAskUser: false,
		},
		execution: "instant",
		enabled: true,
		support: "partial",
		reasons: [],
		evidence: {
			toolchainRevisionId: "toolchain:unit.work@1",
			definitionHash: null,
			packageRevisionId: null,
			bindingRevisionId: null,
			bindingDigest: null,
			adapterRef: null,
			bundleSource: null,
			toolRevisionIds: [],
			inputSchemaRefs: [],
			outputSchemaRef: null,
			inputOrigin: "eumenes-code",
		},
	});
	const input = record();
	const view = api.createCatalogView([input], {
		version: "corpus",
		offer: () => true,
	});
	const outcomes = [];
	const annotated = record();
	annotated.card.arguments!.properties = { n: { type: "number", default: 1 } };
	const annotatedView = api.createCatalogView([annotated], {
		version: "defaults",
		offer: () => true,
	});
	const defaulted = {
		request: "source",
		steps: [
			{
				id: "s",
				bundle: "unit.work",
				task: "execute",
				from: ["request"],
				arguments: {},
				result: "result",
			},
		],
		output: { from: ["s"], deliver: "deliver" },
	};
	assert(
		!api.checkDefinition(defaulted, annotatedView, { sourceRequest: "source" })
			.ok,
		"annotations never satisfy required arguments",
	);
	for (let count = 1; count <= api.MAX_STEPS; count++) {
		const definition: Pipeline.PipelineDefinition = {
			request: "source",
			steps: Array.from({ length: count }, (_, i) => ({
				id: `s${i}`,
				bundle: "unit.work",
				task: "execute",
				from: [i ? `s${i - 1}` : "request"],
				result: "result",
				arguments: { n: i },
			})),
			output: { from: [`s${count - 1}`], deliver: "deliver" },
		};
		const checked = api.checkDefinition(definition, view, {
			sourceRequest: "source",
		});
		assert(checked.ok, "valid chain");
		if (!checked.ok) throw new Error("unreachable");
		assert(checked.plan.steps.length === count, "no dropped steps");
		const renamed = JSON.parse(
			JSON.stringify(definition),
		) as Pipeline.PipelineDefinition;
		const rename = (id: string) => (id === "request" ? id : `renamed-${id}`);
		for (const step of renamed.steps) {
			step.id = rename(step.id);
			step.from = step.from.map(rename);
		}
		renamed.output.from = renamed.output.from.map(rename);
		assert(
			api.checkDefinition(renamed, view, { sourceRequest: "source" }).ok,
			"bijection preserves validity",
		);
		for (const violation of [
			"unknown",
			"self",
			"duplicate",
			"arguments",
			"source",
		] as const) {
			const bad = JSON.parse(
				JSON.stringify(definition),
			) as Pipeline.PipelineDefinition;
			if (violation === "unknown") bad.steps[0]!.from = ["absent"];
			if (violation === "self") bad.steps[0]!.from = [bad.steps[0]!.id];
			if (violation === "duplicate")
				bad.steps[0]!.from = ["request", "request"];
			if (violation === "arguments")
				bad.steps[0]!.arguments = { n: "wrong type" };
			if (violation === "source") bad.request = "rewritten";
			const result = api.checkDefinition(bad, view, {
				sourceRequest: "source",
			});
			assert(!result.ok, `reject ${violation}`);
			outcomes.push(result.issues.map((i) => i.code));
		}
		const roundTrip = api.parseJsonStrict(JSON.stringify(definition));
		assert(
			roundTrip.ok &&
				JSON.stringify(roundTrip.value) === JSON.stringify(definition),
			"JSON round trip",
		);
		if (count > 1) {
			const forward = JSON.parse(
				JSON.stringify(definition),
			) as Pipeline.PipelineDefinition;
			forward.steps[0]!.from = [forward.steps[1]!.id];
			assert(!api.checkDefinition(forward, view).ok, "forward edge rejected");
		}
	}
	input.enabled = false;
	input.evidence.toolchainRevisionId = "changed";
	const resolved = view.resolve("unit.work");
	assert(
		resolved.ok &&
			resolved.record.enabled &&
			resolved.record.evidence.toolchainRevisionId === "toolchain:unit.work@1",
		"catalog snapshot changed",
	);
	let hooks = 0;
	const args = Object.defineProperty({ n: 1 }, "toJSON", {
		get() {
			hooks++;
			return () => ({ n: 2 });
		},
	});
	const parsed = api.pipelineStep.parse({
		id: "s",
		bundle: "unit.work",
		task: "t",
		from: ["request"],
		result: "r",
		arguments: args,
	});
	assert(
		hooks === 0 && parsed.arguments?.n === 1,
		"serialization hook executed",
	);
	for (const text of [
		'{"a":1,"a":2}',
		'{"a":1,"\\u0061":2}',
		'{"n":1} trailing',
	])
		assert(!api.parseJsonStrict(text).ok, "strict JSON refusal");
	for (const state of api.STEP_STATES)
		assert(
			api.isAdoptable({
				state,
				summary: "s",
				references: [],
				modelCalls: 0,
			}) ===
				(state === "completed"),
			"only confirmed completion is adoptable",
		);
	for (const key of [
		"__proto__",
		"constructor",
		'escaped"key',
		"日本語",
		"line\nbreak",
	]) {
		const value = Object.fromEntries([[key, [null, true, 1.5, "value"]]]);
		const parsed = api.parseJsonStrict(JSON.stringify(value));
		assert(
			parsed.ok && JSON.stringify(parsed.value) === JSON.stringify(value),
			"special key round trip",
		);
	}
	return { assertions, outcomes };
}
