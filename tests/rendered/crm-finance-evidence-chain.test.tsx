/**
 * The finance page's evidence chain sheet (roadmap F5, first and second gates), rendered
 * over each answer the server gives: nothing to assess, a cut read, entries
 * under way left uncompared, no gaps, gaps, and a failed read. Each is worded
 * as itself: an empty population is never "no gaps", and a cut read lists no
 * entry. A gap opens its entry. Every answer says when it was read, and an
 * earlier one that could not be refreshed says so.
 */
import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';

/** `{n, plural, one {…} other {…}}` and `{x}`, as next-intl formats them in English. */
jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const format = (template: string, params: Record<string, unknown> = {}) =>
        template
            .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, name: string, one: string, other: string) =>
                (Number(params[name]) === 1 ? one : other).replace(/#/g, String(params[name])),
            )
            .replace(/\{(\w+)\}/g, (_m, name: string) => (name in params ? String(params[name]) : `{${name}}`));
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            const v = resolve(ns, key);
            return typeof v === 'string' ? format(v, params) : key;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

/** What the evidence chain read answers, and the paths read. */
const mockAnswer: { data: unknown; error: unknown; isValidating: boolean } = { data: undefined, error: undefined, isValidating: false };
const mockPaths: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path) mockPaths.push(path);
        return { data: mockAnswer.data, error: mockAnswer.error, isLoading: false, isValidating: mockAnswer.isValidating, mutate: () => Promise.resolve() };
    },
}));

import { EvidenceChainSheet } from '@/app/t/[tenantSlug]/(app)/crm/finance/EvidenceChainSheet';
import type { EvidenceChainWire } from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';
import { CRM_EVIDENCE_CHAIN_READ_CAPS, CRM_EVIDENCE_GAP_CODES, CRM_EVIDENCE_NEXT_STEPS } from '@/lib/crm/invoice-evidence-chain';

const NOW = '2027-03-01T12:00:00.000Z';

function show(data: EvidenceChainWire | undefined, error?: unknown) {
    mockAnswer.data = data;
    mockAnswer.error = error;
    const onOpenIntent = jest.fn();
    const utils = render(<EvidenceChainSheet onClose={jest.fn()} onOpenIntent={onOpenIntent} />);
    return { ...utils, onOpenIntent };
}

const sheet = () => screen.getByTestId('crm-finance-evidence-chain');

/** What names a row, as an entry issued by hand with nothing confirmed yet reads. */
const ROW = {
    quoteId: null,
    buyerName: 'Пример Трейд ООД',
    issuer: 'MANUAL',
    issuerConnection: null,
    last: null,
    lastUnread: false,
    orderReference: null,
    erpInvoices: [] as Array<{ documentNumber: string; issueDay: string }>,
    mayAct: true,
} as const;

