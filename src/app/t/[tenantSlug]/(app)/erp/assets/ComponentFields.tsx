'use client';

/**
 * The parts of a new asset (Inflect Business P18), each depreciated on its
 * own. A part takes its life from the class and the category's largest tax
 * rate unless one is stated. An opening record also states the months left
 * and what the earlier books had written off.
 */
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { blankComponent, componentsCost, taxRateRule, type ComponentForm } from '@/lib/erp/assets/forms-ui';
import { assetMoney, percentText } from '@/lib/erp/assets/register-ui';
import type { TaxAssetCategory } from '@/lib/erp/assets/tax-ruleset';
import { NumberField, TextField } from './fields';
import { ASSET_MONEY } from './use-asset-send';

export const COMPONENTS_MAX = 20;

export function ComponentFields({
    components,
    onChange,
    opening,
    classLife,
    category,
    capBp,
}: {
    components: readonly ComponentForm[];
    onChange: (components: ComponentForm[]) => void;
    opening: boolean;
    /** The chosen class's life in months; null before one is chosen. */
    classLife: number | null;
    category: TaxAssetCategory | null;
    /** The largest tax rate under the chosen rule, when it is not the category's own. */
    capBp?: number;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const change = (index: number, patch: Partial<ComponentForm>) => onChange(components.map((c, i) => (i === index ? { ...c, ...patch } : c)));
    const rule = category ? taxRateRule(category, capBp) : null;
    const total = componentsCost(components);
    return (
        <div className="space-y-default" id="erp-asset-components">
            <ol className="space-y-default" aria-label={t('erp.assetRegister.components.heading')}>
                {components.map((c, i) => (
                    <ShadedRow as="li" key={i} padding="none" className="space-y-compact p-default" data-testid="erp-asset-component">
                        <div className="flex flex-wrap items-center justify-between gap-compact">
                            <Heading level={3}>{t('erp.assetRegister.components.line', { line: i + 1 })}</Heading>
                            {components.length > 1 && (
                                <Button variant="ghost" size="sm" onClick={() => onChange(components.filter((_, at) => at !== i))} id={`erp-asset-component-remove-${i}`}>
                                    {t('erp.assetRegister.components.remove', { line: i + 1 })}
                                </Button>
                            )}
                        </div>
                        <TextField
                            id={`erp-asset-component-label-${i}`}
                            label={t('erp.assetRegister.components.label')}
                            description={t('erp.assetRegister.components.labelHint')}
                            value={c.label}
                            onChange={(label) => change(i, { label })}
                            required={false}
                            maxLength={160}
                        />
                        <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                            <NumberField id={`erp-asset-component-cost-${i}`} label={t('erp.assetRegister.components.cost')} value={c.cost} onChange={(cost) => change(i, { cost })} />
                            <NumberField
                                id={`erp-asset-component-life-${i}`}
                                label={t(opening ? 'erp.assetRegister.components.monthsLeft' : 'erp.assetRegister.components.life')}
                                description={!opening && classLife !== null ? t('erp.assetRegister.components.lifeHint', { months: classLife }) : undefined}
                                value={c.lifeMonths}
                                onChange={(lifeMonths) => change(i, { lifeMonths })}
                                required={opening}
                                whole
                            />
                            <NumberField
                                id={`erp-asset-component-residual-${i}`}
                                label={t('erp.assetRegister.components.residual')}
                                description={t('erp.assetRegister.components.residualHint')}
                                value={c.residual}
                                onChange={(residual) => change(i, { residual })}
                                required={false}
                            />
                            <NumberField
                                id={`erp-asset-component-tax-${i}`}
                                label={t('erp.assetRegister.components.taxRate')}
                                description={
                                    rule ? t(rule.required ? 'erp.assetRegister.components.taxRateRequired' : 'erp.assetRegister.components.taxRateHint', { rate: percentText(rule.capBp, locale) }) : undefined
                                }
                                value={c.taxRate}
                                onChange={(taxRate) => change(i, { taxRate })}
                                required={rule?.required ?? false}
                            />
                            {opening && (
                                <>
                                    <NumberField
                                        id={`erp-asset-component-prior-book-${i}`}
                                        label={t('erp.assetRegister.components.priorBook')}
                                        value={c.priorBook}
                                        onChange={(priorBook) => change(i, { priorBook })}
                                        required={false}
                                    />
                                    <NumberField
                                        id={`erp-asset-component-prior-tax-${i}`}
                                        label={t('erp.assetRegister.components.priorTax')}
                                        value={c.priorTax}
                                        onChange={(priorTax) => change(i, { priorTax })}
                                        required={false}
                                    />
                                </>
                            )}
                        </div>
                    </ShadedRow>
                ))}
            </ol>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Button variant="secondary" icon={<Plus />} onClick={() => onChange([...components, blankComponent()])} disabled={components.length >= COMPONENTS_MAX} id="erp-asset-component-add">
                    {t('erp.assetRegister.components.add')}
                </Button>
                {total !== null && total > 0 && (
                    <p className="text-sm tabular-nums text-content-muted" aria-live="polite" id="erp-asset-component-total">
                        {t('erp.assetRegister.components.total', { amount: assetMoney(total, ASSET_MONEY, locale) })}
                    </p>
                )}
            </div>
        </div>
    );
}
