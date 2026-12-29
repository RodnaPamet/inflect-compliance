/**
 * The numbers of a test count that wait on the phone (Infleqt Audit 7b), and
 * signing out with them.
 *
 *   - a page thrown away with three waiting sends the three when it opens again,
 *     each once and with its own key;
 *   - what is stored holds no code, name, place, words or figure of the book;
 *   - one that is refused stays with its reason and holds back its own line only;
 *   - nobody else's are read, sent or cleared;
 *   - without storage they are in the page, and it is said.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockSignOut = jest.fn(async () => undefined);
let mockSession: () => Promise<unknown>;
jest.mock('next-auth/react', () => ({ signOut: (...of: unknown[]) => mockSignOut(...(of as [])), getSession: () => mockSession() }));

import type * as Waiting from '@/lib/audit-inventory/waiting-numbers';
import { useSignOut } from '@/lib/hooks/use-sign-out';
import { dropUnsent, unsentOf } from '@/lib/hooks/unsent-work';
import { SignOutForm } from '@/components/auth/SignOutForm';

/** The page as it opens: whatever it held is gone, what the phone holds is not. */
function openPage(): typeof Waiting {
    let page: typeof Waiting;
    jest.isolateModules(() => {
        page = jest.requireActual<typeof Waiting>('@/lib/audit-inventory/waiting-numbers');
    });
    return page!;
}

const ANN = { tenantId: 'tenant-1', userId: 'user-ann', countId: 'count-1' };
const BORIS = { ...ANN, userId: 'user-boris' };
let clock = 0;
const number = (over: Partial<Waiting.WaitingNumber> = {}): Waiting.WaitingNumber => {
    clock += 1;
    return {
        commandKey: `key-${clock}`, lineId: `line-${clock}`, kind: 'COUNTED', typed: '40', notClients: '', damaged: '', cameIn: '', wentOut: '', countedOn: '2025-12-31', countedAt: '2025-12-31T16:05:00.000Z',
        fromPaper: false, remarkCode: null, round: 1, again: false, knownParts: 0, replacesEntryId: null, hadWords: false, typedAt: clock, refused: null, ...over,
    };
};
const saved = () => ({ saved: true as const });
const ASKED = { userId: ANN.userId, knownParts: 0 };
const refusal = (status: number | undefined, details?: object) => Object.assign(new Error('no'), { status, details });

beforeEach(() => {
    window.localStorage.clear();
    mockLocale = 'en';
    clock = 0;
    mockSignOut.mockClear();
    mockSession = async () => ({ user: { id: ANN.userId } });
    // Whatever an earlier test left in the page.
    dropUnsent(...unsentOf(ANN.userId));
});
afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
});

