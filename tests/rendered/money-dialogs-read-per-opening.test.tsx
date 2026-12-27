/** @jest-environment jsdom */
/**
 * What a person confirms in a money dialog is what that opening showed, over
 * the REAL read hook and SWR's cache. The cache answers a later opening with
 * the earlier one's list and reads again behind it, so a late answer could
 * change what is ticked under the person:
 *
 *   - the CRM hand-off ticks every listed quote, so one that joined the queue
 *     meanwhile was handed off without being chosen;
 *   - the salary registration kept the tick of a salary that had become a
 *     possible duplicate, so it was sent as a confirmed one.
 */
import { act, fireEvent, render } from '@testing-library/react';
import type { SalaryPaymentView } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-payroll-screens').payrollIntlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-payroll-screens').recordedNavigationDouble);
// Stable, as the provider's are: the dialogs' reads depend on them.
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
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { HandoffModal } from '@/app/t/[tenantSlug]/(app)/crm/finance/HandoffModal';
import { queuedForHandoffPath } from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';
import { SalaryPaymentsPanel } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/SalaryPaymentsPanel';

/** What each read answers next, by URL (a preview only while a test holds it), and the bodies sent. */
const reads = new Map<string, () => Promise<unknown>>();
const PREVIEW = '/api/t/acme/crm/finance/handoffs/preview';
let sent: Array<{ url: string; body: { intentIds?: string[]; instructionKeys?: string[] } & Record<string, unknown> }>;
const originalFetch = global.fetch;

const previewOf = (ids: string[]) => ({
    contractVersion: 'crm-invoice-handoff/1',
    issuer: 'MANUAL',
    rows: ids.map((requestedId, i) => ({ position: i + 1, requestedId, outcome: 'INCLUDED', intent: null, exclusion: null })),
    instructionCount: ids.length,
    totals: [{ currency: 'EUR', count: ids.length, netMinor: 0, taxMinor: 0, grossMinor: ids.length * 100_000 }],
    contentHash: ids.join('+'),
});

beforeEach(() => {
    jest.useFakeTimers();
    reads.clear();
    sent = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const answered = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
        if (!init?.method || init.method === 'GET') return answered(await reads.get(url)!());
        const body = JSON.parse(String(init.body));
        sent.push({ url, body });
        if (url === PREVIEW) return answered(await (reads.get(url)?.() ?? previewOf(body.intentIds)));
        return answered({ batch: { id: 'b1', reference: 'H-0001', totals: [] }, items: [] });
    }) as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());
afterAll(() => {
    global.fetch = originalFetch;
});

const byId = (id: string) => document.getElementById(id);
/** Let what was asked answer, `ms` later: past 5 s the cache reads again when a dialog opens. */
const settle = (ms = 50) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
/** An answer held back until it is let go. */
function held<T>(value: T) {
    let let_go!: () => void;
    const answer = new Promise<T>((resolve) => (let_go = () => resolve(value)));
    return { answer: () => answer, release: async () => { let_go(); await settle(); } };
}

