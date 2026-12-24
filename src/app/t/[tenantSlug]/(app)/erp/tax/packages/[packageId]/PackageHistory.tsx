'use client';

/**
 * What happened to a return (Inflect Business P17): what НАП answered, as a
 * person recorded it, the steps inside this workspace, and every revision
 * made for the month.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { taxPackageVariant, type TaxPackageDetailWire, type TaxPackageWire } from '@/lib/erp/tax-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';

const ANSWER_VARIANT: Readonly<Record<string, StatusBadgeVariant | undefined>> = { RECEIPT: 'warning', ACCEPTED: 'success', REJECTED: 'error' };

export function PackageHistory({ made, revisions }: { made: TaxPackageWire; revisions: TaxPackageDetailWire['revisions'] }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const steps = [
        { key: 'prepared', at: made.createdAt },
        { key: 'submitted', at: made.submittedAt },
        { key: 'approved', at: made.approvedAt },
        { key: 'closed', at: made.closedAt },
    ].filter((s): s is { key: string; at: string } => s.at !== null);
    return (
        <div className="space-y-section" id="erp-tax-package-history">
            <section className="space-y-default" aria-label={t('erp.taxPackage.answers.title')}>
                <Heading level={2}>{t('erp.taxPackage.answers.title')}</Heading>
                {made.events.length === 0 ? (
                    <InlineEmptyState title={t('erp.taxPackage.answers.none')} description={t('erp.taxPackage.answers.noneDesc')} />
                ) : (
                    <ul className="space-y-compact text-sm">
                        {made.events.map((event) => (
                            <ShadedRow as="li" key={event.id} className="space-y-tight">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={ANSWER_VARIANT[event.eventKind] ?? 'neutral'}>{t(`erp.taxPackage.answers.kind.${event.eventKind}`)}</StatusBadge>
                                    <span className="text-content-default">{formatDateTime(event.occurredAt)}</span>
                                    <span className="text-content-muted">{t(`erp.taxPackage.acquisition.${event.acquisition}`)}</span>
                                </div>
                                {event.incomingNumber && (
                                    <p className="text-content-default">{t('erp.taxPackage.answers.incoming', { number: event.incomingNumber })}</p>
                                )}
                                {event.rejectionCodes.length > 0 && (
                                    <p className="break-words text-content-default">{t('erp.taxPackage.answers.codes', { codes: event.rejectionCodes.join(', ') })}</p>
                                )}
                                {event.correctionDueDay && (
                                    <p className="text-content-default">{t('erp.taxPackage.answers.correctBy', { day: formatDate(event.correctionDueDay) })}</p>
                                )}
                                {event.noticeSha256 && (
                                    <p className="break-all font-mono text-xs text-content-muted">{t('erp.taxPackage.answers.notice', { hash: event.noticeSha256 })}</p>
                                )}
                            </ShadedRow>
                        ))}
                    </ul>
                )}
            </section>
            <section className="space-y-default" aria-label={t('erp.taxPackage.steps.title')}>
                <Heading level={2}>{t('erp.taxPackage.steps.title')}</Heading>
                <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-4">
                    {steps.map((s) => (
                        <div key={s.key}>
                            <dt className="text-content-muted">{t(`erp.taxPackage.steps.${s.key}`)}</dt>
                            <dd className="text-content-default">{formatDateTime(s.at)}</dd>
                            {s.key === 'approved' && made.approvedAlone && <dd className="text-content-muted">{t('erp.taxPackage.approvedAlone')}</dd>}
                        </div>
                    ))}
                </dl>
            </section>
            <section className="space-y-default" aria-label={t('erp.taxPackage.revisions.title')}>
                <Heading level={2}>{t('erp.taxPackage.revisions.title')}</Heading>
                <ul className="space-y-compact text-sm">
                    {revisions.map((r) => {
                        const name = t('erp.taxPackage.revisions.name', { revision: r.revision });
                        return (
                            <ShadedRow as="li" key={r.id} className="flex flex-wrap items-center gap-compact">
                                {r.id === made.id ? (
                                    <span className="font-medium text-content-emphasis">{t('erp.taxPackage.revisions.this', { name })}</span>
                                ) : (
                                    <Link href={`/t/${tenantSlug}/erp/tax/packages/${r.id}`} prefetch={false} className="text-content-emphasis underline">
                                        {name}
                                    </Link>
                                )}
                                <StatusBadge variant={taxPackageVariant(r.packageStatus)}>{t(`erp.taxPackage.status.${r.packageStatus}`)}</StatusBadge>
                                <span className="text-content-muted">{formatDate(r.createdAt)}</span>
                                {r.incomingNumber && <span className="font-mono text-content-muted">{r.incomingNumber}</span>}
                                {r.id === made.amendsPackageId && <span className="text-content-muted">{t('erp.taxPackage.revisions.amended')}</span>}
                            </ShadedRow>
                        );
                    })}
                </ul>
            </section>
        </div>
    );
}
