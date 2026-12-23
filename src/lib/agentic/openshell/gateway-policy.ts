/**
 * Translate a collector policy into the gateway's `SandboxPolicy` — #6157.
 *
 * ═══ WHY THIS MODULE EXISTS ═══
 *
 * `collectorSandboxPolicy` builds the AUTHORED shape: the one a person reads,
 * carrying a `reason` per endpoint and a `provider` that selects the endpoint
 * set. The gateway's `SandboxPolicy` is a different shape with different field
 * names, and the transport declares `policy: unknown` (#4561, deliberately: the
 * transport is not to know what a policy means). The cost of that seam was
 * measured on 2026-12-03: `protobufjs` DROPS every unrecognised field silently
 * and `Type.verify()` returns null, so the authored object encoded to
 *
 *     { landlock: { compatibility: 'hard_requirement' } }
 *
 * and nothing else. The read-only root, the single writable scratch directory
 * and the non-root user were all discarded between this product and the
 * gateway, and the 135-endpoint allowlist with them.
 *
 * So the translation is explicit, in one pure function, with the proto's own
 * field names — `keepCase: true` in the transport's loader, so the wire wants
 * SNAKE_CASE and a camelCase key is a dropped key.
 *
 * ═══ THE PROVER TRANSLATION IS A SIBLING, NOT THIS ═══
 *
 * `prover-policy.ts::toProverPolicyV1` already writes a gateway-SHAPED object,
 * which is how this defect survived review: the correct shape existed, in the
 * module that feeds the offline prover, and the wire path did not use it. They
 * are NOT interchangeable, and merging them would reintroduce the bug in the
 * other direction:
 *
 *   - the prover reads the AUTHORED YAML vocabulary, where the filesystem block
 *     is `filesystem_policy`; the proto's field is `filesystem`;
 *   - the prover has no `enforcement`, because it reasons about containment
 *     within a boundary and not about what the supervisor will permit at run
 *     time. It does have `binaries` (#5331 item 1.3), and both translations
 *     read them from the same constant.
 *
 * A policy that authorises NOTHING is trivially within any boundary, which is
 * why a clean `within_boundary` verdict never contradicted any of this.
 *
 * @module lib/agentic/openshell/gateway-policy
 */
import { COLLECTOR_EGRESS_BINARIES } from './collector-egress-binaries';
import {
    type CollectorProvider,
    type CollectorSandboxPolicy,
    type NetworkEnforcement,
    type PolicyEndpoint,
} from './collector-policy';

/**
 * The port every endpoint is reached on.
 *
 * Every host in the allowlist is a cloud provider API over HTTPS. `ports` (the
 * repeated field) is deliberately not used: one port per endpoint is what the
 * allowlist means, and a list would admit a second port nobody derived.
 */
export const GATEWAY_ENDPOINT_PORT = 443;


/** `SandboxPolicy.NetworkEndpoint`, the subset this policy sets. */
export interface GatewayNetworkEndpoint {
    readonly host: string;
    readonly port: number;
    readonly enforcement: NetworkEnforcement;
}

/** `SandboxPolicy.NetworkBinary`. */
export interface GatewayNetworkBinary {
    readonly path: string;
}

/** `SandboxPolicy.NetworkPolicyRule`. */
export interface GatewayNetworkPolicyRule {
    readonly name: string;
    readonly endpoints: readonly GatewayNetworkEndpoint[];
    readonly binaries: readonly GatewayNetworkBinary[];
}

/**
 * The wire shape, in the proto's own field names.
 *
 * `network_policies` is OPTIONAL in this type on purpose — see
 * `COLLECTOR_EGRESS_BINARIES`, whose module carries the measurement.
 * Everything else is required, so a future field cannot be forgotten into an
 * `undefined`.
 */
export interface GatewaySandboxPolicy {
    readonly version: 1;
    readonly filesystem: {
        readonly include_workdir: boolean;
        readonly read_only: readonly string[];
        readonly read_write: readonly string[];
    };
    readonly landlock: { readonly compatibility: string };
    readonly process: { readonly run_as_user: string };
    readonly network_policies?: Readonly<Record<string, GatewayNetworkPolicyRule>>;
}

