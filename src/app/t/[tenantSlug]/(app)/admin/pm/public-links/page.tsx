/**
 * The PM module's settings → Public links (Islestone module 8.4e): whether this workspace
 * has them, and what is public now. Gated before anything is read: the module gate in the
 * section's layout, then `pm_admin.view` here. Whether the deployment has public links is
 * asked here; whether the person may turn them on comes with the settings themselves.
 * While the product has none (`PUBLIC_LINKS_OFFERED`), there is no such page.
 */
import { notFound } from 'next/navigation';

import { PublicLinksSettings } from '@/components/pm/settings/PublicLinksSettings';
import { PUBLIC_LINKS_OFFERED } from '@/lib/pm/public-links/config';
import { isPmPublicLinksOpen } from '@/lib/pm/public-links/switch';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/public-links', params);
    if (!gate.allowed) return gate.forbidden;
    if (!PUBLIC_LINKS_OFFERED) notFound();
    return <PublicLinksSettings open={isPmPublicLinksOpen()} back={{ smart: true }} />;
}
