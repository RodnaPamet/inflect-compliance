/**
 * RUN THE POWERPIPE COLLECTORS IN A SANDBOX — 4.1 (#3961).
 *
 * The collectors `execFile` a third-party binary while holding cloud
 * credentials. This is the bridge that moves that execution into an OpenShell
 * sandbox, and it is deliberately thin: every piece it needs already exists,
 * and reusing them rather than reimplementing is the point.
 *
 *   `runBoundedTool`            the 15-minute deadline and the 64 MB cap, which
 *                               are already its defaults — so "the bounds move
 *                               with the call" is satisfied by using it rather
 *                               than by copying two constants
 *   `openShellToolExecutor`     the sandbox lifecycle, and it already shapes its
 *                               result for `describeChildExit`
 *   `toGatewayPolicy`           the authored policy in the gateway's own shape
 *   `collectorSandboxPolicy`    4.1's policy: every endpoint enforcing, landlock
 *                               hard_requirement, read-only root, non-root user
 *   `childExitFromCliResult`    the collectors' existing fail-closed classifier
 *
 * ═══ WHY THIS RETURNS A `PowerpipeCliResult` AND NOTHING SMARTER ═══
 *
 * Because the fail-closed semantics are already correct and already tested, and
 * a second copy of them would be the thing that drifts. `runPowerpipeBenchmark`
 * refuses a run that did not complete, a parse failure, zero controls and an
 * exit-2 run, and `powerpipeVerdict` will not call any of them PASSED. So this
 * bridge's whole job is to land a sandbox failure in the SAME shape an
 * `execFile` failure lands in — a `ChildExit` whose `signal` or `failure` is
 * non-null — and let the existing ladder reach ERROR on its own.
 *
 * Every sandbox failure mode therefore maps to `failure`, which
 * `classifyPowerpipeExit` reads as `did-not-complete`:
 *
 *   gateway unreachable / not configured   SANDBOX_UNREACHABLE
 *   stream closed with no exit event       SANDBOX_EXEC_INCOMPLETE
 *   deadline or output cap                 SANDBOX_BOUND_<name>
 *   creation or provider attach refused    SANDBOX_SETUP_REFUSED
 *
 * The second of those is the issue's own requirement — "treat that throw as a
 * failed collection, never a partial success" — and it is why this catches
 * rather than lets the throw escape: an escaping throw is an unhandled
 * rejection in a scheduled job, which is a different and worse failure than a
 * recorded ERROR.
 *
 * ═══ CREDENTIALS DO NOT PASS THROUGH HERE ═══
 *
 * No `env` is forwarded to the sandbox. The gateway holds the credential as a
 * named provider and injects it, which is the bullet's distinction: an env var
 * is readable by the binary we are confining, by anything it spawns, and by
 * `/proc/<pid>/environ`. The provider is attached and WAITED FOR before the
 * exec, because the gateway applies an attachment asynchronously and a
 * collector that ran before its credential arrived would fail in a way that
 * looks like a revoked key.
 */
import {
    runBoundedTool,
    ToolExecutionBoundError,
    TOOL_EXEC_MAX_OUTPUT_BYTES,
    TOOL_EXEC_TIMEOUT_MS,
} from '@/lib/agentic/bounded-exec';
import { env } from '@/env';
import {
    openShellToolExecutor,
    SANDBOX_DELETION_WAIT_MS,
} from '@/lib/agentic/openshell/executor';
import { KILL_DELETES_SANDBOXES_ACTIVE } from '@/lib/agentic/openshell/kill-deletes-sandboxes';
import {
    ProviderNotReadyError,
    SandboxExecIncompleteError,
    SandboxUnreachableError,
    unconfiguredTransport,
    type SandboxTransport,
    DELETION_IS_SETTLED,
} from '@/lib/agentic/openshell/transport';
import { readSandboxExecutionPlatformEnabled } from '@/app-layer/usecases/sandbox-runtime-config';
import { scrubSecrets } from './powerpipe-core';
import { collectorSandboxPolicy, providerOfBenchmark } from '@/lib/agentic/openshell/collector-policy';
import { collectorSandboxTemplate } from '@/lib/agentic/openshell/collector-image';
import { toGatewayPolicy } from '@/lib/agentic/openshell/gateway-policy';
import { grpcSandboxTransport } from '@/lib/agentic/openshell/grpc-transport';
import {
    gatewayIsReady,
    startGatewayAndWait,
    type StartResult,
} from '@/lib/sandbox-runtime/gateway-start';
import type { PowerpipeCliResult } from './powerpipe-exit';
import type { SandboxDecision } from '@/lib/agentic/openshell/sandbox-decisions';

