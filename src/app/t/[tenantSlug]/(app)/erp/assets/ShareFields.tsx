'use client';

/**
 * Who carries an asset's depreciation (Inflect Business P18): a cost centre,
 * a department or both, each with its share. No rows is one whole share with
 * no cost centre; otherwise the shares make 100% together.
 */
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { blankShare, sharesTotal, type ShareForm } from '@/lib/erp/assets/forms-ui';
import { percentText } from '@/lib/erp/assets/register-ui';
import { ChoiceField, NumberField } from './fields';
import { useAssetDimensions } from './use-asset-pickers';

export const SHARES_MAX = 20;

export function ShareFields({ bookId, shares, onChange }: { bookId: string; shares: readonly ShareForm[]; onChange: (shares: ShareForm[]) => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const values = useAssetDimensions(bookId);
    const change = (index: number, patch: Partial<ShareForm>) => onChange(shares.map((s, i) => (i === index ? { ...s, ...patch } : s)));
    const total = sharesTotal(shares);
    return (
        <div className="space-y-default" id="erp-asset-shares">
            <p className="text-sm text-content-muted">{t('erp.assetRegister.shares.hint')}</p>
            {values.failed && <InlineNotice variant="error">{t('erp.assetRegister.shares.loadFailed')}</InlineNotice>}
            {shares.length > 0 && (
                <ol className="space-y-default" aria-label={t('erp.assetRegister.shares.heading')}>
                    {shares.map((share, i) => (
                        <ShadedRow as="li" key={i} padding="none" className="space-y-compact p-default" data-testid="erp-asset-share">
                            <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                                <ChoiceField
                                    id={`erp-asset-share-centre-${i}`}
                                    label={t('erp.assetRegister.shares.costCentre')}
                                    options={values.costCentres}
                                    loading={values.loading}
                                    value={share.costCenter}
                                    onChange={(costCenter) => change(i, { costCenter })}
                                    required={false}
                                    search
                                />
                                <ChoiceField
                                    id={`erp-asset-share-department-${i}`}
                                    label={t('erp.assetRegister.shares.department')}
                                    options={values.departments}
                                    loading={values.loading}
                                    value={share.department}
                                    onChange={(department) => change(i, { department })}
                                    required={false}
                                    search
                                />
                                <NumberField id={`erp-asset-share-percent-${i}`} label={t('erp.assetRegister.shares.percent')} value={share.percent} onChange={(percent) => change(i, { percent })} />
                            </div>
                            <Button variant="ghost" size="sm" onClick={() => onChange(shares.filter((_, at) => at !== i))} id={`erp-asset-share-remove-${i}`}>
                                {t('erp.assetRegister.shares.remove', { line: i + 1 })}
                            </Button>
                        </ShadedRow>
                    ))}
                </ol>
            )}
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => onChange([...shares, blankShare(shares.length === 0 ? '100' : '')])}
                    disabled={shares.length >= SHARES_MAX}
                    id="erp-asset-share-add"
                >
                    {t('erp.assetRegister.shares.add')}
                </Button>
                {shares.length > 0 && total !== null && (
                    <p className="text-sm tabular-nums text-content-muted" aria-live="polite" id="erp-asset-share-total">
                        {t('erp.assetRegister.shares.total', { percent: percentText(total, locale) })}
                    </p>
                )}
            </div>
        </div>
    );
}
