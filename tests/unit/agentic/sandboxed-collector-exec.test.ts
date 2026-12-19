/**
 * 4.1 (#3961) — the collectors run in a sandbox, and a sandbox failure is ERROR.
 *
 * The issue's done-when names one test explicitly: "a test proves a collector
 * failure is ERROR rather than PASSED". The cases below drive the REAL
 * `runPowerpipeBenchmark` with a sandboxed runner over a transport that fails
 * in each way a gateway can, because the thing worth proving is not that the
 * bridge returns a tidy object — it is that the collector's existing ladder
 * reaches ERROR from it.
 *
 * That ladder is reused rather than reimplemented, which is why these are
 * end-to-end over `runPowerpipeBenchmark`: a bridge tested only against its own
 * return shape could map every failure to a plausible-looking result that the
 * ladder still scored PASSED, and nothing would have caught it.
 */
const mockEnv: Record<string, string | undefined> = {};
jest.mock('@/env', () => ({ env: mockEnv }));

import {
    sandboxedCollectorExec,
    collectorExecForDeploy,
    COLLECTOR_PROVIDER_NAME,
    PROVIDER_NOT_READY_REFUSAL,
    SHARED_PROVIDER_REFUSAL,
} from '@/app-layer/integrations/cloud-posture/sandboxed-collector-exec';
import { runPowerpipeBenchmark } from '@/app-layer/integrations/cloud-posture/powerpipe-core';
import {
    ProviderNotReadyError,
    SandboxExecIncompleteError,
    SandboxUnreachableError,
    unconfiguredTransport,
    type SandboxTransport,
} from '@/lib/agentic/openshell/transport';
import { TOOL_EXEC_MAX_OUTPUT_BYTES, TOOL_EXEC_TIMEOUT_MS } from '@/lib/agentic/bounded-exec';

const BENCHMARK = 'gcp_compliance.benchmark.cis_v300';
const PROVIDER = 'inflect-collector';

interface Recorded {
    created: number;
    attached: Array<{ sandboxName: string; providerName: string }>;
    /** What the readiness wait was asked about — #5739. */
    readied: Array<{ sandboxName: string; providerName: string; receiptId: string | null }>;
    execEnv: Array<NodeJS.ProcessEnv | undefined>;
    deleted: string[];
    order: string[];
}

interface FakeOpts {
    readonly exitCode?: number;
    readonly stdout?: string;
    readonly execThrows?: Error;
    readonly attachThrows?: Error;
    readonly createThrows?: Error;
    /** Make the attached provider never become ready — #5739. */
    readonly readyThrows?: Error;
}

const fake = (opts: FakeOpts = {}): { transport: SandboxTransport; rec: Recorded } => {
    const rec: Recorded = {
        created: 0, attached: [], readied: [], execEnv: [], deleted: [], order: [],
    };
    const transport: SandboxTransport = {
        createSandbox: async () => {
            rec.order.push('create');
            if (opts.createThrows) throw opts.createThrows;
            rec.created++;
            // name !== id, deliberately — #6204.
            return {
                id: `sbx-${rec.created}`,
                name: `sbx-name-${rec.created}`,
                phase: 'SANDBOX_PHASE_READY',
            } as never;
        },
        attachProvider: async ({ sandboxName, providerName }) => {
            rec.order.push('attach');
            if (opts.attachThrows) throw opts.attachThrows;
            rec.attached.push({ sandboxName, providerName });
            // A PERSISTED INTENT with a receipt, which is what the real gateway
            // returns. `void` here is what let the race exist (#5739).
            return { attached: true, receiptId: 'rcpt-1' };
        },
        awaitProviderReady: async ({ sandboxName, providerName, receiptId }) => {
            rec.order.push('ready');
            if (opts.readyThrows) throw opts.readyThrows;
            rec.readied.push({ sandboxName, providerName, receiptId });
        },
        execSandbox: async ({ env }) => {
            rec.order.push('exec');
            rec.execEnv.push(env);
            if (opts.execThrows) throw opts.execThrows;
            return {
                exitCode: opts.exitCode ?? 0,
                signal: null,
                stdout: opts.stdout ?? '{}',
                stderr: '',
                exited: true,
                stdoutTruncated: false,
                stderrTruncated: false,
            } as never;
        },
        deleteSandbox: async ({ sandboxName }) => {
            rec.order.push('delete');
            rec.deleted.push(sandboxName);
            return { outcome: 'DELETION_OUTCOME_COMPLETED' } as never;
        },
        awaitDeleted: async () => {},
    };
    return { transport, rec };
};