/** Exit status a shell gives for a binary that is not there. */
const EXIT_COMMAND_NOT_FOUND = 127;

/** The collectors' runner shape, which this bridge has to satisfy exactly. */
export type CollectorExec = (
    file: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    secretValues: string[],
    patterns: RegExp[],
) => Promise<PowerpipeCliResult>;

export interface SandboxedCollectorDeps {
    readonly transport?: SandboxTransport;
    /** The gateway-side provider holding this collector's cloud credential. */
    readonly providerName: string;
    readonly timeoutMs?: number;
    readonly maxOutputBytes?: number;
    /**
     * Record each sandbox lifecycle decision — 5.1 (#3971).
     *
     * Optional, and the default of NOT recording is deliberate rather than
     * lazy: a caller without a tenant context has nothing to file a row
     * against, and a row written under a guessed tenant is worse than no row.
     * `sandboxDecisionRecorder(db, ctx)` builds one where a context exists.
     */
    readonly onDecision?: (decision: SandboxDecision) => Promise<void>;
    /**
     * Start the gateway VM and wait for it, before any sandbox is created — 4.3
     * (#4562). Injected so a test can drive every outcome without a VM.
     *
     * Owner decision 2026-10-30: the caller starts the machine. There is no
     * start schedule, because the 5 USD/month cap is a runtime budget of ~45
     * hours and a day with no scan must cost nothing. The accepted cost is ~45
     * seconds of cold boot inside a scan's latency budget, measured.
     */
    readonly startGateway?: () => Promise<StartResult>;
    /**
     * The benchmark this runner will execute — #4561.
     *
     * Needed because `SandboxSpec` requires a policy and
     * `collectorSandboxPolicy` is keyed by benchmark. Optional, and without it
     * no transport is constructed: a sandbox created with no policy is not a
     * narrower thing than one with the wrong policy, it is an unpoliced
     * sandbox.
     *
     * The alternative was reading the id out of `args` — the collector runs
     * `powerpipe benchmark run <id>` — and parsing argv to decide a SECURITY
     * POLICY is the coupling that breaks silently when a flag order changes.
     */
    readonly benchmarkId?: string;
}

/** A failed result in the one shape the collectors' classifier reads. */
function didNotComplete(failure: string, stderr: string): PowerpipeCliResult {
    return { ok: false, stdout: '', stderr, missing: false, code: null, signal: null, failure };
}

/**
 * Build a collector runner that executes in a sandbox.
 *
 * `transport` defaults to the refusing stub, and that default is load-bearing
 * rather than a convenience: a deploy that has turned sandboxed execution ON
 * without a gateway to run it gets `SANDBOX_UNREACHABLE` on every collection,
 * which the ladder reports as ERROR. That is the correct direction — the deploy
 * has declared a capability it cannot provide — and it is why the switch is off
 * by default.
 */
/**
 * The default starter: read the deploy's three variables and start that VM.
 *
 * Returns `unavailable` without calling anything when the deploy names no
 * instance, and that is the common case rather than an error — a deploy with no
 * `SANDBOX_RUNTIME_GATEWAY_INSTANCE` is not describing a machine this product
 * may start. It is also what a local gateway looks like: already running,
 * started by a person, nothing for us to do.
 */
function startFromEnv(): Promise<StartResult> {
    return startGatewayAndWait({
        healthUrl: env.SANDBOX_RUNTIME_HEALTH_URL,
        project: env.SANDBOX_RUNTIME_GATEWAY_PROJECT,
        zone: env.SANDBOX_RUNTIME_GATEWAY_ZONE,
        instance: env.SANDBOX_RUNTIME_GATEWAY_INSTANCE,
    });
}

