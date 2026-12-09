/**
 * The egress-proof procedure stays the PRODUCT's policy — #6157.
 *
 * ─── What this guard is for ─────────────────────────────────────────
 *
 * `scripts/openshell-egress-proof.ts` emits the policies a gateway sitting
 * will run, so #6157's last box — "the 135-endpoint allowlist meaningful end
 * to end" — becomes a short measurement rather than a debugging session. A
 * procedure written in prose rots the moment an endpoint is added or the
 * dialer's path moves, and a rotted procedure is worse than none: it spends
 * the window proving something about a policy the product no longer sends.
 *
 * So the control variant is asserted to BE what `transportFromEnv` sends, and
 * each negative control is asserted to differ from it by exactly ONE term.
 *
 * ─── Why "exactly one term" is the property, not tidiness ───────────
 *
 * 0.1b was unmeasurable for three days (#6151) because the three policies it
 * was filed with differed in `enforcement` while ALSO all lacking `binaries`.
 * Every one denied uniformly, so the variable under test was not the variable
 * that decided the outcome, and the run produced a confident wrong reading.
 * A variant that differs in two places cannot attribute what it observes.
 *
 * ─── And the two vocabularies ───────────────────────────────────────
 *
 * The product's policy travels over gRPC in the proto's field names; a person
 * authoring YAML for the CLI writes different ones for the same policy
 * (`filesystem` vs `filesystem_policy`, the enum vs `enforce`). Pasting one
 * into the other surface silently drops what it does not recognise — which is
 * how #6157 happened. Both forms are held here to the same endpoint and
 * binary sets, so the sitting cannot test a policy that means something else.
 */
import {
    COLLECTOR_PROVIDERS,
    collectorSandboxPolicy,
} from '@/lib/agentic/openshell/collector-policy';
import { egressRuleName, toGatewayPolicy } from '@/lib/agentic/openshell/gateway-policy';
import {
    PROBE_HOST_PREFIX,
    PROOF_BENCHMARK,
    VARIANT_ISOLATES,
    egressProofPolicies,
    probeHost,
    toAuthoredPolicy,
} from '../../scripts/openshell-egress-proof';

const AWS = PROOF_BENCHMARK.aws;

describe('the control variant IS what the product sends', () => {
    it('equals toGatewayPolicy(collectorSandboxPolicy(...)) for every provider', () => {
        // The anti-drift property. `transportFromEnv` composes its policy with
        // exactly these two calls, so a policy change reaches the procedure
        // without anybody editing the procedure.
        const mismatched = COLLECTOR_PROVIDERS.filter((provider) => {
            const benchmarkId = PROOF_BENCHMARK[provider];
            const expected = toGatewayPolicy(collectorSandboxPolicy(benchmarkId));
            return JSON.stringify(egressProofPolicies(benchmarkId).control) !== JSON.stringify(expected);
        });
        expect(mismatched).toEqual([]);
    });

    it('carries the endpoints and the measured dialer, not an empty rule', () => {
        // A rule with endpoints and no binaries authorises NOTHING (#6151), so
        // a control that had lost its binaries would make the whole sitting
        // read as a denial and prove the opposite of what it set out to.
        const p = egressProofPolicies(AWS);
        const rule = p.control.network_policies?.[p.ruleName];
        expect(rule).toBeDefined();
        expect((rule?.endpoints.length ?? 0) > 100).toBe(true);
        expect(rule?.binaries.length).toBe(1);
    });
});

describe('each negative control differs by exactly one term', () => {
    const p = () => egressProofPolicies(AWS);

    /** Everything about a policy except the one rule under test. */
    const frame = (policy: ReturnType<typeof egressProofPolicies>['control']) => ({
        version: policy.version,
        filesystem: policy.filesystem,
        landlock: policy.landlock,
        process: policy.process,
        ruleNames: Object.keys(policy.network_policies ?? {}).sort(),
    });

    it('no-binaries changes the binaries and NOTHING else', () => {
        const { control, noBinaries, ruleName } = p();
        expect(frame(noBinaries)).toEqual(frame(control));
        expect(noBinaries.network_policies?.[ruleName]?.endpoints)
            .toEqual(control.network_policies?.[ruleName]?.endpoints);
        expect(noBinaries.network_policies?.[ruleName]?.binaries).toEqual([]);
    });

    it('drop-endpoint removes one host and NOTHING else', () => {
        const { control, dropEndpoint, droppedHost, ruleName } = p();
        expect(frame(dropEndpoint)).toEqual(frame(control));
        expect(dropEndpoint.network_policies?.[ruleName]?.binaries)
            .toEqual(control.network_policies?.[ruleName]?.binaries);
        const before = control.network_policies?.[ruleName]?.endpoints ?? [];
        const after = dropEndpoint.network_policies?.[ruleName]?.endpoints ?? [];
        expect(after.length).toBe(before.length - 1);
        expect(after.map((e) => e.host)).toEqual(
            before.map((e) => e.host).filter((h) => h !== droppedHost),
        );
    });

    it('the dropped host is one the control actually lists', () => {
        // A variant that removed a host the policy never had would be byte-equal
        // to the control, and the sitting would compare a policy with itself.
        const { control, droppedHost, ruleName } = p();
        expect(control.network_policies?.[ruleName]?.endpoints.map((e) => e.host))
            .toContain(droppedHost);
    });

    it('names what each variant isolates, so the sitting is not left to infer it', () => {
        expect(Object.keys(VARIANT_ISOLATES).sort()).toEqual(
            ['control', 'drop-endpoint', 'no-binaries'],
        );
        const silent = Object.entries(VARIANT_ISOLATES).filter(([, why]) => why.length < 30);
        expect(silent).toEqual([]);
    });
});

