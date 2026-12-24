import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import type { RequestContext } from '@/app-layer/types';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpCloseAdjustments } from '@/app-layer/usecases/erp/close/adjustments';
import { getErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { listErpCloseImports } from '@/app-layer/usecases/erp/close/imports';
import { listErpPeriodReopenings } from '@/app-layer/usecases/erp/close/reopenings';
import { getErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import type { CloseRunWire } from '@/lib/erp/close/close-ui';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { RunClient } from './RunClient';

export const dynamic = 'force-dynamic';

/** The close, read through its book: the one the link names first, then the workspace's others. */
async function findRun(ctx: RequestContext, runId: string, asked: string | null) {
    const books = await listErpBooks(ctx);
    const ordered = [...books.filter((b) => b.id === asked), ...books.filter((b) => b.id !== asked)];
    for (const book of ordered) {
        try {
            return { book, run: await getErpCloseRun(ctx, book.id, runId) };
        } catch (err) {
            if (!(err instanceof NotFoundError)) throw err;
        }
    }
    return null;
}

/**
 * One month's close (Inflect Business P18): its checklist with every figure
 * and what holds it, the balances kept outside ERP, the closing entries and
 * the frozen figures. What this person may do is decided here, by the keys
 * the usecases ask for.
 */
export default async function ErpCloseRunPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; runId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, runId } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const found = await findRun(ctx, runId, (Array.isArray(sp.book) ? sp.book[0] : sp.book) ?? null);
    if (!found) notFound();
    const { book, run } = found;
    const [detail, adjustments, imports, asked, approver] = await Promise.all([
        getErpBook(ctx, book.id),
        listErpCloseAdjustments(ctx, book.id, run.id, { limit: ERP_LEDGER_PAGE_SIZE }),
        listErpCloseImports(ctx, book.id, { periodCode: run.periodCode, limit: ERP_LEDGER_PAGE_SIZE }),
        listErpPeriodReopenings(ctx, book.id, { periodCode: run.periodCode, limit: ERP_LEDGER_PAGE_SIZE }),
        getErpCloseApproverSetting(ctx, { bookId: book.id }),
    ]);
    const period = detail.periods.find((p) => p.periodCode === run.periodCode);
    if (!period) notFound();
    const latestClosed = detail.periods.filter((p) => p.status === 'CLOSED').map((p) => p.periodCode).sort().at(-1);
    const earlierOpen = detail.periods.filter((p) => p.status !== 'CLOSED' && p.periodCode < run.periodCode).map((p) => p.periodCode).sort()[0];
    const writes = book.status === 'OPEN' && isErpPerson(ctx);
    const { id, periodCode, startsOn, endsOn, currency, status, version } = period;

    return (
        <RunClient
            run={toWire(run) as CloseRunWire}
            adjustments={toWire(adjustments)}
            imports={toWire(imports)}
            period={toWire({ id, periodCode, startsOn, endsOn, currency, status, version })}
            earlierOpen={earlierOpen ?? null}
            latestClosed={latestClosed === run.periodCode}
            reopeningAsked={asked.reopenings.some((r) => r.reopeningStatus === 'REQUESTED')}
            rights={{
                prepare: writes && holdsErpKey(ctx, 'accounting_manage'),
                approve: writes && holdsErpKey(ctx, 'accounting_approve'),
                onePersonAllowed: !approver.secondApprover,
                userId: ctx.userId,
            }}
        />
    );
}
