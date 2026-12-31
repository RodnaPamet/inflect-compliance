import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpPaymentLimits } from '@/app-layer/usecases/erp/payment-limits';
import { isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { erpTreasuryAffordances, mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { limitStatusOf, limitsPath } from '@/lib/erp/payment-master-ui';
import { LimitsClient } from './LimitsClient';

export const dynamic = 'force-dynamic';

/**
 * What each bank account of an ERP book may pay (Inflect Business P21), every
 * revision, newest first. Refused to a reader without treasury access.
 * `?limit=` opens one beside the list.
 */
export default async function ErpPaymentLimitsPage({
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
        return <ForbiddenPage message={t('erp.paymentMaster.limits.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const status = limitStatusOf(first(sp.status));
    const page = book ? await listErpPaymentLimits(ctx, book.id, { status, limit: ERP_LEDGER_PAGE_SIZE }) : null;
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    const openId = first(sp.limit);

    return (
        <LimitsClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status, prepare: erpTreasuryAffordances(ctx, b).prepare })))}
            initialBookId={book?.id ?? null}
            initial={page ? toWire(page) : null}
            initialPath={book ? limitsPath(book.id, { status }) : null}
            serverFilters={serverFilters}
            initialLimitId={isErpRecordId(openId) ? openId : null}
        />
    );
}
