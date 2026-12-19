/**
 * The OpenShell gateway boundary — types and the transport SEAM, no client.
 *
 * ═══ WHY THERE IS NO SDK IMPORT HERE ═══
 *
 * There is no OpenShell SDK in this repository, by decision: 0.2 of the phase-0
 * spike defers it, and nothing in `package.json` or `node_modules` provides one.
 * So this module declares the shape of the conversation and takes the transport
 * as an argument. When an SDK lands it is implemented behind
 * `SandboxTransport` and imported from a module of its own — which is also what
 * 4.2's "isolated boundary module" instruction asks for, and what
 * `flue/agent.ts` does for the ESM-only `@flue/runtime`.
 *
 * The unconfigured transport answers `unreachable`. It is not a stub that
 * pretends: a caller that reaches it gets a refusal it can act on, which is the
 * same choice the harness scanner made for its own OpenShell wire (the scanner
 * is scanent's since scanent #26, github.com/RodnaPamet/scanent).
 *
 * ═══ THE VOCABULARY IS THE GATEWAY'S, READ FROM THE BINARY ═══
 *
 * Every constant below was read out of `openshell-gateway` v0.1.6 rather than
 * taken from documentation, because this phase has already been wrong twice
 * about names that documentation gave (`ocsf_log`'s TOML table does nothing;
 * `sandbox:read` is not what gates an mTLS identity).
 *
 * In particular the deletion outcome has FOUR members and 4.2's description
 * names three:
 *
 *     DELETION_OUTCOME_UNSPECIFIED      <- the proto3 zero value
 *     DELETION_OUTCOME_COMPLETED
 *     DELETION_OUTCOME_ACCEPTED
 *     DELETION_OUTCOME_ALREADY_ABSENT
 *
 * The missing one is the dangerous one. `UNSPECIFIED` is zero on the wire, so a
 * field that was never set, a field dropped by a proxy, and a field explicitly
 * set to zero are the same bytes. Treating it as "probably completed" is how a
 * sandbox that still exists gets recorded as deleted, so it is handled
 * explicitly and pessimistically below.
 */

/** Sandbox lifecycle phases, as the gateway spells them. */
export const SANDBOX_PHASES = [
    'SANDBOX_PHASE_UNSPECIFIED',
    'SANDBOX_PHASE_UNKNOWN',
    'SANDBOX_PHASE_STARTING',
    'SANDBOX_PHASE_READY',
    'SANDBOX_PHASE_RESTARTING',
    'SANDBOX_PHASE_STOPPING',
    'SANDBOX_PHASE_STOPPED',
] as const;
export type SandboxPhase = (typeof SANDBOX_PHASES)[number];

/** Deletion outcomes, all FOUR of them. */
export const DELETION_OUTCOMES = [
    'DELETION_OUTCOME_UNSPECIFIED',
    'DELETION_OUTCOME_COMPLETED',
    'DELETION_OUTCOME_ACCEPTED',
    'DELETION_OUTCOME_ALREADY_ABSENT',
] as const;
export type DeletionOutcome = (typeof DELETION_OUTCOMES)[number];

/**
 * Outcomes after which the sandbox is gone and nothing further is owed.
 *
 * `ACCEPTED` is NOT here, and that is the whole point of the set existing: the
 * gateway's own help text for it reads "Does not wait for" — the deletion was
 * admitted, not performed, so the caller owes a wait. `UNSPECIFIED` is not here
 * either, because a zero value is not an assurance.
 */
export const DELETION_IS_SETTLED: readonly DeletionOutcome[] = [
    'DELETION_OUTCOME_COMPLETED',
    'DELETION_OUTCOME_ALREADY_ABSENT',
];

export interface CreatedSandbox {
    /**
     * `ObjectMeta.id` — the durable identifier. This is what a RECORD names: a
     * decision row, a lease, an execution. It is NOT what the gateway resolves
     * a sandbox by, and sending it to any of the calls below answers NOT_FOUND.
     */
    readonly id: string;
    /**
     * `ObjectMeta.name` — the CANONICAL NAME, and the only thing the gateway
     * will resolve. Every request message says so: `ExecSandboxRequest.sandbox`
     * is documented "Canonical sandbox name", and `DeleteSandboxRequest.name`
     * is spelled `name`.
     *
     * THE TWO ARE DIFFERENT VALUES AND BOTH ARE STRINGS — #6204. Measured on
     * the live 0.1.10 gateway: one sandbox was `name: unbeatable-whitefly`,
     * `id: 9c5cb950-ff8a-4589-8d36-74c2a9174851`; `get` by name FOUND it and
     * `get` by id did not. The transport sent the id for the whole life of
     * this module, so no exec ever ran, every delete was a no-op that leaked
     * its container, and the kill drill read the resulting 404 as proof of
     * absence.
     */
    readonly name: string;
    readonly phase: SandboxPhase;
}

