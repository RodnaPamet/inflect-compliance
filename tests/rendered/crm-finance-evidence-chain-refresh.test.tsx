/**
 * The finance queue and its evidence chain sheet, over the REAL read hook and
 * SWR's cache: after a reviewer changes an entry, reopening the sheet asks the
 * server again and never shows the answer from before the change. The entry's
 * own sheet and the handoff dialog are stand-ins that report a change, as
 * theirs do; each is tested in its own suite.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

jest.mock('next-intl', () => {
    const t = (key: string) => key;
    return { useTranslations: () => t, useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm/finance',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

jest.mock('@/components/layout/EntityListPage', () => ({
    EntityListPage: ({ header, children }: { header: { actions: React.ReactNode }; children: React.ReactNode }) => (
        <div>
            {header.actions}
            {children}
        </div>
    ),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/crm/finance/IntentSheet', () => ({
    IntentSheet: ({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) => (
        <div data-testid="entry">
            <button onClick={onChanged}>change the entry</button>
            <button onClick={onClose}>close the entry</button>
        </div>
    ),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/crm/finance/HandoffModal', () => ({
    HandoffModal: ({ onDone }: { onDone: () => void }) => <button onClick={onDone}>hand off</button>,
}));
jest.mock('@/app/t/[tenantSlug]/(app)/crm/finance/HandoffsSheet', () => ({ HandoffsSheet: () => null }));

import { FinanceQueueClient } from '@/app/t/[tenantSlug]/(app)/crm/finance/FinanceQueueClient';
import type { EvidenceChainWire } from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';

const CHAIN_URL = '/api/t/acme/crm/finance/evidence-chain';

function chain(references: string[]): EvidenceChainWire {
    return {
        status: 'COMPLETE',
        now: '2027-03-01T12:00:00.000Z',
        assessed: 2,
        openOffers: 0,
        thresholds: { handoffLinkDays: 14, issueRetryDays: 14, linkRecordDays: 7, acceptedOfferDays: 14 },
        counts: { ATTEMPT_UNRESOLVED: 0, ERP_ALSO_ISSUED: 0, IN_REVIEW_OPEN: references.length, HANDED_OFF_NO_LINK: 0, ISSUING_NO_INVOICE: 0, ACCEPTED_NOT_OFFERED: 0, LINKED_NO_RECORD: 0, REVISION_NOT_RECONCILED: 0 },
        gaps: references.map((ref, i) => ({
            intentId: `intent-${ref}`, quoteNumber: i + 1, quoteReference: ref, revisionNumber: 1, status: 'IN_REVIEW', code: 'IN_REVIEW_OPEN', since: '2027-02-28T12:00:00.000Z', ageDays: 1,
            quoteId: null, next: 'DECIDE_REVIEW', buyerName: 'Пример Трейд ООД', issuer: 'MANUAL', issuerConnection: null, last: null, lastUnread: false, orderReference: null, erpInvoices: [], mayAct: true,
        })),
    };
}

/** What the chain route answers next, and how often it was asked. */
let answer: () => Promise<EvidenceChainWire>;
let chainReads = 0;

beforeEach(() => {
    chainReads = 0;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
        if (url !== CHAIN_URL) return { ok: true, status: 200, json: async () => ({ items: [], nextCursor: null }) };
        chainReads += 1;
        const body = await answer();
        return { ok: true, status: 200, json: async () => body };
    });
});

function mount() {
    const path = '/crm/finance/intents';
    return render(
        <SWRConfig value={{ provider: () => new Map() }}>
            <FinanceQueueClient initial={{ items: [], nextCursor: null }} initialPath={path} initialFilters={{}} initialIntentId={null} />
        </SWRConfig>,
    );
}

const openChain = () => fireEvent.click(document.getElementById('crm-finance-evidence-chain-open') as HTMLElement);
const entryRow = (ref: string) => document.getElementById(`crm-finance-evidence-chain-open-IN_REVIEW_OPEN-intent-${ref}`);

describe('the evidence chain after a change', () => {
    it.each([
        ['an entry was changed', 'change the entry'],
        ['a handoff was made', 'hand off'],
    ])('reads again when %s, and never shows the reading from before it', async (_what, act_) => {
        answer = async () => chain(['Q-0001', 'Q-0002']);
        mount();
        openChain();
        await waitFor(() => expect(entryRow('Q-0001')).not.toBeNull());
        expect(chainReads).toBe(1);

        // Open the entry from the chain, settle it, come back. All within SWR's 5 s dedupe window.
        fireEvent.click(entryRow('Q-0001') as HTMLElement);
        await screen.findByTestId('entry');
        let land: (v: EvidenceChainWire) => void = () => undefined;
        answer = () => new Promise((resolve) => (land = resolve));
        await act(async () => fireEvent.click(screen.getByText(act_)));
        fireEvent.click(screen.getByText('close the entry'));
        openChain();

        await waitFor(() => expect(chainReads).toBe(2));
        expect(entryRow('Q-0001')).toBeNull();
        expect(document.getElementById('crm-finance-evidence-chain')).toHaveTextContent('crm.finance.evidenceChain.loading');
        await act(async () => land(chain(['Q-0002'])));
        await waitFor(() => expect(entryRow('Q-0002')).not.toBeNull());
        expect(entryRow('Q-0001')).toBeNull();
    });
});
