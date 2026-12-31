import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { getErpStockCostingStatus, listErpCostAdjustments, listErpCostHolds, listErpStockValues } from '@/app-layer/usecases/erp/costing/reads';
import { getErpCostingSetup } from '@/app-layer/usecases/erp/costing/setup';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { closeApproverPath } from '@/lib/erp/close/close-ui';
import {
    COST_DECISION_STATUSES,
    costAdjustmentsPath,
    costHoldsPath,
    costingBase,
    costingSetupPath,
    ERP_COST_HOLD_CODES,
    ERP_COST_METHODS,
    STOCK_VALUE_PAGE_SIZE,
    stockValuesPath,
    stockValueViewOf,
} from '@/lib/erp/costing/value-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { StockValueClient } from './StockValueClient';

export const dynamic = 'force-dynamic';

/**
 * What the stock of one ERP book is worth (Inflect Business P26): the value of
 * every item, the goods that wait for a cost, the changes a person states and
 * another approves, and how the book values. The first page of the view is
 * read here for the filters the URL names, through the usecases the API uses.
 */
export default async function ErpStockValuePage({ params, searchParams }: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const oneOf = <V extends string>(values: readonly V[], v: string | null): V | null => values.find((x) => x === v) ?? null;

    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const view = stockValueViewOf(first(sp.view));
    const method = oneOf(ERP_COST_METHODS, first(sp.method));
    const hold = oneOf(ERP_COST_HOLD_CODES, first(sp.hold));
    const decision = oneOf(COST_DECISION_STATUSES, first(sp.decision));
    const stock = oneOf(['all'], first(sp.stock));
    const search = first(sp.q);

    const setup = book ? await getErpCostingSetup(ctx, book.id) : null;
    const status = book ? await getErpStockCostingStatus(ctx, book.id) : null;
    const approver = book ? await getErpCloseApproverSetting(ctx, { bookId: book.id }) : null;
    const warehouse = setup?.warehouses.find((w) => w.warehouseId === first(sp.warehouse))?.warehouseId ?? null;
    const page = { pageSize: STOCK_VALUE_PAGE_SIZE };
    const values =
        book && view === 'values'
            ? await listErpStockValues(ctx, book.id, {
                  ...page, warehouseId: warehouse ?? undefined, costMethod: method ?? undefined, q: search?.trim().slice(0, 100) || undefined, includeEmpty: stock === 'all' ? true : undefined,
              })
            : null;
    const holds = book && view === 'waiting' ? await listErpCostHolds(ctx, book.id, { ...page, warehouseId: warehouse ?? undefined, holdCode: hold ?? undefined }) : null;
    const adjustments = book && view === 'changes' ? await listErpCostAdjustments(ctx, book.id, { ...page, status: decision ?? undefined }) : null;

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const asFilter = { book: book?.id === asked ? asked : null, warehouse, method, stock, hold, decision };
    const serverFilters = Object.fromEntries(Object.entries(asFilter).filter((e): e is [string, string] => Boolean(e[1])));
    return (
        <StockValueClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel })))}
            initialBookId={book?.id ?? null}
            today={new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date())}
            initialView={view}
            serverFilters={serverFilters}
            seeds={{
                status: { path: book ? costingBase(book.id) : null, data: status ? toWire(status) : null },
                setup: { path: book ? costingSetupPath(book.id) : null, data: setup ? toWire(setup) : null },
                values: {
                    path: book ? stockValuesPath(book.id, { warehouseId: warehouse, costMethod: method, search, withEmpty: stock === 'all' }) : null,
                    data: values ? toWire(values) : null,
                },
                holds: { path: book ? costHoldsPath(book.id, { warehouseId: warehouse, holdCode: hold }) : null, data: holds ? toWire(holds) : null },
                adjustments: { path: book ? costAdjustmentsPath(book.id, decision) : null, data: adjustments ? toWire(adjustments) : null },
                approver: { path: book ? closeApproverPath(book.id) : null, data: approver ? toWire(approver) : null },
            }}
            viewer={{ userId: ctx.userId, onePersonAllowed: approver?.secondApprover === false }}
        />
    );
}
