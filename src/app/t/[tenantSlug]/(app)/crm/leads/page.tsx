import { getTenantCtx } from '@/app-layer/context';
import { listCrmLeads } from '@/app-layer/usecases/crm/leads';
import { holdsCrmKey } from '@/app-layer/usecases/crm/policy';
import { leadRowOf } from '../_shared/crm-ui';
import { leadListPath, leadListQuery, LEAD_PAGE_SIZE } from './filter-defs';
import { LeadsClient } from './LeadsClient';

export const dynamic = 'force-dynamic';

/**
 * The CRM lead inbox (Inflect Business P03.2b). The first page is read here,
 * through the usecase the API uses, for the filters in the URL; the browser
 * then asks the API for the same list, so the two cannot disagree.
 * `?new=1` (the CRM home's first-lead offer, P12.3c) opens the new-lead form
 * for a person who may add one.
 */
export default async function CrmLeadsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const managesTeam = holdsCrmKey(ctx, 'team_manage');
    const mayCreate = holdsCrmKey(ctx, 'leads_manage');
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const query = leadListQuery({ status: first(sp.status), queue: first(sp.queue) }, managesTeam);
    const page = await listCrmLeads(ctx, { ...query, limit: LEAD_PAGE_SIZE });
    return (
        <LeadsClient
            initial={{ items: page.items.map(leadRowOf), nextCursor: page.nextCursor }}
            initialPath={leadListPath(query)}
            initialFilters={Object.fromEntries(Object.entries(query).filter(([, v]) => v)) as Record<string, string>}
            managesTeam={managesTeam}
            mayCreate={mayCreate}
            openNew={mayCreate && first(sp.new) === '1'}
        />
    );
}
