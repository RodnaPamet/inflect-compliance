import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpAccountLedger } from '@/app-layer/usecases/erp/ledger-reports';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { ERP_LEDGER_PAGE_SIZE, isPeriodText, toWire } from '@/lib/erp/ledger-ui';
import { AccountLedgerClient } from './AccountLedgerClient';

export const dynamic = 'force-dynamic';

/**
 * One account's ledger (Inflect Business P15.3b): the balance brought
 * forward, the window's turnover and the closing balance per currency, and
 * every posted line in ledger order with its running balance. Read through
 * the usecase the API uses; the window comes from the URL, as the trial
 * balance passes it. A line opens its journal.
 */
export default async function ErpAccountLedgerPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; accountId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, accountId } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const from = isPeriodText(first(sp.from)) ? (first(sp.from) as string) : undefined;
    const to = isPeriodText(first(sp.to)) ? (first(sp.to) as string) : undefined;
    let ledger;
    try {
        ledger = await getErpAccountLedger(ctx, accountId, { from, to, limit: ERP_LEDGER_PAGE_SIZE });
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    return <AccountLedgerClient ledger={toWire(ledger)} />;
}