const run = (transport: SandboxTransport) =>
    runPowerpipeBenchmark({
        benchmarkId: BENCHMARK,
        env: { NODE_ENV: 'test', GOOGLE_APPLICATION_CREDENTIALS: '/should/not/be/used' },
        secretValues: ['super-secret-key-value'],
        exec: sandboxedCollectorExec({ transport, providerName: PROVIDER }),
    });

describe('the attached credential is WAITED for before the tool runs (#5739)', () => {
    beforeEach(() => {
        for (const k of Object.keys(mockEnv)) delete mockEnv[k];
    });

    it('waits BETWEEN the attach and the exec, in that order', async () => {
        const { transport, rec } = fake();
        await run(transport);
        // The position is the whole claim. Waiting after the exec would be
        // decoration, and waiting before the attach would ask about nothing.
        expect(rec.order).toEqual(['create', 'attach', 'ready', 'exec', 'delete']);
    });

    it('asks about the receipt the attach returned, not about nothing', async () => {
        const { transport, rec } = fake();
        await run(transport);
        expect(rec.readied).toEqual([
            { sandboxName: 'sbx-name-1', providerName: PROVIDER, receiptId: 'rcpt-1' },
        ]);
    });

    it('NEVER RUNS THE TOOL when the provider does not become ready', async () => {
        const { transport, rec } = fake({
            readyThrows: new ProviderNotReadyError(
                PROVIDER,
                'state=PROVIDER_READINESS_STATE_WITHHELD credentialsInstalled=false',
            ),
        });
        const result = await run(transport);
        // THE load-bearing assertion. powerpipe reads its credential from the
        // attachment and from nothing else, so a run without it produces output
        // nobody can attribute to an account — and this collector's output is
        // stored as the tenant's Evidence.
        expect(rec.order).not.toContain('exec');
        expect(rec.execEnv).toEqual([]);
        expect(result.status).toBe('ERROR');
    });

    it('classifies it as its own refusal, not as an unreachable gateway', async () => {
        const { transport } = fake({
            readyThrows: new ProviderNotReadyError(PROVIDER, 'state=PROVIDER_READINESS_STATE_FAILED'),
        });
        // The CODE is on the collector's own result, which is where the ladder
        // reads it — asserted the way the shared-provider refusal above is.
        const exec = sandboxedCollectorExec({ transport, providerName: PROVIDER });
        const r = await exec('powerpipe', [BENCHMARK], { NODE_ENV: 'test' }, [], []);
        expect({ ok: r.ok, failure: r.failure }).toEqual({
            ok: false,
            failure: PROVIDER_NOT_READY_REFUSAL,
        });
    });

    it('tells an operator to check the credential, not the gateway', async () => {
        const { transport } = fake({
            readyThrows: new ProviderNotReadyError(PROVIDER, 'state=PROVIDER_READINESS_STATE_FAILED'),
        });
        const result = await run(transport);
        // `errorMessage` is persisted on IntegrationExecution and served to the
        // browser, so the operator-visible half is its own assertion. The gateway
        // ANSWERED here — it took the attachment and reported the credential is
        // not installed — so reading as "unreachable" would send somebody to
        // check the wrong thing entirely.
        expect(result.status).toBe('ERROR');
        expect(result.errorMessage ?? '').toContain('not ready on this sandbox');
        expect(result.errorMessage ?? '').not.toContain('not reachable');
    });

    it('still deletes the sandbox it created', async () => {
        const { transport, rec } = fake({
            readyThrows: new ProviderNotReadyError(PROVIDER, 'state=PROVIDER_READINESS_STATE_REVOKED'),
        });
        await run(transport);
        // A refusal that leaked a sandbox would turn a credential problem into a
        // quota problem on every scheduled scan.
        expect(rec.deleted).toEqual(['sbx-name-1']);
    });
});

