'use client';

/** What the file is, its name here, and the days it covers (Infleqt Audit 6b). */
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { DATASET_KINDS, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { asksPeriod, type ImportDraft } from '@/lib/audit-datasets/import-draft';

import { useDatasetWords } from '../_components/dataset-ui';

export function WhatSection({ draft, onKind, onChange }: { draft: ImportDraft; onKind: (kind: DatasetKind) => void; onChange: (change: Partial<ImportDraft>) => void }) {
    const { t, kind: kindName } = useDatasetWords();
    const spans = asksPeriod(draft);
    // Most audits are of the year before.
    const year = String(new Date().getFullYear() - 1);
    const usual = { periodStart: spans ? `${year}-01-01` : null, periodEnd: `${year}-12-31` };
    return (
        <FormSection title={t('new.whatSection')} data-testid="client-data-what-section">
            <FormField label={t('new.kind')} required>
                <RadioGroup id="client-data-kind" value={draft.kind ?? ''} onValueChange={(kind) => onKind(kind as DatasetKind)} className="grid grid-cols-1 gap-tight sm:grid-cols-2 lg:grid-cols-3">
                    {DATASET_KINDS.map((kind) => (
                        <label
                            key={kind}
                            htmlFor={`client-data-kind-${kind}`}
                            className="flex cursor-pointer items-start gap-compact rounded-md border border-border-subtle p-3 has-[[data-state=checked]]:border-border-emphasis has-[[data-state=checked]]:bg-bg-subtle"
                        >
                            <RadioGroupItem value={kind} id={`client-data-kind-${kind}`} className="mt-0.5" />
                            <span className="min-w-0">
                                <span className="block text-sm font-medium text-content-emphasis">{kindName(kind)}</span>
                                <span className="block text-xs text-content-muted">{t(`kindHint.${kind}`)}</span>
                            </span>
                        </label>
                    ))}
                </RadioGroup>
            </FormField>
            {draft.kind && (
                <>
                    <FormField label={t('new.name')} description={t('new.nameHint')} required>
                        <Input id="client-data-name" value={draft.label} maxLength={120} autoComplete="off" onChange={(e) => onChange({ label: e.target.value })} />
                    </FormField>
                    <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                        {spans && (
                            <FormField label={t('new.periodStart')} required>
                                <DatePicker id="client-data-from" showYearNavigation value={parseYMD(draft.periodStart)} onChange={(day) => onChange({ periodStart: toYMD(day) })} />
                            </FormField>
                        )}
                        <FormField
                            label={spans ? t('new.periodEnd') : t('new.day')}
                            description={spans ? undefined : draft.kind === 'PRICE_LIST' ? t('new.dayPrices') : t('new.dayStock')}
                            required
                        >
                            <DatePicker id="client-data-to" showYearNavigation value={parseYMD(draft.periodEnd)} onChange={(day) => onChange({ periodEnd: toYMD(day) })} />
                        </FormField>
                    </div>
                    {(draft.periodEnd !== usual.periodEnd || (spans && draft.periodStart !== usual.periodStart)) && (
                        <Button variant="secondary" size="sm" onClick={() => onChange(usual)} id="client-data-last-year">
                            {t(spans ? 'new.wholeYear' : 'new.yearEnd', { year })}
                        </Button>
                    )}
                    {spans && (
                        <div className="space-y-tight">
                            <p className="text-xs text-content-muted">{t('new.periodHint')}</p>
                            <label className="flex items-start gap-compact text-sm text-content-default" htmlFor="client-data-leave-out">
                                <Checkbox id="client-data-leave-out" className="mt-0.5" checked={draft.leaveOutOtherPeriods} onCheckedChange={(on) => onChange({ leaveOutOtherPeriods: on === true })} />
                                <span>
                                    {t('new.leaveOut')}
                                    <span className="block text-xs text-content-muted">{t('new.leaveOutHint')}</span>
                                </span>
                            </label>
                        </div>
                    )}
                </>
            )}
        </FormSection>
    );
}
