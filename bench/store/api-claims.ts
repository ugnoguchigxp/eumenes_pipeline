/** One permanent owner per output slot. Uncertain requests are never unlocked by a timer. */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { WorkDb } from "./work-db.ts";
import { canonicalJson } from "../catalog/load.ts";
import { writeFileAtomic } from "./files.ts";

export const API_CLAIMS_SCHEMA = `
CREATE TABLE api_request_claims(
 namespace TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('compose','repair','judge')),
 name TEXT NOT NULL, prompt_digest TEXT NOT NULL,
 run_id TEXT NOT NULL REFERENCES runs(run_id), trial_id TEXT NOT NULL REFERENCES trials(trial_id),
 created_at TEXT NOT NULL, PRIMARY KEY(namespace,phase,name)
);
CREATE TRIGGER api_claim_active BEFORE INSERT ON api_request_claims
 WHEN NOT EXISTS(SELECT 1 FROM trials t JOIN runs r ON r.run_id=t.run_id WHERE t.trial_id=NEW.trial_id AND t.run_id=NEW.run_id AND t.status='running' AND r.status='running')
 BEGIN SELECT RAISE(ABORT, 'claim requires its running trial'); END;
CREATE TRIGGER api_claim_keep BEFORE DELETE ON api_request_claims BEGIN SELECT RAISE(ABORT, 'claims are append-only'); END;
CREATE TRIGGER api_claim_fixed BEFORE UPDATE ON api_request_claims BEGIN SELECT RAISE(ABORT, 'claims are append-only'); END;
`;

export function claimApiRequest(
	work: WorkDb,
	claim: {
		namespace: string;
		phase: "compose" | "repair" | "judge";
		name: string;
		promptDigest: string;
		runId: string;
		trialId: string;
	},
) {
	const { phase, name, promptDigest, runId, trialId } = claim;
	const namespace = realpathSync(claim.namespace);
	if (
		!/^[a-z0-9][a-z0-9._-]{0,99}\.json$/.test(name) ||
		!["compose", "repair", "judge"].includes(phase)
	)
		throw new Error("invalid claim slot");
	try {
		work.db
			.transaction(() => {
				work.db
					.query("INSERT INTO api_request_claims VALUES (?,?,?,?,?,?,?)")
					.run(
						namespace,
						phase,
						name,
						promptDigest,
						runId,
						trialId,
						new Date().toISOString(),
					);
			})
			.immediate();
		// The output namespace is shared even if a caller accidentally chooses another work DB.
		const dir = join(namespace, "api-claims", phase);
		mkdirSync(dir, { recursive: true });
		if (realpathSync(dir) !== dir)
			throw new Error("claim directory escapes its output namespace");
		writeFileAtomic(join(dir, name), canonicalJson({ ...claim, namespace }));
	} catch (error) {
		throw new Error(
			`API request already claimed or ownership could not be persisted: ${name}; inspect the original run and use a new session`,
			{ cause: error },
		);
	}
}
