/**
 * What an answer from an agent's signing key directory MEANS (Agent Pay 2.4):
 * the pure decisions of `lib/agentic/signing-directory.ts`.
 *
 *   1. VALID is an answer with at least one key. A well-formed empty list is not.
 *   2. A failure opens a finding at once only when it is about the directory;
 *      one that may pass by itself waits for a second daily failure.
 *   3. An open finding closes on a valid read and on nothing else a read can say.
 *   4. The finding names the agent, the origin and the reason, and carries no
 *      more of the address than its origin.
 */
import {
    describeSigningDirectoryFailure,
    isTransientFailure,
    planSigningDirectoryFinding,
    readingOf,
    SIGNING_DIRECTORY_OUTCOMES,
    signingDirectoryFindingText,
    type SigningDirectoryOutcome,
} from '@/lib/agentic/signing-directory';
import type { DirectoryFetchFailure, DirectoryFetchResult } from '@/lib/web-bot-auth/directory-reader';

type Keys = Extract<DirectoryFetchResult, { ok: true }>['keys'];
const answered = (ids: string[]): DirectoryFetchResult => ({
    ok: true,
    keys: new Map(ids.map((id) => [id, { kty: 'OKP', crv: 'Ed25519', x: id }])) as unknown as Keys,
});

const reading = (outcome: SigningDirectoryOutcome, httpStatus: number | null = null) => ({ outcome, httpStatus });

/** Failures that say something about the directory itself. */
const DEFINITIVE = [
    reading('NO_USABLE_KEY'),
    reading('REFUSED'),
    reading('WRONG_MEDIA_TYPE'),
    reading('TOO_LARGE'),
    reading('MALFORMED'),
    reading('HTTP_ERROR', 404),
    reading('HTTP_ERROR', 403),
];
/** Failures that may pass by themselves. */
const TRANSIENT = [reading('TIMEOUT'), reading('UNREACHABLE'), ...[408, 425, 429, 500, 503].map((status) => reading('HTTP_ERROR', status))];

const plan = (over: Partial<Parameters<typeof planSigningDirectoryFinding>[0]>) =>
    planSigningDirectoryFinding({
        reading: reading('MALFORMED'),
        failedDailyChecks: 1,
        holdsSpendingAuthority: true,
        finding: 'NONE',
        ...over,
    });

describe('what a read found', () => {
    it('is VALID only with at least one key, and lists the key ids sorted', () => {
        expect(readingOf(answered(['b', 'a']))).toEqual({ outcome: 'VALID', httpStatus: null, keyIds: ['a', 'b'] });
    });

    it('reads a well-formed directory with no key as unusable, never as valid', () => {
        expect(readingOf(answered([]))).toEqual({ outcome: 'NO_USABLE_KEY', httpStatus: null, keyIds: [] });
    });

    it.each<[DirectoryFetchFailure, SigningDirectoryOutcome]>([
        ['refused', 'REFUSED'],
        ['unreachable', 'UNREACHABLE'],
        ['timeout', 'TIMEOUT'],
        ['wrong_media_type', 'WRONG_MEDIA_TYPE'],
        ['too_large', 'TOO_LARGE'],
        ['malformed', 'MALFORMED'],
    ])('names the reader failure %s as %s, with no status and no key', (reason, outcome) => {
        expect(readingOf({ ok: false, reason })).toEqual({ outcome, httpStatus: null, keyIds: [] });
    });

    it('keeps the status of an HTTP failure', () => {
        expect(readingOf({ ok: false, reason: 'http_error', status: 503 })).toEqual({
            outcome: 'HTTP_ERROR',
            httpStatus: 503,
            keyIds: [],
        });
    });
});

describe('which failures may pass by themselves', () => {
    it.each(TRANSIENT)('$outcome $httpStatus may', (r) => expect(isTransientFailure(r)).toBe(true));
    it.each(DEFINITIVE)('$outcome $httpStatus does not', (r) => expect(isTransientFailure(r)).toBe(false));
    it('an HTTP failure whose status nobody recorded is about the directory', () => {
        expect(isTransientFailure(reading('HTTP_ERROR'))).toBe(false);
    });
});

describe('what a read does to the finding', () => {
    it.each(DEFINITIVE)('$outcome $httpStatus opens it at once, even on a read a person asked for', (r) => {
        expect(plan({ reading: r, failedDailyChecks: 0 })).toBe('OPEN');
    });

    it.each(TRANSIENT)('$outcome $httpStatus waits for the second failed daily check', (r) => {
        expect(plan({ reading: r, failedDailyChecks: 0 })).toBe('WAIT');
        expect(plan({ reading: r, failedDailyChecks: 1 })).toBe('WAIT');
        expect(plan({ reading: r, failedDailyChecks: 2 })).toBe('OPEN');
        expect(plan({ reading: r, failedDailyChecks: 2, finding: 'CLOSED' })).toBe('REOPEN');
    });

    it.each([...DEFINITIVE, ...TRANSIENT])('$outcome $httpStatus raises nothing about an agent that cannot spend', (r) => {
        expect(plan({ reading: r, failedDailyChecks: 9, holdsSpendingAuthority: false })).toBe('NONE');
    });

    it('reopens the agent own finding rather than opening a second', () => {
        expect(plan({ finding: 'CLOSED' })).toBe('REOPEN');
    });

    it('holds an open finding through every failure, with or without spending authority', () => {
        for (const r of [...DEFINITIVE, ...TRANSIENT]) {
            for (const holdsSpendingAuthority of [true, false]) {
                expect(plan({ reading: r, failedDailyChecks: 0, holdsSpendingAuthority, finding: 'OPEN' })).toBe('HOLD');
            }
        }
    });

    it('closes an open finding on a valid read, whatever the agent may spend, and opens none', () => {
        const valid = { reading: reading('VALID'), failedDailyChecks: 0 };
        expect(plan({ ...valid, finding: 'OPEN' })).toBe('CLOSE');
        expect(plan({ ...valid, finding: 'OPEN', holdsSpendingAuthority: false })).toBe('CLOSE');
        expect(plan({ ...valid, finding: 'NONE' })).toBe('NONE');
        expect(plan({ ...valid, finding: 'CLOSED' })).toBe('NONE');
    });
});

describe('the finding text', () => {
    it('names the agent, the origin and the reason', () => {
        const text = signingDirectoryFindingText({
            agentName: 'Buyer',
            origin: 'https://agent.example',
            reading: reading('HTTP_ERROR', 404),
        });
        expect(text.title).toContain('"Buyer"');
        expect(text.description).toContain('https://agent.example');
        expect(text.description).toContain('HTTP status 404');
    });

    it('gives every outcome its own reason', () => {
        const reasons = SIGNING_DIRECTORY_OUTCOMES.map((o) => describeSigningDirectoryFailure(reading(o)));
        expect(new Set(reasons).size).toBe(SIGNING_DIRECTORY_OUTCOMES.length);
    });
});
