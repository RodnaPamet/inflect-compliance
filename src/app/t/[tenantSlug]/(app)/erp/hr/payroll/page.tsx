import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { listErpPayrollBooks } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../_time/time-ui';
import { PAY_RUN_FILTER_KEYS, payrollViewOf } from './filter-defs';
import { PayrollClient } from './PayrollClient';

export const dynamic = 'force-dynamic';

/**
 * Payroll (Inflect Business P23): the pay runs of an employer and what has to
 * be in place before one can be prepared. The server decides what the reader
 * may do; the figures are read from the API, for a named person only.
 */
export default async function ErpPayrollPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view || !access.payroll) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.payroll.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
    const books = (await listErpPayrollBooks(ctx)).items;
    const initialFilters: Record<string, string> = {};
    for (const key of PAY_RUN_FILTER_KEYS) {
        const value = first(sp[key]);
        if (value) initialFilters[key] = value;
    }
    return (
        <PayrollClient
            books={books}
            initialBookId={books.find((b) => b.id === first(sp.book))?.id ?? books[0]?.id ?? null}
            initialView={payrollViewOf(first(sp.view))}
            initialFilters={initialFilters}
            today={localDateOf(new Date(), HR_TIME_ZONE)}
        />
    );
}
