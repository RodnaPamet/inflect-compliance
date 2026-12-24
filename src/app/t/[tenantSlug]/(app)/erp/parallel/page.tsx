import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpDrills } from '@/app-layer/usecases/erp/cutover/drills';
import { listErpParallelCertificates } from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import { listErpParallelRuns } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { readErpRehearsal } from '@/app-layer/usecases/erp/cutover/rehearsal';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { parallelViewOf } from '@/lib/erp/cutover/parallel-ui';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { ParallelClient } from './ParallelClient';

export const dynamic = 'force-dynamic';

/**
 * The trial month beside the former system, its certificates and the
 * exercises of one ERP book (Inflect Business P27.2), read through the
 * usecases the API uses. Each read says what this person may do.
 */
export default async function ErpParallelPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

    const [books, rehearsal] = await Promise.all([listErpBooks(ctx), readErpRehearsal(ctx)]);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const [detail, runs, certificates, drills] = book
        ? await Promise.all([
              getErpBook(ctx, book.id),
              listErpParallelRuns(ctx, { bookId: book.id, limit: ERP_LEDGER_PAGE_SIZE }),
              listErpParallelCertificates(ctx, { bookId: book.id }),
              listErpDrills(ctx, { bookId: book.id, limit: ERP_LEDGER_PAGE_SIZE }),
          ])
        : [null, null, null, null];

    return (
        <ParallelClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, archived: b.status !== 'OPEN' }))}
            initialBookId={book?.id ?? null}
            initialView={parallelViewOf(first(sp.view))}
            // Only what the URL names: a default put here would draw a filter the first render in the browser does not have.
            serverFilters={book && book.id === asked ? { book: book.id } : {}}
            rehearsal={toWire(rehearsal)}
            months={detail ? detail.periods.map((p) => p.periodCode) : null}
            runs={runs ? toWire(runs) : null}
            certificates={certificates ? toWire(certificates) : null}
            drills={drills ? toWire(drills) : null}
            userId={ctx.userId}
        />
    );
}
