import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpCashBoxes } from '@/app-layer/usecases/erp/cash-boxes';
import { listErpCashVouchers } from '@/app-layer/usecases/erp/cash-vouchers';
import { isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { erpTreasuryAffordances, mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { dayInZone } from '@/lib/erp/cash-forecast';
import { cashVouchersPath, cashVoucherStatusOf } from '@/lib/erp/cash-ui';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { CashVouchersClient } from './CashVouchersClient';

export const dynamic = 'force-dynamic';

/**
 * The cash vouchers of an ERP book (Inflect Business P21): money put into or
 * taken out of a cash box, each decided by somebody other than the person who
 * prepared it. `?box=` narrows the list to one box and `?voucher=` opens one
 * beside it.
 */
export default async function ErpCashVouchersPage({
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
    const boxes = book ? (await listErpCashBoxes(ctx, book.id, { includeClosed: true })).items : [];
    const cashBoxId = boxes.find((b) => b.id === first(sp.box))?.id;
    const status = cashVoucherStatusOf(first(sp.status)) ?? undefined;
    const page = book ? await listErpCashVouchers(ctx, book.id, { cashBoxId, status, limit: ERP_LEDGER_PAGE_SIZE }) : null;
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (cashBoxId) serverFilters.box = cashBoxId;
    if (status) serverFilters.status = status;
    const openId = first(sp.voucher);

    return (
        <CashVouchersClient
            books={toWire(
                books.map((b) => ({
                    id: b.id, code: b.code, entityLabel: b.entityLabel, today: dayInZone(now, b.timeZone), canPrepare: erpTreasuryAffordances(ctx, b).prepare,
                })),
            )}
            initialBookId={book?.id ?? null}
            initialBoxes={toWire(boxes)}
            initial={page ? toWire(page) : null}
            initialPath={book ? cashVouchersPath(book.id, { cashBoxId, status }) : null}
            serverFilters={serverFilters}
            initialVoucherId={isErpRecordId(openId) ? openId : null}
        />
    );
}
