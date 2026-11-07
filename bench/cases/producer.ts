/** The complete model-visible case input. Gold, notes, split and provenance are evaluator-only. */
export type HostInputMode =
	"bench-catalog-material-labels-no-answers" | "fixed-host-message";

export type ProducerInput = {
	request: string;
	providedMaterials: readonly { name: string; kind: string }[];
	/** Optional exact JSON user message from the host, fixed with the case before evaluation. */
	hostMessage?: string;
};

/** Construct a new object rather than narrowing the type of a gold-bearing case in place. */
export function producerInput(input: ProducerInput): ProducerInput {
	return {
		request: input.request,
		providedMaterials: input.providedMaterials.map(({ name, kind }) => ({
			name,
			kind,
		})),
		...(input.hostMessage === undefined
			? {}
			: { hostMessage: input.hostMessage }),
	};
}