/**
 * The workspace every request is scoped to.
 *
 * Measured, not assumed: `ListWorkspaces` against the running 0.1.6 gateway
 * returned exactly one, `default`. Every request in this contract requires a
 * scope — a missing one answers `InvalidArgument: workspace_scope is required`
 * — and `all_workspaces` is a cross-workspace read this product must never
 * make.
 */
export const GATEWAY_WORKSPACE = 'default';

/** Whether this deploy has a client identity to talk to a gateway with. */
export function gatewayTransportIsConfigured(): boolean {
    return Boolean(
        env.SANDBOX_RUNTIME_GATEWAY_ENDPOINT &&
            env.SANDBOX_RUNTIME_CA_CERT_PATH &&
            env.SANDBOX_RUNTIME_CLIENT_CERT_PATH &&
            env.SANDBOX_RUNTIME_CLIENT_KEY_PATH,
    );
}

/**
 * Build the production transport for one benchmark — #4561.
 *
 * Null unless the deploy named an endpoint AND all three PEM paths AND the
 * caller named a benchmark: a partial identity cannot authenticate, and the
 * spec requires a policy.
 *
 * THIS IS THE FIRST CALLER OF `collectorSandboxPolicy`. Until now the module
 * existed and nothing used it, so the policy had never reached a sandbox —
 * worth saying plainly, because "the policy enforces" was true of the code that
 * composes it and of nothing that ran.
 */
export function transportFromEnv(benchmarkId: string | undefined): SandboxTransport | null {
    if (benchmarkId === undefined || !gatewayTransportIsConfigured()) return null;
    return grpcSandboxTransport({
        endpoint: env.SANDBOX_RUNTIME_GATEWAY_ENDPOINT as string,
        caCertPath: env.SANDBOX_RUNTIME_CA_CERT_PATH as string,
        clientCertPath: env.SANDBOX_RUNTIME_CLIENT_CERT_PATH as string,
        clientKeyPath: env.SANDBOX_RUNTIME_CLIENT_KEY_PATH as string,
        workspace: GATEWAY_WORKSPACE,
        /*
            TRANSLATED, never the authored object — #6157.

            `SandboxSpec.policy` is `unknown` (#4561), and the loader runs with
            `keepCase: true`, so the authored shape encoded to
            `{ landlock: { compatibility } }` and the gateway received no
            filesystem restriction, no process restriction and no network rule.
            Nothing objected: protobufjs drops unrecognised fields silently.
        */
        policy: toGatewayPolicy(collectorSandboxPolicy(benchmarkId)),
        /*
            THE IMAGE THE SANDBOX BOOTS — #5331.

            `template` was declared, threaded into `SandboxSpec` and set by
            nothing in `src/`, so every sandbox ran the gateway's generic image
            and `powerpipe` would not have been there to exec. Pinned by digest
            per provider; the provider comes from the benchmark id, which is the
            same derivation the policy uses, so the image and the allowlist
            cannot disagree about which cloud this collection is for.
        */
        template: collectorSandboxTemplate(providerOfBenchmark(benchmarkId)),
    });
}

/**
 * THE DELETER A KILL USES, or `undefined` — #6207.
 *
 * `sweepOpenSandboxLeases` takes its deleter as an injection and deletes
 * nothing without one. This is the production supplier, and it hands back
 * `undefined` unless BOTH hold:
 *
 *   - `KILL_DELETES_SANDBOXES_ACTIVE`, the source constant, is true. It is,
 *     since owner decision D-CX-5 (2026-12-20); set back to false, this
 *     returns `undefined` and the sweep records `transport-absent` with the
 *     count it would have reached.
 *   - the deploy has a client identity, i.e. the same four variables
 *     `gatewayTransportIsConfigured()` asks for.
 *
 * NO POLICY AND NO TEMPLATE. Those describe a sandbox being CREATED; a delete
 * names one that already exists, and sending a policy here would imply this
 * call could create something. `policy: undefined` is deliberate — the field is
 * typed `unknown` precisely so a caller with nothing to say can say nothing.
 *
 * IT TAKES THE GATEWAY'S NAME, never the id. That is the whole of #6204: a
 * delete addressed by id matches nothing, answers ALREADY_ABSENT and leaves the
 * container running, while the sweep reports the sandbox stopped.
 *
 * IT THROWS ON ANYTHING UNRESOLVED, because the sweep counts a throw as a
 * failure and reports it. A deleter that swallowed would turn "the gateway
 * refused" into "deleted", which is the overclaim the sweep's coverage field
 * exists to prevent.
 */