describe('probeHost cannot produce a no-op variant', () => {
    const synthetic = (hosts: readonly string[]) => ({
        version: 1 as const,
        filesystem: { include_workdir: false, read_only: ['/'], read_write: ['/tmp'] },
        landlock: { compatibility: 'hard_requirement' },
        process: { run_as_user: '65532' },
        network_policies: {
            r: {
                name: 'r',
                endpoints: hosts.map((host) => ({
                    host,
                    port: 443,
                    enforcement: 'NETWORK_ENFORCEMENT_MODE_ENFORCE' as const,
                })),
                binaries: [{ path: '/bin/x' }],
            },
        },
    });

    it('picks the credential endpoint every authenticated call reaches', () => {
        // Per provider, because the aws answer did not generalise: the first
        // version preferred `sts.` with a fallback to endpoints[0], which for
        // gcp chose `accessapproval.googleapis.com` — a host no benchmark query
        // dials, making the negative control a no-op dressed as a control.
        const wrong = COLLECTOR_PROVIDERS.filter((provider) => {
            const p = egressProofPolicies(PROOF_BENCHMARK[provider]);
            return !p.droppedHost.startsWith(PROBE_HOST_PREFIX[provider]);
        });
        expect(wrong).toEqual([]);
    });

    it('every provider HAS such an endpoint in its allowlist', () => {
        // If one ever stops carrying it the script refuses rather than guessing,
        // and this is the test that says so before an operator meets it.
        const missing = COLLECTOR_PROVIDERS.filter((provider) => {
            const p = egressProofPolicies(PROOF_BENCHMARK[provider]);
            const hosts = p.control.network_policies?.[p.ruleName]?.endpoints.map((e) => e.host) ?? [];
            return !hosts.some((h) => h.startsWith(PROBE_HOST_PREFIX[provider]));
        });
        expect(missing).toEqual([]);
    });

    it('REFUSES rather than falling back when no credential endpoint is listed', () => {
        expect(() => probeHost(synthetic(['a.example', 'b.example']), 'r', 'aws'))
            .toThrow(/no endpoint starting sts\./);
    });

    it('REFUSES a policy with no endpoints rather than returning nothing', () => {
        expect(() => probeHost(synthetic([]), 'r', 'aws')).toThrow(/no endpoints/);
    });

    it('accepts an override, but only one the policy actually lists', () => {
        const policy = synthetic(['a.example', 'b.example']);
        expect(probeHost(policy, 'r', 'aws', 'b.example')).toBe('b.example');
        // An override the policy does not list would be a no-op by another route.
        expect(() => probeHost(policy, 'r', 'aws', 'not-listed.example'))
            .toThrow(/not in the r allowlist/);
    });
});

describe('the authored form is the same policy in the CLI vocabulary', () => {
    it('uses the authored field names and NOT the proto ones', () => {
        const authored = toAuthoredPolicy(egressProofPolicies(AWS).control);
        expect(Object.keys(authored)).toContain('filesystem_policy');
        expect(Object.keys(authored)).not.toContain('filesystem');
    });

    it('spells enforcement the way the CLI does, not the way the wire does', () => {
        const { control, ruleName } = egressProofPolicies(AWS);
        const authored = toAuthoredPolicy(control) as {
            network_policies: Record<string, { endpoints: { enforcement: string }[] }>;
        };
        const spellings = [...new Set(authored.network_policies[ruleName].endpoints.map((e) => e.enforcement))];
        expect(spellings).toEqual(['enforce']);
        // And the wire form keeps the enum, so the two have not been collapsed.
        const wire = [...new Set(control.network_policies?.[ruleName]?.endpoints.map((e) => e.enforcement))];
        expect(wire).toEqual(['NETWORK_ENFORCEMENT_MODE_ENFORCE']);
    });

    it('carries the same endpoint and binary SETS as the wire form', () => {
        // The names may differ; what the policy PERMITS may not.
        const { control, ruleName } = egressProofPolicies(AWS);
        const authored = toAuthoredPolicy(control) as {
            network_policies: Record<string, { endpoints: { host: string }[]; binaries: { path: string }[] }>;
        };
        expect(authored.network_policies[ruleName].endpoints.map((e) => e.host))
            .toEqual(control.network_policies?.[ruleName]?.endpoints.map((e) => e.host));
        expect(authored.network_policies[ruleName].binaries.map((b) => b.path))
            .toEqual(control.network_policies?.[ruleName]?.binaries.map((b) => b.path));
    });

    it('keeps the rule name an operator will see in `openshell policy get`', () => {
        const authored = toAuthoredPolicy(egressProofPolicies(AWS).control) as {
            network_policies: Record<string, unknown>;
        };
        expect(Object.keys(authored.network_policies)).toEqual([egressRuleName('aws')]);
    });
});