describe('a page that is thrown away', () => {
    it('has its three numbers when it opens again, sends each once and keeps none', async () => {
        const before = openPage();
        ['40', '12*48+6', '1,5'].forEach((typed) => before.keepWaiting(ANN, number({ typed })));

        const after = openPage();
        expect(after.waitingIn(ANN).map(({ typed, commandKey }) => [typed, commandKey])).toEqual([['40', 'key-1'], ['12*48+6', 'key-2'], ['1,5', 'key-3']]);
        const send = jest.fn(async () => saved());
        // The page asks twice, on opening and when the signal comes: it is one sending.
        await Promise.all([after.sendWaiting(ANN, send), after.sendWaiting(ANN, send)]);
        expect(send.mock.calls.map(([one]: unknown[]) => (one as Waiting.WaitingNumber).commandKey)).toEqual(['key-1', 'key-2', 'key-3']);
        expect(after.waitingIn(ANN)).toEqual([]);
        expect(window.localStorage.length).toBe(0);
    });

    it('stores ids, codes and what was typed as a figure, and no words', () => {
        const page = openPage();
        page.keepWaiting(ANN, number({ hadWords: true, remarkCode: 'OTHER', replacesEntryId: 'entry-9' }), { note: 'Behind the Kettle K-20', spot: 'Main hall' });
        const [key] = Object.keys(window.localStorage);
        expect(key).toBe('inflect:unsent:tenant-1:user-ann:stock-count:count-1:key-1');
        const kept = JSON.parse(window.localStorage.getItem(key!)!);
        expect(Object.keys(kept).sort()).toEqual([
            'again', 'cameIn', 'commandKey', 'countedAt', 'countedOn', 'damaged', 'fromPaper', 'hadWords', 'kind', 'knownParts', 'lineId', 'notClients', 'refused', 'remarkCode', 'replacesEntryId', 'round', 'typed', 'typedAt', 'wentOut',
        ]);
        expect(window.localStorage.getItem(key!)).not.toMatch(/Kettle|K-20|Main hall/);
        expect(page.wordsOf(ANN, kept)).toEqual({ note: 'Behind the Kettle K-20', spot: 'Main hall' });
    });

    it('does not send one whose words went with the page: they are asked for', async () => {
        openPage().keepWaiting(ANN, number({ hadWords: true }), { note: 'Broken scale', spot: null });
        const after = openPage();
        const send = jest.fn(async () => saved());
        expect(after.wordsOf(ANN, after.waitingIn(ANN)[0]!)).toBeNull();
        await after.sendWaiting(ANN, send);
        expect(send).not.toHaveBeenCalled();
        // Written again, it goes with the same key.
        after.keepWaiting(ANN, after.waitingIn(ANN)[0]!, { note: 'Broken scale', spot: null });
        await after.sendWaiting(ANN, send);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ commandKey: 'key-1' }), { note: 'Broken scale', spot: null });
    });
});

