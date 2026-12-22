import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { listErpPayrollBooks } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { declarationKindOf, isDeclarationMonth } from '@/lib/erp/declarations/declarations-ui';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../../_time/time-ui';
import { recentMonths } from '../../payroll/payroll-ui';
import { MonthClient } from './MonthClient';

export const dynamic = 'force-dynamic';

/**
 * One employer's month beside what the revenue agency accepted (Inflect
 * Business P24). The figures and the names are read by the browser alone,
 * because each reading of them is put on record.
 */
export default async function ErpDeclarationMonthPage({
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
    const thisMonth = localDateOf(new Date(), HR_TIME_ZONE).slice(0, 7);
    const asked = first(sp.month);
    return (
        <MonthClient
            books={books}
            initialBookId={books.find((b) => b.id === first(sp.book))?.id ?? books[0]?.id ?? null}
            initialKind={declarationKindOf(first(sp.kind)) ?? 'CONTRIBUTIONS'}
            // Without one, the month last worked: it is the one being declared now.
            initialMonth={isDeclarationMonth(asked) ? asked : (recentMonths(thisMonth)[1] ?? thisMonth)}
            thisMonth={thisMonth}
        />
    );
}
