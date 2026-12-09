/**
 * The ready-to-run procedure for proving the collector's egress allowlist — #6157.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT IS LEFT TO PROVE, AND WHY IT NEEDS A GATEWAY
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * #6157's last box: *"Only then is the 135-endpoint allowlist meaningful end to
 * end."* Three of its four boxes are closed offline — the policy now reaches
 * the gateway in the proto's own shape (#6175), a round-trip test holds it
 * against the vendored proto, and `COLLECTOR_EGRESS_BINARIES` names the dialer
 * somebody measured (#6193). What none of that can show is whether the gateway
 * GRANTS the 135 endpoints, because:
 *
 *   - `openshell-prover` proves a policy is CONTAINED WITHIN a boundary, and a
 *     policy that authorises nothing is trivially within any boundary — which
 *     is why a clean `within_boundary` verdict never contradicted a policy the
 *     gateway would have refused;
 *   - the round-trip test proves the BYTES survive translation, not that the
 *     supervisor acts on them;
 *   - `deploy/collector/smoke.sh` runs the image the way the sandbox does and
 *     proves every stage is LOCAL — `--network none`, no credentials, 589
 *     foreign tables, 1,855 benchmarks. It says so itself: "the only thing that
 *     ever needs a cloud identity is a benchmark's own queries, which this test
 *     does not run." Those queries are the only thing that dials.
 *
 * So the remaining question is a measurement against a running gateway, and
 * this script exists to make that sitting SHORT: it emits the exact policies,
 * in both vocabularies, with the discriminator fixed BEFORE the run.
 *
 *     npm run openshell:egress-proof
 *     npm run openshell:egress-proof -- --provider gcp
 *     npm run openshell:egress-proof -- --out /tmp/proof     # write the files
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS SCRIPT DRIVES NOTHING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * It would be easy to add `--run`, build the transport from
 * `SANDBOX_RUNTIME_*` and create the sandbox here. Deliberately not done: a
 * gRPC driver written without a gateway to exercise it against is the one
 * thing that could waste the window it exists to save. Everything here is
 * exercisable offline and in CI, and the sitting drives the gateway with its
 * own CLI or with the product's collector path, both of which already work.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE TWO VOCABULARIES ARE NOT INTERCHANGEABLE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The product sends its policy over gRPC, where the loader runs `keepCase:
 * true` and the fields are the proto's. A person authoring YAML for the CLI
 * writes a DIFFERENT vocabulary for the same policy:
 *
 *   wire (proto)                        authored (YAML)
 *   filesystem                          filesystem_policy
 *   NETWORK_ENFORCEMENT_MODE_ENFORCE    enforce
 *   process.run_as_user                 process.run_as_user   (same)
 *
 * A sitting that pastes the wire shape into the CLI is testing a policy whose
 * filesystem block the CLI does not recognise — and `protobufjs` dropping an
 * unrecognised field silently is exactly how #6157 happened in the first
 * place. So both forms are printed, each labelled with the surface it belongs
 * to, and `tests/guards/collector-egress-proof.test.ts` holds the authored
 * form to the same endpoint and binary sets as the wire form.
 *
 * @module scripts/openshell-egress-proof
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import {
    COLLECTOR_PROVIDERS,
    collectorSandboxPolicy,
    type CollectorProvider,
} from '../src/lib/agentic/openshell/collector-policy';
import {
    egressRuleName,
    toGatewayPolicy,
    type GatewaySandboxPolicy,
} from '../src/lib/agentic/openshell/gateway-policy';

/**
 * The benchmark each provider's policy is derived from.
 *
 * The same ids `deploy/collector/smoke.sh` asserts the image can serve, so the
 * policy under test and the image under test are about the same collection.
 */
export const PROOF_BENCHMARK: Readonly<Record<CollectorProvider, string>> = {
    aws: 'aws_compliance.benchmark.soc_2',
    gcp: 'gcp_compliance.benchmark.cis_v300',
    azure: 'azure_compliance.benchmark.cis_v300',
};

/** The three policies the sitting runs, and what each one isolates. */
export type ProofVariant = 'control' | 'no-binaries' | 'drop-endpoint';

export interface ProofPolicies {
    /** EXACTLY what the product sends. Asserted equal to it by the guard. */
    readonly control: GatewaySandboxPolicy;
    /** Control, with the rule's `binaries` emptied and nothing else changed. */
    readonly noBinaries: GatewaySandboxPolicy;
    /** Control, with ONE endpoint removed and nothing else changed. */
    readonly dropEndpoint: GatewaySandboxPolicy;
    /** The host `dropEndpoint` removes — the one the probe query reaches. */
    readonly droppedHost: string;
    readonly ruleName: string;
}