export interface SandboxExecResult {
    /**
     * Proof that an in-band exit event arrived. A transport cannot construct a
     * result without saying so, which is what stops a dropped stream being
     * returned as a clean run — see `SandboxExecIncompleteError`.
     */
    readonly exited: true;
    /** Process exit code, or null when the sandbox reported a signal instead. */
    readonly exitCode: number | null;
    readonly signal: string | null;
    readonly stdout: string;
    readonly stderr: string;
    /**
     * True when the stream carried more stdout bytes than the caller's
     * `outputLimitBytes`, so `stdout` holds only the first that many. Always
     * false for a caller that set no limit.
     *
     * REQUIRED rather than optional, on purpose: an absent flag would read as
     * "not cut", which is exactly the reading a cut result must never get.
     */
    readonly stdoutTruncated: boolean;
    /** The same, for stderr. Each stream is bounded on its own. */
    readonly stderrTruncated: boolean;
}

/**
 * The largest stdin payload any exec may carry.
 *
 * NOT MEASURED against the gateway, and stated as such. The gateway is a tonic
 * (Rust gRPC) server, whose default decoding limit for one request message is
 * 4 MiB; `ExecSandboxRequest` carries stdin inline as `bytes`, so a payload near
 * that limit is refused by the server rather than by us, and the refusal would
 * arrive as an opaque status. 3 MiB keeps the whole request, stdin and the
 * other fields, inside that default with room to spare. A transport refuses a
 * larger payload BEFORE it sends anything.
 */
export const MAX_EXEC_STDIN_BYTES = 3 * 1024 * 1024;

/**
 * The longest execution timeout an exec may ask the gateway for. A code run's
 * per-call deadline is 60 seconds (design); this is the transport's own sanity
 * bound, so a misplaced unit (seconds passed as milliseconds the other way
 * round) is refused rather than sent.
 */
export const MAX_EXEC_TIMEOUT_MS = 15 * 60 * 1000;

/** The arguments of one exec. The last three are optional and absent by default. */
export interface SandboxExecInput {
    /** `CreatedSandbox.name`, never `.id` — #6204. */
    readonly sandboxName: string;
    readonly file: string;
    readonly args: readonly string[];
    readonly env?: NodeJS.ProcessEnv;
    readonly signal: AbortSignal;
    /**
     * Bytes handed to the command on its stdin (`ExecSandboxRequest.stdin`),
     * at most `MAX_EXEC_STDIN_BYTES`. Absent means the field is not sent at
     * all, which is what every collector exec does.
     */
    readonly stdin?: Uint8Array;
    /**
     * The gateway's own bound on the run (`ExecSandboxRequest
     * .execution_timeout`), in whole milliseconds, at most
     * `MAX_EXEC_TIMEOUT_MS`. Absent means the field is not sent, and the
     * proto documents absence as "no timeout": the caller's `signal` is then
     * the only bound, as it is for the collector (#5289).
     *
     * It is a SECOND bound, never a replacement for the signal. What the
     * gateway reports when it fires (an exit event, or a status) is not yet
     * measured, so a caller that needs a deadline keeps its own abort too.
     */
    readonly executionTimeoutMs?: number;
    /**
     * Keep at most this many bytes of EACH of stdout and stderr; the rest of
     * the stream is drained and discarded, never accumulated, and the result
     * says so (`stdoutTruncated` / `stderrTruncated`). Absent means no limit,
     * which is the collector's behaviour.
     *
     * The stream is drained rather than cancelled at the cap because the exit
     * event comes last: cancelling would turn every over-cap run into a
     * `SandboxExecIncompleteError`, losing an exit code the run did produce.
     */
    readonly outputLimitBytes?: number;
}

/**
 * Check the three optional exec inputs. A transport calls this before it sends
 * anything, so an out-of-range request is refused locally, never truncated.
 */
