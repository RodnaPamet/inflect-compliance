import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpCutovers } from '@/app-layer/usecases/erp/cutover/views';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { CutoverClient } from './CutoverClient';

export const dynamic = 'force-dynamic';

/**
 * The move to ERP (Inflect Business P27): who writes each area of a book now,
 * the planned moves, what nobody has confirmed, what is still missing, and ERP
 * on hold after a restore. Read through the usecases the API uses.
 */
export default async function ErpCutoverPage({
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

    const [books, restore] = await Promise.all([listErpBooks(ctx), readErpRestoreStanding(ctx)]);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const cutovers = book ? await listErpCutovers(ctx, { bookId: book.id }) : null;
    // Only what the URL names, so the first render draws the filters the URL has.
    const serverFilters: Record<string, string> = book && book.id === asked ? { book: book.id } : {};

    return (
        <CutoverClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, archived: b.status !== 'OPEN' }))}
            initialBookId={book?.id ?? null}
            initialView={first(sp.view)}
            serverFilters={serverFilters}
            cutovers={cutovers ? toWire(cutovers) : null}
            restore={toWire(restore)}
            userId={ctx.userId}
        />
    );
}
