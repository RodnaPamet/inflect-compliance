'use client';

/** Who carries an asset's depreciation, and from which month (Inflect Business P18), the latest first. */
import { useLocale, useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { percentText, type AssetDetailWire } from '@/lib/erp/assets/register-ui';

export function ShareList({ shares }: { shares: AssetDetailWire['allocations'][number]['shares'] }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    return (
        <ul className="space-y-tight text-sm text-content-emphasis">
            {shares.map((s, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-compact">
                    <span>
                        {[s.costCenter && t('erp.assetRegister.shares.toCentre', { code: s.costCenter }), s.department && t('erp.assetRegister.shares.toDepartment', { code: s.department })]
                            .filter(Boolean)
                            .join(' · ') || t('erp.assetRegister.shares.nobody')}
                    </span>
                    <span className="tabular-nums">{percentText(s.shareBp, locale)}</span>
                </li>
            ))}
        </ul>
    );
}

export function AssetShares({ asset }: { asset: AssetDetailWire }) {
    const t = useTranslations('modules');
    const newest = [...asset.allocations].sort((a, b) => b.revision - a.revision);
    return (
        <div className="space-y-default" id="erp-asset-allocations">
            <p className="text-sm text-content-muted">{t('erp.assetRegister.shares.detailHint')}</p>
            {newest.map((a) => (
                <Card key={a.revision} className="space-y-compact">
                    <Heading level={3}>{t('erp.assetRegister.shares.from', { period: a.fromPeriod })}</Heading>
                    <ShareList shares={a.shares} />
                </Card>
            ))}
        </div>
    );
}