/*
    EXHAUSTIVENESS, ENFORCED BY THE COMPILER.

    The same proof `prover-policy.ts` carries, and for a sharper reason here:
    the wire is `unknown`, so a field added to `CollectorSandboxPolicy` and not
    translated is dropped SILENTLY by protobufjs. That is precisely how the
    read-only root, the scratch directory and the non-root user were lost, and
    no test, type or verdict objected.

    So every key of both types is listed, and these assertions fail to COMPILE
    if either type gains or loses one. Whoever adds a field then has to decide:
    translate it, or add it to `NOT_ON_THE_WIRE` and say why.
*/
type PolicyField = keyof CollectorSandboxPolicy;
type EndpointField = keyof PolicyEndpoint;
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

const HANDLED_POLICY_FIELDS = ['provider', 'networkPolicies', 'landlock', 'filesystem', 'runAs'] as const;
const HANDLED_ENDPOINT_FIELDS = ['host', 'enforcement', 'reason'] as const;

const _policyFieldsExhaustive: MutuallyAssignable<PolicyField, (typeof HANDLED_POLICY_FIELDS)[number]> = true;
const _endpointFieldsExhaustive: MutuallyAssignable<EndpointField, (typeof HANDLED_ENDPOINT_FIELDS)[number]> = true;
void _policyFieldsExhaustive;
void _endpointFieldsExhaustive;

/**
 * Authored fields that are correctly absent from the wire, with the reason.
 *
 * Both are OURS and neither is a policy term:
 *
 *   provider  selects which endpoint set to build. The gateway is told the
 *             result, never the selector.
 *   reason    the per-endpoint justification a human reads. The proto has
 *             nowhere to put it, and a policy's audit trail is this repository
 *             rather than the sandbox's configuration.
 */
export const NOT_ON_THE_WIRE = ['provider', 'reason'] as const;

/** The rule's name, which is what `openshell policy get` shows an operator. */
export function egressRuleName(provider: CollectorProvider): string {
    return `${provider}_cloud_api`;
}

/**
 * Translate one collector policy for the gateway. Pure.
 *
 * `rootReadOnly` becomes `read_only: ['/']` and the scratch directory the only
 * `read_write` entry, which is what the authored policy means — the same
 * translation `toProverPolicyV1` makes, so the proved policy and the deployed
 * one say the same thing about the filesystem.
 *
 * `include_workdir` is written explicitly as `false`. Proto3 does not put a
 * false bool on the wire, so this costs no bytes and is not defensive: it is
 * the one place a reader can see that the sandbox's working directory is NOT
 * silently writable, which is the question the field name raises.
 */
export function toGatewayPolicy(policy: CollectorSandboxPolicy): GatewaySandboxPolicy {
    const { provider, networkPolicies, landlock, filesystem, runAs } = policy;

    const binaries = COLLECTOR_EGRESS_BINARIES.map((path) => ({ path }));
    const egress: Readonly<Record<string, GatewayNetworkPolicyRule>> = {
        [egressRuleName(provider)]: {
            name: egressRuleName(provider),
            endpoints: networkPolicies.map((e) => ({
                host: e.host,
                port: GATEWAY_ENDPOINT_PORT,
                // Carried through unchanged. The zero value of this enum is
                // AUDIT, so an endpoint that loses the field is an endpoint
                // that logs violations and allows the traffic.
                enforcement: e.enforcement,
            })),
            binaries,
        },
    };

    return {
        version: 1,
        filesystem: {
            include_workdir: false,
            // `['/']` unconditionally, because `rootReadOnly` is the literal
            // `true` — a collector sandbox with a writable root is not a
            // configuration this deployment can express. `prover-policy.ts`
            // carries the long form of this argument (#4573).
            read_only: ['/'],
            read_write: [filesystem.scratchDir],
        },
        landlock: { compatibility: landlock.compatibility },
        // `allowRoot: false` is expressed by WHICH user is named: the gateway
        // refuses `root` outright ("must be 'sandbox' or a numeric UID/GID in
        // range [1, 4294967294]"), measured, so there is no boolean to send.
        process: { run_as_user: runAs.user },
        ...(binaries.length > 0 ? { network_policies: egress } : {}),
    };
}