describe('sending', () => {
    it('stops at the first without an answer, and keeps that and the rest', async () => {
        const page = openPage();
        [1, 2, 3].forEach(() => page.keepWaiting(ANN, number()));
        const send = jest.fn(async () => page.resultOfFailure(refusal(undefined), ASKED));
        send.mockImplementationOnce(async () => saved() as never);
        expect(await page.sendWaiting(ANN, send)).toBe('NO_ANSWER');
        expect(send).toHaveBeenCalledTimes(2);
        expect(page.waitingIn(ANN).map(({ commandKey, refused }) => [commandKey, refused])).toEqual([['key-2', null], ['key-3', null]]);
    });

    it.each([
        [undefined, undefined, { later: 'NO_ANSWER' }],
        [503, undefined, { later: 'BUSY' }],
        [429, undefined, { later: 'BUSY' }],
        [401, undefined, { later: 'SIGNED_OUT' }],
        [409, { reason: 'TYPED_BY_ANOTHER_PERSON' }, { later: 'ANOTHER_PERSON' }],
        [409, { reason: 'COUNT_SET_ASIDE' }, { refused: { reason: 'COUNT_SET_ASIDE', round: null, parts: null, areMine: false } }],
        [409, { reason: 'COUNT_ROUND_OVER', round: 2 }, { refused: { reason: 'COUNT_ROUND_OVER', round: 2, parts: null, areMine: false } }],
        [409, { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: [{}, {}] }, { refused: { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: 2, areMine: false } }],
        [409, { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: [{ by: { id: 'user-ann' } }] }, { refused: { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: 1, areMine: true } }],
        [409, { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: [{ by: { id: 'user-ann' } }, { by: { id: 'user-boris' } }] }, { refused: { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: 2, areMine: false } }],
        [404, undefined, { refused: { reason: 'NOT_FOUND', round: null, parts: null, areMine: false } }],
        [403, undefined, { refused: { reason: 'OTHER', round: null, parts: null, areMine: false } }],
    ])('%s %j is %j', (status, details, result) => {
        expect(openPage().resultOfFailure(refusal(status, details), ASKED)).toEqual(result);
    });

    it('keeps a refused one with its reason, holds back its line and no other', async () => {
        const page = openPage();
        page.keepWaiting(ANN, number({ lineId: 'pan' }));
        page.keepWaiting(ANN, number({ lineId: 'pan', knownParts: 1 }));
        page.keepWaiting(ANN, number({ lineId: 'kettle' }));
        const send = jest.fn(async ({ lineId }: Waiting.WaitingNumber) => (lineId === 'pan' ? page.resultOfFailure(refusal(409, { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: [{}] }), ASKED) : saved()));
        expect(await page.sendWaiting(ANN, send)).toBe('DONE');
        expect(send.mock.calls.map(([{ commandKey }]) => commandKey)).toEqual(['key-1', 'key-3']);
        const reopened = openPage();
        expect(reopened.waitingIn(ANN).map(({ commandKey, refused }) => [commandKey, refused?.reason])).toEqual([['key-1', 'COUNT_LINE_HAS_ANOTHER_PART'], ['key-2', undefined]]);
        // "Another place": the later one of the line is then the third part, and is not asked about again.
        reopened.keepWaiting(ANN, { ...reopened.waitingIn(ANN)[0]!, knownParts: 1, refused: null });
        const parts: number[] = [];
        await reopened.sendWaiting(ANN, async ({ knownParts }) => {
            parts.push(knownParts);
            return saved();
        });
        expect(parts).toEqual([1, 2]);
        expect(reopened.waitingIn(ANN)).toEqual([]);
    });

    it('measures the later ones of a line again when one before them is saved into a new round or discarded', async () => {
        const page = openPage();
        page.keepWaiting(ANN, number({ lineId: 'pan', again: true, knownParts: 1 }));
        page.keepWaiting(ANN, number({ lineId: 'pan', knownParts: 2 }));
        const sent: number[][] = [];
        await page.sendWaiting(ANN, async ({ round, knownParts }) => {
            sent.push([round, knownParts]);
            return saved();
        });
        expect(sent).toEqual([[1, 1], [2, 1]]);

        page.keepWaiting(ANN, number({ lineId: 'pot' }));
        page.keepWaiting(ANN, number({ lineId: 'pot', knownParts: 1 }));
        page.discardWaiting(ANN, page.waitingIn(ANN)[0]!);
        expect(page.waitingIn(ANN).map(({ knownParts }) => knownParts)).toEqual([0]);
    });

    it('does not learn of a colleague’s part from its own answer: the next number is asked about it', async () => {
        const page = openPage();
        page.keepWaiting(ANN, number({ lineId: 'pan', typed: '40' }));
        page.keepWaiting(ANN, number({ lineId: 'pan', typed: '60', knownParts: 1 }));
        const sent: (string | number | null)[][] = [];
        await page.sendWaiting(ANN, async ({ typed, knownParts }) => {
            sent.push([typed, knownParts]);
            // Boris saved one of the same line just after the first.
            return sent.length === 1 ? saved() : { refused: { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: 2, areMine: false } };
        });
        expect(sent).toEqual([['40', 0], ['60', 1]]);
        expect(page.waitingIn(ANN)).toHaveLength(1);
    });

    it('does not bring back one that was discarded while it was on its way', async () => {
        const page = openPage();
        page.keepWaiting(ANN, number());
        await page.sendWaiting(ANN, async (one) => {
            page.discardWaiting(ANN, one);
            return { refused: { reason: 'COUNT_SET_ASIDE', round: null, parts: null, areMine: false } };
        });
        expect(page.waitingIn(ANN)).toEqual([]);
    });
});

it('counts the waiting parts of a line with the server’s', () => {
    const { knownWith } = openPage();
    const line = { round: 1, parts: 1 };
    expect(knownWith(line, [])).toEqual(line);
    expect(knownWith(line, [number(), number({ kind: 'NOT_COUNTED', typed: null }), number({ replacesEntryId: 'e' })])).toEqual({ round: 1, parts: 2 });
    expect(knownWith(line, [number({ kind: 'ASKED_AGAIN', typed: null }), number()])).toEqual({ round: 2, parts: 1 });
});

