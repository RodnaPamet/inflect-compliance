/**
 * The ledger, journal and VAT pages hand the client only the filters the URL
 * carries. The browser reads its filters from the URL, so a book or a month the
 * server chose by itself must never reach the client as a filter:
 * the server would otherwise render a filter the browser does not have, and
 * React reports a hydration mismatch.
 */
const BOOKS = [
    { id: 'book-closed', code: 'A', entityLabel: 'A', status: 'CLOSED' },
    { id: 'book-open', code: 'B', entityLabel: 'B', status: 'OPEN' },
];

jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
jest.mock('@/app-layer/context', () => ({ getTenantCtx: async () => ({ tenantId: 't1', userId: 'u1' }) }));
jest.mock('@/app-layer/usecases/erp/books', () => ({
    listErpBooks: async () => BOOKS,
    getErpBook: async (_ctx: unknown, id: string) => ({ id, periods: [{ periodCode: '2026-02' }, { periodCode: '2026-03' }] }),
}));
jest.mock('@/app-layer/usecases/erp/ledger-reports', () => ({ getErpTrialBalance: async () => ({ currencies: [] }) }));
jest.mock('@/app-layer/usecases/erp/journals', () => ({ listErpJournals: async () => ({ items: [], nextCursor: null }) }));
jest.mock('@/app-layer/usecases/erp/ledger-screens', () => ({ erpLedgerAffordances: () => ({ draft: false }) }));
jest.mock('@/app-layer/usecases/erp/tax-rules', () => ({ getErpTaxRules: jest.fn(async () => ({})) }));
jest.mock('@/app-layer/usecases/erp/tax-sources', () => ({ listErpTaxSources: async () => ({}) }));
jest.mock('@/app-layer/usecases/erp/policy', () => ({ holdsErpKey: () => true, isErpPerson: () => true }));
jest.mock('@/components/ForbiddenPage', () => ({ ForbiddenPage: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/erp/ledger/LedgerClient', () => ({ LedgerClient: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/erp/journals/JournalsClient', () => ({ JournalsClient: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/erp/tax/TaxClient', () => ({ TaxClient: () => null }));

import ErpLedgerPage from '@/app/t/[tenantSlug]/(app)/erp/ledger/page';
import ErpJournalsPage from '@/app/t/[tenantSlug]/(app)/erp/journals/page';
import ErpTaxPage from '@/app/t/[tenantSlug]/(app)/erp/tax/page';
import { getErpTaxRules } from '@/app-layer/usecases/erp/tax-rules';

type PageProps = { initialBookId: string | null; serverFilters: Record<string, string> };

const PAGES = [
    ['ledger', ErpLedgerPage],
    ['journals', ErpJournalsPage],
    ['VAT', ErpTaxPage],
] as const;

describe.each(PAGES)('the ERP %s page', (_name, Page) => {
    const propsFor = async (searchParams: Record<string, string>): Promise<PageProps> => {
        const element = await Page({ params: Promise.resolve({ tenantSlug: 'acme' }), searchParams: Promise.resolve(searchParams) });
        return element.props as PageProps;
    };

    it('names no book filter when the URL names none, and still opens the first open book', async () => {
        const props = await propsFor({});
        expect(props.serverFilters).toEqual({});
        expect(props.initialBookId).toBe('book-open');
    });

    it('passes on the book the URL names', async () => {
        const props = await propsFor({ book: 'book-closed' });
        expect(props.serverFilters).toEqual({ book: 'book-closed' });
        expect(props.initialBookId).toBe('book-closed');
    });
});

describe('the month on the ERP VAT page', () => {
    const propsFor = async (searchParams: Record<string, string>): Promise<PageProps> => {
        const element = await ErpTaxPage({ params: Promise.resolve({ tenantSlug: 'acme' }), searchParams: Promise.resolve(searchParams) });
        return element.props as PageProps;
    };
    const monthRead = () => jest.mocked(getErpTaxRules).mock.lastCall?.[1];

    it('is a filter only when the URL names it', async () => {
        const props = await propsFor({ period: '2026-02' });
        expect(props.serverFilters).toEqual({ period: '2026-02' });
        expect(monthRead()).toEqual({ bookId: 'book-open', periodCode: '2026-02' });
    });

    it('is chosen by the server, and is no filter, when the URL names one the book does not have', async () => {
        const props = await propsFor({ period: '2019-01' });
        expect(props.serverFilters).toEqual({});
        expect(monthRead()).toEqual({ bookId: 'book-open', periodCode: '2026-03' });
    });
});