describe('the CRM hand-off dialog', () => {
    const QUEUE = `/api/t/acme${queuedForHandoffPath()}`;
    const entry = (n: number) => ({ id: `i${n}`, quoteReference: `Q-000${n}`, revisionNumber: 1, buyerName: `Buyer ${n}`, currency: 'EUR', grossMinor: 100_000 });
    const queueOf = (...ns: number[]) => ({ items: ns.map(entry), nextCursor: null });
    const confirm = () => byId('crm-finance-handoff-confirm') as HTMLButtonElement;

    it('confirms nothing from an earlier opening: a quote queued since is listed before the button is there', async () => {
        reads.set(QUEUE, async () => queueOf(1, 2));
        const dialog = (open: boolean) => <HandoffModal open={open} onClose={() => {}} onDone={() => {}} />;
        const { rerender } = render(dialog(true));
        await settle();
        expect(byId('crm-finance-handoff-row-i2')).not.toBeNull();
        expect(confirm().disabled).toBe(false);

        rerender(dialog(false));
        await settle(6_000);
        const later = held(queueOf(1, 2, 3));
        reads.set(QUEUE, later.answer);
        rerender(dialog(true));
        await settle(1_000);
        // The queue has not answered this opening: no list, no total, nothing to confirm.
        expect(byId('crm-finance-handoff-rows')).toBeNull();
        expect(confirm().disabled).toBe(true);

        await later.release();
        expect(byId('crm-finance-handoff-row-i3')).not.toBeNull();
        expect(confirm().disabled).toBe(false);
        await press('crm-finance-handoff-confirm');
        expect(sent.at(-1)!.body).toMatchObject({ intentIds: ['i1', 'i2', 'i3'], expectedContentHash: 'i1+i2+i3' });
    });

    it('drops a list that answers after its opening was closed', async () => {
        const first = held(queueOf(1, 2));
        reads.set(QUEUE, first.answer);
        const dialog = (open: boolean) => <HandoffModal open={open} onClose={() => {}} onDone={() => {}} />;
        const { rerender } = render(dialog(true));
        rerender(dialog(false));
        const second = held(queueOf(3));
        reads.set(QUEUE, second.answer);
        rerender(dialog(true));
        await second.release();
        await first.release();
        expect(byId('crm-finance-handoff-row-i1')).toBeNull();
        expect(byId('crm-finance-handoff-row-i3')).not.toBeNull();
    });

    it('drops a preview that answers after its opening was closed, for the same quotes too', async () => {
        reads.set(QUEUE, async () => queueOf(1, 2));
        const first = held(previewOf(['i1', 'i2']));
        reads.set(PREVIEW, first.answer);
        const dialog = (open: boolean) => <HandoffModal open={open} onClose={() => {}} onDone={() => {}} />;
        const { rerender } = render(dialog(true));
        await settle();
        rerender(dialog(false));
        const list = held(queueOf(1, 2));
        reads.set(QUEUE, list.answer);
        rerender(dialog(true));
        await first.release();
        const second = held(previewOf(['i1', 'i2']));
        reads.set(PREVIEW, second.answer);
        await list.release();
        expect(byId('crm-finance-handoff-row-i1')).not.toBeNull();
        expect(confirm().disabled).toBe(true);
        await second.release();
        expect(confirm().disabled).toBe(false);
    });
});

describe('the salary registration', () => {
    const PAYMENTS = '/api/t/acme/erp/hr/payroll/runs/run-1/payments';
    const salary = (n: number, over: Partial<SalaryPaymentView> = {}): SalaryPaymentView => ({
        instructionKey: `k-${n}`, employmentId: `e-${n}`, payee: `Person ${n}`, amount: `${n}00.00`, payOn: '2026-08-05', accountChangedSinceApproval: false,
        state: 'READY', code: null, duplicates: [], paid: '0.00', obligation: null, ...over,
    });
    const listOf = (...items: SalaryPaymentView[]) => ({ bookId: 'b-1', currency: 'EUR', items, can: { register: true } });
    const panel = <SalaryPaymentsPanel runId="run-1" viewer={{ bank: true, treasury: true, records: true }} />;

    it('never confirms a possible duplicate the person was not shown', async () => {
        reads.set(PAYMENTS, async () => listOf(salary(1), salary(2)));
        const earlier = render(panel);
        await press('erp-salary-payments-show');
        earlier.unmount();
        await settle(6_000);

        // Meanwhile somebody typed the same amount for the second person by hand.
        const later = held(listOf(salary(1), salary(2, { state: 'EXCLUDED', code: 'POSSIBLE_DUPLICATE', duplicates: ['o-8'] })));
        reads.set(PAYMENTS, later.answer);
        render(panel);
        await press('erp-salary-payments-show');
        await press('erp-salary-payments-register');
        await later.release();
        expect(byId('erp-salary-payments-list')).toHaveTextContent('Check whether both are owed');
        await press('salary-register-submit');
        // The server leaves the duplicate out unless it is named here.
        expect(sent).toHaveLength(1);
        expect(sent[0].body.acknowledgedDuplicates).toBeUndefined();
    });
});
