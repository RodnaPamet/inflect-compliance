/**
 * The ledger and journal pages hand the client only the filters the URL
 * carries. The browser reads its filters from the URL, so a book the server
 * chose by itself must reach the client as `initialBookId`, never as a filter:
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
    getErpBook: async (_ctx: unknown, id: string) => ({ id, periods: [] }),
}));
jest.mock('@/app-layer/usecases/erp/ledger-reports', () => ({ getErpTrialBalance: async () => ({ currencies: [] }) }));
jest.mock('@/app-layer/usecases/erp/journals', () => ({ listErpJournals: async () => ({ items: [], nextCursor: null }) }));
jest.mock('@/app-layer/usecases/erp/ledger-screens', () => ({ erpLedgerAffordances: () => ({ draft: false }) }));
jest.mock('@/app-layer/usecases/erp/policy', () => ({ holdsErpKey: () => true }));
jest.mock('@/components/ForbiddenPage', () => ({ ForbiddenPage: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/erp/ledger/LedgerClient', () => ({ LedgerClient: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/erp/journals/JournalsClient', () => ({ JournalsClient: () => null }));

import ErpLedgerPage from '@/app/t/[tenantSlug]/(app)/erp/ledger/page';
import ErpJournalsPage from '@/app/t/[tenantSlug]/(app)/erp/journals/page';

type PageProps = { initialBookId: string | null; serverFilters: Record<string, string> };

const PAGES = [
    ['ledger', ErpLedgerPage],
    ['journals', ErpJournalsPage],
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
