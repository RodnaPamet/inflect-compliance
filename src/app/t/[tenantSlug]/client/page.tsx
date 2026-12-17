/**
 * The Client's home (Infleqt Audit 2a, #6231; 3b, #6237; 4c, #6244): where
 * the edge, `getTenantCtx` and the `(app)` layout send the role from anywhere
 * else in its workspace, and where sign-in lands it. It is the request list:
 * one table of every evidence request the Client sees (owner decision 65),
 * with the Client's dashboard above it (decision 89). A manager's dashboard
 * covers the company's requests, or with `?view=mine` their own (decision 90).
 */
import { ClientRequestsClient } from '@/components/client/ClientRequestsClient';
import { getClientDashboard } from '@/app-layer/usecases/client-dashboard';
import { toPlainJson } from '@/lib/server/to-plain-json';
import { loadClient } from './load';

export default async function ClientHomePage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<{ view?: string | string[] }>;
}) {
    const { tenantSlug } = await params;
    const { view } = await searchParams;
    const { ctx } = await loadClient(tenantSlug);
    const dashboard = await getClientDashboard(ctx, { view: view === 'mine' ? 'MINE' : 'COMPANY' });
    return <ClientRequestsClient tenantSlug={tenantSlug} dashboard={toPlainJson(dashboard)} />;
}