export function assertExecInputBounds(input: SandboxExecInput): void {
    if (input.stdin !== undefined && input.stdin.byteLength > MAX_EXEC_STDIN_BYTES) {
        throw new RangeError(
            `an exec's stdin is ${input.stdin.byteLength} bytes; the most a transport sends is ${MAX_EXEC_STDIN_BYTES}`,
        );
    }
    const t = input.executionTimeoutMs;
    if (t !== undefined && (!Number.isInteger(t) || t <= 0 || t > MAX_EXEC_TIMEOUT_MS)) {
        throw new RangeError(
            `an exec's execution timeout must be a whole number of milliseconds in (0, ${MAX_EXEC_TIMEOUT_MS}]; got ${t}`,
        );
    }
    const o = input.outputLimitBytes;
    if (o !== undefined && (!Number.isInteger(o) || o < 0)) {
        throw new RangeError(`an exec's output limit must be a whole number of bytes, at least 0; got ${o}`);
    }
}

export interface DeleteResult {
    readonly outcome: DeletionOutcome;
}

/**
 * What a transport must do. Deliberately four narrow calls rather than a client
 * object: each is a thing the executor needs, and nothing here can list, read
 * providers, or touch credentials.
 */
/**
 * What `AttachSandboxProvider` returns — an INTENT, not an installed credential.
 *
 * `attached` is false when the provider was already attached, which is not a
 * failure and is why it is reported rather than asserted. `receiptId` is the
 * handle `GetSandboxProviderStatus` is asked about; it is nullable because a
 * reply for an already-attached provider need not mint a new receipt, and a
 * caller with no receipt asks about the provider by name instead.
 */
export interface ProviderAttachment {
    readonly attached: boolean;
    readonly receiptId: string | null;
}

/**
 * One reading of `GetSandboxProviderStatus`.
 *
 * `state` is deliberately a plain string rather than the narrowed union: it is
 * whatever the gateway said, including a value this build has never heard of, and
 * `readinessVerdict` is what decides. Narrowing it here would make an unknown
 * state a parse error in the transport rather than a classified refusal.
 */
export interface ProviderReadinessReport {
    readonly state: string | null;
    readonly reason: string | null;
    readonly credentialsInstalled: boolean | null;
}

export interface SandboxTransport {
    createSandbox(input: { readonly labels?: Readonly<Record<string, string>> }): Promise<CreatedSandbox>;
    execSandbox(input: SandboxExecInput): Promise<SandboxExecResult>;
    deleteSandbox(input: { readonly sandboxName: string }): Promise<DeleteResult>;
    /** Resolve once the sandbox is absent. Only called after `ACCEPTED`. */
    awaitDeleted(input: { readonly sandboxName: string; readonly signal: AbortSignal }): Promise<void>;
    /**
     * Attach a credential provider the GATEWAY holds to a sandbox — 4.1 (#3961).
     *
     * ═══ WHY A FIFTH CALL, AND WHY IT CARRIES NO CREDENTIAL ═══
     *
     * 4.1 requires collector credentials to be "an attached provider, injected
     * by the gateway — not passed in an environment the binary can read and
     * exfiltrate". Those are different threat models, not two spellings of one:
     * an env var is readable by everything in the sandbox, including the
     * third-party binary we are confining and anything it spawns, and it lands
     * in a core dump and in `/proc/<pid>/environ`.
     *
     * So this takes a NAME and nothing else. The credential itself is configured
     * on the gateway out of band — `provider create`, with a refresh strategy —
     * exactly as the signing key is, and never crosses this interface. A
     * transport that accepted a secret here would have reintroduced the thing
     * the bullet forbids, one layer further in.
     *
     * The gateway applies an attachment asynchronously and exposes a status verb
     * for it, so a caller that needs the credential present before it execs must
     * wait rather than assume — through `awaitProviderReady` below.
     *
     * THIS SENTENCE USED TO SAY "the collector bridge does exactly that", and it
     * was false (#5739). The bridge awaited this one unary and ran powerpipe
     * immediately; nothing in `src/` called the status verb, and the response's
     * own `receipt` field is documented "Persisted intent; readiness requires
     * current supervisor observations". A docstring asserting a wait that does not
     * happen is worse than no docstring: it is the sentence a reviewer relies on
     * to conclude the race is already handled.
     *
     * Returns the attachment rather than `void` so a caller has the receipt to
     * ask about.
     */
    attachProvider(input: {
        /** `CreatedSandbox.name`, never `.id` — #6204. */
        readonly sandboxName: string;
        readonly providerName: string;
        readonly signal: AbortSignal;
    }): Promise<ProviderAttachment>;

