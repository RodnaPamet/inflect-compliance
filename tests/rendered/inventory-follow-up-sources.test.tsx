/**
 * Raising a finding or asking the client from the register, the accounts and the
 * cut-off test (Infleqt Audit 7f, part 2), in both languages.
 *
 *   - the accounts offer both acts only on a difference, and only of a kind not raised;
 *   - the register raises only items that show a look, and marks an item raised from any work;
 *   - the cut-off test raises only documents whose last check is an error;
 *   - every title names what was found and how many, never an item or a document;
 *   - the way back leads to each, and a deleted list is named, not linked.
 */
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantContext: () => ({ tenantId: 't-1', userId: 'u-1', tenantSlug: 'acme' }),
    useStoredEdition: () => 'AUDIT',
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));
let mockAnswers: Record<string, unknown>;
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => ({ data: key ? mockAnswers[key] : undefined, error: undefined, mutate: () => Promise.resolve(undefined) }),
}));

import { AgreementPanel } from '@/app/t/[tenantSlug]/(app)/audits/inventory/_components/AgreementPanel';
import { CutoffRaisedMark, ItemRaisedMark, SourceFollowUpDialog, useCutoffFollowUpActions, useFollowUpDialog, useFollowUps, useItemFollowUpActions, type FollowUps } from '@/app/t/[tenantSlug]/(app)/audits/inventory/_components/follow-ups';
import { useFromInventory } from '@/components/audits/FromInventory';
import type { FollowUpsView, FollowUpView } from '@/app-layer/usecases/audit-inventory-follow-ups';
import type { StockListView } from '@/app-layer/usecases/audit-inventory';
import type { LedgerBalanceView } from '@/app-layer/usecases/audit-inventory-ledger';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const words = () => (mockLocale === 'en' ? en : bg).auditInventoryExceptionLinks;
const RAISED = '/audits/inventory/follow-ups?auditId=a-1';
const byId = (id: string) => document.getElementById(id);
const valueOf = (id: string) => (byId(id) as HTMLInputElement | HTMLTextAreaElement).value;
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/auditInventory(?:ExceptionLinks)?\.|undefined|\{\w+\}/);

const followUp = (over: Partial<FollowUpView>): FollowUpView => ({
    id: 'f-1', source: 'ITEM', countId: null, lineId: null, runId: null, outcome: null, rank: null, datasetId: 'd-1', itemCode: 'K-1', balanceId: null, testId: null, docNo: null, flow: null, bookedOn: null,
    kind: 'FINDING', findingId: 'fi-1', requestId: null, requestNumber: null, live: true, createdAt: '2026-12-31T09:00:00.000Z', ...over,
});
const raised = (followUps: FollowUpView[]) => {
    mockAnswers[RAISED] = { followUps, sources: [], truncated: false } satisfies FollowUpsView;
};
const list: StockListView = {
    id: 'd-1', label: 'Stock at year end', day: '2025-12-31', currency: 'EUR', total: '2500000', lines: 41_200, linesWithoutValue: 0, why: null, contentHash: 'h1', fileKey: 'f1', importedAt: '2026-01-10T09:00:00.000Z', rowsRemoved: null,
    readiness: [] as unknown as StockListView['readiness'], requestReopened: null, valuation: null,
};
const balance = (over: Partial<LedgerBalanceView> = {}): LedgerBalanceView => ({
    id: 'b-1', number: 1, day: '2025-12-31', currency: 'EUR', balance: '2512000', accounts: '302, 303', readFrom: 'TB 31.12', note: null, recordedAt: '2026-01-11T10:00:00.000Z', recordedBy: { id: 'u', name: 'Ana' },
    lists: [{ datasetId: 'd-1', label: 'Stock at year end', contentHash: 'h1', total: '2500000', linesWithoutValue: 0, deleted: false }], requestsReopened: [], listTotal: '2500000', difference: '-12000', ...over,
});

let sent: Array<Record<string, unknown>>;
beforeEach(() => {
    jest.clearAllMocks();
    mockLocale = 'en';
    sent = [];
    mockAnswers = {};
    raised([]);
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        const json = { kind: 'FINDING', findingId: 'fi-9', requestId: null, requestNumber: null, raised: 1, replayed: false };
        return { ok: true, status: 201, json: async () => json, text: async () => JSON.stringify(json), headers: new Headers({ 'content-type': 'application/json' }) };
    }) as never;
});
afterEach(cleanup);