export function killSandboxDeleterFromEnv():
    | ((sandboxName: string) => Promise<void>)
    | undefined {
    if (!KILL_DELETES_SANDBOXES_ACTIVE) return undefined;
    if (!gatewayTransportIsConfigured()) return undefined;

    const transport = grpcSandboxTransport({
        endpoint: env.SANDBOX_RUNTIME_GATEWAY_ENDPOINT as string,
        caCertPath: env.SANDBOX_RUNTIME_CA_CERT_PATH as string,
        clientCertPath: env.SANDBOX_RUNTIME_CLIENT_CERT_PATH as string,
        clientKeyPath: env.SANDBOX_RUNTIME_CLIENT_KEY_PATH as string,
        workspace: GATEWAY_WORKSPACE,
        policy: undefined,
    });

    return async (sandboxName: string): Promise<void> => {
        const { outcome } = await transport.deleteSandbox({ sandboxName });
        if (DELETION_IS_SETTLED.includes(outcome)) return;
        /*
            ACCEPTED means admitted, not performed, and UNSPECIFIED is the
            proto3 zero with no assurance at all — so neither is a deletion
            until absence is confirmed. Its own bounded signal, never the
            caller's: a kill must not wait on a gateway for ever.
        */
        const wait = new AbortController();
        const timer = setTimeout(() => wait.abort(), SANDBOX_DELETION_WAIT_MS);
        try {
            await transport.awaitDeleted({ sandboxName, signal: wait.signal });
        } finally {
            clearTimeout(timer);
        }
    };
}

/** Whether this deploy names a VM to start at all. */
export function gatewayStartIsConfigured(): boolean {
    return Boolean(
        env.SANDBOX_RUNTIME_GATEWAY_PROJECT &&
            env.SANDBOX_RUNTIME_GATEWAY_ZONE &&
            env.SANDBOX_RUNTIME_GATEWAY_INSTANCE,
    );
}