it('another person’s are never read, and an unreadable one hides none', () => {
    const page = openPage();
    page.keepWaiting(ANN, number());
    expect(page.waitingIn(BORIS)).toEqual([]);
    expect(page.waitingIn({ ...ANN, countId: 'count-2' })).toEqual([]);
    window.localStorage.setItem('inflect:unsent:tenant-1:user-ann:stock-count:count-1:key-9', '{"half');
    expect(page.waitingIn(ANN)).toHaveLength(1);
    expect([unsentOf(ANN.userId).length, unsentOf(BORIS.userId).length]).toEqual([2, 0]);
});

it('without storage they are in the page, and it is said', async () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError');
    });
    const page = openPage();
    page.keepWaiting(ANN, number());
    expect([page.waitingIn(ANN).length, page.areOnlyInPage(ANN), page.areOnlyInPage(BORIS)]).toEqual([1, true, false]);
    await page.sendWaiting(ANN, async () => saved());
    expect([page.waitingIn(ANN).length, page.areOnlyInPage(ANN)]).toEqual([0, false]);
});

describe.each(['en', 'bg'] as const)('signing out, in %s', (locale) => {
    const keep = (scope: Waiting.WaitingScope) => openPage().keepWaiting(scope, number());
    function Leave() {
        const signOut = useSignOut();
        return <button onClick={() => void signOut()}>out</button>;
    }
    const leave = async () => {
        render(<Leave />);
        await act(async () => fireEvent.click(screen.getByText('out')));
    };
    beforeEach(() => {
        mockLocale = locale;
    });

    it('asks nothing when nothing waits, also not who is signed in', async () => {
        const [confirm, session] = [jest.spyOn(window, 'confirm'), jest.fn()];
        mockSession = session;
        await leave();
        expect(confirm).not.toHaveBeenCalled();
        expect(session).not.toHaveBeenCalled();
        expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: '/login' });
    });

    it('asks with their number: no stays, yes clears theirs and nobody else’s', async () => {
        keep(ANN);
        keep({ ...ANN, tenantId: 'tenant-2' });
        keep(BORIS);
        const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
        await leave();
        expect(confirm).toHaveBeenCalledWith(expect.stringMatching(locale === 'en' ? /^2 numbers of a stock count wait/ : /^2 числа от преброяване чакат/));
        expect(mockSignOut).not.toHaveBeenCalled();
        expect(window.localStorage.length).toBe(3);
        cleanup();
        confirm.mockReturnValue(true);
        await leave();
        expect(mockSignOut).toHaveBeenCalledTimes(1);
        expect(Object.keys(window.localStorage)).toEqual([expect.stringContaining(':user-boris:')]);
    });

    it('clears nothing of another person, or of one whose sign-in cannot be read', async () => {
        keep(BORIS);
        const confirm = jest.spyOn(window, 'confirm');
        await leave();
        cleanup();
        mockSession = async () => null;
        await leave();
        cleanup();
        mockSession = async () => Promise.reject(new Error('offline'));
        await leave();
        expect(confirm).not.toHaveBeenCalled();
        expect(mockSignOut).toHaveBeenCalledTimes(3);
        expect(window.localStorage.length).toBe(1);
    });

    it('a page that signs out on the server asks before its form goes', async () => {
        keep(ANN);
        const action = jest.fn(async () => undefined);
        const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
        render(
            <SignOutForm action={action}>
                <button type="submit">out</button>
            </SignOutForm>,
        );
        await act(async () => fireEvent.click(screen.getByText('out')));
        expect(action).not.toHaveBeenCalled();
        confirm.mockReturnValue(true);
        await act(async () => fireEvent.click(screen.getByText('out')));
        await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
        expect(window.localStorage.length).toBe(0);
    });
});
