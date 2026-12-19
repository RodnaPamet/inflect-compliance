/**
 * Translate the code-sandbox policy into the shape `openshell-prover` reads —
 * the sibling of `prover-policy.ts`, which does the same for the collector.
 *
 * `prover-policy.ts` carries the long form of why a translation exists (the
 * prover reads version 1 only, and `network_policies` is a MAPPING there) and
 * of what a prover pass cannot say: `enforcement` has no version 1 field, so a
 * containment proof bounds the SHAPE of a policy and never whether the gateway
 * acts on it. Both apply here, with one difference worth stating: the code
 * policy has NO endpoint, so `enforcement` is not dropped by this translation —
 * there is nothing to drop it from. `UNREPRESENTABLE_CODE_FIELDS` is therefore
 * empty, and a test holds it so.
 *
 * The question this form answers is "is there any egress path at all", and the
 * answer is carried by `network_policies: {}`: no rule, so no endpoint, so no
 * host and no port, in any boundary. A policy that authorises nothing is
 * trivially within every boundary; that is the correct verdict here, because
 * nothing is what D-CX-2 asks the policy to authorise. The live proof that the
 * GATEWAY refuses a connection from a code sandbox is owed separately (see
 * `code-policy.ts`).
 *
 * @module lib/agentic/openshell/code-prover-policy
 */
import type { CodeSandboxPolicy } from './code-policy';
import type { ProverPolicyV1 } from './prover-policy';

/** Fields of the code policy with no version 1 representation. None. */
export const UNREPRESENTABLE_CODE_FIELDS = [] as const;

export interface TranslatedCodeProverPolicy {
    readonly policy: ProverPolicyV1;
    readonly unrepresentable: readonly string[];
}

/**
 * Translate the code policy. Pure; the caller writes the file and runs the
 * prover. Reads every authored field (`code-policy.ts` holds that list to the
 * type), and the empty tuple becomes an empty mapping.
 */
export function toCodeProverPolicyV1(policy: CodeSandboxPolicy): TranslatedCodeProverPolicy {
    const { networkPolicies, landlock, filesystem, runAs } = policy;
    void networkPolicies;
    return {
        policy: {
            version: 1,
            filesystem_policy: { read_only: ['/'], read_write: [filesystem.workDir] },
            process: { run_as_user: runAs.user },
            landlock: { compatibility: landlock.compatibility },
            network_policies: {},
        },
        unrepresentable: [...UNREPRESENTABLE_CODE_FIELDS],
    };
}
