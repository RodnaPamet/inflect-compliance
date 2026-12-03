/**
 * The External auditor's home (#6041, #6043): where the edge, `getTenantCtx`
 * and the `(app)` layout send the role from anywhere else in its workspace,
 * and where sign-in lands it.
 *
 * It lists the areas the grant opens, or says nothing has been shared — no
 * grant, an expired one, or one that names no area.
 */
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { AppIcon } from '@/components/icons/AppIcon';
import { Heading } from '@/components/ui/typography';
import { cardVariants } from '@/components/ui/card-variants';
import { EXTERNAL_AUDIT_AREA_SLUG } from '@/lib/external-audit/area-slugs';
import { loadExternalAudit } from './load';

export default async function ExternalAuditHomePage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { overview } = await loadExternalAudit(tenantSlug);
    const t = await getTranslations('externalAudit');

    const shared = overview.granted ? overview.areas : [];
    return (
        <div className="space-y-section">
            <div className={shared.length ? undefined : 'text-center pt-10'}>
                {shared.length === 0 && <AppIcon name="lock" size={40} className="mx-auto mb-4 text-content-muted" />}
                <Heading level={1}>{shared.length ? t('homeTitle') : t('title')}</Heading>
                <p className="text-sm text-content-muted mt-1" data-testid={shared.length ? undefined : 'external-audit-nothing-shared'}>
                    {shared.length ? t('homeDescription') : t('notYetShared')}
                </p>
            </div>
            {shared.length > 0 && (
                <ul className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-3" data-testid="external-audit-areas">
                    {shared.map(({ area, download }) => (
                        <li key={area}>
                            <Link
                                href={`/t/${tenantSlug}/external-audit/${EXTERNAL_AUDIT_AREA_SLUG[area]}`}
                                className={`${cardVariants({ density: 'compact' })} block hover:border-border-emphasis`}
                            >
                                <div className="font-medium">{t(`areas.${area}`)}</div>
                                <div className="text-xs text-content-muted mt-1">
                                    {download ? t('viewAndDownload') : t('viewOnly')}
                                </div>
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
