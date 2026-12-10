import { notFound } from 'next/navigation';

import { getOrgCtx } from '@/app-layer/context';
import { getPortfolioTenantHealth } from '@/app-layer/usecases/portfolio';
import { toPlainJson } from '@/lib/server/to-plain-json';
import { TenantsTable } from './TenantsTable';
import { ClientsTable } from './ClientsTable';
import { listFirmClients } from '@/app-layer/usecases/org-tenants';

/**
 * Epic O-4 — Tenant Health list page.
 *
 * One row per linked tenant. Each row is a drill-down anchor into the
 * tenant's own dashboard at `/t/{slug}/dashboard` — the CISO's auto-
 * provisioned AUDITOR membership unlocks read access there.
 *
 * Read-only. No mutation surfaces (members + settings live on their
 * own org pages); this is purely an aggregate view of tenant health.
 */
export const dynamic = 'force-dynamic';

interface PageProps {
    params: Promise<{ orgSlug: string }>;
}

export default async function OrgTenantsPage({ params }: PageProps) {
    const { orgSlug } = await params;

    let ctx;
    try {
        ctx = await getOrgCtx({ orgSlug });
    } catch {
        notFound();
    }

    // An audit firm's workspaces are its clients (Infleqt Audit 1a), listed
    // with their year end rather than compliance health.
    if (ctx.edition === 'AUDIT') {
        const clients = await listFirmClients(ctx);
        return <ClientsTable rows={toPlainJson(clients.rows)} truncated={clients.truncated} orgSlug={orgSlug} />;
    }

    const rows = await getPortfolioTenantHealth(ctx);

    // Server→client RSC boundary — see `toPlainJson` for rationale.
    return <TenantsTable rows={toPlainJson(rows)} orgSlug={orgSlug} />;
}
