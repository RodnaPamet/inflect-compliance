/**
 * The production `SandboxTransport` — gRPC over mTLS to the gateway (#4561).
 *
 * `transport.ts` declared the shape of the conversation and said what should
 * land here: "when an SDK lands it is implemented behind `SandboxTransport` and
 * imported from a module of its own". There is still no SDK, so this is a
 * client over the vendored contract rather than a wrapper around one.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * mTLS ONLY, AND THAT IS SUFFICIENT — MEASURED, NOT ASSUMED
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `CreateSandbox` declares `auth_mode: "bearer"` with `scope: "sandbox:write"`,
 * which reads as "a bearer token is required" — and the DPIA records that an
 * mTLS identity reports `Roles: openshell-user` with **no scopes at all**. If
 * scope were enforced on this path there would be no way to call the gateway:
 * the OIDC pair is deliberately unset for want of an identity provider, so no
 * token can be minted.
 *
 * Upstream's `options.proto` says which it is — `scope` is "Required OIDC scope
 * on the **bearer path**" — and that was confirmed against the running 0.1.6
 * gateway on 2026-10-30 rather than inferred from the comment:
 *
 *     ListWorkspaces        -> 200, returns `default`
 *     ListSandboxes         -> InvalidArgument: workspace_scope is required
 *     CreateSandbox         -> InvalidArgument: spec is required
 *
 * The discriminator is the error CODE. An unauthenticated call to this gateway
 * answers `missing authorization header`; an argument error can only come from
 * a call that passed the auth table. A `PermissionDenied` there would have made
 * this module impossible to write.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE KEY IS READ FROM DISK AT CONSTRUCTION, AND ABSENCE IS FATAL
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Owner decision, 2026-10-30: the client key reaches the app VM as a root-owned
 * `0400` file delivered out of band, chosen over an env-var PEM (which would
 * make the key process-wide, visible to anything that dumps env or ships a
 * crash report) and over Secret Manager (which the app uses for nothing today).
 *
 * So the key never crosses this interface, never appears in configuration this
 * repository holds, and a missing file THROWS rather than degrading to an
 * unauthenticated channel. Degrading would be the worst available behaviour:
 * the gateway's Docker socket is root-equivalent, and an unauthenticated
 * channel to it is what the whole mTLS arrangement exists to prevent.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * UNREACHABLE IS THE ORDINARY CASE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The gateway VM is `TERMINATED` almost always by design — the 5 USD/month cap
 * is a runtime budget. #4561 is explicit that a transport "that assumes a
 * reachable gateway will fail almost always", so every call maps gRPC
 * `UNAVAILABLE` and `DEADLINE_EXCEEDED` onto `SandboxUnreachableError`, which
 * the collector ladder already reports as ERROR rather than as a pass. Starting
 * the VM is the caller's act (#4603), not this module's.
 *
 * @module lib/agentic/openshell/grpc-transport
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';

import {
    ProviderNotReadyError,
    SandboxExecIncompleteError,
    SandboxUnreachableError,
    assertExecInputBounds,
    type CreatedSandbox,
    type DeleteResult,
    type DeletionOutcome,
    type ProviderAttachment,
    type ProviderReadinessReport,
    type SandboxExecResult,
    type SandboxPhase,
    type SandboxTransport,
} from './transport';
import { describeReadiness, readinessVerdict } from './provider-readiness';

/** Where the vendored contract lives. Loaded lazily — see `serviceDefinition`. */
export const PROTO_DIR = 'vendor/openshell-proto/v0.1.10';
/** The one file to load; its imports resolve inside `PROTO_DIR`. */
export const PROTO_ENTRY = 'openshell.proto';

/** gRPC status codes this module reasons about, by name rather than number. */
const GRPC_UNAVAILABLE = 14;
const GRPC_DEADLINE_EXCEEDED = 4;
const GRPC_NOT_FOUND = 5;

