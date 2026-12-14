import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listCrmInvoiceIntents } from '@/app-layer/usecases/crm/invoice-intents';
import { isCrmFinanceReviewer, isRecordId } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '../quotes/quote-ui';
import { INTENT_PAGE_SIZE, intentListPath, intentListQuery } from './finance-ui';
import { FinanceQueueClient } from './FinanceQueueClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's finance queue (Inflect Business P06.3d). Reading it takes
 * `crm.finance_review`, held by a person, never a key, as every queue route
 * does; without it the page says so rather than showing an empty queue. The
 * first page is read here, through the usecase the API uses, for the status
 * in the URL; the browser then asks the API for the same list.
 */
export default async function CrmFinancePage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!isCrmFinanceReviewer(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.finance.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const query = intentListQuery({ status: first(sp.status) });
    const page = await listCrmInvoiceIntents(ctx, { ...query, limit: INTENT_PAGE_SIZE });
    const intent = first(sp.intent);
    return (
        <FinanceQueueClient
            initial={{ items: page.items.map((item) => toWire(item)), nextCursor: page.nextCursor }}
            initialPath={intentListPath(query)}
            initialFilters={query.status ? { status: query.status } : {}}
            initialIntentId={isRecordId(intent) ? intent : null}
        />
    );
}
