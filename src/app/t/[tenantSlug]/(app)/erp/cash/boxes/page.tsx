import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpCashBoxes } from '@/app-layer/usecases/erp/cash-boxes';
import { isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { erpTreasuryAffordances, mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { dayInZone } from '@/lib/erp/cash-forecast';
import { cashBoxesPath } from '@/lib/erp/cash-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { CashBoxesClient } from './CashBoxesClient';

export const dynamic = 'force-dynamic';

/**
 * The cash boxes of an ERP book (Inflect Business P21): what each holds, who
 * keeps it and the ledger account it is kept in. `?cashBox=` opens one beside
 * the list, with the steps the server offers this person on it.
 */
export default async function ErpCashBoxesPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!mayReadErpTreasury(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.cash.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const now = new Date();
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const includeClosed = first(sp.closed) === 'true';
    const boxes = book ? await listErpCashBoxes(ctx, book.id, { includeClosed }) : null;
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (includeClosed) serverFilters.closed = 'true';
    const openId = first(sp.cashBox);

    return (
        <CashBoxesClient
            books={toWire(
                books.map((b) => ({
                    id: b.id, code: b.code, entityLabel: b.entityLabel, today: dayInZone(now, b.timeZone), canPrepare: erpTreasuryAffordances(ctx, b).prepare,
                })),
            )}
            initialBookId={book?.id ?? null}
            initial={boxes ? toWire(boxes) : null}
            initialPath={book ? cashBoxesPath(book.id, includeClosed) : null}
            serverFilters={serverFilters}
            initialCashBoxId={isErpRecordId(openId) ? openId : null}
        />
    );
}
