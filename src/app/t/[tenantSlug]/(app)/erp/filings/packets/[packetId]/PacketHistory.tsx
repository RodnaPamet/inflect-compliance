'use client';

/**
 * Who prepared, sent, approved and closed a packet (Inflect Business P19),
 * and every version kept for the same period. Nothing here is edited.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { PACKET_STATE_VARIANT, packetHref, packetState, type FilingPacketDetailWire } from '@/lib/erp/filing/filing-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { formatDateTime } from '@inflect/ui/lib/format-date';

export function PacketHistory({ detail, nameOf }: { detail: FilingPacketDetailWire; nameOf: (id: string | null, form?: 'alone' | 'by') => string }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const p = detail.packet;
    const steps = [
        { key: 'prepared', at: p.createdAt, by: p.preparedByUserId },
        { key: 'submitted', at: p.submittedAt, by: p.submittedByUserId },
        { key: 'approved', at: p.approvedAt, by: p.approvedByUserId },
        { key: 'settled', at: p.settledAt, by: null },
        { key: 'closed', at: p.closedAt, by: p.closedByUserId },
    ].filter((s): s is { key: 'prepared' | 'submitted' | 'approved' | 'settled' | 'closed'; at: string; by: string | null } => Boolean(s.at));
    const what = (key: (typeof steps)[number]['key']) =>
        key === 'settled' ? t(`erp.filings.packetState.${p.settledOutcome ?? 'ACCEPTED'}`) : key === 'closed' ? t(`erp.filings.closedCode.${p.closedCode ?? 'SOURCE_CHANGED'}`) : t(`erp.filings.packet.history.${key}`);

    return (
        <div className="space-y-section" id="erp-packet-history">
            <section className="space-y-default" aria-labelledby="erp-packet-steps">
                <Heading level={2} id="erp-packet-steps">
                    {t('erp.filings.packet.history.title')}
                </Heading>
                <ol className="space-y-compact text-sm">
                    {steps.map((s) => (
                        <li key={s.key} className="flex flex-wrap gap-x-default gap-y-tight">
                            <span className="text-content-muted">{formatDateTime(s.at)}</span>
                            <span className="text-content-default">{what(s.key)}</span>
                            {s.by && <span className="text-content-muted">{nameOf(s.by)}</span>}
                        </li>
                    ))}
                </ol>
                {p.contributorUserIds.length > 1 && (
                    <p className="text-sm text-content-muted">{t('erp.filings.packet.history.contributors', { names: p.contributorUserIds.map((id: string) => nameOf(id)).join(', ') })}</p>
                )}
                <p className="text-sm text-content-muted">{t('erp.filings.rules.version', { version: p.rulesetVersion })}</p>
            </section>
            <section className="space-y-default" aria-labelledby="erp-packet-versions">
                <Heading level={2} id="erp-packet-versions">
                    {t('erp.filings.packet.history.versions')}
                </Heading>
                <ul className="space-y-compact">
                    {detail.revisions.map((r) => {
                        const state = packetState(r);
                        const label = t('erp.filings.packets.version', { revision: r.revision });
                        return (
                            <ShadedRow as="li" key={r.id} padding="none">
                                <div className="flex flex-wrap items-center gap-x-default gap-y-tight p-3 text-sm">
                                    {r.id === p.id ? (
                                        <span className="font-medium text-content-emphasis" aria-current="page">
                                            {label}
                                        </span>
                                    ) : (
                                        <Link href={packetHref(tenantSlug, r.id)} prefetch={false} className="font-medium text-content-info hover:underline">
                                            {label}
                                        </Link>
                                    )}
                                    <StatusBadge variant={PACKET_STATE_VARIANT[state] ?? 'neutral'}>{t(`erp.filings.packetState.${state}`)}</StatusBadge>
                                    <span className="text-content-muted">{t('erp.filings.packets.prepared', { at: formatDateTime(r.createdAt) })}</span>
                                    {r.amendmentBasis && <span className="text-content-muted">{t(`erp.filings.amendmentBasis.${r.amendmentBasis}`)}</span>}
                                </div>
                            </ShadedRow>
                        );
                    })}
                </ul>
            </section>
        </div>
    );
}
