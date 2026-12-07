/**
 * Every field of the collector's sandbox policy survives encoding to the
 * vendored proto — because protobufjs drops the ones it does not recognise,
 * silently, and reports success.
 *
 * ═══ THE DEFECT THIS WAS WRITTEN FOR (#6157) ═══
 *
 * `collectorSandboxPolicy()` built an object shaped like our own TypeScript
 * interface, and `grpc-transport.ts` passes it into `SandboxSpec` as
 * `policy: unknown` — deliberately, so the transport need not know the policy
 * (#4561). The cost of that choice is that nothing compared the object with the
 * contract. Encoded against `openshell.sandbox.v1.SandboxPolicy`, what survived
 * was:
 *
 *     {"filesystem":{},"landlock":{"compatibility":"hard_requirement"}}
 *
 * and `Type.verify()` returned null — no error. Dropped in silence:
 *
 *   - `networkPolicies` (the proto wants `network_policies`, a MAP of named
 *     rules) — so the 135-endpoint AWS allowlist reached the gateway as
 *     nothing, and with default-deny every collection would have been refused;
 *   - `filesystem.rootReadOnly` and `scratchDir` (the proto wants
 *     `filesystem_policy`-shaped `include_workdir` / `read_only` /
 *     `read_write`) — so no read-only root and no single writable scratch dir;
 *   - `runAs.user` and `allowRoot` (the proto wants `process.run_as_user`) —
 *     so the non-root user was not applied either.
 *
 * Three of the four containment properties the unit tests assert were being
 * discarded before the wire. Those tests pass because they read the INPUT
 * object. This one reads what the encoder keeps.
 *
 * ═══ WHY A ROUND TRIP AND NOT A FIELD LIST ═══
 *
 * A hand-written list of expected field names is the same class of artefact
 * that failed: it can drift from the proto with nothing to notice. This loads
 * the VENDORED proto — the same files the transport loads, whose bytes
 * `openshell-proto-matches-its-provenance` pins to upstream — and asserts that
 * encode-then-decode loses nothing. A proto bump that renames a field fails
 * here rather than at a first real collection.
 *
 * @module guards/collector-policy-survives-the-proto
 */
import * as path from 'node:path';

import * as protobuf from 'protobufjs';

import { collectorSandboxPolicy } from '@/lib/agentic/openshell/collector-policy';
import { PROTO_DIR } from '@/lib/agentic/openshell/grpc-transport';
import { REPO_ROOT } from '../helpers/repo-files';

const POLICY_TYPE = 'openshell.sandbox.v1.SandboxPolicy';

async function policyType(): Promise<protobuf.Type> {
    const dir = path.join(REPO_ROOT, PROTO_DIR);
    // `google/protobuf/*` resolve out of protobufjs's own copies, exactly as
    // `@grpc/proto-loader` does for the transport; everything else is the
    // VENDORED tree, so this reads the same bytes the client does.
    const wellKnown = path.dirname(require.resolve('protobufjs/package.json'));
    const root = new protobuf.Root();
    root.resolvePath = (_origin, target) =>
        target.startsWith('google/') ? path.join(wellKnown, target) : path.resolve(dir, target);
    await root.load(['sandbox.proto'], { keepCase: true });
    return root.lookupType(POLICY_TYPE);
}

/** Keys present in `o` but absent from `kept`, recursively, as dotted paths. */
function lost(o: unknown, kept: unknown, at = ''): string[] {
    if (o === null || typeof o !== 'object' || Array.isArray(o)) return [];
    const out: string[] = [];
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        const here = at ? `${at}.${k}` : k;
        const k2 = (kept ?? {}) as Record<string, unknown>;
        if (!(k in k2)) {
            out.push(here);
            continue;
        }
        if (Array.isArray(v) && Array.isArray(k2[k]) && v.length !== (k2[k] as unknown[]).length) {
            out.push(`${here}[] ${v.length} -> ${(k2[k] as unknown[]).length}`);
        }
        out.push(...lost(v, k2[k], here));
    }
    return out;
}

