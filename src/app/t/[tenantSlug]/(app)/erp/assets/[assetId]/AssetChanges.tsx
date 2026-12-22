'use client';

/**
 * Every change to an asset, newest first (Inflect Business P18): what it does,
 * the figures the server worked out when it was proposed, the evidence and
 * how it ended. A waiting change is approved, rejected or
 * withdrawn; only the actions the server would take are offered.
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { assetChangeVariant, assetMoney, changeSteps, closedReasonKey, type AssetDetailWire, type AssetEventWire, type AssetViewer } from '@/lib/erp/assets/register-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { ShareList } from './AssetShares';
import { Facts, type Fact } from './Facts';

export type ChangeStep = 'approve' | 'reject' | 'withdraw';

function Figures({ event, currency }: { event: AssetEventWire; currency: string }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { content } = event;
    const money = (minor: string | number) => assetMoney(minor, currency, locale);
    const word = (key: string) => t(`erp.assetRegister.changes.${key}`);
    const facts: Fact[] = [{ label: word('fromPeriod'), value: content.fromPeriod }];
    if (event.eventKind === 'IMPAIRMENT') facts.push({ label: word('impairment'), value: money(content.impairmentMinor) });
    if (content.disposal) {
        const d = content.disposal;
        facts.push(
            { label: word('disposedCost'), value: money(d.costMinor) },
            { label: word('disposedCarrying'), value: money(d.carryingMinor) },
            { label: word('disposedTaxCarrying'), value: money(d.taxCarryingMinor) },
            { label: word('proceeds'), value: money(d.proceedsMinor) },
            Number(d.lossMinor) > 0 ? { label: word('loss'), value: money(d.lossMinor) } : { label: word('gain'), value: money(d.gainMinor) },
        );
    }
    return (
        <div className="space-y-compact">
            <Facts items={facts} />
            {event.eventKind === 'TRANSFER' && content.shares && <ShareList shares={content.shares} />}
            {(event.eventKind === 'IMPAIRMENT' || event.eventKind === 'ESTIMATE') && content.components.length > 0 && (
                <ul className="space-y-tight text-sm text-content-muted">
                    {content.components.map((c) => (
                        <li key={c.componentNo}>
                            {t('erp.assetRegister.changes.componentAfter', {
                                number: c.componentNo, months: c.lifeMonths, amount: money(c.depreciableMinor), residual: money(c.residualMinor),
                            })}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

export function AssetChanges({ asset, viewer, onStep }: { asset: AssetDetailWire; viewer: AssetViewer; onStep: (step: ChangeStep, event: AssetEventWire) => void }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    if (asset.events.length === 0) {
        return (
            <EmptyState
                icon={BulletList}
                title={t('erp.assetRegister.changes.noChanges')}
                description={t(asset.assetStatus === 'ACTIVE' ? 'erp.assetRegister.changes.noChangesDesc' : 'erp.assetRegister.changes.noChangesNotActive')}
            />
        );
    }
    return (
        <div className="space-y-default" id="erp-asset-changes">
            {asset.events.map((event) => {
                const may = changeSteps(event, viewer);
                const waits = event.eventStatus === 'PROPOSED';
                return (
                    <Card key={event.id} className="space-y-default" data-testid={`erp-asset-change-${event.eventNo}`}>
                        <div className="flex flex-wrap items-center justify-between gap-compact">
                            <Heading level={3}>{t('erp.assetRegister.changes.title', { kind: t(`erp.assetRegister.changeKind.${event.eventKind}`), day: formatDate(event.effectiveOn) })}</Heading>
                            <StatusBadge variant={assetChangeVariant(event.eventStatus)}>{t(`erp.assetRegister.changeStatus.${event.eventStatus}`)}</StatusBadge>
                        </div>
                        <p className="break-words text-sm text-content-muted">{t('erp.assetRegister.changes.evidence', { reference: event.evidenceReference })}</p>
                        <Figures event={event} currency={asset.currency} />
                        {event.approvedAlone && <p className="text-sm text-content-muted">{t('erp.assetRegister.approvedAlone')}</p>}
                        {event.closedCode && <p className="text-sm text-content-muted">{t(`erp.assetRegister.reason.${closedReasonKey(event.closedCode)}`)}</p>}
                        {event.journalId && (
                            <Link href={`/t/${tenantSlug}/erp/journals/${event.journalId}`} className="text-sm text-content-info hover:underline">
                                {t('erp.assetRegister.openJournal')}
                            </Link>
                        )}
                        {waits && <InlineNotice variant="info">{t(may.ownWork ? 'erp.assetRegister.changes.ownWork' : 'erp.assetRegister.changes.waits')}</InlineNotice>}
                        {(may.approve || may.reject || may.withdraw) && (
                            <div className="flex flex-wrap gap-compact">
                                {(['approve', 'reject', 'withdraw'] as const)
                                    .filter((step) => may[step])
                                    .map((step) => (
                                        <Button key={step} variant="secondary" size="sm" onClick={() => onStep(step, event)} id={`erp-asset-change-${step}`}>
                                            {t(`erp.assetRegister.action.${step}`)}
                                        </Button>
                                    ))}
                            </div>
                        )}
                    </Card>
                );
            })}
            {asset.eventsTruncated && <p className="text-sm text-content-muted">{t('erp.assetRegister.changes.truncated')}</p>}
        </div>
    );
}