const COMPLETE: Extract<EvidenceChainWire, { status: 'COMPLETE' }> = {
    status: 'COMPLETE',
    now: NOW,
    assessed: 6,
    openOffers: 0,
    thresholds: { handoffLinkDays: 14, issueRetryDays: 14, linkRecordDays: 7, acceptedOfferDays: 14 },
    counts: { ATTEMPT_UNRESOLVED: 1, ERP_ALSO_ISSUED: 0, IN_REVIEW_OPEN: 0, HANDED_OFF_NO_LINK: 2, ISSUING_NO_INVOICE: 1, ACCEPTED_NOT_OFFERED: 0, LINKED_NO_RECORD: 1, REVISION_NOT_RECONCILED: 0 },
    gaps: [
        { ...ROW, next: 'RECONCILE_ATTEMPT', intentId: 'i-att', quoteNumber: 4, quoteReference: 'Q-0004', revisionNumber: 1, status: 'ISSUING', code: 'ATTEMPT_UNRESOLVED', since: '2027-02-28T12:00:00.000Z', ageDays: 1 },
        { ...ROW, next: 'ATTACH_INVOICE', intentId: 'i-h1', quoteNumber: 1, quoteReference: 'Q-0001', revisionNumber: 2, status: 'HANDED_OFF', code: 'HANDED_OFF_NO_LINK', since: '2027-02-01T12:00:00.000Z', ageDays: 28 },
        { ...ROW, next: 'ATTACH_INVOICE', intentId: 'i-h2', quoteNumber: 2, quoteReference: 'Q-0002', revisionNumber: 1, status: 'HANDED_OFF', code: 'HANDED_OFF_NO_LINK', since: '2027-02-10T12:00:00.000Z', ageDays: 19 },
        { ...ROW, next: 'ISSUE_AGAIN', intentId: 'i-u', quoteNumber: 6, quoteReference: 'Q-0006', revisionNumber: 1, status: 'ISSUING', code: 'ISSUING_NO_INVOICE', since: '2027-02-12T12:00:00.000Z', ageDays: 17 },
        { ...ROW, next: 'RECORD_STANDING', intentId: 'i-l', quoteNumber: 3, quoteReference: 'Q-0003', revisionNumber: 1, status: 'LINKED', code: 'LINKED_NO_RECORD', since: '2027-02-20T12:00:00.000Z', ageDays: 9 },
    ],
};
const NO_GAPS: typeof COMPLETE = {
    ...COMPLETE,
    assessed: 3,
    gaps: [],
    counts: { ATTEMPT_UNRESOLVED: 0, ERP_ALSO_ISSUED: 0, IN_REVIEW_OPEN: 0, HANDED_OFF_NO_LINK: 0, ISSUING_NO_INVOICE: 0, ACCEPTED_NOT_OFFERED: 0, LINKED_NO_RECORD: 0, REVISION_NOT_RECONCILED: 0 },
};
/** The same answer, with only the oldest 200 entries under way compared. */
const partial = (of: typeof COMPLETE): EvidenceChainWire => ({ ...of, status: 'PARTIAL', reconcileCut: { cap: 200 }, offersCut: null });

beforeEach(() => {
    mockPaths.length = 0;
    mockAnswer.isValidating = false;
});

