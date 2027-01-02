'use client';

/**
 * What an asset is and where it came from (Inflect Business P18), then its
 * components, each with accounting and tax side by side: the two run on their
 * own lives and rates, so their amounts differ by design.
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { CLASS_ACCOUNT_FIELDS } from '@/lib/erp/assets/forms-ui';
import { assetMoney, percentText, type AssetComponentWire, type AssetDetailWire, type AssetScheduleWire, type AssetViewer } from '@/lib/erp/assets/register-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts } from './Facts';

function ScheduleFacts({ schedule, currency }: { schedule: AssetScheduleWire; currency: string }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const money = (minor: string) => assetMoney(minor, currency, locale);
    const now = schedule.revisions[schedule.revisions.length - 1];
    const last = schedule.forecast[schedule.forecast.length - 1];
    const left = Number(schedule.carryingMinor) > 0;
    return (
        <section className="space-y-compact" aria-label={t(`erp.assetRegister.purpose.${schedule.purpose}`)} data-testid={`erp-asset-schedule-${schedule.purpose}`}>
            <p className="text-sm font-medium text-content-emphasis">{t(`erp.assetRegister.purpose.${schedule.purpose}`)}</p>
            <Facts
                items={[
                    { label: t('erp.assetRegister.register.colWrittenOff'), value: money(schedule.writtenOffMinor) },
                    { label: t('erp.assetRegister.register.colCarrying'), value: money(schedule.carryingMinor) },
                    ...(now
                        ? [
                              now.annualRateBp
                                  ? { label: t('erp.assetRegister.detail.annualRate'), value: percentText(now.annualRateBp, locale) }
                                  : { label: t('erp.assetRegister.detail.life'), value: now.lifeMonths ? t('erp.assetRegister.detail.months', { months: now.lifeMonths }) : null },
                              ...(now.rateThroughPeriod && now.laterRateBp
                                  ? [{ label: t('erp.assetRegister.detail.rateAfter', { period: now.rateThroughPeriod }), value: percentText(now.laterRateBp, locale) }]
                                  : []),
                              { label: t('erp.assetRegister.detail.chargedFrom'), value: now.firstPeriod },
                              ...(schedule.purpose === 'BOOK' ? [{ label: t('erp.assetRegister.detail.residual'), value: money(now.residualMinor) }] : []),
                          ]
                        : []),
                    { label: t('erp.assetRegister.detail.lastForecast'), value: left && last && !schedule.forecastTruncated ? last.periodCode : null },
                ]}
            />
        </section>
    );
}

function ComponentCard({ component, currency }: { component: AssetComponentWire; currency: string }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    return (
        <Card data-testid={`erp-asset-component-${component.componentNo}`} className="space-y-default">
            <div className="flex flex-wrap items-baseline justify-between gap-compact">
                <Heading level={3}>{t('erp.assetRegister.detail.componentTitle', { number: component.componentNo, label: component.label })}</Heading>
                <span className="text-sm tabular-nums text-content-emphasis">{assetMoney(component.costMinor, currency, locale)}</span>
            </div>
            <p className="text-sm text-content-muted">
                {component.lastChargedPeriod
                    ? t('erp.assetRegister.detail.chargedThrough', { period: component.lastChargedPeriod })
                    : t('erp.assetRegister.detail.notCharged')}
                {Number(component.impairedMinor) > 0 && ` ${t('erp.assetRegister.detail.impaired', { amount: assetMoney(component.impairedMinor, currency, locale) })}`}
            </p>
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {component.schedules.map((s) => (
                    <ScheduleFacts key={s.purpose} schedule={s} currency={currency} />
                ))}
            </div>
        </Card>
    );
}

export function AssetFacts({ asset, viewer }: { asset: AssetDetailWire; viewer: AssetViewer }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const journal = (id: string | null) =>
        id && (
            <Link href={`/t/${tenantSlug}/erp/journals/${id}`} className="text-content-info hover:underline">
                {t('erp.assetRegister.openJournal')}
            </Link>
        );
    const who = (userId: string | null) => userId && t(userId === viewer.userId ? 'erp.assetRegister.detail.you' : 'erp.assetRegister.detail.anotherPerson');
    return (
        <div className="space-y-section">
            <Card className="space-y-default" id="erp-asset-facts">
                <Heading level={2}>{t('erp.assetRegister.detail.about')}</Heading>
                <Facts
                    items={[
                        { label: t('erp.assetRegister.register.colClass'), value: `${asset.assetClass.code} · ${asset.assetClass.label}` },
                        { label: t('erp.assetRegister.classes.taxCategory'), value: t(`erp.assetRegister.taxCategory.${asset.assetClass.taxCategory}`) },
                        ...(asset.taxRegime === 'ORDINARY' ? [] : [{ label: t('erp.assetRegister.taxRegime.label'), value: t(`erp.assetRegister.taxRegime.kind.${asset.taxRegime}`) }]),
                        ...(asset.belowTaxAssetFrom ? [{ label: t('erp.assetRegister.detail.taxValue'), value: t('erp.assetRegister.detail.belowTaxFrom', { amount: assetMoney(asset.taxAssetFromMinor, asset.currency, locale) }) }] : []),
                        { label: t('erp.assetRegister.acquiredOn'), value: formatDate(asset.acquiredOn) },
                        { label: t('erp.assetRegister.inServiceOn'), value: formatDate(asset.inServiceOn) },
                        { label: t('erp.assetRegister.detail.disposedOn'), value: asset.disposedOn && formatDate(asset.disposedOn) },
                        { label: t('erp.assetRegister.detail.recognisedOn'), value: asset.recognisedOn && formatDate(asset.recognisedOn) },
                        { label: t('erp.assetRegister.source.label'), value: t(`erp.assetRegister.source.kind.${asset.sourceKind}`) },
                        { label: t('erp.assetRegister.reference'), value: asset.sourceReference },
                        { label: t('erp.assetRegister.detail.sourceJournal'), value: journal(asset.sourceJournalId) },
                        { label: t('erp.assetRegister.detail.capitalisation'), value: journal(asset.capitalizationJournalId) },
                        { label: t('erp.assetRegister.detail.preparedBy'), value: who(asset.preparedByUserId) },
                        { label: t('erp.assetRegister.detail.approvedBy'), value: who(asset.approvedByUserId) },
                        { label: t('erp.assetRegister.detail.approval'), value: asset.approvedAlone ? t('erp.assetRegister.approvedAlone') : null },
                        { label: t('erp.assetRegister.detail.itAsset'), value: asset.itAssetId ? t('erp.assetRegister.detail.itAssetLinked') : null },
                    ]}
                />
            </Card>
            <section className="space-y-default" aria-label={t('erp.assetRegister.components.heading')}>
                <Heading level={2}>{t('erp.assetRegister.components.heading')}</Heading>
                <p className="text-sm text-content-muted">{t('erp.assetRegister.detail.twoSchedules')}</p>
                {asset.components.map((c) => (
                    <ComponentCard key={c.id} component={c} currency={asset.currency} />
                ))}
            </section>
            <Card className="space-y-default" id="erp-asset-accounts">
                <Heading level={2}>{t('erp.assetRegister.classes.accounts')}</Heading>
                <Facts items={CLASS_ACCOUNT_FIELDS.map((f) => ({ label: t(`erp.assetRegister.account.${f}`), value: <span className="font-mono">{asset.accounts[f]}</span> }))} />
            </Card>
        </div>
    );
}
