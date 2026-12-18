/**
 * The Client's home (Infleqt Audit 2a, #6231; 3b, #6237; 4c, #6244): where
 * the edge, `getTenantCtx` and the `(app)` layout send the role from anywhere
 * else in its workspace, and where sign-in lands it. It is the request list:
 * one table of every evidence request the Client sees (owner decision 65),
 * with the Client's dashboard above it (decision 89). A manager's dashboard
 * covers the company's requests, or with `?view=mine` their own (decision 90).
 * Beside the list, My Day: the requests asked of the person that are late or
 * due within a week, in their own day (4Ud, decisions 112-115).
 */
import { ClientRequestsClient } from '@/components/client/ClientRequestsClient';
import { getClientDashboard } from '@/app-layer/usecases/client-dashboard';
import { getClientMyDay } from '@/app-layer/usecases/evidence-request-my-day';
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
    const [dashboard, myDay] = await Promise.all([
        getClientDashboard(ctx, { view: view === 'mine' ? 'MINE' : 'COMPANY' }),
        getClientMyDay(ctx),
    ]);
    return <ClientRequestsClient tenantSlug={tenantSlug} dashboard={toPlainJson(dashboard)} myDay={toPlainJson(myDay)} />;
}
