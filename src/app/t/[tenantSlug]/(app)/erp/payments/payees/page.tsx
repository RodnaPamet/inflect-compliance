import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpPayees } from '@/app-layer/usecases/erp/payment-payees';
import { isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { erpTreasuryAffordances, mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { payeeKindOf, payeeStatusOf, payeesPath } from '@/lib/erp/payment-master-ui';
import { PayeesClient } from './PayeesClient';

export const dynamic = 'force-dynamic';

/**
 * The payees of an ERP book (Inflect Business P21): who is paid and on which
 * account, and whether somebody else has checked it. Refused to a reader
 * without treasury access. `?payee=` opens one beside the list.
 */
export default async function ErpPaymentPayeesPage({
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
        return <ForbiddenPage message={t('erp.paymentMaster.payees.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const status = payeeStatusOf(first(sp.status));
    const kind = payeeKindOf(first(sp.kind));
    const page = book ? await listErpPayees(ctx, book.id, { status, payeeKind: kind, limit: ERP_LEDGER_PAGE_SIZE }) : null;
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    if (kind) serverFilters.kind = kind;
    const openId = first(sp.payee);

    return (
        <PayeesClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status, prepare: erpTreasuryAffordances(ctx, b).prepare })))}
            payroll={erpTreasuryAffordances(ctx, book).payroll}
            initialBookId={book?.id ?? null}
            initial={page ? toWire(page) : null}
            initialPath={book ? payeesPath(book.id, { status, kind }) : null}
            serverFilters={serverFilters}
            initialPayeeId={isErpRecordId(openId) ? openId : null}
        />
    );
}
