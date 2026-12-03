import { getTranslations } from 'next-intl/server';

import { listExternalAuditors } from '@/app-layer/usecases/external-auditors';
import { gateAdminPage } from '../_lib/admin-page-gate';
import { ExternalAuditorsClient } from './ExternalAuditorsClient';

export const dynamic = 'force-dynamic';

/**
 * External auditors (#6044, auditor step 15b): invite an External auditor,
 * set what their grant shares, change it, revoke it, and keep the tenant's
 * default for a new one.
 *
 * Gated here, before the read (`admin.view` + `admin.members`, on an OWNER or
 * ADMIN membership): the admin layout is a client component and cannot keep
 * the list out of the payload. Every API verb behind the page asks
 * `admin.members` again. See `../_lib/admin-page-requirements.ts`.
 */
export default async function AdminExternalAuditorsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<{ moved?: string | string[] }>;
}) {
    const gate = await gateAdminPage('/admin/external-auditors', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const view = await listExternalAuditors(ctx);
    const t = await getTranslations('admin');
    // `/audits/auditors` (the retired list, #6045) sends its visitors here.
    const { moved } = await searchParams;

    return (
        <ExternalAuditorsClient
            tenantSlug={tenantSlug}
            initial={JSON.parse(JSON.stringify(view))}
            title={t('externalAuditors.title')}
            movedFromAuditorsList={moved === 'auditors'}
        />
    );
}
