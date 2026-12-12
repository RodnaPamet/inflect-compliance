/**
 * The Client's home (Infleqt Audit 2a, #6231; 3b, #6237): where the edge,
 * `getTenantCtx` and the `(app)` layout send the role from anywhere else in
 * its workspace, and where sign-in lands it. It is the request list: one
 * table of every evidence request the Client sees (owner decision 65).
 */
import { ClientRequestsClient } from '@/components/client/ClientRequestsClient';
import { loadClient } from './load';

export default async function ClientHomePage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    await loadClient(tenantSlug);
    return <ClientRequestsClient tenantSlug={tenantSlug} />;
}