function Accounts({ balances }: { balances: LedgerBalanceView[] }) {
    const followUps = useFollowUps('a-1');
    const dialog = useFollowUpDialog();
    return (
        <>
            <AgreementPanel tenantSlug="acme" mayImport list={list} balances={balances} failed={false} mayRecord onRecord={() => {}} onShowMissing={undefined} raise={{ followUps, onAsk: dialog.ask }} />
            <SourceFollowUpDialog dialog={dialog} followUps={followUps} />
        </>
    );
}

type Item = { code: string; name: string; looks: string[] };
function Items({ items }: { items: Item[] }) {
    const followUps = useFollowUps('a-1');
    const dialog = useFollowUpDialog();
    const acts = useItemFollowUpActions<Item>({ datasetId: 'd-1', followUps, onAsk: dialog.ask }, (i) => `${i.name} (${i.code})`);
    return (
        <>
            {items.map((i) => (
                <div key={i.code} id={`item-${i.code}`}>
                    {i.code}
                    <ItemRaisedMark followUps={followUps} code={i.code} />
                </div>
            ))}
            <button onClick={() => acts![0]!.onClick(items.map((original) => ({ original })))}>raise</button>
            <SourceFollowUpDialog dialog={dialog} followUps={followUps} />
        </>
    );
}

type Doc = { docNo: string; flow: string; bookedOn: string | null; error: boolean };
function Documents({ docs }: { docs: Doc[] }) {
    const followUps: FollowUps = useFollowUps('a-1');
    const dialog = useFollowUpDialog();
    const raise = { testId: 't-1', followUps, onAsk: dialog.ask };
    const acts = useCutoffFollowUpActions<Doc>(raise, (d) => d.error, (d) => d.docNo);
    return (
        <>
            {docs.map((d) => (
                <div key={d.docNo} id={`doc-${d.docNo}`}>
                    <CutoffRaisedMark raise={raise} row={d} />
                </div>
            ))}
            <button onClick={() => acts![1]!.onClick(docs.map((original) => ({ original })))}>ask</button>
            <SourceFollowUpDialog dialog={dialog} followUps={followUps} />
        </>
    );
}

const save = async () => {
    fireEvent.click(byId('inventory-follow-up-save')!);
    await waitFor(() => expect(sent).toHaveLength(1));
};
const chooseSeverity = () => {
    fireEvent.click(byId('inventory-follow-up-severity')!);
    fireEvent.click(screen.getAllByRole('option')[1]!);
};

