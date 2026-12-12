/**
 * One evidence request, for the Client (Infleqt Audit 3b, #6237): what was
 * asked, what the company provided, its answer and the discussion. The page
 * reads through the namespace's API, which holds the Client to its scope; a
 * request it does not see reads as not found.
 */
import { ClientRequestDetail } from '@/components/client/ClientRequestDetail';
import { loadClient } from '../../load';

export default async function ClientRequestPage({
    params,
}: {
    params: Promise<{ tenantSlug: string; requestId: string }>;
}) {
    const { tenantSlug, requestId } = await params;
    await loadClient(tenantSlug);
    return <ClientRequestDetail tenantSlug={tenantSlug} requestId={requestId} />;
}
