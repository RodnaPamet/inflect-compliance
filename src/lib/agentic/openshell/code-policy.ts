/**
 * The sandbox policy for model-written code — agent code execution, Step 1
 * (`docs/agent-code-execution-design.md`, decision D-CX-2).
 *
 * ═══ ZERO NETWORK, AND WHAT "ZERO" MEANS ON THIS GATEWAY ═══
 *
 * D-CX-2: model-written code has no network. Not the package registry, not
 * Inflect's MCP endpoint, nothing. Data reaches the program only by Inflect
 * copying it in on stdin, and leaves only by Inflect reading it out.
 *
 * So this policy carries NO network rule at all, and the type says so: its
 * `networkPolicies` is the EMPTY TUPLE type, so adding an endpoint is a compile
 * error rather than a review comment. The question that matters is whether
 * zero rules means zero egress, or whether something else can give the sandbox
 * a way out. What was checked, and from which source:
 *
 *   1. EVERY EGRESS IS AUTHORISED BY A RULE, OR REFUSED. `deploy/openshell/
 *      README.md` ("Sandbox egress — a rule MUST name the BINARY", #6151),
 *      measured on the 0.1.10 gateway 2026-12-06: an endpoint not listed in a
 *      rule is refused (`NET:OPEN … DENIED`, reason
 *      `transparent_tcp_policy_denied`), and a rule with endpoints but no
 *      matching binary authorises nothing. Upstream says the same in
 *      `docs/tutorials/first-network-policy.mdx`: the denial's reason is "no
 *      network policy authorizes `curl` to reach that host". With no rule,
 *      nothing is authorised.
 *
 *   2. THE L4 DENIAL DOES NOT DEPEND ON `enforcement`. The same README section
 *      ("THE ENFORCEMENT DEFAULT DEPENDS ON THE LAYER", measured 2026-12-09):
 *      a connection to an UNLISTED endpoint is denied whether the field is
 *      `enforce`, `audit` or omitted. `enforcement` only governs L7 rules on a
 *      LISTED endpoint, and this policy lists none. That is why there is no
 *      enforcement field to state here: the schema carries the mode on
 *      `NetworkEndpoint` only (`sandbox.proto`, field 5), never on the policy
 *      or the rule, so a policy with no endpoint has no mode to leave at its
 *      audit zero. The collector's notes on the proto3 zero
 *      (`collector-policy.ts`) apply to every endpoint, and there is none.
 *
 *   3. NO GATEWAY-DEFAULT POLICY APPLIES. The runtime's built-in default
 *      policy "applies when no explicit policy is supplied"
 *      (`.claude/skills/generate-sandbox-policy/SKILL.md`, quoting the
 *      upstream policy docs). `SandboxSpec.policy` is "Required sandbox policy
 *      configuration" (`openshell.proto`) and the transport always sends one,
 *      so the default never applies. `deploy/openshell/gateway.toml` sets no
 *      global policy and no `network_middlewares`.
 *
 *   4. NO INFERENCE ROUTE. OpenShell "no longer supplies a managed inference
 *      route" (`.claude/skills/debug-inference/SKILL.md`); inference is
 *      "ordinary provider-authorized network traffic" through a provider
 *      attached to the sandbox. A code sandbox attaches no provider
 *      (`SandboxSpec.providers` is empty and `attachProvider` is never called
 *      for it), so no provider-composed rule exists either.
 *
 *   5. NOTHING ELSE IN THE POLICY ADMITS TRAFFIC. `network_middlewares` select
 *      only ADMITTED egress ("A reusable middleware config selected for
 *      admitted egress by host", `sandbox.proto`); none is set. `cedar_policy`
 *      is never set: its mere PRESENCE switches the sandbox to Cedar ("Message
 *      presence selects Cedar even for empty source"), which would replace
 *      this whole policy's meaning, so `toGatewayCodePolicy` has no field for
 *      it. `provider_credential_rules` is gateway-managed and refused in a
 *      user-submitted policy. Loopback and link-local are "always blocked"
 *      as destinations (`NetworkEndpoint.allowed_ips`).
 *
 * What is NOT yet shown, and is owed before Step 6 turns the capability on: a
 * probe from inside a live code sandbox that opens a socket and is refused,
 * with the supervisor's `NET:OPEN … DENIED` line beside it. The image's smoke
 * test proves the program cannot reach a network under `--network none`; the
 * gateway's own refusal is a separate fact, and this module does not claim it.
 *
 * ═══ THE REST OF THE POLICY ═══
 *
 * Landlock `hard_requirement` (a `best_effort` ruleset may apply in part or be
 * dropped whole: `.claude/skills/OPENSHELL-LOCAL-NOTES.md`, finding 1); a
 * read-only root; `/work` as the one writable directory, which the image
 * creates owned by the pinned uid because a Landlock grant over a path that
 * does not exist grants nothing (#6208); and a fixed non-root uid the image
 * bakes a passwd entry for.
 *
 * @module lib/agentic/openshell/code-policy
 */

