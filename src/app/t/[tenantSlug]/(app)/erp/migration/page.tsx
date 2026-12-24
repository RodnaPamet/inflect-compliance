import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpMigrationPacks } from '@/app-layer/usecases/erp/cutover/migration-packs';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { MIGRATION_PACK_STATUSES, type MigrationPackRow } from '@/lib/erp/cutover/migration-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { MigrationClient } from './MigrationClient';

export const dynamic = 'force-dynamic';

/**
 * Records from the former system (Inflect Business P27.1): the sets of one
 * book, newest first. Read through the usecases the API uses. Who may start a
 * set is decided here, by the key the usecase asks for.
 */
export default async function ErpMigrationPage({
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
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const packs = book ? await listErpMigrationPacks(ctx, book.id) : null;

    // Only what the URL names, so the first render in the browser agrees.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === asked) serverFilters.book = book.id;
    const status = MIGRATION_PACK_STATUSES.find((s) => s === first(sp.status));
    if (status) serverFilters.status = status;

    return (
        <MigrationClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, archived: b.status !== 'OPEN' }))}
            initialBookId={book?.id ?? null}
            serverFilters={serverFilters}
            packs={packs ? (toWire(packs) as MigrationPackRow[]) : null}
            mayStart={isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage')}
        />
    );
}
