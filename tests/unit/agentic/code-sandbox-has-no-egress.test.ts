/**
 * The code sandbox's policy grants no network, in every form it takes.
 *
 * D-CX-2 (`docs/agent-code-execution-design.md`): model-written code has no
 * network at all. The policy exists in three forms and each is held here,
 * because each fails differently:
 *
 *   AUTHORED  `codeSandboxPolicy()` — what a person reads. Its
 *             `networkPolicies` is the empty tuple type, so an endpoint does
 *             not compile; this test holds the runtime value too.
 *   WIRE      `toGatewayCodePolicy()` encoded against the VENDORED
 *             `openshell.sandbox.v1.SandboxPolicy` and decoded back, as the
 *             transport's loader would. A field protobufjs does not recognise
 *             is dropped in silence (#6157), so the filesystem, Landlock and
 *             process legs are asserted on what the DECODER kept — and the
 *             network legs on what it did not carry: no rule, no middleware,
 *             and no `cedar_policy`, whose mere presence switches a sandbox to
 *             Cedar.
 *   PROVER    `toCodeProverPolicyV1()` — the version 1 form `openshell-prover`
 *             reads. It has no egress path: no rule, so no endpoint, host or
 *             port to reach.
 *
 * `code-policy.ts` records what was verified about "zero rules means zero
 * egress" and from which source. What none of this proves is the live
 * gateway's refusal of a socket from a code sandbox; that is owed before the
 * capability is turned on.
 *
 * @module unit/agentic/code-sandbox-has-no-egress
 */
import * as path from 'node:path';

import * as protobuf from 'protobufjs';

import {
    CODE_RUN_AS_USER,
    CODE_WORK_DIR,
    TRANSLATED_CODE_POLICY_FIELDS,
    codeSandboxPolicy,
    toGatewayCodePolicy,
} from '@/lib/agentic/openshell/code-policy';
import { UNREPRESENTABLE_CODE_FIELDS, toCodeProverPolicyV1 } from '@/lib/agentic/openshell/code-prover-policy';
import { COLLECTOR_RUN_AS_USER } from '@/lib/agentic/openshell/collector-policy';
import { PROTO_DIR } from '@/lib/agentic/openshell/grpc-transport';
import { REPO_ROOT } from '../../helpers/repo-files';

async function sandboxPolicyType(): Promise<protobuf.Type> {
    const dir = path.join(REPO_ROOT, PROTO_DIR);
    const wellKnown = path.dirname(require.resolve('protobufjs/package.json'));
    const root = new protobuf.Root();
    root.resolvePath = (_origin, target) =>
        target.startsWith('google/') ? path.join(wellKnown, target) : path.resolve(dir, target);
    await root.load(['sandbox.proto'], { keepCase: true });
    return root.lookupType('openshell.sandbox.v1.SandboxPolicy');
}

/** Encode and decode as the transport's loader would (`defaults`, `enums`, `longs`, `oneofs`). */
async function roundTrip(policy: unknown): Promise<Record<string, unknown>> {
    const t = await sandboxPolicyType();
    const bytes = t.encode(t.fromObject(policy as Record<string, unknown>)).finish();
    return t.toObject(t.decode(bytes), { defaults: true, enums: String, longs: String, oneofs: true });
}

describe('the authored code policy', () => {
    const policy = codeSandboxPolicy();

    it('has no network rule, a hard Landlock, a read-only root and one writable directory', () => {
        expect(policy).toEqual({
            networkPolicies: [],
            landlock: { compatibility: 'hard_requirement' },
            filesystem: { rootReadOnly: true, workDir: '/work' },
            runAs: { user: CODE_RUN_AS_USER, allowRoot: false },
        });
    });

    it('runs as a fixed NUMERIC non-root uid, not the collector\'s', () => {
        // Widened to `string`: both are literal types, and the point is to
        // compare their VALUES, which the literal types would refuse to do.
        const uid: string = CODE_RUN_AS_USER;
        const collector: string = COLLECTOR_RUN_AS_USER;
        expect({
            numeric: /^[1-9][0-9]*$/.test(uid),
            notRoot: uid !== '0',
            notTheCollector: uid !== collector,
        }).toEqual({ numeric: true, notRoot: true, notTheCollector: true });
    });

    it('the translations read every authored field, and the authored type has no other', () => {
        expect([...TRANSLATED_CODE_POLICY_FIELDS].sort()).toEqual(Object.keys(policy).sort());
    });
});

describe('the wire form, through the vendored proto', () => {
    it('carries the filesystem, Landlock and process legs the decoder KEPT', async () => {
        const decoded = await roundTrip(toGatewayCodePolicy(codeSandboxPolicy()));
        expect({
            version: decoded.version,
            filesystem: decoded.filesystem,
            landlock: decoded.landlock,
            process: decoded.process,
        }).toEqual({
            version: 1,
            filesystem: { include_workdir: false, read_only: ['/'], read_write: [CODE_WORK_DIR] },
            landlock: { compatibility: 'hard_requirement' },
            process: { run_as_user: CODE_RUN_AS_USER, run_as_group: '' },
        });
    });

    it('carries NO network rule, NO middleware and NO Cedar policy', async () => {
        /*
            The three ways a policy could admit traffic. `network_policies` and
            `network_middlewares` decode to empty maps when absent, which is
            what is asserted; `cedar_policy` is a message whose PRESENCE selects
            Cedar ("even for empty source"), so it must decode as absent, not as
            an empty message.
        */
        const decoded = await roundTrip(toGatewayCodePolicy(codeSandboxPolicy()));
        expect({
            network_policies: decoded.network_policies,
            network_middlewares: decoded.network_middlewares,
            cedar_policy: decoded.cedar_policy ?? null,
            provider_credential_rules: decoded.provider_credential_rules,
            endpoint_settings: decoded.endpoint_settings,
        }).toEqual({
            network_policies: {},
            network_middlewares: {},
            cedar_policy: null,
            provider_credential_rules: {},
            endpoint_settings: [],
        });
    });

    it('the wire object has exactly the four keys the translation names — nothing to drop, nothing extra', () => {
        expect(Object.keys(toGatewayCodePolicy(codeSandboxPolicy())).sort()).toEqual([
            'filesystem',
            'landlock',
            'process',
            'version',
        ]);
    });
});

describe('the prover form', () => {
    it('has no egress path: no rule, so no endpoint, host or port', () => {
        const { policy } = toCodeProverPolicyV1(codeSandboxPolicy());
        const endpoints = Object.values(policy.network_policies).flatMap((r) => r.endpoints);
        expect({ rules: Object.keys(policy.network_policies), endpoints }).toEqual({ rules: [], endpoints: [] });
    });

    it('states the same filesystem, process and Landlock terms as the wire form', () => {
        const { policy } = toCodeProverPolicyV1(codeSandboxPolicy());
        const wire = toGatewayCodePolicy(codeSandboxPolicy());
        expect({
            read_only: policy.filesystem_policy.read_only,
            read_write: policy.filesystem_policy.read_write,
            run_as_user: policy.process.run_as_user,
            landlock: policy.landlock.compatibility,
        }).toEqual({
            read_only: wire.filesystem.read_only,
            read_write: wire.filesystem.read_write,
            run_as_user: wire.process.run_as_user,
            landlock: wire.landlock.compatibility,
        });
    });

    it('drops nothing: the code policy has no endpoint, so no enforcement field to lose', () => {
        expect({
            constant: [...UNREPRESENTABLE_CODE_FIELDS],
            reported: toCodeProverPolicyV1(codeSandboxPolicy()).unrepresentable,
        }).toEqual({ constant: [], reported: [] });
    });
});
