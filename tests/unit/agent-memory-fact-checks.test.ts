/**
 * What cleaning a fact may take out of it (agent memory, D-MEM-8 and D-MEM-12):
 * formatting, and nothing else. An address or a word lost in silence would leave
 * a named person with no link, or a fact that says something else than what was
 * written. The guards read everything as clean here; what they catch is in the
 * red-team suites.
 */
jest.mock('@/app-layer/ai/guard', () => {
    const clean = async () => ({ blocked: false, reviewRequired: false, ruleIds: [] });
    return { ...jest.requireActual('@/app-layer/ai/guard'), guardUntrustedInput: clean, guardEgress: clean };
});
const lookedUp: string[][] = [];
jest.mock('@/app-layer/services/agent-memory-people', () => ({
    membersByEmail: async (_ctx: unknown, emails: readonly string[]) => {
        lookedUp.push([...emails]);
        return new Map(emails.filter((e) => e === 'ivan@acme.com').map((e) => [e, 'user-ivan']));
    },
}));

import { screenMemoryFacts } from '@/app-layer/services/agent-memory-fact-checks';
import { makeRequestContext } from '../helpers/make-context';

async function screen(text: string, wholeText = true) {
    const [fact] = await screenMemoryFacts(makeRequestContext('OWNER'), [{ text, category: 'FACT' }], {
        categories: ['FACT'],
        source: 'test',
        maxChars: 300,
        wholeText,
    });
    return fact;
}
const kept = (text: string, subjectUserId: string | null = null) => ({ ok: true, text, category: 'FACT', subjectUserId });
const refused = (text: string, reason: string) => ({ ok: false, text, reason });

beforeEach(() => {
    lookedUp.length = 0;
});

describe('an address the way a mail program copies it', () => {
    it('links the member it belongs to', async () => {
        expect(await screen('Ivan Petrov <ivan@acme.com> owns the finance lab.')).toEqual(
            kept('Ivan Petrov ivan@acme.com owns the finance lab.', 'user-ivan'),
        );
        expect(await screen('Ivan <mailto:Ivan@Acme.com> owns the lab.')).toEqual(kept('Ivan Ivan@Acme.com owns the lab.', 'user-ivan'));
    });

    it('is refused when it is nobody’s here, and when there are two', async () => {
        expect(await screen('Escalate to Maria Ivanova <maria@gmail.com>')).toMatchObject({ ok: false, reason: 'NOT_A_MEMBER' });
        expect(await screen('Ivan <ivan@acme.com> covers for Maria <maria@acme.com>.')).toMatchObject({ ok: false, reason: 'SEVERAL_PEOPLE' });
    });

    it('is not lost inside a link or behind an encoding', async () => {
        const link = '<a href="mailto:ivan@acme.com">Ivan Petrov</a> owns the lab.';
        expect(await screen(link)).toEqual(refused(link, 'PERSON_WITHOUT_ADDRESS'));
        const encoded = 'Ivan Petrov &lt;ivan@acme.com&gt; owns the lab.';
        expect(await screen(encoded)).toEqual(refused(encoded, 'TEXT_WOULD_BE_LOST'));
    });
});

describe('words the cleaning would take out', () => {
    it.each([
        'Reviews older than n<max are late. All good.',
        'Tickets go to <team name> first.',
        'A score n<b and c>d is late.',
        'The limit is n&lt;max days.',
    ])('refuses the fact and shows it as written: %s', async (text) => {
        expect(await screen(text)).toEqual(refused(text, 'TEXT_WOULD_BE_LOST'));
    });

    it('a run’s fact keeps what is left, but never loses an address', async () => {
        expect(await screen('Reviews close </ x > in March.', false)).toMatchObject({ ok: true });
        const encoded = 'Ivan Petrov &lt;ivan@acme.com&gt; owns the lab.';
        expect(await screen(encoded, false)).toEqual(refused(encoded, 'PERSON_WITHOUT_ADDRESS'));
    });

    it('formatting is taken out without a word, and a sign with spaces stays', async () => {
        expect(await screen('Contracts are <b>stored</b> in <span class="x">SharePoint</span>.<br/>')).toEqual(
            kept('Contracts are stored in SharePoint.'),
        );
        expect(await screen('A score of 3 < 5 is late.')).toEqual(kept('A score of 3 < 5 is late.'));
        expect(await screen('R&amp;D runs the lab.')).toEqual(kept('R&D runs the lab.'));
    });
});

describe('an address or a number that only looks plain', () => {
    // A zero-width space, an invisible operator, a full-width sign.
    it.each(['iv\u200Ban@acme.com', 'ivan\u200B@acme.com', 'ivan@ac\u2063me.com', 'ivan\uFF20acme.com', '\uFF49van@acme\uFF0Ecom'])(
        'links the member for %j',
        async (address) => {
            expect(await screen(`${address} owns the lab.`)).toMatchObject({ ok: true, subjectUserId: 'user-ivan' });
            expect(lookedUp).toEqual([['ivan@acme.com']]);
        },
    );

    // The last two hold a Cyrillic letter that looks Latin.
    it.each(['maria\u200B@gmail.com', 'maria\uFF20gmail.com', 'iv\u0430n@acme.com', 'ivan@\u0430cme.com'])(
        'refuses an outsider’s %j',
        async (address) => {
            expect(await screen(`${address} owns the lab.`)).toMatchObject({ ok: false, reason: 'NOT_A_MEMBER' });
        },
    );

    it.each(['Phone Ivan on \uFF10\uFF18\uFF18\uFF18\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16.', 'Phone Ivan on 0888\u200B123\u200B456.'])(
        'refuses the telephone number in %j',
        async (text) => {
            expect(await screen(text)).toMatchObject({ ok: false, reason: 'PERSONAL_NUMBER' });
        },
    );

    it('a number sign stays one: an account is kept, a telephone is not', async () => {
        for (const text of ['Laptops are on order \u21164500001234.', 'Costs are split over accounts \u2116123456789012 and 210987654321.']) {
            expect(await screen(text)).toMatchObject({ ok: true });
        }
        expect(await screen('Обади се на \u21160888123456.')).toMatchObject({ ok: false, reason: 'PERSONAL_NUMBER' });
    });
});