    /**
     * Wait until the gateway OBSERVES the credential installed, or refuse.
     *
     * Polls `GetSandboxProviderStatus` and classifies each reading with
     * `readinessVerdict` (`./provider-readiness`). Resolves only on `READY`;
     * throws `ProviderNotReadyError` on a refusing state, on an unrecognised one,
     * and when the bound is reached without a verdict. The abort signal ends the
     * wait, because this runs inside the collector's setup budget.
     *
     * A sibling of `awaitDeleted`, and polled for the same reason: the gateway
     * admits a mutation and applies it later, so the authoritative answer is the
     * observation and not the call that asked for it.
     */
    awaitProviderReady(input: {
        /** `CreatedSandbox.name`, never `.id` — #6204. */
        readonly sandboxName: string;
        readonly providerName: string;
        readonly receiptId: string | null;
        readonly signal: AbortSignal;
    }): Promise<void>;
}

/**
 * Raised when the exec stream ended WITHOUT an in-band exit event — 4.1.
 *
 * `ExecSandbox` is a streaming RPC (`ExecSandboxEvent`, `ExecSandboxExit`), so
 * the authoritative end of a run is an exit event, not the close of the
 * connection. A stream that closes without one has produced output nobody can
 * attribute an exit to, and the two readings — "the tool succeeded and the
 * connection dropped" and "the tool was killed mid-write" — are
 * indistinguishable from the bytes received.
 *
 * It is a SEPARATE error from unreachability because the collector must report
 * it differently: an unreachable gateway never ran anything, while this ran
 * something and cannot say what happened. Both are failures; only one of them
 * may have had side effects.
 *
 * A transport MUST throw this rather than returning a `SandboxExecResult` with
 * a null code and a null signal, because that shape is ambiguous with a clean
 * exit nobody recorded.
 */
export class SandboxExecIncompleteError extends Error {
    constructor(sandboxId: string, bytesSeen: number) {
        super(
            `the OpenShell exec stream for sandbox ${sandboxId} closed without an exit event ` +
                `after ${bytesSeen} byte(s); the run's outcome is unknown and is treated as a failure`,
        );
        this.name = 'SandboxExecIncompleteError';
    }
}

/**
 * Raised when an attached provider is not, and will not be, ready — #5739.
 *
 * Separate from `SandboxUnreachableError` because the gateway ANSWERED: it is
 * reachable, it took the attachment, and it is telling us the credential is not
 * installed. Conflating the two would report a withheld credential as an outage,
 * and an operator would go and check the wrong thing.
 */
export class ProviderNotReadyError extends Error {
    constructor(
        readonly providerName: string,
        readonly detail: string,
    ) {
        super(
            `the credential provider ${providerName} is not ready on this sandbox: ${detail}; `
                + 'the tool was not run, because it reads its credential from the attachment '
                + 'and from nothing else',
        );
        this.name = 'ProviderNotReadyError';
    }
}

/** Raised when the gateway cannot be reached or is not configured. */
export class SandboxUnreachableError extends Error {
    constructor(detail: string) {
        super(`the OpenShell gateway is not reachable: ${detail}`);
        this.name = 'SandboxUnreachableError';
    }
}

/**
 * The transport when none is configured. Every call refuses.
 *
 * This is what makes 4.2b (#3963) hold by construction: a deployment without a
 * gateway cannot silently run the tool locally, because the only thing it can
 * get from here is an error. There is no arm of this module that returns a
 * result without a transport.
 */
const refuse = (): never => {
    throw new SandboxUnreachableError('no transport is configured in this build');
};

/*
    `async` on every method, deliberately. The interface declares `Promise<…>`,
    and a method that throws SYNCHRONOUSLY while declaring a promise breaks the
    contract in the one way a caller cannot defend against: `transport
    .createSandbox(…).catch(handle)` never runs `handle`, because the throw
    happens before a promise exists. A test caught exactly that.
*/
export const unconfiguredTransport: SandboxTransport = {
    createSandbox: async () => refuse(),
    execSandbox: async () => refuse(),
    deleteSandbox: async () => refuse(),
    awaitDeleted: async () => refuse(),
    attachProvider: async () => refuse(),
    awaitProviderReady: async () => refuse(),
};
