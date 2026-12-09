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
 *   - `filesystem.rootReadOnly` and `scratchDir` (the proto's `filesystem`
 *     field carries a `FilesystemPolicy`: `include_workdir` / `read_only` /
 *     `read_write`) — so no read-only root and no single writable scratch dir;
 *   - `runAs.user` and `allowRoot` (the proto wants `process.run_as_user`) —
 *     so the non-root user was not applied either.
 *
 * Three of the four containment properties the unit tests assert were being
 * discarded before the wire. Those tests pass because they read the INPUT
 * object. This one reads what the encoder keeps.
 *
 * ═══ WHAT IS FIXED, AND WHAT IS NOT ═══
 *
 * `toGatewayPolicy` (`gateway-policy.ts`) now translates the authored shape
 * into the proto's own field names, and the one caller sends the translation.
 * The filesystem, process and version legs are therefore APPLIED, and the cases
 * below assert each of them positively rather than counting losses.
 *
 * The network leg is NOT fixed and cannot be here. A rule carrying `endpoints`
 * and no `binaries` authorises nothing — measured on a live 0.1.10 gateway
 * (#6151) — and which executable opens the collector's cloud connections is a
 * fact about an image that does not exist yet (#5331 item 1.1). So
 * `COLLECTOR_EGRESS_BINARIES` is empty, no `network_policies` is sent, and
 * egress stays exactly where it was: default-deny, every collection refused.
 * The alternative — 135 endpoints on the wire under a rule that permits nothing
 * — reads as enforced, which is worse than reading as absent.
 *
 * Both halves are asserted: the empty case by what the wire does NOT carry, and
 * the filled case by mocking the leaf constant, which is how the fix is proved
 * correct WITHOUT shipping a binary path nobody measured.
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
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import * as protobuf from 'protobufjs';

import { COLLECTOR_EGRESS_BINARIES } from '@/lib/agentic/openshell/collector-egress-binaries';
import { collectorSandboxPolicy } from '@/lib/agentic/openshell/collector-policy';
import { toGatewayPolicy } from '@/lib/agentic/openshell/gateway-policy';
import { PROTO_DIR } from '@/lib/agentic/openshell/grpc-transport';
import { functionBodyOf } from '../helpers/source-blocks';
import { REPO_ROOT } from '../helpers/repo-files';

const POLICY_TYPE = 'openshell.sandbox.v1.SandboxPolicy';
const BENCH = 'aws_compliance.benchmark.soc_2';
const BINARIES_MODULE = '@/lib/agentic/openshell/collector-egress-binaries';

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

/**
 * Decode options mirroring the TRANSPORT's loader exactly — `keepCase` aside,
 * which `policyType` applies at load time.
 *
 * Without it `toObject` omits every field holding its proto3 default, so
 * `include_workdir: false` — a value this policy sets deliberately — reads as
 * dropped. That would be a false positive about the one field whose honest
 * encoding is zero bytes. It does not weaken the detector: `lost()` looks for
 * keys of OURS missing from the decode, and an unrecognised key is still
 * missing however many defaults are filled in.
 */
const AS_THE_TRANSPORT_DECODES: protobuf.IConversionOptions = {
    defaults: true,
    // `enums: String` is not cosmetic here. Without it an enum decodes to its
    // NUMBER, so the assertion that every endpoint carries
    // `NETWORK_ENFORCEMENT_MODE_ENFORCE` compared a string with `1` and read
    // false — about a policy that was in fact correct. The transport passes
    // these four, so the round trip passes the same four.
    enums: String,
    longs: String,
    oneofs: true,
};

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
 * Translate with a FILLED binaries list, by mocking the leaf constant.
 *
 * This is the mutation #5331 will eventually make, performed rather than
 * described — and it is why `COLLECTOR_EGRESS_BINARIES` lives in a module that
 * imports nothing. The path is deliberately a probe, not a guess at the real
 * dialer: what is under test is the RULE's shape, not its contents.
 */
function translatedWithBinaries(paths: readonly string[]): Record<string, unknown> {
    let out: Record<string, unknown> | undefined;
    jest.isolateModules(() => {
        jest.doMock(BINARIES_MODULE, () => ({ COLLECTOR_EGRESS_BINARIES: paths }));
        const mod = require('@/lib/agentic/openshell/gateway-policy') as {
            toGatewayPolicy: typeof toGatewayPolicy;
        };
        out = mod.toGatewayPolicy(collectorSandboxPolicy(BENCH)) as unknown as Record<string, unknown>;
    });
    jest.dontMock(BINARIES_MODULE);
    if (out === undefined) throw new Error('the gateway-policy module failed to load');
    return out;
}

/**
 * The authored fields the encoder drops, pinned by exact equality.
 *
 * This is no longer a defect list — it is the reason the translator exists. The
 * AUTHORED object is not the wire object, and these are the five differences:
 *
 *   networkPolicies          the proto wants `network_policies`, a MAP of named
 *                            rules each carrying `endpoints` and `binaries`.
 *   filesystem.rootReadOnly  the proto's `filesystem` carries a
 *   filesystem.scratchDir    `FilesystemPolicy` — `include_workdir`,
 *                            `read_only`, `read_write`.
 *   runAs                    the proto wants `process.run_as_user`.
 *   provider                 ours alone, and correctly absent from the wire —
 *                            it selects the endpoint set and is not a policy
 *                            field.
 *
 * EXACT equality, so this stays a statement about the authored shape rather
 * than a ceiling that could quietly grow. What it must NOT be read as is a
 * claim about what the gateway receives: that is the next case.
 */
const AUTHORED_SHAPE_IS_NOT_THE_WIRE: readonly string[] = [
    'filesystem.rootReadOnly',
    'filesystem.scratchDir',
    'networkPolicies',
    'provider',
    'runAs',
];

describe('the collector policy survives encoding to the vendored proto', () => {
    it('the AUTHORED object would lose five fields, which is why there is a translator', async () => {
        const T = await policyType();
        const authored = collectorSandboxPolicy(BENCH) as unknown as Record<string, unknown>;
        expect(lost(authored, T.toObject(T.fromObject(authored), AS_THE_TRANSPORT_DECODES)).sort()).toEqual(
            [...AUTHORED_SHAPE_IS_NOT_THE_WIRE].sort(),
        );
    });

    it('the TRANSLATED object loses NOTHING — the assertion #6157 asks for', async () => {
        const T = await policyType();
        const wire = toGatewayPolicy(collectorSandboxPolicy(BENCH)) as unknown as Record<string, unknown>;
        expect(lost(wire, T.toObject(T.fromObject(wire), AS_THE_TRANSPORT_DECODES))).toEqual([]);
    });

    it('the three containment properties now reach the gateway', async () => {
        /*
            The positive half, and the whole point of the fix. Each of these
            was discarded before the wire until #6157; `landlock` is the one
            that always arrived.

            `run_as_user` is asserted to be a NON-ROOT value rather than a
            literal, because the gateway refuses `root` outright — measured:
            "must be 'sandbox' or a numeric UID/GID in range [1, 4294967294]".
        */
        const T = await policyType();
        const wire = toGatewayPolicy(collectorSandboxPolicy(BENCH)) as unknown as Record<string, unknown>;
        const kept = T.toObject(T.fromObject(wire), AS_THE_TRANSPORT_DECODES) as {
            version?: number;
            filesystem?: { include_workdir?: boolean; read_only?: string[]; read_write?: string[] };
            landlock?: { compatibility?: string };
            process?: { run_as_user?: string };
        };
        expect({
            version: kept.version,
            rootIsReadOnly: kept.filesystem?.read_only,
            theOneWritablePath: kept.filesystem?.read_write,
            workdirWritable: kept.filesystem?.include_workdir ?? false,
            landlock: kept.landlock?.compatibility,
            userIsNotRoot: kept.process?.run_as_user !== undefined && kept.process.run_as_user !== 'root',
        }).toEqual({
            version: 1,
            rootIsReadOnly: ['/'],
            theOneWritablePath: ['/var/tmp/powerpipe'],
            workdirWritable: false,
            landlock: 'hard_requirement',
            userIsNotRoot: true,
        });
    });

    it('the network rule IS sent now, naming the measured dialer', async () => {
        /*
            FILLED 2026-12-08. This case asserted the opposite until then, and
            the inversion is the point: a rule carrying `endpoints` and no
            MATCHING `binaries` authorises nothing (#6151, measured), so while
            the dialer was unknown the honest encoding was to send no rule at
            all rather than 135 endpoints that read as enforced and permit
            nothing.

            The dialer is now measured — `/proc/net/tcp` polled for an outbound
            :443 socket, `/proc/<pid>/fd/*` walked to its holder, caught at
            SYN_SENT:

                exe=/usr/lib/postgresql/15/bin/postgres

            NOT `powerpipe`, which talks to a local database over a unix socket.
            That is why the list is asserted against the CONSTANT rather than a
            literal here: the one place the path is written is the leaf module
            whose docblock carries the measurement.
        */
        const T = await policyType();
        const wire = toGatewayPolicy(collectorSandboxPolicy(BENCH)) as unknown as Record<string, unknown>;
        const kept = T.toObject(T.fromObject(wire), AS_THE_TRANSPORT_DECODES) as {
            network_policies?: Record<string, { binaries?: { path?: string }[]; endpoints?: unknown[] }>;
        };
        const rules = Object.values(kept.network_policies ?? {});
        expect({
            onOurObject: 'network_policies' in wire,
            rulesOnTheWire: rules.length,
            binaries: rules[0]?.binaries?.map((b) => b.path),
            endpointsCarried: rules[0]?.endpoints?.length,
            // The thing that would silently re-break it: a non-empty list that
            // names something the image does not run.
            namesPowerpipe: (rules[0]?.binaries ?? []).some((b) => (b.path ?? '').endsWith('/powerpipe')),
        }).toEqual({
            onOurObject: true,
            rulesOnTheWire: 1,
            binaries: [...COLLECTOR_EGRESS_BINARIES],
            endpointsCarried: collectorSandboxPolicy(BENCH).networkPolicies.length,
            namesPowerpipe: false,
        });
    });

    it('once a binary IS named, the rule survives the proto with endpoints AND binaries', async () => {
        /*
            The SHAPE proof, independent of what the constant happens to hold.
            Mocking the leaf module keeps this case honest if the real list ever
            changes: the rule must arrive COMPLETE — nothing lost, both members
            present, every endpoint carried, and `enforcement` intact.

            `enforcement` is the one to watch. MEASURED on the live gateway
            2026-12-09 (#6151, 0.1b): on the L7 path an endpoint with the field
            OMITTED runs in AUDIT — a forbidden POST went through and was logged
            `ALLOWED`. So a dropped `enforcement` is not cosmetic; it is the
            difference between a policy that restricts and one that narrates.
        */
        const T = await policyType();
        const wire = translatedWithBinaries(['/usr/local/bin/probe']);
        const kept = T.toObject(T.fromObject(wire), AS_THE_TRANSPORT_DECODES) as {
            network_policies?: Record<
                string,
                {
                    name?: string;
                    endpoints?: { host?: string; port?: number; enforcement?: string }[];
                    binaries?: { path?: string }[];
                }
            >;
        };
        const rules = Object.values(kept.network_policies ?? {});
        const rule = rules[0];
        const authoredHosts = collectorSandboxPolicy(BENCH).networkPolicies.length;
        expect({
            losesNothing: lost(wire, kept),
            ruleCount: rules.length,
            ruleIsNamed: (rule?.name ?? '').length > 0,
            endpointsCarried: rule?.endpoints?.length,
            everyEndpointEnforces:
                rule?.endpoints?.every((e) => e.enforcement === 'NETWORK_ENFORCEMENT_MODE_ENFORCE') ?? false,
            everyEndpointHasAPort: rule?.endpoints?.every((e) => e.port === 443) ?? false,
            binaries: rule?.binaries?.map((b) => b.path),
        }).toEqual({
            losesNothing: [],
            ruleCount: 1,
            ruleIsNamed: true,
            endpointsCarried: authoredHosts,
            everyEndpointEnforces: true,
            everyEndpointHasAPort: true,
            binaries: ['/usr/local/bin/probe'],
        });
    });

    it('the one caller sends the TRANSLATION, never the authored object', () => {
        /*
            The seam. `SandboxSpec.policy` is `unknown` by decision (#4561), so
            a caller passing the authored object compiles and encodes to almost
            nothing — which is exactly what happened. No type can hold this, so
            the guard reads the one builder.

            Bound to the function BODY rather than matched against the whole
            file:
            a whole-file needle for `toGatewayPolicy(` is satisfied by the
            import line, and would stay green if the call site reverted.
        */
        const src = readFileSync(
            path.join(REPO_ROOT, 'src/app-layer/integrations/cloud-posture/sandboxed-collector-exec.ts'),
            'utf8',
        );
        const builder = functionBodyOf(src, 'transportFromEnv');
        expect({
            builderFound: builder.length > 0,
            sendsTheTranslation: /policy:\s*toGatewayPolicy\(\s*collectorSandboxPolicy\(/.test(builder),
            sendsTheAuthoredObject: /policy:\s*collectorSandboxPolicy\(/.test(builder),
        }).toEqual({ builderFound: true, sendsTheTranslation: true, sendsTheAuthoredObject: false });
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
});
