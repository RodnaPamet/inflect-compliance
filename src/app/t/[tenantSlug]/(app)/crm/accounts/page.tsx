import { getTenantCtx } from '@/app-layer/context';
import { listCrmAccounts } from '@/app-layer/usecases/crm/accounts';
import { holdsCrmKey } from '@/app-layer/usecases/crm/policy';
import { accountRowOf } from '../_shared/crm-ui';
import { ACCOUNT_PAGE_SIZE, accountListPath, accountListQuery } from './filter-defs';
import { AccountsClient } from './AccountsClient';

export const dynamic = 'force-dynamic';

/**
 * The CRM customer list (Inflect Business P03.2b). The first page is read
 * here, through the usecase the API uses, for the status and search in the
 * URL; the browser then asks the API for the same list.
 */
export default async function CrmAccountsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const query = accountListQuery({ status: first(sp.status), q: first(sp.q) });
    const page = await listCrmAccounts(ctx, { ...query, limit: ACCOUNT_PAGE_SIZE });
    return (
        <AccountsClient
            initial={{ items: page.items.map(accountRowOf), nextCursor: page.nextCursor }}
            initialPath={accountListPath(query)}
            initialFilters={Object.fromEntries(Object.entries(query).filter(([, v]) => v)) as Record<string, string>}
            mayCreate={holdsCrmKey(ctx, 'accounts_manage')}
            mayImport={holdsCrmKey(ctx, 'import')}
        />
    );
}
