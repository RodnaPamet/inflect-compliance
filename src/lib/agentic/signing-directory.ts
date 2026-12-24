/**
 * WHERE AN AGENT PUBLISHES ITS SIGNING KEYS — the pure half
 * (docs/ai-architecture/mastercard-agent-pay.md 2.4, "Know Your Agent").
 *
 * An agent that buys signs its requests, and a merchant checks the signature
 * against the keys its operator publishes in a Web Bot Auth key directory. A
 * person records that directory on the register;
 * `usecases/agent-signing-directory.ts` reads it with
 * `lib/web-bot-auth/directory-reader.ts` and hands the answer here. This module
 * decides what an answer MEANS: whether it is valid, and what it does to the
 * agent's finding. No database, no clock, no socket.
 *
 * ── VALID ───────────────────────────────────────────────────────────────────
 *
 * The directory answered 200 with the directory media type and a well-formed
 * key list, inside the reader's caps, holding at least one usable Ed25519 key.
 * An EMPTY list is a well-formed answer to the reader and is not valid here:
 * nothing can be checked against no key.
 *
 * It does NOT say the directory's own response signature was verified (the
 * reader does not check it), that the keys belong to this agent, or that the
 * agent signs with one of them. Those need a signed request.
 *
 * ── THE FINDING ─────────────────────────────────────────────────────────────
 *
 *   AGENT_SIGNING_DIRECTORY_INVALID, one per agent, and only for an agent that
 *   HOLDS SPENDING AUTHORITY (an envelope neither withdrawn nor expired).
 *
 *   answered, and unusable     opens at once: reading again tomorrow changes
 *                              nothing until somebody fixes it
 *   no answer, or a 5xx        opens once two DAILY checks in a row have
 *                              failed: a short outage is not a broken directory
 *   valid                      closes it
 *   anything else              holds it. An expired envelope, a cleared or
 *                              changed URL and a missed check are not evidence
 *                              that the directory works.
 *
 * Its other end is a person withdrawing the agent's last envelope, which is
 * `closeSigningDirectoryFindingAfterWithdrawalInTx` in the usecase, not a read.
 *
 * Client-safe: the reader's types are imported as types only.
 */
import type { DirectoryFetchFailure, DirectoryFetchResult } from '@/lib/web-bot-auth/directory-reader';

/**
 * What a read can find. The CHECK `AgentSigningDirectory_outcome_known` holds
 * the same list; `tests/integration/agent-signing-directory.test.ts` stores each.
 */
export const SIGNING_DIRECTORY_OUTCOMES = [
    'VALID',
    'NO_USABLE_KEY',
    'REFUSED',
    'HTTP_ERROR',
    'WRONG_MEDIA_TYPE',
    'TOO_LARGE',
    'MALFORMED',
    'TIMEOUT',
    'UNREACHABLE',
] as const;
export type SigningDirectoryOutcome = (typeof SIGNING_DIRECTORY_OUTCOMES)[number];
export type SigningDirectoryFailure = Exclude<SigningDirectoryOutcome, 'VALID'>;

/** The named refusals of the writer, carried as `details.reason`. */
export type SigningDirectoryRefusal =
    | 'AGENT_NOT_FOUND'
    | 'AGENT_RETIRED'
    | 'DIRECTORY_URL_INVALID'
    | 'DIRECTORY_NOT_RECORDED';

/** One read, as it is recorded. */
export interface SigningDirectoryReading {
    readonly outcome: SigningDirectoryOutcome;
    /** For HTTP_ERROR only. */
    readonly httpStatus: number | null;
    /** The key ids it held, sorted. Empty unless VALID. */
    readonly keyIds: readonly string[];
}

const OUTCOME_OF: Readonly<Record<DirectoryFetchFailure, SigningDirectoryFailure>> = {
    refused: 'REFUSED',
    unreachable: 'UNREACHABLE',
    timeout: 'TIMEOUT',
    http_error: 'HTTP_ERROR',
    wrong_media_type: 'WRONG_MEDIA_TYPE',
    too_large: 'TOO_LARGE',
    malformed: 'MALFORMED',
};

export function readingOf(result: DirectoryFetchResult): SigningDirectoryReading {
    if (result.ok) {
        const keyIds = [...result.keys.keys()].sort();
        return { outcome: keyIds.length > 0 ? 'VALID' : 'NO_USABLE_KEY', httpStatus: null, keyIds };
    }
    const outcome = OUTCOME_OF[result.reason];
    return { outcome, httpStatus: outcome === 'HTTP_ERROR' ? (result.status ?? null) : null, keyIds: [] };
}

/** DAILY checks that must fail in a row before a failure that may pass by itself is a finding. */
export const TRANSIENT_FAILURES_BEFORE_FINDING = 2;

/** The client-error answers that ask the caller to try again later: timed out, too early, too many requests. */
const TRY_AGAIN_STATUSES: ReadonlySet<number> = new Set([408, 425, 429]);