/**
 * The credential endpoint each provider reaches on EVERY authenticated call.
 *
 * This is what makes the `drop-endpoint` variant a control rather than a
 * coin-toss: an endpoint the probe query never dials would be removed, both
 * runs would look identical, and the honest reading of that — "the endpoint
 * list does nothing" — would be wrong. Each of these is the token or
 * credential endpoint the SDK contacts before any service call, so it is
 * reached whatever the benchmark happens to query.
 */
export const PROBE_HOST_PREFIX: Readonly<Record<CollectorProvider, string>> = {
    aws: 'sts.',
    gcp: 'oauth2.googleapis.com',
    azure: 'login.microsoftonline.com',
};

/**
 * The host the `drop-endpoint` variant removes.
 *
 * REFUSES rather than falling back to the first endpoint. A fallback was the
 * first version of this and it was wrong in a way the aws policy hid: for gcp
 * it chose `accessapproval.googleapis.com`, a host no benchmark query dials,
 * so the variant would have been a no-op presented as a control. A procedure
 * whose negative control silently proves nothing is worse than one that stops.
 *
 * `override` is the escape hatch, and it is validated against the policy — an
 * operator may know which host their query hits better than this table does,
 * but naming one the policy does not list would make the variant a no-op by a
 * different route.
 */
export function probeHost(
    policy: GatewaySandboxPolicy,
    ruleName: string,
    provider: CollectorProvider,
    override?: string,
): string {
    const endpoints = policy.network_policies?.[ruleName]?.endpoints ?? [];
    if (endpoints.length === 0) throw new Error('the control policy carries no endpoints');
    const hosts = endpoints.map((e) => e.host);

    if (override !== undefined) {
        if (!hosts.includes(override)) {
            throw new Error(
                `--probe-host ${override} is not in the ${ruleName} allowlist, so dropping it `
                    + 'would change nothing the probe can observe',
            );
        }
        return override;
    }

    const prefix = PROBE_HOST_PREFIX[provider];
    const found = hosts.find((h) => h.startsWith(prefix));
    if (found === undefined) {
        throw new Error(
            `no endpoint starting ${prefix} is in the ${ruleName} allowlist, so there is no host `
                + 'the probe certainly dials; name one with --probe-host <host> after checking '
                + 'which endpoint the benchmark query reaches',
        );
    }
    return found;
}

/**
 * Build the three policies from the product's own composition.
 *
 * Each variant differs from the control by exactly ONE term. That is not
 * tidiness: 0.1b was unmeasurable for three days because the policies it was
 * filed with differed in `enforcement` while ALSO all lacking `binaries`, so
 * the term that decided the outcome was not the term under test (#6151).
 */
export function egressProofPolicies(benchmarkId: string, probeHostOverride?: string): ProofPolicies {
    const authored = collectorSandboxPolicy(benchmarkId);
    const control = toGatewayPolicy(authored);
    const ruleName = egressRuleName(authored.provider);
    const rule = control.network_policies?.[ruleName];
    if (!rule) throw new Error(`the control policy carries no rule named ${ruleName}`);

    const droppedHost = probeHost(control, ruleName, authored.provider, probeHostOverride);

    return {
        control,
        ruleName,
        droppedHost,
        noBinaries: {
            ...control,
            network_policies: { [ruleName]: { ...rule, binaries: [] } },
        },
        dropEndpoint: {
            ...control,
            network_policies: {
                [ruleName]: { ...rule, endpoints: rule.endpoints.filter((e) => e.host !== droppedHost) },
            },
        },
    };
}

/**
 * The same policy in the vocabulary a person authors for the CLI.
 *
 * Only the names and the enum spelling change; the endpoint and binary SETS are
 * the wire form's, which is what the guard holds.
 */
export function toAuthoredPolicy(policy: GatewaySandboxPolicy): Record<string, unknown> {
    const rules = Object.entries(policy.network_policies ?? {}).map(([name, rule]) => [
        name,
        {
            endpoints: rule.endpoints.map((e) => ({
                host: e.host,
                port: e.port,
                // `enforce`, never the proto's enum: see the vocabulary note above.
                enforcement: 'enforce',
            })),
            binaries: rule.binaries.map((b) => ({ path: b.path })),
        },
    ]);
    return {
        version: policy.version,
        filesystem_policy: {
            include_workdir: policy.filesystem.include_workdir,
            read_only: policy.filesystem.read_only,
            read_write: policy.filesystem.read_write,
        },
        landlock: { compatibility: policy.landlock.compatibility },
        process: { run_as_user: policy.process.run_as_user },
        ...(rules.length > 0 ? { network_policies: Object.fromEntries(rules) } : {}),
    };
}

