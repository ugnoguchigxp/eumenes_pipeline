/** Blinded repair messages; no case labels or evaluator state enter these builders. */
export const REPAIR_TEMPLATE_VERSION = "repair-prompt-v1";

const REPAIR_SYSTEM = `あなたは、手順定義の出力を機械検査にかけて返ってきたエラーを直す修復担当です。

進め方:
- 前回の出力と、機械検査が返したエラーの一覧が渡されます。
- 直すのは、そのエラーが解消するために必要な箇所だけです。手順の内容・部品の選択・依頼への答え方は変えず、文章の言い換えや手順の作り直しはしないでください。
- 出力は、元の出力と同じ形式の規則で、修正後の出力の全文だけにしてください。説明や前置きは付けないでください。`;

/**
 * The one repair prompt of a mechanically failed cell. Its whole content is the original
 * composing request (system + prompt, verbatim), the model's original output, and the
 * machine error lines — plus the framing above. It is built without the case's expected
 * values, which this module's caller never passes in.
 */
export function buildRepairPrompt(input: {
	system: string;
	prompt: string;
	output: string;
	errors: readonly string[];
}): { system: string; prompt: string } {
	return {
		system: REPAIR_SYSTEM,
		prompt: [
			"## 元の指示（system）",
			input.system,
			"",
			"## 元の依頼プロンプト",
			input.prompt,
			"",
			"## 前回の出力",
			input.output,
			"",
			"## 機械検査のエラー",
			...input.errors.map((line) => `- ${line}`),
			"",
			"上のエラーを解消するために必要な箇所だけを直した、前回の出力の全文を返してください。",
		].join("\n"),
	};
}

export const COVERAGE_REPAIR_TEMPLATE_VERSION = "coverage-repair-v1";

const COVERAGE_REPAIR_SYSTEM = `あなたは、手順定義の出力をカバレッジ検査にかけて返ってきた不足を直す修復担当です。

進め方:
- 前回の出力と、担当する手順が無い作業項目の一覧が渡されます。
- 直すのは、その不足が解消するために必要な箇所だけです。既にある手順の内容・部品の選択・配線は変えず、不足している項目を担当する手順を追加してください。追加する手順の task の冒頭にも、担当する項目の印を [w1] の形で置いてください。
- 既にある手順がその項目の作業を実は担っているのに印が付いていない場合は、その手順の task の冒頭に印を付け足すだけでも構いません。
- 出力は、元の出力と同じ形式の規則で、修正後の出力の全文だけにしてください。説明や前置きは付けないでください。`;

/**
 * The one coverage-repair prompt of a staged cell (stage C). Its whole content
 * is the original composing request (system + prompt — which carries the item
 * list and the marker convention), the model's original output, and the
 * uncovered items as machine errors. Built without the case's expected values,
 * which this module's caller never passes in.
 */
export function buildCoverageRepairPrompt(input: {
	system: string;
	prompt: string;
	output: string;
	errors: readonly string[];
}): { system: string; prompt: string } {
	return {
		system: COVERAGE_REPAIR_SYSTEM,
		prompt: [
			"## 元の指示（system）",
			input.system,
			"",
			"## 元の依頼プロンプト",
			input.prompt,
			"",
			"## 前回の出力",
			input.output,
			"",
			"## カバレッジ検査のエラー（担当する手順が無い作業項目）",
			...input.errors.map((line) => `- ${line}`),
			"",
			"上の項目を担当する手順が揃うように直した、前回の出力の全文を返してください。",
		].join("\n"),
	};
}
