import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpAssetClasses } from '@/app-layer/usecases/erp/assets/classes';
import { listErpDepreciationRuns } from '@/app-layer/usecases/erp/assets/depreciation';
import { getErpAssetRollForward, listErpAssets } from '@/app-layer/usecases/erp/assets/reads';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import {
    ASSET_STATUSES,
    assetClassesPath,
    assetListPath,
    assetPeriods,
    assetViewOf,
    defaultMovementWindow,
    DEPRECIATION_STATUSES,
    depreciationPath,
    rollForwardPath,
} from '@/lib/erp/assets/register-ui';
import { closeApproverPath } from '@/lib/erp/close/close-ui';
import { ERP_LEDGER_PAGE_SIZE, isPeriodText, toWire } from '@/lib/erp/ledger-ui';
import { ConflictError } from '@/lib/errors/types';
import { AssetsClient } from './AssetsClient';

export const dynamic = 'force-dynamic';

/** What a read gives, or null when the server refuses it; the browser asks again and shows why. */
async function unlessRefused<T>(read: Promise<T>): Promise<T | null> {
    try {
        return await read;
    } catch (err) {
        if (err instanceof ConflictError) return null;
        throw err;
    }
}

/**
 * The fixed-asset register of one ERP book (Inflect Business P18): the assets,
 * how the register moved between two months, the monthly depreciation batches,
 * and the asset classes. Read through the usecases the API uses, for the
 * filters the URL names, so a shared link never shows another book first. The
 * reads carry no list of steps, so the viewer's two keys are answered here and
 * the page offers a step only where the server would take it.
 */
export default async function ErpAssetsPage({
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
    const oneOf = (values: readonly string[], v: string | null) => values.find((x) => x === v) ?? null;

    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const periods = book ? (await getErpBook(ctx, book.id)).periods.map((p) => ({ periodCode: p.periodCode, status: p.status })) : [];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());

    const inBook = (v: string | null) => (isPeriodText(v) && assetPeriods(periods).some((p) => p.periodCode === v) ? v : null);
    const view = assetViewOf(first(sp.view));
    const status = oneOf(ASSET_STATUSES, first(sp.status));
    const run = oneOf(DEPRECIATION_STATUSES, first(sp.run));
    const [from, to, period] = [inBook(first(sp.from)), inBook(first(sp.to)), inBook(first(sp.period))];
    const search = first(sp.q);

    const approver = book ? await getErpCloseApproverSetting(ctx, { bookId: book.id }) : null;
    const classes = book ? await unlessRefused(listErpAssetClasses(ctx, book.id)) : null;
    const classId = classes?.classes.find((c) => c.id === first(sp.class))?.id ?? null;
    const usual = defaultMovementWindow(periods, today);
    const window = usual ? { from: from ?? usual.from, to: to ?? usual.to } : null;
    const assets =
        book && view === 'register'
            ? await unlessRefused(
                  listErpAssets(ctx, book.id, {
                      assetStatus: status ?? undefined, classId: classId ?? undefined, search: search ?? undefined, limit: ERP_LEDGER_PAGE_SIZE,
                  }),
              )
            : null;
    const movements =
        book && view === 'movements' && window && window.from <= window.to
            ? await unlessRefused(getErpAssetRollForward(ctx, book.id, { fromPeriod: window.from, toPeriod: window.to }))
            : null;
    const runs =
        book && view === 'depreciation'
            ? await unlessRefused(listErpDepreciationRuns(ctx, book.id, { periodCode: period ?? undefined, runStatus: run ?? undefined, limit: ERP_LEDGER_PAGE_SIZE }))
            : null;

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const asFilter = { book: book?.id === asked ? asked : null, status, class: classId, from, to, period, run };
    const serverFilters = Object.fromEntries(Object.entries(asFilter).filter((e): e is [string, string] => Boolean(e[1])));
    const person = isErpPerson(ctx);
    return (
        <AssetsClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel })))}
            initialBookId={book?.id ?? null}
            initialPeriods={periods}
            today={today}
            initialView={view}
            serverFilters={serverFilters}
            seeds={{
                classes: { path: book ? assetClassesPath(book.id) : null, data: classes ? toWire(classes) : null },
                assets: { path: book ? assetListPath(book.id, { status, classId, search }) : null, data: assets ? toWire(assets) : null },
                movements: { path: book && window ? rollForwardPath(book.id, window.from, window.to) : null, data: movements ? toWire(movements) : null },
                runs: { path: book ? depreciationPath(book.id, { periodCode: period, runStatus: run }) : null, data: runs ? toWire(runs) : null },
                approver: { path: book ? closeApproverPath(book.id) : null, data: approver ? toWire(approver) : null },
            }}
            viewer={{
                userId: ctx.userId,
                manages: person && holdsErpKey(ctx, 'accounting_manage'),
                approves: person && holdsErpKey(ctx, 'accounting_approve'),
                onePersonAllowed: approver?.secondApprover === false,
            }}
        />
    );
}