it('has the same values in both languages', () => {
    const shape = (of: object): unknown => Object.fromEntries(Object.entries(of).map(([key, value]) => [key, typeof value === 'object' ? shape(value as object) : [...String(value).matchAll(/\{(\w+)[,}]/g)].map(([, name]) => name).sort()]));
    expect(shape(bg.auditInventoryExceptionLinks)).toEqual(shape(en.auditInventoryExceptionLinks));
});

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('offers the accounts both acts only on a difference, and raises the balance by its id', async () => {
        const { unmount } = render(<Accounts balances={[balance({ balance: '2500000', difference: '0' })]} />);
        expect(byId('inventory-ledger-follow-up')).toBeNull();
        unmount();
        render(<Accounts balances={[balance()]} />);
        fireEvent.click(screen.getByRole('button', { name: words().raiseFinding }));
        expect(valueOf('inventory-follow-up-title')).toBe(words().proposed.LEDGER);
        expect(valueOf('inventory-follow-up-description')).toMatch(/12[\s\u00a0\u202f.,]?000/);
        chooseSeverity();
        await save();
        expect(sent[0]).toMatchObject({ source: 'LEDGER', balanceId: 'b-1', kind: 'FINDING' });
        expect(sent[0]).not.toHaveProperty('rows');
        noKeys();
    });

    it('keeps only the act not raised before, and marks the balance', () => {
        raised([followUp({ source: 'LEDGER', datasetId: null, itemCode: null, balanceId: 'b-1' })]);
        render(<Accounts balances={[balance()]} />);
        expect(screen.queryByRole('button', { name: words().raiseFinding })).toBeNull();
        expect(screen.getByRole('button', { name: words().askClient })).toBeTruthy();
        expect(byId('inventory-ledger-follow-up')!.textContent).toContain(words().raised.FINDING);
    });

    it('raises from the register only the items that show a look, and marks an item raised from a calculation', async () => {
        raised([followUp({ source: 'RESULT', datasetId: null, runId: 'r-1', outcome: 'ABOVE_SELLING_PRICE', rank: 1, itemCode: 'K-3' })]);
        render(<Items items={[{ code: 'K-1', name: 'Kettle', looks: ['COST_MISSING'] }, { code: 'K-2', name: 'Pan', looks: [] }, { code: 'K-3', name: 'Pot', looks: ['BELOW_ZERO'] }]} />);
        expect(byId('item-K-3')!.textContent).toContain(words().raised.FINDING);
        expect(byId('item-K-1')!.textContent).not.toContain(words().raised.FINDING);
        fireEvent.click(screen.getByRole('button', { name: 'raise' }));
        // K-3 was raised from a calculation, not from the register: it is raised here again.
        const title = valueOf('inventory-follow-up-title');
        expect(title).not.toMatch(/K-\d|Kettle|Pot/);
        const listed = valueOf('inventory-follow-up-description').split('\n');
        expect(listed.filter((line) => line.startsWith('- '))).toEqual(['- Kettle (K-1)', '- Pot (K-3)']);
        chooseSeverity();
        await save();
        expect(sent[0]).toMatchObject({ source: 'ITEM', datasetId: 'd-1', codes: ['K-1', 'K-3'] });
    });

    it('asks the client only about documents whose last check is an error, each once', async () => {
        raised([followUp({ source: 'CUTOFF', datasetId: null, itemCode: null, testId: 't-1', docNo: 'R-1', flow: 'IN', bookedOn: '2026-01-02', kind: 'REQUEST', findingId: null, requestId: 'rq-1', requestNumber: 4 })]);
        render(
            <Documents
                docs={[
                    { docNo: 'R-1', flow: 'IN', bookedOn: '2026-01-02', error: true },
                    { docNo: 'R-2', flow: 'IN', bookedOn: '2026-01-03', error: true },
                    { docNo: 'S-1', flow: 'OUT', bookedOn: '2025-12-30', error: false },
                    { docNo: 'R-9', flow: 'IN', bookedOn: null, error: true },
                ]}
            />,
        );
        expect(byId('doc-R-1')!.textContent).toContain(words().raised.REQUEST.replace('{number}', '4'));
        fireEvent.click(screen.getByRole('button', { name: 'ask' }));
        expect(valueOf('inventory-follow-up-title')).not.toMatch(/R-\d/);
        await save();
        expect(sent[0]).toMatchObject({ source: 'CUTOFF', testId: 't-1', kind: 'REQUEST', documents: [{ docNo: 'R-2', flow: 'IN', bookedOn: '2026-01-03' }, { docNo: 'R-9', flow: 'IN', bookedOn: null }] });
    });

    it('leads back to the register, the accounts and the cut-off test, and names a deleted list without a link', () => {
        mockAnswers['/audits/inventory/follow-ups?findingId=fi-1'] = {
            followUps: [followUp({}), followUp({ id: 'f-2', source: 'LEDGER', datasetId: null, itemCode: null, balanceId: 'b-1' }), followUp({ id: 'f-3', source: 'CUTOFF', datasetId: null, itemCode: null, testId: 't-1', docNo: 'R-1', flow: 'IN', bookedOn: '2026-01-02' }), followUp({ id: 'f-4', datasetId: 'd-2' })],
            sources: [
                { kind: 'BALANCE', id: 'b-1', auditId: 'a-1', number: 2, procedure: null, label: null, deleted: false },
                { kind: 'CUTOFF', id: 't-1', auditId: 'a-1', number: 1, procedure: null, label: null, deleted: false },
                { kind: 'LIST', id: 'd-1', auditId: 'a-1', number: null, procedure: null, label: 'Stock', deleted: false },
                { kind: 'LIST', id: 'd-2', auditId: 'a-1', number: null, procedure: null, label: 'Old stock', deleted: true },
            ],
            truncated: false,
        } satisfies FollowUpsView;
        function Back() {
            return <>{useFromInventory({ findingId: 'fi-1' })?.content}</>;
        }
        render(<Back />);
        const links = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
        expect(links).toEqual(['/t/acme/audits/inventory?audit=a-1', '/t/acme/audits/inventory/cut-off/t-1', '/t/acme/audits/inventory?audit=a-1&list=d-1']);
        expect(byId('from-inventory')!.textContent).toContain(words().back.LIST_DELETED.replace('{label}', 'Old stock'));
        noKeys();
    });
});