export interface GrpcTransportConfig {
    /** `host:port`. The gateway listens on 17670 over the VPC. */
    readonly endpoint: string;
    /** The CA that signed the gateway's server certificate. */
    readonly caCertPath: string;
    /** The client certificate — `CN=openshell-client, OU=openshell-user`. */
    readonly clientCertPath: string;
    /** The client key. Root-owned `0400`, delivered out of band. */
    readonly clientKeyPath: string;
    /** Workspace scope. Every request in this contract requires one. */
    readonly workspace: string;
    /**
     * The sandbox policy, required by `SandboxSpec`. Supplied at CONSTRUCTION
     * rather than per call because `SandboxTransport.createSandbox` takes only
     * labels — #4561 requires that interface to survive, and threading a policy
     * through it would have widened the one contract the issue asks to preserve.
     */
    readonly policy: unknown;
    /** Optional container/VM template. The gateway defaults it when omitted. */
    readonly template?: unknown;
    /**
     * Per-call deadline for the UNARY calls (create, delete). Short, because an
     * absent gateway must not hang a job. Not applied to the ExecSandbox
     * stream, whose bound is the caller's abort signal (#5289).
     */
    readonly deadlineMs?: number;
    /** Injected for tests: a ready-made client. Production passes nothing. */
    readonly clientForTests?: GrpcClientLike;
}

/** The six calls, in the shape `@grpc/grpc-js` generates for them. */
export interface GrpcClientLike {
    CreateSandbox(req: unknown, opts: unknown, cb: Callback<unknown>): void;
    GetSandbox(req: unknown, opts: unknown, cb: Callback<unknown>): void;
    DeleteSandbox(req: unknown, opts: unknown, cb: Callback<unknown>): void;
    AttachSandboxProvider(req: unknown, opts: unknown, cb: Callback<unknown>): void;
    /** The readiness observation. Attaching does not install — #5739. */
    GetSandboxProviderStatus(req: unknown, opts: unknown, cb: Callback<unknown>): void;
    ExecSandbox(req: unknown, opts: unknown): ExecStreamLike;
    close?(): void;
}

type Callback<T> = (err: GrpcError | null, value?: T) => void;
interface GrpcError extends Error {
    readonly code?: number;
}
export interface ExecStreamLike {
    on(event: 'data', cb: (chunk: unknown) => void): this;
    on(event: 'end', cb: () => void): this;
    on(event: 'error', cb: (err: GrpcError) => void): this;
    cancel?(): void;
}

export const DEFAULT_DEADLINE_MS = 30_000;
/** How often `awaitDeleted` asks. The gateway applies deletion asynchronously. */
export const DELETION_POLL_MS = 500;
/** How often `awaitProviderReady` asks. Same reason — #5739. */
export const PROVIDER_READY_POLL_MS = 500;
/**
 * How long `awaitProviderReady` waits before refusing.
 *
 * Bounded independently of the abort signal because the signal may be generous
 * (it covers the whole collection) and a credential that is not installed within
 * a few seconds of a persisted attachment is not propagating, it is stuck. The
 * refusal is reported and the next scheduled scan tries again, which is strictly
 * better than spending the run's budget and then reporting a timeout.
 */
export const PROVIDER_READY_TIMEOUT_MS = 20_000;

/** `UNAVAILABLE` and a timeout both mean "the gateway did not answer". */
function asUnreachable(err: GrpcError, what: string): never {
    if (err.code === GRPC_UNAVAILABLE || err.code === GRPC_DEADLINE_EXCEEDED) {
        throw new SandboxUnreachableError(`${what}: ${err.message}`);
    }
    throw err;
}

function readPem(file: string, what: string): Buffer {
    try {
        return fs.readFileSync(file);
    } catch (e) {
        /*
            Fatal, never a fallback to an insecure channel. The file's absence
            means this deploy was not given a client identity, and an
            unauthenticated channel to a root-equivalent Docker socket is the
            thing the mTLS arrangement exists to prevent.
        */
        throw new SandboxUnreachableError(
            `the OpenShell client ${what} at ${file} could not be read ` +
                `(${(e as Error).message}); it is delivered out of band as a root-owned 0400 file`,
        );
    }
}

