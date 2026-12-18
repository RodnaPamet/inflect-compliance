import { getTenantCtx } from '@/app-layer/context';
import { confirmPmAccess } from '@/app-layer/usecases/pm/access';
import { PmHome } from './PmHome';

export const dynamic = 'force-dynamic';

/**
 * The PM module's home (Islestone; module map, F1). It asks the module's own
 * key (`pm.view`) as the access route does, and shows the module's name until
 * its first pages (A3: My Work, the list, the board) take their place.
 */
export default async function PmHomePage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    await confirmPmAccess(ctx);
    return <PmHome />;
}
