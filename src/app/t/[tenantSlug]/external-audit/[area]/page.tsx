/**
 * One area of the External auditor's namespace (#6043): a read-only list and
 * a side sheet, over the namespace's GET routes. An unknown area, or one the
 * grant does not open, is a 404 — the route would refuse it anyway.
 */
import { notFound } from 'next/navigation';
import { externalAuditAreaOfSlug } from '@/lib/external-audit/area-slugs';
import { ExternalAuditAreaClient } from '@/components/external-audit/ExternalAuditAreaClient';
import { loadExternalAudit } from '../load';

export default async function ExternalAuditAreaPage({
    params,
}: {
    params: Promise<{ tenantSlug: string; area: string }>;
}) {
    const { tenantSlug, area: slug } = await params;
    const area = externalAuditAreaOfSlug(slug);
    if (!area) notFound();
    const { overview } = await loadExternalAudit(tenantSlug);
    const granted = overview.granted ? overview.areas.find((a) => a.area === area) : undefined;
    if (!granted) notFound();
    return (
        <ExternalAuditAreaClient tenantSlug={tenantSlug} area={area} areaSlug={slug} canDownload={granted.download} />
    );
}