/** The one writable directory. The program runs here; inputs arrive under it. */
export const CODE_WORK_DIR = '/work';
/** Where staged inputs land: `/work/in/<name>.json`. */
export const CODE_INPUT_DIR = '/work/in';
/** Where the program leaves files to be read back. */
export const CODE_OUTPUT_DIR = '/work/out';

/**
 * The uid the program runs as. Non-root and pinned, and DIFFERENT from the
 * collector's 65532: the two workloads share a gateway, and nothing is gained
 * by letting one's identity read as the other's in a log line.
 *
 * `deploy/code-runner/Dockerfile` bakes a passwd entry for exactly this uid and
 * creates `/work` owned by it; `tests/guards/code-runner-image.test.ts` holds
 * the two files in agreement.
 */
export const CODE_RUN_AS_USER = '10001';

/**
 * The authored code-sandbox policy.
 *
 * Every member is a literal or an empty tuple, so the only policy this type
 * admits is the one `codeSandboxPolicy()` returns. A code sandbox with a
 * network rule, a writable root, a soft Landlock or a root user is not a
 * configuration this deployment can express.
 */
export interface CodeSandboxPolicy {
    /** NONE. The empty tuple type is the point: an endpoint does not compile. */
    readonly networkPolicies: readonly [];
    readonly landlock: { readonly compatibility: 'hard_requirement' };
    readonly filesystem: {
        readonly rootReadOnly: true;
        /** The single writable path. */
        readonly workDir: typeof CODE_WORK_DIR;
    };
    readonly runAs: { readonly user: typeof CODE_RUN_AS_USER; readonly allowRoot: false };
}

/** The code-sandbox policy. Takes nothing: there is one, and it is this. */
export function codeSandboxPolicy(): CodeSandboxPolicy {
    return {
        networkPolicies: [],
        landlock: { compatibility: 'hard_requirement' },
        filesystem: { rootReadOnly: true, workDir: CODE_WORK_DIR },
        runAs: { user: CODE_RUN_AS_USER, allowRoot: false },
    };
}

/**
 * The wire shape, in the proto's own field names (`keepCase: true` in the
 * transport's loader, so a camelCase key is a dropped key — #6157).
 *
 * It has NO `network_policies`, `network_middlewares` or `cedar_policy` member,
 * and is closed by construction rather than by a check: the translation below
 * builds a literal with exactly these keys.
 */
export interface GatewayCodeSandboxPolicy {
    readonly version: 1;
    readonly filesystem: {
        readonly include_workdir: false;
        readonly read_only: readonly ['/'];
        readonly read_write: readonly [typeof CODE_WORK_DIR];
    };
    readonly landlock: { readonly compatibility: 'hard_requirement' };
    readonly process: { readonly run_as_user: typeof CODE_RUN_AS_USER };
}

/*
    EXHAUSTIVENESS, ENFORCED BY THE COMPILER — the proof `gateway-policy.ts`
    carries for the collector, for the reason it gives: the transport's policy
    is `unknown`, so a field added to the authored policy and not translated is
    dropped SILENTLY by protobufjs. Every key is listed, and these fail to
    COMPILE if the authored type gains or loses one.
*/
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const HANDLED_CODE_POLICY_FIELDS = ['networkPolicies', 'landlock', 'filesystem', 'runAs'] as const;
const _codePolicyFieldsExhaustive: MutuallyAssignable<
    keyof CodeSandboxPolicy,
    (typeof HANDLED_CODE_POLICY_FIELDS)[number]
> = true;
void _codePolicyFieldsExhaustive;

/** Every authored field the translations read, for the test that counts them. */
export const TRANSLATED_CODE_POLICY_FIELDS = HANDLED_CODE_POLICY_FIELDS;

/**
 * Translate the code policy for the gateway. Pure.
 *
 * `networkPolicies` is the empty tuple, so it becomes NO `network_policies`
 * key at all: an empty proto3 map and an absent one are the same bytes, and
 * writing neither leaves no reader wondering which was meant.
 * `include_workdir: false` is written for the reason `toGatewayPolicy` gives:
 * the field name asks whether the working directory is silently writable, and
 * this is where the answer is visible.
 */
export function toGatewayCodePolicy(policy: CodeSandboxPolicy): GatewayCodeSandboxPolicy {
    const { networkPolicies, landlock, filesystem, runAs } = policy;
    // The tuple is empty by type; this line is what the exhaustiveness proof
    // means by "read". It contributes nothing to the wire, deliberately.
    void networkPolicies;
    return {
        version: 1,
        filesystem: { include_workdir: false, read_only: ['/'], read_write: [filesystem.workDir] },
        landlock: { compatibility: landlock.compatibility },
        // `allowRoot: false` is expressed by WHICH user is named: the gateway
        // refuses `root` outright, so there is no boolean to send.
        process: { run_as_user: runAs.user },
    };
}