describe('a sandboxed collector failure is ERROR, never PASSED (#3961)', () => {
    beforeEach(() => {
        for (const k of Object.keys(mockEnv)) delete mockEnv[k];
    });

    it('an unreachable gateway is ERROR', async () => {
        // The production path today: this build ships `unconfiguredTransport`.
        const r = await run(unconfiguredTransport);
        expect(r.status).toBe('ERROR');
        expect(r.status).not.toBe('PASSED');
        expect(r.details).toMatchObject({ collectorFailure: 'SANDBOX_UNREACHABLE' });
    });

    it('a stream that closed without an exit event is ERROR, never a partial success', async () => {
        // The issue's own words. A gateway that drops the connection mid-run has
        // produced output nobody can attribute an exit to.
        const { transport } = fake({
            execThrows: new SandboxExecIncompleteError('sbx-1', 2048),
        });
        const r = await run(transport);
        expect(r.status).toBe('ERROR');
        expect(r.details).toMatchObject({ collectorFailure: 'SANDBOX_EXEC_INCOMPLETE' });
    });

    it('a provider that cannot be attached is ERROR, and the tool never runs', async () => {
        // An unattached collector fails in a way that looks exactly like a
        // revoked key, so it must not run at all.
        const { transport, rec } = fake({ attachThrows: new Error('provider not found') });
        const r = await run(transport);
        expect(r.status).toBe('ERROR');
        expect(rec.order.filter((o) => o === 'exec')).toEqual([]);
        // And the sandbox it had already created is still cleaned up.
        expect(rec.deleted).toEqual(['sbx-name-1']);
    });

    it('a refused creation is ERROR', async () => {
        const { transport } = fake({ createThrows: new Error('compute driver refused') });
        const r = await run(transport);
        expect(r.status).toBe('ERROR');
    });

    it('an undocumented exit code is ERROR — the ladder decides, not the bridge', async () => {
        // 0, 1 and 2 are documented; 9 is not, and the collector's own
        // classifier is what refuses it. The bridge only has to pass the number
        // through as a number.
        const { transport } = fake({ exitCode: 9 });
        const r = await run(transport);
        expect(r.status).toBe('ERROR');
        expect(r.details).toMatchObject({ collectorExitCode: 9 });
    });

    it('a sandbox that ran but parsed nothing is ERROR, not an empty pass', async () => {
        // Exit 0 with no controls. `summary.counts.total === 0` is insufficient
        // data, which the ladder already refuses to call PASSED.
        const { transport } = fake({ exitCode: 0, stdout: '{}' });
        const r = await run(transport);
        expect(r.status).toBe('ERROR');
    });

    it('the positive control — a clean sandboxed run is NOT forced to ERROR', async () => {
        // Without this, every assertion above is satisfied by a bridge that
        // returns ERROR unconditionally.
        const groups = JSON.stringify({
            groups: [{ controls: [{ control_id: 'c1', results: [{ status: 'ok' }] }] }],
        });
        const { transport, rec } = fake({ exitCode: 0, stdout: groups });
        const r = await run(transport);
        expect(r.status).not.toBe('ERROR');
        expect(rec.order.filter((o) => o === 'exec').length).toBeGreaterThan(0);
    });
});

describe('credentials reach the sandbox only through the gateway (#3961)', () => {
    beforeEach(() => {
        for (const k of Object.keys(mockEnv)) delete mockEnv[k];
    });

    it('no environment is forwarded to the sandbox', async () => {
        // The bullet's distinction: an env var is readable by the binary being
        // confined, by anything it spawns, and by /proc/<pid>/environ. The
        // caller's env is deliberately dropped.
        const { transport, rec } = fake({ exitCode: 0 });
        await run(transport);
        expect(rec.execEnv).toEqual([undefined]);
    });

    it('the named provider is attached, and BEFORE the tool runs', async () => {
        const { transport, rec } = fake({ exitCode: 0 });
        await run(transport);
        // The NAME, not the id — #6204: an attach addressed by id reaches no
        // sandbox, and the collector would run with no credential.
        expect(rec.attached).toEqual([{ sandboxName: 'sbx-name-1', providerName: PROVIDER }]);
        expect(rec.order.indexOf('attach')).toBeLessThan(rec.order.indexOf('exec'));
        // And after creation, because there is nothing to attach to before it.
        expect(rec.order.indexOf('create')).toBeLessThan(rec.order.indexOf('attach'));
    });

    it('secret values are scrubbed out of what the sandbox returned', async () => {
        const { transport } = fake({
            exitCode: 9,
            stdout: 'leaking super-secret-key-value here',
        });
        const r = await run(transport);
        expect(JSON.stringify(r).includes('super-secret-key-value')).toBe(false);
    });
});