const VARIANT_OF: Readonly<Record<ProofVariant, keyof ProofPolicies>> = {
    'control': 'control',
    'no-binaries': 'noBinaries',
    'drop-endpoint': 'dropEndpoint',
};

export const VARIANT_ISOLATES: Readonly<Record<ProofVariant, string>> = {
    'control': 'the policy the product actually sends — every listed endpoint must be ALLOWED',
    'no-binaries': 'the BINARY term: with it emptied, every connection must be refused, listed endpoints included (#6151)',
    'drop-endpoint': 'the ENDPOINT term: the removed host must be refused while the others stay ALLOWED',
};

function main(): void {
    const argv = process.argv.slice(2);
    const arg = (name: string): string | undefined => {
        const i = argv.indexOf(`--${name}`);
        return i >= 0 ? argv[i + 1] : undefined;
    };
    const providerArg = (arg('provider') ?? 'aws') as CollectorProvider;
    if (!COLLECTOR_PROVIDERS.includes(providerArg)) {
        console.error(`unknown provider ${providerArg}; one of ${COLLECTOR_PROVIDERS.join(', ')}`);
        process.exit(2);
    }
    const outDir = arg('out');
    const benchmarkId = PROOF_BENCHMARK[providerArg];
    let p;
    try {
        p = egressProofPolicies(benchmarkId, arg('probe-host'));
    } catch (err) {
        console.error(`  REFUSED: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(2);
    }
    const count = p.control.network_policies?.[p.ruleName]?.endpoints.length ?? 0;
    const binaries = p.control.network_policies?.[p.ruleName]?.binaries.map((b) => b.path) ?? [];

    console.log(`openshell:egress-proof — ${providerArg}, ${benchmarkId}`);
    console.log(`  rule ${p.ruleName}: ${count} endpoints, binaries ${binaries.join(', ') || 'NONE'}`);
    console.log(`  probe host (dropped by the endpoint control): ${p.droppedHost}\n`);

    for (const variant of Object.keys(VARIANT_OF) as ProofVariant[]) {
        const policy = p[VARIANT_OF[variant]] as GatewaySandboxPolicy;
        const rule = policy.network_policies?.[p.ruleName];
        console.log(`  ${variant.padEnd(13)} endpoints=${rule?.endpoints.length ?? 0} binaries=${rule?.binaries.length ?? 0}`);
        console.log(`                ${VARIANT_ISOLATES[variant]}`);
        if (outDir !== undefined) {
            fs.mkdirSync(outDir, { recursive: true });
            const wire = path.join(outDir, `${providerArg}-${variant}.wire.json`);
            const authored = path.join(outDir, `${providerArg}-${variant}.authored.yaml`);
            fs.writeFileSync(wire, `${JSON.stringify(policy, null, 2)}\n`);
            fs.writeFileSync(authored, yaml.dump(toAuthoredPolicy(policy), { lineWidth: 100 }));
            console.log(`                wrote ${wire}`);
            console.log(`                wrote ${authored}`);
        }
    }

    if (outDir === undefined) {
        console.log('\n  --out <dir> writes each variant in both vocabularies.');
    }
    console.log('\n  THE DISCRIMINATOR IS THE GATEWAY LOG, NOT THE QUERY\'S EXIT STATUS.');
    console.log('    openshell logs <sandbox> --since 5m --source sandbox');
    console.log('  Policy events are INFO-level, so `--level warn` hides the lines that answer this.');
    console.log('  Expect NET:OPEN … ALLOWED <binary> -> <host>:443 [policy:' + p.ruleName + '].');
    console.log('\n  The probe needs credentials only to make the SDK dial: invalid static');
    console.log('  values are enough, because the dial happens before the service refuses them.');
    console.log('  Generate them in the shell; never commit a credential-shaped string');
    console.log('  (deploy/collector/smoke.sh carries that scar).');
    console.log('\n  Procedure: deploy/openshell/README.md, "Proving the collector\'s egress allowlist".');
}

if (process.argv[1] && process.argv[1].includes('openshell-egress-proof')) main();
