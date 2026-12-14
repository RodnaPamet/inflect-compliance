import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listCrmAccountingConnections } from '@/app-layer/usecases/crm/accounting-connections';
import { listCrmAccountingLinks, listCrmAccountingProviderRecords } from '@/app-layer/usecases/crm/accounting-links';
import { isCrmFinanceReviewer } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { linkKindOf, toWire } from '@/lib/crm/accounting/screens';
import { AccountingLinksClient } from './AccountingLinksClient';
import { LINK_PAGE_SIZE } from './accounting-links-ui';

export const dynamic = 'force-dynamic';

/**
 * Finance's accounting links (Inflect Business P07.2b): which CRM customer
 * and which product each customer and item in a connected book is, as finance
 * confirms it. Reading it takes `crm.finance_review`, held by a person, never
 * a key, as every link route does; without it the page says so. The
 * connection and the kind come from the URL; the first page of the book and
 * of the links are read here, through the usecases the API uses, and the
 * browser then asks the API for the same pages.
 */
export default async function CrmAccountingLinksPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!isCrmFinanceReviewer(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.finance.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const { connections } = await listCrmAccountingConnections(ctx);
    const asked = first(sp.connection);
    const connection = connections.find((c) => c.id === asked) ?? connections[0] ?? null;
    const kind = linkKindOf(first(sp.kind));
    const [book, links] = connection
        ? await Promise.all([
              listCrmAccountingProviderRecords(ctx, connection.id, { kind, page: 1 }),
              listCrmAccountingLinks(ctx, connection.id, { kind, limit: LINK_PAGE_SIZE }),
          ])
        : [null, null];
    return (
        <AccountingLinksClient
            connections={connections.map((c) => toWire(c))}
            initial={
                connection && book && links
                    ? { connectionId: connection.id, kind, book: toWire(book), links: toWire(links) }
                    : null
            }
            initialKind={kind}
        />
    );
}