describe('the evidence chain sheet', () => {
    it('reads the evidence chain route', () => {
        show(COMPLETE);
        expect(mockPaths).toContain('/crm/finance/evidence-chain');
    });

    it('says there is nothing to assess, never that there are no gaps', async () => {
        show({ status: 'NOT_ASSESSED', now: NOW, reason: 'NO_INTENTS_IN_CHAIN' });
        expect(within(sheet()).getByText('Nothing to assess yet')).toBeInTheDocument();
        expect(within(sheet()).queryByText('No gaps in the record')).toBeNull();
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('with nothing to assess, never says no accepted quote waits, and names what it does not list', () => {
        // The server gives this answer over a queue full of accepted quotes: queued and held entries are not counted.
        show({ status: 'NOT_ASSESSED', now: NOW, reason: 'NO_INTENTS_IN_CHAIN' });
        expect(sheet()).not.toHaveTextContent(/no accepted quote is waiting/i);
        expect(sheet()).toHaveTextContent('no accepted quote that belongs on this list is missing from finance');
        expect(document.getElementById('crm-finance-evidence-chain-left-out')).toHaveTextContent(
            'Not listed: quotes on lost deals, quotes whose only sales order was cancelled, quotes at private accounts, and entries still in the finance queue or held there, unless ERP also issued an invoice for one.',
        );
    });

    it('names every cut read with its limit and lists no entry', async () => {
        show({
            status: 'INCOMPLETE',
            now: NOW,
            cutReads: ['handedOff', 'facts'],
            caps: { ...CRM_EVIDENCE_CHAIN_READ_CAPS },
            gaps: [],
        });
        const notice = screen.getByText('Too many records to read in full').closest('[id="crm-finance-evidence-chain-incomplete"]') as HTMLElement;
        expect(notice).not.toBeNull();
        const items = within(notice).getAllByRole('listitem').map((li) => li.textContent);
        expect(items).toEqual([
            'Entries handed off with no invoice attached: more than 2000',
            'Delivery, void and dispute facts: more than 20000',
        ]);
        expect(within(sheet()).queryByRole('button', { name: 'Open' })).toBeNull();
        expect(within(sheet()).queryByText('No gaps in the record')).toBeNull();
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('says there are no gaps only for a complete read with none, with how many entries it checked', async () => {
        show(NO_GAPS);
        expect(within(sheet()).getByText('No gaps in the record')).toBeInTheDocument();
        expect(within(sheet()).getByText('3 entries checked · 0 accepted quotes not sent to finance')).toBeInTheDocument();
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('groups the gaps by kind, in order, each with its age, and opens an entry', async () => {
        const { onOpenIntent } = show(COMPLETE);
        expect(within(sheet()).getByText('6 entries checked · 0 accepted quotes not sent to finance · 5 gaps')).toBeInTheDocument();
        const headings = within(sheet()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
        expect(headings).toEqual([
            'Issue attempt not resolved (1)',
            'Handed off, no invoice attached (2)',
            'Invoice not issued, not tried again (1)',
            'Invoice attached, nothing recorded since (1)',
        ]);
        const handed = screen.getByRole('region', { name: 'Handed off, no invoice attached (2)' });
        const rows = within(handed).getAllByRole('listitem');
        expect(rows.map((r) => within(r).getByText(/^Q-/).textContent)).toEqual(['Q-0001 · revision 2', 'Q-0002 · revision 1']);
        expect(within(rows[0]).getByText(/^28 days · since/)).toBeInTheDocument();
        fireEvent.click(within(rows[1]).getByRole('button', { name: 'Open' }));
        expect(onOpenIntent).toHaveBeenCalledWith('i-h2');
        const attempt = screen.getByRole('region', { name: 'Issue attempt not resolved (1)' });
        expect(within(attempt).getByText(/^1 day · since/)).toBeInTheDocument();
        const refused = screen.getByRole('region', { name: 'Invoice not issued, not tried again (1)' });
        expect(within(refused).getByText(/^17 days · since/)).toBeInTheDocument();
        expect(within(refused).getByText(/issue the invoice again from the entry/)).toBeInTheDocument();
        expect(within(sheet()).getByText(/refused or never sent, after 14 days with no new attempt/)).toBeInTheDocument();
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('shows an entry under way that no longer matches its quote with when it was read, never with an age, and opens it', async () => {
        const { onOpenIntent } = show({
            ...COMPLETE,
            assessed: 4,
            counts: { ATTEMPT_UNRESOLVED: 0, ERP_ALSO_ISSUED: 0, IN_REVIEW_OPEN: 0, HANDED_OFF_NO_LINK: 1, ISSUING_NO_INVOICE: 0, ACCEPTED_NOT_OFFERED: 0, LINKED_NO_RECORD: 0, REVISION_NOT_RECONCILED: 2 },
            gaps: [
                { ...ROW, next: 'ATTACH_INVOICE', intentId: 'i-h1', quoteNumber: 1, quoteReference: 'Q-0001', revisionNumber: 2, status: 'HANDED_OFF', code: 'HANDED_OFF_NO_LINK', since: '2027-02-01T12:00:00.000Z', ageDays: 28 },
                { ...ROW, next: 'COMPARE_WITH_QUOTE', intentId: 'i-h1', quoteNumber: 1, quoteReference: 'Q-0001', revisionNumber: 2, status: 'HANDED_OFF', code: 'REVISION_NOT_RECONCILED', since: NOW, ageDays: 0 },
                { ...ROW, next: 'COMPARE_WITH_QUOTE', intentId: 'i-r', quoteNumber: 5, quoteReference: 'Q-0005', revisionNumber: 1, status: 'IN_REVIEW', code: 'REVISION_NOT_RECONCILED', since: NOW, ageDays: 0 },
            ],
        });
        const headings = within(sheet()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
        expect(headings).toEqual(['Handed off, no invoice attached (1)', 'No longer matches the accepted quote (2)']);
        const group = screen.getByRole('region', { name: 'No longer matches the accepted quote (2)' });
        expect(within(group).getByText(/its accepted quote and its stored PDFs no longer agree/)).toBeInTheDocument();
        const rows = within(group).getAllByRole('listitem');
        expect(rows.map((r) => within(r).getByText(/^Q-/).textContent)).toEqual(['Q-0001 · revision 2', 'Q-0005 · revision 1']);
        for (const row of rows) {
            expect(within(row).getByText('Read 01 Mar 2027, 12:00 (UTC)')).toBeInTheDocument();
            expect(within(row).queryByText(/days? · since/)).toBeNull();
        }
        fireEvent.click(within(rows[1]).getByRole('button', { name: 'Open' }));
        expect(onOpenIntent).toHaveBeenCalledWith('i-r');
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('names the reconciliation among the cut reads with its limit', () => {
        show({ status: 'INCOMPLETE', now: NOW, cutReads: ['facts', 'reconcile'], caps: { ...CRM_EVIDENCE_CHAIN_READ_CAPS }, gaps: [] });
        expect(within(sheet()).getByText('Entries under way to check against their accepted quote: more than 200')).toBeInTheDocument();
        expect(within(sheet()).queryByRole('button', { name: 'Open' })).toBeNull();
    });

    it('lists the gaps it found when too many entries are under way to compare them all, and says so', async () => {
        const { onOpenIntent } = show(partial(COMPLETE));
        const notice = document.getElementById('crm-finance-evidence-chain-partial') as HTMLElement;
        expect(notice).toHaveTextContent('Not everything was read');
        expect(notice).toHaveTextContent('More than 200 entries are under way, so only the oldest 200 were compared');
        const attempt = screen.getByRole('region', { name: 'Issue attempt not resolved (1)' });
        fireEvent.click(within(attempt).getByRole('button', { name: 'Open' }));
        expect(onOpenIntent).toHaveBeenCalledWith('i-att');
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('never says "no gaps" while entries were left uncompared', () => {
        show(partial(NO_GAPS));
        expect(within(sheet()).getByText('What was checked shows no gap')).toBeInTheDocument();
        expect(document.getElementById('crm-finance-evidence-chain-partial')).not.toBeNull();
        expect(within(sheet()).queryByText('No gaps in the record')).toBeNull();
    });

    it.each<[string, EvidenceChainWire]>([
        ['no gaps', NO_GAPS],
        ['gaps', COMPLETE],
        ['nothing to assess', { status: 'NOT_ASSESSED', now: NOW, reason: 'NO_INTENTS_IN_CHAIN' }],
        ['a cut read', { status: 'INCOMPLETE', now: NOW, cutReads: ['facts'], caps: { ...CRM_EVIDENCE_CHAIN_READ_CAPS }, gaps: [] }],
    ])('says when it read %s, and that a failed refresh left the earlier reading', (_name, answer) => {
        const { unmount } = show(answer);
        expect(document.getElementById('crm-finance-evidence-chain-read-at')).toHaveTextContent('Read 01 Mar 2027, 12:00 (UTC)');
        expect(document.getElementById('crm-finance-evidence-chain-refresh-failed')).toBeNull();
        unmount();
        show(answer, new Error('down'));
        expect(document.getElementById('crm-finance-evidence-chain-refresh-failed')).toHaveTextContent(
            'The evidence chain could not be read again. This is the earlier reading, from 01 Mar 2027, 12:00 (UTC).',
        );
    });

    it('says a new reading is on its way while the last one is on screen', () => {
        mockAnswer.isValidating = true;
        show(NO_GAPS);
        expect(document.getElementById('crm-finance-evidence-chain-read-at')).toHaveTextContent('Read 01 Mar 2027, 12:00 (UTC) · Reading again…');
    });

    it('says the read failed rather than showing an empty chain', () => {
        show(undefined, new Error('down'));
        expect(within(sheet()).getByText('The evidence chain could not be read. Close this and try again.')).toBeInTheDocument();
        expect(within(sheet()).queryByText('No gaps in the record')).toBeNull();
    });

    const OFFER = { ...ROW, intentId: null, quoteId: 'quote-9', issuer: null, quoteNumber: 9, quoteReference: 'Q-0009', revisionNumber: 1, status: 'ACCEPTED', code: 'ACCEPTED_NOT_OFFERED', since: '2027-02-10T12:00:00.000Z', ageDays: 19 } as const;
    const offers = (gaps: Extract<EvidenceChainWire, { status: 'COMPLETE' }>['gaps']): typeof COMPLETE => ({
        ...NO_GAPS, assessed: 0, openOffers: 5, gaps, counts: { ...NO_GAPS.counts, ACCEPTED_NOT_OFFERED: gaps.length },
    });

    it('lists an accepted quote finance never received, says what stops it, and opens the quote', async () => {
        show(offers([
            { ...OFFER, next: 'OFFER_TO_FINANCE' },
            { ...OFFER, quoteId: 'quote-10', next: 'OPEN_ORDER', mayAct: false },
            { ...OFFER, quoteId: 'quote-11', next: 'CONFIRM_ORDER', orderReference: 'SO-0003' },
            { ...OFFER, quoteId: 'quote-12', next: 'CHECK_QUOTE' },
        ]));
        expect(within(sheet()).getByText('0 entries checked · 5 accepted quotes not sent to finance · 4 gaps')).toBeInTheDocument();
        const rows = within(screen.getByRole('region', { name: 'Accepted, not sent to finance (4)' })).getAllByRole('listitem');
        expect(rows.map((r) => within(r).getByRole('link', { name: 'Open quote' }).getAttribute('href'))).toEqual(
            ['quote-9', 'quote-10', 'quote-11', 'quote-12'].map((id) => `/t/acme/crm/quotes/${id}`),
        );
        expect(rows[0]).toHaveTextContent('Accepted');
        expect(rows[0]).toHaveTextContent('Пример Трейд ООД');
        expect(rows[0]).toHaveTextContent('Next: hand the quote to finance from its page.');
        expect(rows[0]).not.toHaveTextContent('Last confirmed');
        expect(rows[0]).not.toHaveTextContent('sales manager');
        expect(rows[1]).toHaveTextContent('Next: open a sales order from the quote’s page. This workspace needs a confirmed order first. The deal’s owner or a sales manager does this.');
        expect(rows[2]).toHaveTextContent('Next: record the customer’s confirmation of order SO-0003.');
        expect(rows[3]).toHaveTextContent('Next: open the quote. Its stored content no longer checks out');
        expect(document.getElementById('crm-finance-evidence-chain-left-out')).toHaveTextContent('quotes on lost deals, quotes whose only sales order was cancelled');
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('says when only the oldest accepted quotes were listed', () => {
        show({ ...offers([{ ...OFFER, next: 'OFFER_TO_FINANCE' }]), status: 'PARTIAL', reconcileCut: null, offersCut: { cap: 200 } });
        const notice = document.getElementById('crm-finance-evidence-chain-partial');
        expect(notice).toHaveTextContent('only the oldest 200 are listed');
        expect(notice).not.toHaveTextContent('compared with their accepted quotes');
    });

    it('names the customer, the issuer and the last thing confirmed on each entry', () => {
        const at = '2027-02-20T12:00:00.000Z';
        const entry = COMPLETE.gaps[1];
        const texts = ([
            { last: null },
            { last: { kind: 'ATTEMPT', state: 'REFUSED', at }, issuer: 'CONNECTION', issuerConnection: 'Main books' },
            { last: { kind: 'INVOICE', issuer: 'Inflect ERP', reference: 'INV-7', inReview: true, at }, issuer: 'ERP' },
            { last: { kind: 'INVOICE', issuer: 'Books', reference: 'INV-8', inReview: false, at }, issuer: null },
            { last: { kind: 'BALANCE', state: 'PARTIAL', at }, issuer: 'CONNECTION', issuerConnection: null },
            { last: { kind: 'FACT', state: 'VOIDED', at } },
            { last: null, lastUnread: true },
        ] as Partial<typeof entry>[]).map((over) => {
            const { unmount } = show({ ...NO_GAPS, counts: { ...NO_GAPS.counts, HANDED_OFF_NO_LINK: 1 }, gaps: [{ ...entry, ...over }] });
            const text = screen.getByTestId('crm-finance-evidence-chain-detail').textContent;
            unmount();
            return text;
        });
        const next = 'Next: attach the invoice’s number in the entry, or issue the invoice in your invoicing system first.';
        const byHand = 'Invoiced: By hand, in your own invoicing system · ';
        expect(texts).toEqual([
            `Пример Трейд ООД${byHand}Last confirmed: nothing yet about an invoice${next}`,
            `Пример Трейд ООДInvoiced: Through the accounting book Main books · Last confirmed: Refused, 20 Feb 2027${next}`,
            `Пример Трейд ООДInvoiced: By ERP, in this workspace · Last confirmed: invoice INV-7 (Inflect ERP) put to review, 20 Feb 2027${next}`,
            `Пример Трейд ООДLast confirmed: invoice INV-8 (Books) attached, 20 Feb 2027${next}`,
            `Пример Трейд ООДInvoiced: Through an accounting connection · Last confirmed: Partly paid, 20 Feb 2027${next}`,
            `Пример Трейд ООД${byHand}Last confirmed: Voided, 20 Feb 2027${next}`,
            `Пример Трейд ООД${byHand}Last confirmed: too many records to read here; open the entry to see it${next}`,
        ]);
    });
});

describe('an invoice ERP also issued', () => {
    it('is named on its row with its number and day, and says to settle it', async () => {
        show({
            ...NO_GAPS,
            counts: { ...NO_GAPS.counts, ERP_ALSO_ISSUED: 1 },
            gaps: [{
                ...ROW, next: 'SETTLE_ERP_INVOICE', erpInvoices: [{ documentNumber: '0000000042', issueDay: '2027-02-27' }],
                intentId: 'i-erp', quoteNumber: 9, quoteReference: 'Q-0009', revisionNumber: 1, status: 'HELD', code: 'ERP_ALSO_ISSUED', since: '2027-02-28T12:00:00.000Z', ageDays: 1,
            }],
        });
        expect(within(sheet()).getByRole('heading', { level: 3 })).toHaveTextContent('ERP also issued an invoice (1)');
        const row = within(sheet()).getByTestId('crm-finance-evidence-chain-detail');
        expect(row).toHaveTextContent('ERP invoice 0000000042 of 2027-02-27');
        expect(row).toHaveTextContent('Next: open the entry and settle ERP’s invoice: choose which invoice stands, or void it in ERP.');
        expect(await axe(document.body)).toHaveNoViolations();
    });
});

describe('the sheet’s words', () => {
    const chainOf = (locale: 'en' | 'bg') =>
        (jest.requireActual(`../../messages/${locale}.json`) as { modules: { crm: { finance: { evidenceChain: { next: Record<string, string>; code: Record<string, { title: string; desc: string }> } } } } }).modules.crm.finance.evidenceChain;

    it.each(['en', 'bg'] as const)('name a next step for every step and describe every gap (%s)', (locale) => {
        const chain = chainOf(locale);
        expect(Object.keys(chain.next).sort()).toEqual([...CRM_EVIDENCE_NEXT_STEPS].sort());
        expect(Object.keys(chain.code).sort()).toEqual([...CRM_EVIDENCE_GAP_CODES].sort());
        for (const text of Object.values(chain.next)) expect(text.trim()).toMatch(/\.$/);
    });
});