/**
 * Load the vendored contract. Cached, and lazy so importing this module reads
 * no files — a unit test that never calls the transport should not need the
 * proto on disk.
 *
 * The LIBRARIES are imported statically. An earlier draft `require()`d them to
 * defer the cost, and `logging-import-hygiene` refused it: dynamic require in
 * `src/` needs an allowlist entry and a justification. There is none to give —
 * the laziness that matters is the disk read below, which this cache already
 * defers, and the imports themselves read nothing.
 */
let cached: unknown;
function serviceDefinition(): unknown {
    if (cached !== undefined) return cached;
    const def = protoLoader.loadSync(PROTO_ENTRY, {
        /*
            The path is written as a LITERAL here, not as `PROTO_DIR`, and that
            is a requirement rather than a style choice.
            `catalogue-reaches-production` scans `src/` for
            `process.cwd()` reads and asserts the runtime image copies every
            directory one resolves to — it caught this module the moment it was
            written. The scan can only follow the literal form, so an indirected
            path reads as an unanalysable cwd read and fails that guard, which is
            the correct outcome: a path it cannot follow is a path it cannot
            prove is in the image.

            `PROTO_DIR` stays exported for tests and the provenance guardrail,
            and a test asserts the two spellings are the same string, because
            two paths that can disagree are worse than one.
        */
        includeDirs: [path.resolve(process.cwd(), 'vendor/openshell-proto/v0.1.10')],
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true,
    });
    cached = grpc.loadPackageDefinition(def);
    return cached;
}

/** Build the mTLS client. Separated so a test can supply its own. */
function buildClient(cfg: GrpcTransportConfig): GrpcClientLike {
    const pkg = serviceDefinition() as {
        openshell: { v1: { OpenShell: new (a: string, c: unknown) => GrpcClientLike } };
    };
    const creds = grpc.credentials.createSsl(
        readPem(cfg.caCertPath, 'CA certificate'),
        readPem(cfg.clientKeyPath, 'private key'),
        readPem(cfg.clientCertPath, 'certificate'),
    );
    return new pkg.openshell.v1.OpenShell(cfg.endpoint, creds);
}

/**
 * `google.protobuf.Duration` for a whole number of milliseconds, as the
 * loader's object form (`longs: String` reads `seconds` back as a string; it
 * accepts a number on the way out).
 */
export function durationOf(ms: number): { readonly seconds: number; readonly nanos: number } {
    return { seconds: Math.floor(ms / 1000), nanos: (ms % 1000) * 1_000_000 };
}

/**
 * One output stream's text, decoded as it arrives and bounded in BYTES.
 *
 * With no limit it is exactly the decoder the transport always used: string
 * chunks (which only a test double produces) are kept as they are, Buffers
 * go through one streaming decoder. With a limit, every chunk is cut to what
 * the budget has left BEFORE it is decoded or kept, and the bytes beyond it
 * are counted, which is what sets the flag.
 */
function boundedText(limit: number | undefined) {
    const decoder = new TextDecoder('utf-8');
    let text = '';
    let kept = 0;
    let dropped = 0;
    return {
        push(data: Buffer | string): void {
            if (limit === undefined) {
                text += typeof data === 'string' ? data : decoder.decode(data, { stream: true });
                return;
            }
            const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
            const room = Math.max(0, limit - kept);
            const take = bytes.byteLength <= room ? bytes : bytes.subarray(0, room);
            dropped += bytes.byteLength - take.byteLength;
            if (take.byteLength > 0) {
                kept += take.byteLength;
                text += decoder.decode(take, { stream: true });
            }
        },
        finish(): string {
            text += decoder.decode();
            return text;
        },
        truncated(): boolean {
            return dropped > 0;
        },
    };
}