/**
 * Whether a failure may pass by itself: nobody answered, the server said the
 * fault was its own, or it asked for the request again later. Every other
 * answer is about the directory, and stays true until somebody changes it.
 */
export function isTransientFailure(reading: Pick<SigningDirectoryReading, 'outcome' | 'httpStatus'>): boolean {
    if (reading.outcome === 'TIMEOUT' || reading.outcome === 'UNREACHABLE') return true;
    if (reading.outcome !== 'HTTP_ERROR' || reading.httpStatus === null) return false;
    return reading.httpStatus >= 500 || TRY_AGAIN_STATUSES.has(reading.httpStatus);
}

export const SIGNING_DIRECTORY_FINDING_SOURCE_KIND = 'AGENT_SIGNING_DIRECTORY_INVALID';
/**
 * HIGH and a NONCONFORMITY, as both sibling findings about an agent that can
 * spend are (`SPENDING_AUTHORITY_WIDENED`, the harness's
 * `SPENDING_AGENT_UNDECLARED`): the subject is an agent that can move money,
 * and what the register says about it is not true.
 */
export const SIGNING_DIRECTORY_FINDING_SEVERITY = 'HIGH' as const;
export const SIGNING_DIRECTORY_FINDING_TYPE = 'NONCONFORMITY' as const;
/** The daily check's `IntegrationExecution.automationKey`. */
export const SIGNING_DIRECTORY_CHECK_AUTOMATION_KEY = 'agentic.signing_directory_check';
/** That finding's `sourceRef`: one per agent, whatever URL was recorded. */
export const signingDirectoryRefOf = (agentId: string): string => agentId;

export type SigningDirectoryFindingAction =
    /** Nothing open, and nothing to open. */
    | 'NONE'
    /** A failure that may pass by itself, seen on fewer than two daily checks. */
    | 'WAIT'
    | 'OPEN'
    /** The agent's own finding was closed and the condition is back. */
    | 'REOPEN'
    /** Open, and this read is no evidence that it should not be. */
    | 'HOLD'
    | 'CLOSE';

/** What one read does to the agent's finding. */
export function planSigningDirectoryFinding(input: {
    readonly reading: Pick<SigningDirectoryReading, 'outcome' | 'httpStatus'>;
    /** Daily checks failed in a row, this one included when it was one. */
    readonly failedDailyChecks: number;
    /** An envelope neither withdrawn nor expired. */
    readonly holdsSpendingAuthority: boolean;
    readonly finding: 'NONE' | 'OPEN' | 'CLOSED';
}): SigningDirectoryFindingAction {
    if (input.reading.outcome === 'VALID') return input.finding === 'OPEN' ? 'CLOSE' : 'NONE';
    if (input.finding === 'OPEN') return 'HOLD';
    if (!input.holdsSpendingAuthority) return 'NONE';
    if (isTransientFailure(input.reading) && input.failedDailyChecks < TRANSIENT_FAILURES_BEFORE_FINDING) return 'WAIT';
    return input.finding === 'CLOSED' ? 'REOPEN' : 'OPEN';
}

/** What went wrong, for the finding. The page has its own words (`admin.agentDetail.spending.directory`). */
export function describeSigningDirectoryFailure(reading: Pick<SigningDirectoryReading, 'outcome' | 'httpStatus'>): string {
    switch (reading.outcome) {
        case 'VALID':
            return 'it is valid';
        case 'NO_USABLE_KEY':
            return 'it lists no usable Ed25519 key';
        case 'REFUSED':
            return 'the address is a private one, or it redirects, and Inflect follows neither';
        case 'HTTP_ERROR':
            return `it answered with HTTP status ${reading.httpStatus ?? 'unknown'}`;
        case 'WRONG_MEDIA_TYPE':
            return 'it did not answer with the key-directory media type';
        case 'TOO_LARGE':
            return 'its answer is larger than a key directory may be';
        case 'MALFORMED':
            return 'its answer is not a key directory';
        case 'TIMEOUT':
            return 'it did not answer in time';
        case 'UNREACHABLE':
            return 'it could not be reached';
    }
}

/** The finding's text: the agent's name, the directory's origin and the reason, and nothing else. */
export function signingDirectoryFindingText(input: {
    readonly agentName: string;
    readonly origin: string;
    readonly reading: Pick<SigningDirectoryReading, 'outcome' | 'httpStatus'>;
}): { title: string; description: string } {
    return {
        title: `The signing key directory of spending agent "${input.agentName}" cannot be used`,
        description:
            `The register records ${input.origin} as the place where the agent "${input.agentName}" publishes its ` +
            'signing keys, and the agent holds a spending authority. Inflect read the directory and could not use ' +
            `it: ${describeSigningDirectoryFailure(input.reading)}. A merchant that checks the agent's signed ` +
            'requests against that directory cannot confirm who is buying. Fix the directory, or record the right ' +
            'one. This finding closes when a later read of the recorded directory is valid, or when the ' +
            "agent's spending authority is withdrawn.",
    };
}
