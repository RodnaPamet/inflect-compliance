import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listNapAuthorities } from '@/app-layer/usecases/erp/filings';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { sofiaDay } from '@/app-layer/usecases/erp/tax-support';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { MANDATE_STANDINGS } from '@/lib/erp/mandates-ui';
import { NAP_SERVICES } from '@/lib/erp/setup-ui';
import { MandatesClient } from './MandatesClient';

export const dynamic = 'force-dynamic';

/**
 * Who may file with НАП (Inflect Business P31): per service, who is recorded,
 * with what they sign, from when and until when, and which services have
 * nobody. Read through the usecase the API uses; nothing here reaches НАП.
 */
export default async function ErpMandatesPage({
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
    const [books, authorities] = await Promise.all([listErpBooks(ctx), listNapAuthorities(ctx)]);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;

    // Only what the URL names: the browser reads its filters from the URL.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === asked) serverFilters.book = book.id;
    for (const [key, values] of [['service', NAP_SERVICES], ['standing', MANDATE_STANDINGS]] as const) {
        const value = values.find((v) => v === first(sp[key]));
        if (value) serverFilters[key] = value;
    }
    return (
        <MandatesClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, taxpayerId: b.taxpayerId, archived: b.status !== 'OPEN' }))}
            initialBookId={book?.id ?? null}
            today={sofiaDay(new Date())}
            serverFilters={serverFilters}
            authorities={toWire(authorities)}
            canFile={isErpPerson(ctx) && holdsErpKey(ctx, 'filings_manage')}
        />
    );
}
