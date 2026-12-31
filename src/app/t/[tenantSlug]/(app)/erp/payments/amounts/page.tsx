import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpPaymentObligations } from '@/app-layer/usecases/erp/payment-obligations';
import { isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { erpTreasuryAffordances, mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { obligationKindOf, obligationStatusOf, obligationsPath } from '@/lib/erp/payment-master-ui';
import { AmountsClient } from './AmountsClient';

export const dynamic = 'force-dynamic';

/**
 * The taxes and salaries an ERP book has to pay (Inflect Business P21).
 * Refused to a reader without treasury access; a salary is named only to a
 * reader with access to payroll. `?amount=` opens one beside the list.
 */
export default async function ErpPaymentAmountsPage({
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
        return <ForbiddenPage message={t('erp.paymentMaster.amounts.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const status = obligationStatusOf(first(sp.status));
    const kind = obligationKindOf(first(sp.kind));
    const page = book ? await listErpPaymentObligations(ctx, book.id, { status, obligationKind: kind, limit: ERP_LEDGER_PAGE_SIZE }) : null;
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    if (kind) serverFilters.kind = kind;
    const openId = first(sp.amount);

    return (
        <AmountsClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status, prepare: erpTreasuryAffordances(ctx, b).prepare })))}
            payroll={erpTreasuryAffordances(ctx, book).payroll}
            initialBookId={book?.id ?? null}
            initial={page ? toWire(page) : null}
            initialPath={book ? obligationsPath(book.id, { status, kind }) : null}
            serverFilters={serverFilters}
            initialAmountId={isErpRecordId(openId) ? openId : null}
        />
    );
}