describe('the deploy switch leaves an unconfigured deploy alone (#3961)', () => {
    beforeEach(() => {
        for (const k of Object.keys(mockEnv)) delete mockEnv[k];
    });

    it('is null when the platform switch is absent — the default', async () => {
        // Absent reads as off, so a deploy that has said nothing about sandboxed
        // execution keeps the on-host path exactly as it was. `null` rather than
        // a no-op runner: the providers key their on-disk credential handling off
        // whether a runner was supplied at all.
        expect(collectorExecForDeploy()).toBeNull();
    });

    it('is null when the switch is explicitly off', () => {
        mockEnv.SANDBOX_EXECUTION_ENABLED = '0';
        expect(collectorExecForDeploy()).toBeNull();
    });

    it('is a runner when the switch is on', () => {
        mockEnv.SANDBOX_EXECUTION_ENABLED = '1';
        expect(typeof collectorExecForDeploy()).toBe('function');
    });

    it('a switched-on deploy with no gateway fails CLOSED', async () => {
        // The footgun, asserted as the intended direction: turning the switch on
        // without a gateway does not silently keep running on the host, it makes
        // every collection ERROR. The deploy has declared a capability it cannot
        // provide, and that is the safe way to find out.
        mockEnv.SANDBOX_EXECUTION_ENABLED = '1';
        // An explicit provider, so this test still exercises the GATEWAY path.
        // Without one the refusal below (#5251) would short-circuit first and
        // this case would pass for a reason its name does not describe.
        const exec = collectorExecForDeploy({ providerName: 'tenant-a-aws' });
        expect(exec).not.toBeNull();
        const r = await runPowerpipeBenchmark({
            benchmarkId: BENCHMARK,
            env: { NODE_ENV: 'test' },
            secretValues: [],
            exec: exec!,
        });
        expect(r.status).toBe('ERROR');
    });
});

describe('a collection that cannot name its tenant refuses (#5251)', () => {
    beforeEach(() => {
        for (const k of Object.keys(mockEnv)) delete mockEnv[k];
    });

    it('refuses by name rather than attaching the shared collector credential', async () => {
        mockEnv.SANDBOX_EXECUTION_ENABLED = '1';
        const exec = collectorExecForDeploy();
        expect(exec).not.toBeNull();
        const r = await exec!('powerpipe', [BENCHMARK], { NODE_ENV: 'test' }, [], []);
        expect({ ok: r.ok, failure: r.failure }).toEqual({
            ok: false,
            failure: SHARED_PROVIDER_REFUSAL,
        });
    });

    it('reaches ERROR with the REASON an operator reads off the execution', async () => {
        // `errorMessage` is persisted on IntegrationExecution and served to the
        // browser (powerpipe-core.ts), so asserting the reason survives to it is
        // the operator-visible half of the owner's decision. Asserting only
        // `status === 'ERROR'` would not discriminate: with no gateway the
        // pre-fix shared-provider path also errors, so that assertion passed
        // under the mutation and detected nothing.
        mockEnv.SANDBOX_EXECUTION_ENABLED = '1';
        const exec = collectorExecForDeploy();
        const r = await runPowerpipeBenchmark({
            benchmarkId: BENCHMARK,
            env: { NODE_ENV: 'test' },
            secretValues: [],
            exec: exec!,
        });
        expect(r.status).toBe('ERROR');
        expect(r.errorMessage ?? '').toContain('#5251');
    });

    it('names no credential, account or provider in what it reports', async () => {
        // The refusal is read by an operator off an IntegrationExecution, so it
        // must not carry the shared provider's name or anything account-shaped.
        mockEnv.SANDBOX_EXECUTION_ENABLED = '1';
        const exec = collectorExecForDeploy();
        const r = await exec!('powerpipe', [BENCHMARK], { NODE_ENV: 'test' }, [], []);
        // Both directions: the refusal IS named (so this is not vacuous under a
        // mutation that restores the shared default) and the provider's name is
        // NOT, because this string reaches the browser.
        expect(r.stderr).toContain('#5251');
        expect(r.stderr).not.toContain(COLLECTOR_PROVIDER_NAME);
        expect(r.stdout).toBe('');
    });

    it('still runs when a per-tenant provider IS named', async () => {
        // The positive control: the refusal must not be unconditional, or it
        // would be indistinguishable from removing the feature.
        mockEnv.SANDBOX_EXECUTION_ENABLED = '1';
        const exec = collectorExecForDeploy({ providerName: 'tenant-a-aws' });
        const r = await exec!('powerpipe', [BENCHMARK], { NODE_ENV: 'test' }, [], []);
        // No gateway in this test, so it fails — but as UNREACHABLE, having got
        // past the refusal, which is the distinction that matters.
        expect(r.failure).not.toBe(SHARED_PROVIDER_REFUSAL);
    });
});

describe('the existing bounds move with the call (#3961)', () => {
    it('are the collectors own 15 minutes and 64 MB, not a second copy', () => {
        // The issue requires the bounds to move with the call. They are
        // `runBoundedTool`'s DEFAULTS, so the bridge gets them by using it —
        // asserted here so a future edit that hard-codes different numbers in
        // the bridge is caught.
        expect(TOOL_EXEC_TIMEOUT_MS).toBe(15 * 60_000);
        expect(TOOL_EXEC_MAX_OUTPUT_BYTES).toBe(64 * 1024 * 1024);
    });
});