export function sandboxedCollectorExec(deps: SandboxedCollectorDeps): CollectorExec {
    const startGateway = deps.startGateway ?? startFromEnv;
    const timeoutMs = deps.timeoutMs ?? TOOL_EXEC_TIMEOUT_MS;
    const maxOutputBytes = deps.maxOutputBytes ?? TOOL_EXEC_MAX_OUTPUT_BYTES;

    return async (file, args, _env, secretValues, patterns) => {
        // One scrubber for all three clouds, because the per-cloud difference is
        // the PATTERN LIST and that already rides on the call. An injectable
        // scrubber was the first shape here and it was redundant: this is the
        // value loop plus those patterns, which is exactly what each cloud's
        // own scrubber is.
        const scrub = (t: string) => scrubSecrets(t, secretValues, patterns);

        // The provider attach needs its own abort signal: it happens before
        // `runBoundedTool` owns one, and an attach that hangs must not hang the
        // collection. Bounded by the same deadline the run gets.
        const setup = new AbortController();
        const setupTimer = setTimeout(() => setup.abort(), timeoutMs);

        try {
            /*
                START THE MACHINE FIRST — 4.3 (#4562), and INSIDE this try for a
                reason a test found: the catch below is what turns a
                `SandboxUnreachableError` into a classified
                `SANDBOX_UNREACHABLE` result. Thrown from outside it, the error
                escapes as an exception and the collector stops returning a
                `PowerpipeCliResult` at all — which changes the ladder's
                semantics rather than feeding it.

                Per CALL and not per build, because the idle timer takes the VM
                down after 20 minutes of no sandbox activity: a runner built
                once and used twice an hour would find it gone the second time.

                Skipped entirely when the deploy names no instance, which is
                every deploy today and also what a local gateway looks like. A
                start that was ATTEMPTED and did not reach `readyz` refuses
                rather than proceeding, because the only thing a sandbox create
                could do then is fail more slowly having already spent the boot.
            */
            if (gatewayStartIsConfigured()) {
                const start = await startGateway();
                if (!gatewayIsReady(start.outcome)) {
                    throw new SandboxUnreachableError(
                        `the gateway VM did not become ready: ${start.outcome}` +
                            (start.status !== undefined ? ` (HTTP ${start.status})` : '') +
                            ` after ${start.waitedMs}ms`,
                    );
                }
            }

            /*
                CONSTRUCT THE TRANSPORT HERE, not at build time — #4561.

                Inside this try for the same reason the start is: building it
                READS THREE PEM FILES, and a missing client key throws
                `SandboxUnreachableError` by design rather than degrading to an
                insecure channel. Thrown from outside, that would escape as an
                exception instead of the classified `SANDBOX_UNREACHABLE`
                result the ladder reads.

                AFTER the start, because the files are local but the endpoint is
                not: there is no point reading a key for a machine that never
                came up.

                An INJECTED transport still wins, unchanged — that is the test
                seam and the drill's, and it must not start depending on a
                deploy's environment.
            */
            const transport = deps.transport ?? transportFromEnv(deps.benchmarkId) ?? unconfiguredTransport;

            // The provider is attached through the executor's own hook, which
            // runs after the sandbox exists and before the tool does. Attaching
            // from out here is not possible and should not be: the executor owns
            // one sandbox per execution and never hands the id out.
            const exec = openShellToolExecutor(transport, {
                onSandboxReady: async ({ sandboxName, signal }) => {
                    /*
                        ATTACH, THEN WAIT FOR THE OBSERVATION — #5739.

                        The attach reply is a PERSISTED INTENT, not an installed
                        credential: the proto's own comment on its `receipt` field
                        says "readiness requires current supervisor observations".
                        This hook used to await the attach and return, and the
                        executor then ran powerpipe — against a credential that
                        may not have been there yet. A benchmark that found
                        nothing and a benchmark of a clean account are the same
                        bytes, and both were stored as this tenant's Evidence.

                        So the wait is here, inside the hook the executor runs
                        after the sandbox exists and BEFORE the tool, which is
                        the only place that can still decline to run it.
                    */
                    const attachment = await transport.attachProvider({
                        // The NAME. Addressed by id, the attach reaches no
                        // sandbox and the collector runs with no credential
                        // — #6204.
                        sandboxName,
                        providerName: deps.providerName,
                        signal,
                    });
                    await transport.awaitProviderReady({
                        sandboxName,
                        providerName: deps.providerName,
                        receiptId: attachment.receiptId,
                        signal,
                    });
                },
                // Forwarded, not wrapped: the executor is what knows the
                // lifecycle, and it already isolates a recording failure so one
                // cannot discard a collection that ran.
                onDecision: deps.onDecision,
            });
            // NOTE the absent `env`: credentials reach the sandbox through the
            // attached provider and through nothing else.
            const result = await runBoundedTool({
                tool: 'powerpipe',
                file,
                args,
                timeoutMs,
                maxOutputBytes,
                deps: { exec: async (f, a, options) => exec(f, a, { ...options, env: undefined }) },
            });
            clearTimeout(setupTimer);

            const missing = result.exit.code === EXIT_COMMAND_NOT_FOUND;
            return {
                ok: result.exit.code === 0 && result.exit.signal === null && result.exit.failure === null,
                stdout: scrub(result.stdout),
                stderr: scrub(result.stderr),
                missing,
                ...result.exit,
            };
        } catch (err) {
            clearTimeout(setupTimer);
            // ORDER MATTERS: the specific sandbox errors first, then the bound
            // errors, then anything else. A bound error carries a name worth
            // keeping (`ToolExecutionOutputCapError` vs a timeout), and an
            // unknown throw must still become a recorded ERROR rather than an
            // unhandled rejection in a scheduled job.
            if (err instanceof SandboxUnreachableError) {
                return didNotComplete('SANDBOX_UNREACHABLE', scrub(err.message));
            }
            if (err instanceof SandboxExecIncompleteError) {
                // The issue's own words: never a partial success.
                return didNotComplete('SANDBOX_EXEC_INCOMPLETE', scrub(err.message));
            }
            if (err instanceof ProviderNotReadyError) {
                /*
                    A DISTINCT refusal from `SANDBOX_UNREACHABLE`, because the
                    gateway answered: it is up, it took the attachment, and it
                    says the credential is not installed. Reporting that as an
                    outage would send an operator to check the wrong thing —
                    the provider record and its credential, not the gateway.
                */
                return didNotComplete(PROVIDER_NOT_READY_REFUSAL, scrub(err.message));
            }
            if (err instanceof ToolExecutionBoundError) {
                return didNotComplete(`SANDBOX_BOUND_${err.name}`, scrub(err.message));
            }
            return didNotComplete(
                'SANDBOX_SETUP_REFUSED',
                scrub(err instanceof Error ? err.message : String(err)),
            );
        }
    };
}

