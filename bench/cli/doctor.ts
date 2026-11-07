import { parseArgs } from "node:util";
import { installGuard } from "../mock/guard.ts";
import { inspectApiRun } from "../infer/recovery.ts";
installGuard();
const { values } = parseArgs({
	options: {
		db: { type: "string" },
		run: { type: "string" },
		"runs-root": { type: "string", default: "data/runs/format" },
		"restore-api-recordings": { type: "boolean", default: false },
		"confirm-process-ended": { type: "boolean", default: false },
	},
});
if (!values.db || !values.run)
	throw new Error(
		"bench:doctor requires --db PATH --run ID [--restore-api-recordings]",
	);
if (values["confirm-process-ended"] && !values["restore-api-recordings"])
	throw new Error("--confirm-process-ended requires --restore-api-recordings");
console.log(
	JSON.stringify(
		inspectApiRun({
			dbPath: values.db,
			runId: values.run,
			runsRoot: values["runs-root"],
			restore: values["restore-api-recordings"],
			confirmStopped: values["confirm-process-ended"],
		}),
	),
);
