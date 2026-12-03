/**
 * An audit pack, as the External auditor reads it (#6043): the share page's
 * view (`SharedPackView`) over the people-free payload
 * (`getExternalAuditPackView`). Only the audit-packs area has a page per
 * record; every other area's record opens in its list's side sheet, so any
 * other area here is a 404. A pack outside the grant's scope, a draft or a
 * missing one is a 404 too.
 */
import Link from 'next/link';
import { notFound, unstable_rethrow } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getExternalAuditPackView } from '@/app-layer/usecases/external-audit-reads';
import { externalAuditAreaOfSlug } from '@/lib/external-audit/area-slugs';
import { SharedPackView, type SharedPackData } from '@/components/audits/SharedPackView';
import { loadExternalAudit } from '../../load';

export default async function ExternalAuditPackPage({
    params,
}: {
    params: Promise<{ tenantSlug: string; area: string; id: string }>;
}) {
    const { tenantSlug, area: slug, id } = await params;
    if (externalAuditAreaOfSlug(slug) !== 'AUDIT_PACKS') notFound();
    const { ctx } = await loadExternalAudit(tenantSlug);
    let view;
    try {
        view = await getExternalAuditPackView(ctx, id);
    } catch (e) {
        unstable_rethrow(e);
        notFound();
    }
    const t = await getTranslations('externalAudit');
    // Dates cross to the client component as strings, as the share API sends them.
    const data = JSON.parse(JSON.stringify(view)) as SharedPackData;
    return (
        <div className="max-w-4xl mx-auto space-y-section">
            <Link
                href={`/t/${tenantSlug}/external-audit/${slug}`}
                className="text-sm text-content-muted hover:text-content-default"
                data-testid="external-audit-pack-back"
            >
                ← {t('areas.AUDIT_PACKS')}
            </Link>
            <SharedPackView data={data} />
        </div>
    );
}