/**
 * The runner this deploy should use, or `null` to leave the caller's default.
 *
 * `null` is the answer whenever the platform switch is off, which is its
 * default, so an unconfigured deploy keeps the on-host `execFile` path exactly
 * as it was. Returning `undefined`-by-omission rather than a no-op runner is
 * deliberate: the providers' on-disk credential handling keys off whether a
 * runner was supplied, and a no-op runner would suppress the key write while
 * still running on the host.
 */
/**
 * The gateway-side provider the collectors attach, named once.
 *
 * It was a literal in two places the moment #4568 needed it for a lease row —
 * and two spellings of one name is the shape that goes wrong silently, because
 * each looks authoritative alone.
 */
export const COLLECTOR_PROVIDER_NAME = 'inflect-collector';

/**
 * The refusal when a collection would run on a provider that is not this
 * tenant's — #5251.
 *
 * It used to default to `COLLECTOR_PROVIDER_NAME`, and the singleton posture
 * providers are dispatched by `automation-runner` for EVERY tenant, so with
 * the switch on every tenant's scan attached the same gateway credential.
 * Worse than ignoring the tenant's own credential: the scan benchmarked
 * whatever account that one credential reaches and the results were stored as
 * this tenant's `IntegrationExecution` and `Evidence`.
 *
 * The other half of the defect is in the collectors, and it is why returning
 * `null` here would NOT be a fix: the GCP provider writes the tenant's service
 * -account key only on the on-host path (`if (saJson && !exec)`), because in a
 * sandbox "the gateway injects the credential as an attached provider". That
 * comment is correct about the intent and was written against an attachment
 * that is per-tenant — which nothing builds. So a `null` would quietly drop
 * back to the host and ignore a switch the operator deliberately set, and a
 * shared attachment runs the wrong account. Refusing is the only answer that
 * is neither.
 *
 * Owner decision (2026-11-13, #5251): refuse, and build per-tenant gateway
 * providers as its own piece of work. Until that exists, sandboxed posture
 * collection is inert BY DESIGN and says so on every attempt rather than
 * reporting another account's posture as yours.
 */
export const SHARED_PROVIDER_REFUSAL = 'SANDBOX_PROVIDER_NOT_TENANT_SCOPED';

/**
 * The refusal when the attached provider never became ready — #5739.
 *
 * A SIBLING of the one above and not a replacement: that one fires when no
 * tenant-scoped provider was named at all, this one when a named provider was
 * attached and the gateway's own observation says its credential is not
 * installed. Both end with no benchmark run, which is the point — the collector
 * reads its credential from the attachment and from nothing else, so a run
 * without it produces output nobody can attribute to an account.
 */
export const PROVIDER_NOT_READY_REFUSAL = 'SANDBOX_PROVIDER_NOT_READY';

export function collectorExecForDeploy(
    deps: Omit<SandboxedCollectorDeps, 'providerName'> & { providerName?: string } = {},
): CollectorExec | null {
    if (!readSandboxExecutionPlatformEnabled()) return null;
    if (!deps.providerName) {
        // No sandbox is created and no credential is attached: the refusal is
        // returned before the transport is touched, so a scan that cannot be
        // run for the right tenant does not run at all.
        return async () =>
            didNotComplete(
                SHARED_PROVIDER_REFUSAL,
                'sandboxed collection needs a provider holding THIS tenant and connection\'s '
                    + 'credential; the shared collector provider is refused (#5251)',
            );
    }
    return sandboxedCollectorExec({ ...deps, providerName: deps.providerName });
}
