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
import { CRM_EVIDENCE_CHAIN_READ_CAPS } from '@/lib/crm/invoice-evidence-chain';

const NOW = '2027-03-01T12:00:00.000Z';

function show(data: EvidenceChainWire | undefined, error?: unknown) {
    mockAnswer.data = data;
    mockAnswer.error = error;
    const onOpenIntent = jest.fn();
    const utils = render(<EvidenceChainSheet onClose={jest.fn()} onOpenIntent={onOpenIntent} />);
    return { ...utils, onOpenIntent };
}

const sheet = () => screen.getByTestId('crm-finance-evidence-chain');

const COMPLETE: Extract<EvidenceChainWire, { status: 'COMPLETE' }> = {
    status: 'COMPLETE',
    now: NOW,
    assessed: 6,
    thresholds: { handoffLinkDays: 14, issueRetryDays: 14, linkRecordDays: 7 },
    counts: { ATTEMPT_UNRESOLVED: 1, IN_REVIEW_OPEN: 0, HANDED_OFF_NO_LINK: 2, ISSUING_NO_INVOICE: 1, LINKED_NO_RECORD: 1, REVISION_NOT_RECONCILED: 0 },
    gaps: [
        { intentId: 'i-att', quoteNumber: 4, quoteReference: 'Q-0004', revisionNumber: 1, status: 'ISSUING', code: 'ATTEMPT_UNRESOLVED', since: '2027-02-28T12:00:00.000Z', ageDays: 1 },
        { intentId: 'i-h1', quoteNumber: 1, quoteReference: 'Q-0001', revisionNumber: 2, status: 'HANDED_OFF', code: 'HANDED_OFF_NO_LINK', since: '2027-02-01T12:00:00.000Z', ageDays: 28 },
        { intentId: 'i-h2', quoteNumber: 2, quoteReference: 'Q-0002', revisionNumber: 1, status: 'HANDED_OFF', code: 'HANDED_OFF_NO_LINK', since: '2027-02-10T12:00:00.000Z', ageDays: 19 },
        { intentId: 'i-u', quoteNumber: 6, quoteReference: 'Q-0006', revisionNumber: 1, status: 'ISSUING', code: 'ISSUING_NO_INVOICE', since: '2027-02-12T12:00:00.000Z', ageDays: 17 },
        { intentId: 'i-l', quoteNumber: 3, quoteReference: 'Q-0003', revisionNumber: 1, status: 'LINKED', code: 'LINKED_NO_RECORD', since: '2027-02-20T12:00:00.000Z', ageDays: 9 },
    ],
};
const NO_GAPS: typeof COMPLETE = {
    ...COMPLETE,
    assessed: 3,
    gaps: [],
    counts: { ATTEMPT_UNRESOLVED: 0, IN_REVIEW_OPEN: 0, HANDED_OFF_NO_LINK: 0, ISSUING_NO_INVOICE: 0, LINKED_NO_RECORD: 0, REVISION_NOT_RECONCILED: 0 },
};
/** The same answer, with only the oldest 200 entries under way compared. */
const partial = (of: typeof COMPLETE): EvidenceChainWire => ({ ...of, status: 'PARTIAL', reconcileCut: { cap: 200 } });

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
        expect(within(sheet()).getByText('3 entries checked')).toBeInTheDocument();
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('groups the gaps by kind, in order, each with its age, and opens an entry', async () => {
        const { onOpenIntent } = show(COMPLETE);
        expect(within(sheet()).getByText('6 entries checked · 5 gaps')).toBeInTheDocument();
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
        expect(within(refused).getByText(/Issue it again from the entry/)).toBeInTheDocument();
        expect(within(sheet()).getByText(/refused or never sent, after 14 days with no new attempt/)).toBeInTheDocument();
        expect(await axe(document.body)).toHaveNoViolations();
    });

    it('shows an entry under way that no longer matches its quote with when it was read, never with an age, and opens it', async () => {
        const { onOpenIntent } = show({
            ...COMPLETE,
            assessed: 4,
            counts: { ATTEMPT_UNRESOLVED: 0, IN_REVIEW_OPEN: 0, HANDED_OFF_NO_LINK: 1, ISSUING_NO_INVOICE: 0, LINKED_NO_RECORD: 0, REVISION_NOT_RECONCILED: 2 },
            gaps: [
                { intentId: 'i-h1', quoteNumber: 1, quoteReference: 'Q-0001', revisionNumber: 2, status: 'HANDED_OFF', code: 'HANDED_OFF_NO_LINK', since: '2027-02-01T12:00:00.000Z', ageDays: 28 },
                { intentId: 'i-h1', quoteNumber: 1, quoteReference: 'Q-0001', revisionNumber: 2, status: 'HANDED_OFF', code: 'REVISION_NOT_RECONCILED', since: NOW, ageDays: 0 },
                { intentId: 'i-r', quoteNumber: 5, quoteReference: 'Q-0005', revisionNumber: 1, status: 'IN_REVIEW', code: 'REVISION_NOT_RECONCILED', since: NOW, ageDays: 0 },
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
        expect(notice).toHaveTextContent('Not every entry was compared with its accepted quote');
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
});
