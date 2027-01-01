import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpCollection } from '@/app-layer/usecases/erp/collection';
import { holdsErpKey, isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { sofiaDay } from '@/app-layer/usecases/erp/tax-support';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { isTooLarge, OVERDUE_BANDS } from '@/lib/erp/collection-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { AppError } from '@/lib/errors/types';
import { ReceivablesClient } from './ReceivablesClient';

export const dynamic = 'force-dynamic';

/**
 * Who owes the company what, as of today (Inflect Business P31): the
 * receivables by age, each overdue one, its reminders, and what the law lets
 * a business claim for the delay. Read here through the usecase the API uses.
 */
export default async function ErpReceivablesPage({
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
    const named = first(sp.customer);
    const customer = named && isErpRecordId(named) ? named : null;
    const band = OVERDUE_BANDS.find((b) => b === first(sp.band)) ?? null;
    // A book too large to read at once is said on the page, by the browser's own reading.
    const collection = book
        ? await getErpCollection(ctx, book.id, { customerId: customer ?? undefined, band: band ?? undefined }).catch((err: unknown) => {
              if (err instanceof AppError && isTooLarge((err.details as { reason?: string } | undefined)?.reason)) return null;
              throw err;
          })
        : null;

    // Only what the URL names: the browser reads its filters from the URL.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === asked) serverFilters.book = book.id;
    if (customer) serverFilters.customer = customer;
    if (band) serverFilters.band = band;
    return (
        <ReceivablesClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, archived: b.status !== 'OPEN' }))}
            initialBookId={book?.id ?? null}
            initialCustomer={customer}
            initialBand={band}
            today={sofiaDay(new Date())}
            serverFilters={serverFilters}
            collection={collection ? toWire(collection) : null}
            userId={ctx.userId ?? ''}
        />
    );
}