export function grpcSandboxTransport(cfg: GrpcTransportConfig): SandboxTransport {
    const client = cfg.clientForTests ?? buildClient(cfg);
    const deadlineMs = cfg.deadlineMs ?? DEFAULT_DEADLINE_MS;
    const scope = { workspace: cfg.workspace };
    const opts = () => ({ deadline: new Date(Date.now() + deadlineMs) });

    /*
        The callback parameter is typed as the CLIENT declares it
        (`Callback<unknown>`) rather than as `Callback<T>`. Callback parameters
        are contravariant, so a `Callback<unknown>` consumer cannot be passed
        where a `Callback<Specific>` is expected — tsc caught exactly that. The
        narrowing happens once, at the resolve, where it is visible.
    */
    const unary = <T>(
        call: (req: unknown, o: unknown, cb: Callback<unknown>) => void,
        req: unknown,
        what: string,
    ): Promise<T> =>
        new Promise<T>((resolve, reject) => {
            call(req, opts(), (err, value) => {
                if (err) {
                    try {
                        asUnreachable(err, what);
                    } catch (mapped) {
                        reject(mapped);
                    }
                    return;
                }
                resolve(value as T);
            });
        });

    return {
        async createSandbox(input): Promise<CreatedSandbox> {
            const res = await unary<{
                sandbox?: { metadata?: { id?: string; name?: string }; status?: { phase?: string } };
            }>(
                client.CreateSandbox.bind(client),
                {
                    workspace_scope: scope,
                    labels: input.labels ?? {},
                    spec: { policy: cfg.policy, ...(cfg.template ? { template: cfg.template } : {}) },
                },
                'creating a sandbox',
            );
            const id = res?.sandbox?.metadata?.id;
            const name = res?.sandbox?.metadata?.name;
            if (!id) {
                // A create that returns no id is not a success we can act on:
                // nothing could later be exec'd in it or deleted.
                throw new SandboxUnreachableError('the gateway created a sandbox but returned no id');
            }
            if (!name) {
                /*
                    AND THE NAME IS REQUIRED TOO — #6204.

                    Every call after this one resolves by name, so a create that
                    returns none has produced a sandbox nothing can exec in,
                    delete, or prove absent. Refusing here is what makes that a
                    REFUSAL rather than a sandbox that leaks its container while
                    the delete answers ALREADY_ABSENT.

                    Not defaulted to the id. That is precisely the bug: both are
                    strings, so a fallback would compile and restore the silence.
                */
                throw new SandboxUnreachableError('the gateway created a sandbox but returned no name');
            }
            return {
                id,
                name,
                phase: (res.sandbox?.status?.phase ?? 'SANDBOX_PHASE_UNSPECIFIED') as SandboxPhase,
            };
        },

        async execSandbox(input): Promise<SandboxExecResult> {
            // Refused here, before a byte is sent: an oversized stdin or a
            // nonsense timeout is the caller's bug, not the gateway's to find.
            assertExecInputBounds(input);
            const stream = client.ExecSandbox(
                {
                    workspace_scope: scope,
                    sandbox: input.sandboxName,
                    command: [input.file, ...input.args],
                    environment: input.env ?? {},
                    /*
                        BOTH FIELDS ONLY WHEN ASKED FOR. A caller that passes
                        neither, which is every collector exec, sends exactly
                        the request it sent before they existed: no key, not an
                        empty one. A test holds the collector's request shape.
                    */
                    ...(input.stdin !== undefined ? { stdin: Buffer.from(input.stdin) } : {}),
                    ...(input.executionTimeoutMs !== undefined
                        ? { execution_timeout: durationOf(input.executionTimeoutMs) }
                        : {}),
                },
                // NO deadline (#5289). On a server-streaming call grpc-js
                // bounds the WHOLE call, not the first response, so the short
                // unary deadline cut every run longer than 30 s and reported
                // it as an unreachable gateway — after the tool had run. The
                // run's bound is the caller's: `input.signal` cancels it.
                {},
            );
            // ONE streaming decoder per stream (#5304). A chunk boundary can
            // fall inside a multi-byte UTF-8 character; decoding each Buffer on
            // its own turned both halves into replacement characters, so a
            // non-ASCII resource name in collector evidence no longer matched
            // the resource it named. `stream: true` holds the partial bytes
            // until the next chunk, and the final `decode()` flushes them.
            //
            // And ONE BYTE BUDGET per stream. Bytes past `outputLimitBytes`
            // are counted and dropped as they arrive, never accumulated, so a
            // program that prints without end costs memory up to the limit and
            // no more. A cut inside a multi-byte character is flushed as one
            // replacement character, the same as a stream that ends there.
            const out = boundedText(input.outputLimitBytes);
            const err = boundedText(input.outputLimitBytes);
            let exitCode: number | null = null;
            let sawExit = false;

            const onAbort = () => stream.cancel?.();
            input.signal.addEventListener('abort', onAbort, { once: true });
            // A signal already aborted never fires 'abort'; without a deadline
            // nothing else would end the stream.
            if (input.signal.aborted) onAbort();

            try {
                await new Promise<void>((resolve, reject) => {
                    stream.on('data', (chunk) => {
                        const ev = chunk as {
                            stdout?: { data?: Buffer | string };
                            stderr?: { data?: Buffer | string };
                            exit?: { exit_code?: number };
                        };
                        if (ev.stdout?.data !== undefined) out.push(ev.stdout.data);
                        else if (ev.stderr?.data !== undefined) err.push(ev.stderr.data);
                        else if (ev.exit !== undefined) {
                            // The authoritative end of the run. Recorded as a
                            // flag as well as a value, because exit code 0 is
                            // falsy and must not read as "no exit seen".
                            sawExit = true;
                            exitCode = ev.exit.exit_code ?? 0;
                        }
                    });
                    stream.on('error', (err) => {
                        try {
                            asUnreachable(err, 'executing in a sandbox');
                        } catch (mapped) {
                            reject(mapped);
                        }
                    });
                    stream.on('end', () => resolve());
                });
            } finally {
                input.signal.removeEventListener('abort', onAbort);
            }
            // Flush any bytes held back for a character the stream never
            // completed: they become one replacement character, not nothing.
            const stdout = out.finish();
            const stderr = err.finish();

            if (!sawExit) {
                /*
                    The contract is explicit that a transport MUST throw rather
                    than return a null code with a null signal, because that
                    shape is ambiguous with a clean exit nobody recorded.
                */
                throw new SandboxExecIncompleteError(input.sandboxName, stdout.length + stderr.length);
            }
            return {
                exited: true,
                exitCode,
                /*
                    ALWAYS null, and that is the contract's limit rather than an
                    omission here: `ExecSandboxExit` carries exactly one field,
                    `int32 exit_code`. The gateway has no way to report a signal,
                    so a transport that synthesised one would be inventing it.
                */
                signal: null,
                stdout,
                stderr,
                stdoutTruncated: out.truncated(),
                stderrTruncated: err.truncated(),
            };
        },

        async deleteSandbox(input): Promise<DeleteResult> {
            const res = await unary<{ outcome?: string }>(
                client.DeleteSandbox.bind(client),
                { workspace_scope: scope, name: input.sandboxName, allow_missing: true },
                'deleting a sandbox',
            );
            /*
                Carried VERBATIM, including the proto3 zero. `UNSPECIFIED` is
                indistinguishable from an unset field and from one a proxy
                dropped, so mapping it to "completed" is how a sandbox that
                still exists gets recorded as deleted. `DELETION_IS_SETTLED`
                deliberately excludes it, and the caller waits.
            */
            return { outcome: (res?.outcome ?? 'DELETION_OUTCOME_UNSPECIFIED') as DeletionOutcome };
        },

        async awaitDeleted(input): Promise<void> {
            // Polls GetSandbox until the gateway says NOT_FOUND. Only called
            // after ACCEPTED, which means admitted rather than performed.
            for (;;) {
                if (input.signal.aborted) throw new Error('aborted while awaiting sandbox deletion');
                try {
                    await unary(
                        client.GetSandbox.bind(client),
                        { workspace_scope: scope, name: input.sandboxName },
                        'reading a sandbox',
                    );
                } catch (e) {
                    if ((e as GrpcError).code === GRPC_NOT_FOUND) return;
                    throw e;
                }
                await new Promise((r) => setTimeout(r, DELETION_POLL_MS));
            }
        },

        async attachProvider(input): Promise<ProviderAttachment> {
            // A NAME and nothing else. The credential is configured on the
            // gateway out of band and never crosses this interface.
            const res = (await unary(
                client.AttachSandboxProvider.bind(client),
                { workspace_scope: scope, sandbox: input.sandboxName, provider: input.providerName },
                'attaching a credential provider',
            )) as { attached?: boolean; receipt?: { receipt_id?: string } } | undefined;
            /*
                The RESPONSE IS READ NOW, and was discarded before #5739.

                `attached: false` is not a failure — it means the provider was
                already attached — so it is reported rather than asserted. The
                receipt id is the handle the readiness verb takes; absent, the
                status call asks about the provider by name instead, which the
                proto allows and which is the right fallback for an attachment
                that minted no new receipt.
            */
            return {
                attached: res?.attached === true,
                receiptId: res?.receipt?.receipt_id || null,
            };
        },

        async awaitProviderReady(input): Promise<void> {
            /*
                Polls `GetSandboxProviderStatus` — #5739.

                A persisted attachment is an intent. `ProviderReadinessStatus
                .observed_time` is "absent until the current supervisor session
                supplies accepted evidence", so readiness is evidence the gateway
                may not hold yet and the only safe reading of silence is "not yet".

                Bounded TWICE on purpose: by the caller's signal, which ends the
                whole collection, and by `PROVIDER_READY_TIMEOUT_MS`, which is
                this wait's own patience. A single unbounded poll inside a
                generous signal is how a stuck attachment becomes a hung job.
            */
            const deadline = Date.now() + PROVIDER_READY_TIMEOUT_MS;
            let last = 'no reading';
            for (;;) {
                if (input.signal.aborted) {
                    throw new ProviderNotReadyError(
                        input.providerName,
                        `the collection was aborted while waiting (${last})`,
                    );
                }
                const res = (await unary(
                    client.GetSandboxProviderStatus.bind(client),
                    {
                        workspace_scope: scope,
                        sandbox: input.sandboxName,
                        provider: input.providerName,
                        ...(input.receiptId ? { receipt_id: input.receiptId } : {}),
                    },
                    'reading a credential provider\'s readiness',
                )) as
                    | {
                        status?: {
                            state?: string;
                            reason?: string;
                            observed?: { credentials_installed?: boolean };
                        };
                    }
                    | undefined;
                const report: ProviderReadinessReport = {
                    state: res?.status?.state || null,
                    reason: res?.status?.reason || null,
                    credentialsInstalled:
                        res?.status?.observed?.credentials_installed ?? null,
                };
                last = describeReadiness(report);
                const verdict = readinessVerdict(report.state);
                if (verdict === 'READY') return;
                if (verdict === 'REFUSED') {
                    throw new ProviderNotReadyError(input.providerName, last);
                }
                if (Date.now() >= deadline) {
                    throw new ProviderNotReadyError(
                        input.providerName,
                        `still not ready after ${PROVIDER_READY_TIMEOUT_MS}ms (${last})`,
                    );
                }
                await new Promise((r) => setTimeout(r, PROVIDER_READY_POLL_MS));
            }
        },
    };
}
