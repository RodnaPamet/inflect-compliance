import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { listDeclarations } from '@/app-layer/usecases/erp/hr/declarations/views';
import { listErpPayrollBooks } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { declarationKindOf, declarationListPath, isDeclarationMonth } from '@/lib/erp/declarations/declarations-ui';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../_time/time-ui';
import { DeclarationsClient } from './DeclarationsClient';

export const dynamic = 'force-dynamic';

/**
 * An employer's declarations to the revenue agency (Inflect Business P24): the
 * first page is read here through the usecase the API uses, and the browser
 * then reads the API by the same path. No figure is on this list.
 */
export default async function ErpDeclarationsPage({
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
    const bookId = books.find((b) => b.id === first(sp.book))?.id ?? books[0]?.id ?? null;
    const kind = declarationKindOf(first(sp.kind));
    const rawMonth = first(sp.month);
    const month = isDeclarationMonth(rawMonth) ? rawMonth : null;
    const initial = bookId
        ? {
              path: declarationListPath(bookId, { kind, month }),
              page: await listDeclarations(ctx, { bookId, ...(kind ? { declarationKind: kind } : {}), ...(month ? { periodLabel: month } : {}) }),
          }
        : null;
    return (
        <DeclarationsClient
            books={books}
            initialBookId={bookId}
            initialFilters={{ ...(kind ? { kind } : {}), ...(month ? { month } : {}) }}
            initial={initial}
            today={localDateOf(new Date(), HR_TIME_ZONE)}
        />
    );
}