/**
 * The fields the encoder drops TODAY, pinned by exact equality.
 *
 * This is a defect recorded in code, not an allowance. #6157 is open to fix the
 * shape; until it lands, this list is what the gateway does NOT receive:
 *
 *   networkPolicies          the proto wants `network_policies`, a MAP of named
 *                            rules each carrying `endpoints` and `binaries`.
 *                            Dropping it means the 135-endpoint AWS allowlist
 *                            (#4569) arrives as nothing, and with default-deny
 *                            every collection is refused.
 *   filesystem.rootReadOnly  the proto wants `filesystem_policy`-shaped
 *   filesystem.scratchDir    `include_workdir` / `read_only` / `read_write`, so
 *                            neither the read-only root nor the single writable
 *                            scratch directory is applied.
 *   runAs                    the proto wants `process.run_as_user`, so the
 *                            non-root user is not applied either.
 *   provider                 ours alone, and correctly absent from the wire —
 *                            it selects the endpoint set and is not a policy
 *                            field. This entry is expected to REMAIN.
 *
 * EXACT equality, not a ceiling, and that is deliberate: it fails if the set
 * grows, and it also fails the moment somebody fixes the shape — which forces
 * this list and its reasons to be updated in the same diff rather than left
 * describing a defect that no longer exists.
 */
const KNOWN_DROPPED: readonly string[] = [
    'filesystem.rootReadOnly',
    'filesystem.scratchDir',
    'networkPolicies',
    'provider',
    'runAs',
];

describe('the collector policy survives encoding to the vendored proto', () => {
    const BENCHMARKS = ['aws_compliance.benchmark.soc_2'] as const;

    it.each(BENCHMARKS)('%s: the encoder drops exactly the fields #6157 names', async (benchmarkId) => {
        const T = await policyType();
        const ours = collectorSandboxPolicy(benchmarkId) as unknown as Record<string, unknown>;
        const kept = T.toObject(T.fromObject(ours));
        expect(lost(ours, kept).sort()).toEqual([...KNOWN_DROPPED].sort());
    });

    it('today the gateway receives NO network rule at all', async () => {
        /*
            The consequence of `networkPolicies` being dropped, stated as its own
            assertion because it is the one that matters operationally: not "a
            field has the wrong name" but "the allowlist does not arrive".

            MEASURED against a live 0.1.10 gateway (#6151): a rule carrying
            endpoints and no `binaries` refuses every connection, the listed
            endpoints included, and the gateway logs
            `ALLOWED /bin/wget(0) -> example.com:443 [policy:... engine:opa]`
            only once a binary is named. So when #6157 reshapes this, the fixed
            policy needs BOTH `endpoints` and `binaries` per rule, and this test
            becomes the assertion that every rule carries both.
        */
        const T = await policyType();
        const ours = collectorSandboxPolicy('aws_compliance.benchmark.soc_2') as unknown as Record<string, unknown>;
        const kept = T.toObject(T.fromObject(ours)) as {
            network_policies?: Record<string, unknown>;
            process?: unknown;
        };
        expect({
            rules: Object.keys(kept.network_policies ?? {}).length,
            process: kept.process ?? null,
        }).toEqual({ rules: 0, process: null });
    });

    it('the proto really has the fields this guard reads — it is not vacuous', async () => {
        /*
            EXACT equality, so a release that adds a policy field fails here and
            somebody reads what it does. That is the whole value of the
            assertion, and it is why the list moved in the 0.1.6 -> 0.1.10 bump
            rather than being relaxed to "contains the five we read".

            0.1.10 adds three, all for Cedar policies, and the first one matters
            to anybody touching `collectorSandboxPolicy`:

              cedar_policy               raw Cedar source. When present, the
                                         sandbox's network, per-request AND
                                         filesystem decisions come ENTIRELY from
                                         it, Landlock grants included, and
                                         `filesystem` is not used. The proto
                                         rejects a policy carrying both it and
                                         `network_policies`/`filesystem` paths,
                                         and a sandbox cannot switch afterwards.
                                         This product authors the YAML-shaped
                                         form, so it must never set this field.
              provider_credential_rules  gateway-managed, Cedar only, and
                                         "rejected in user-submitted policies".
              endpoint_settings          Cedar only, configuration rather than
                                         access control; rejected when
                                         `cedar_policy` is absent.

            So all three are fields this product must NOT send, which is worth
            having written down next to the five it does.
        */
        const T = await policyType();
        expect(Object.keys(T.fields).sort()).toEqual(
            [
                'cedar_policy',
                'endpoint_settings',
                'filesystem',
                'landlock',
                'network_middlewares',
                'network_policies',
                'process',
                'provider_credential_rules',
                'version',
            ].sort(),
        );
    });

    it('what DOES survive is only landlock, so one property of four is applied', async () => {
        // The positive half: the guard would be worth little if it only counted
        // losses. `landlock.compatibility` is the one containment property that
        // reaches the gateway today, and it must keep doing so.
        const T = await policyType();
        const ours = collectorSandboxPolicy('aws_compliance.benchmark.soc_2') as unknown as Record<string, unknown>;
        const kept = T.toObject(T.fromObject(ours)) as { landlock?: { compatibility?: string } };
        expect(kept.landlock?.compatibility).toBe('hard_requirement');
    });
});
