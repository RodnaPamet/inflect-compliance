'use client';

/**
 * The fields of an External auditor's grant (#6044, auditor step 15b): the
 * areas, the scope and the expiry. Shared by the invitation and the change
 * sheet; holds no button, so each surface owns its one action.
 *
 * Download is offered on Evidence only, and only while it is viewed: the
 * server's CHECKs hold the same rule.
 */
import { useTranslations } from 'next-intl';

import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { FormField } from '@/components/ui/form-field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { GrantTemplateArea } from '@/lib/external-audit/grant-template';

import {
    isDownloadable,
    lastExpiryDay,
    setDownload,
    setView,
    startOfUtcToday,
    type GrantFormValue,
    type ScopeMode,
} from './grant-form';

/**
 * The calendar works in local time while the picker's value is a UTC-midnight
 * date, so a bound is the local midnight of the same calendar day.
 */
function calendarDay(utcDay: Date): Date {
    return new Date(utcDay.getUTCFullYear(), utcDay.getUTCMonth(), utcDay.getUTCDate());
}

export interface LiveCycle {
    id: string;
    name: string;
}

/** The area matrix: view on every area, download where the area allows it. */
export function AreaMatrix({
    idPrefix,
    areas,
    onChange,
}: {
    idPrefix: string;
    areas: GrantTemplateArea[];
    onChange: (areas: GrantTemplateArea[]) => void;
}) {
    const tMatrix = useTranslations('admin');
    const tMatrixAreas = useTranslations('externalAudit');
    return (
        <div role="group" aria-label={tMatrix('externalAuditors.form.areas')} className="space-y-tight" data-testid={`${idPrefix}-areas`}>
            {areas.map((a) => (
                <div key={a.area} className="flex flex-wrap items-center justify-between gap-x-default gap-y-tight text-sm">
                    <label className="flex items-center gap-compact">
                        <Checkbox
                            id={`${idPrefix}-view-${a.area}`}
                            size="sm"
                            checked={a.canView}
                            onCheckedChange={(v) => onChange(setView(areas, a.area, v === true))}
                        />
                        {tMatrixAreas(`areas.${a.area}`)}
                    </label>
                    {isDownloadable(a.area) && (
                        <label className="flex items-center gap-compact text-content-muted">
                            <Checkbox
                                id={`${idPrefix}-download-${a.area}`}
                                size="sm"
                                checked={a.canDownload}
                                disabled={!a.canView}
                                onCheckedChange={(v) => onChange(setDownload(areas, a.area, v === true))}
                            />
                            {tMatrix('externalAuditors.form.download')}
                        </label>
                    )}
                </div>
            ))}
        </div>
    );
}

/** Workspace or cycles, as radio choices. */
export function ScopeChoice({
    idPrefix,
    value,
    onChange,
}: {
    idPrefix: string;
    value: ScopeMode;
    onChange: (mode: ScopeMode) => void;
}) {
    const tScope = useTranslations('admin');
    return (
        <RadioGroup
            value={value}
            onValueChange={(v) => onChange(v as ScopeMode)}
            aria-label={tScope('externalAuditors.form.scope')}
            className="space-y-1.5"
        >
            {(['WORKSPACE', 'CYCLES'] as const).map((mode) => (
                <label key={mode} className="flex items-start gap-compact text-sm">
                    <RadioGroupItem id={`${idPrefix}-scope-${mode}`} value={mode} size="sm" className="mt-0.5" />
                    <span>
                        {tScope(`externalAuditors.scope.${mode}`)}
                        <span className="block text-content-muted">{tScope(`externalAuditors.scopeHint.${mode}`)}</span>
                    </span>
                </label>
            ))}
        </RadioGroup>
    );
}

export function GrantFields({
    idPrefix,
    value,
    onChange,
    cycles,
    now,
}: {
    idPrefix: string;
    value: GrantFormValue;
    onChange: (value: GrantFormValue) => void;
    cycles: LiveCycle[];
    now: Date;
}) {
    const tFields = useTranslations('admin');
    const options: ComboboxOption[] = cycles.map((c) => ({ value: c.id, label: c.name }));

    return (
        <div className="space-y-default">
            <FormField label={tFields('externalAuditors.form.areas')} description={tFields('externalAuditors.form.areasHint')} required>
                <AreaMatrix idPrefix={idPrefix} areas={value.areas} onChange={(areas) => onChange({ ...value, areas })} />
            </FormField>
            <FormField label={tFields('externalAuditors.form.scope')} required>
                <ScopeChoice
                    idPrefix={idPrefix}
                    value={value.scopeMode}
                    onChange={(scopeMode) => onChange({ ...value, scopeMode, cycleIds: scopeMode === 'CYCLES' ? value.cycleIds : [] })}
                />
            </FormField>
            {value.scopeMode === 'CYCLES' && (
                <FormField
                    label={tFields('externalAuditors.form.cycles')}
                    description={cycles.length === 0 ? tFields('externalAuditors.form.cyclesUnavailable') : tFields('externalAuditors.form.cyclesHint')}
                    required
                >
                    <Combobox
                        id={`${idPrefix}-cycles`}
                        multiple
                        options={options}
                        selected={options.filter((o) => value.cycleIds.includes(o.value))}
                        setSelected={(picked) => onChange({ ...value, cycleIds: picked.map((o) => o.value) })}
                        placeholder={tFields('externalAuditors.form.cyclesPlaceholder')}
                        matchTriggerWidth
                        forceDropdown
                    />
                </FormField>
            )}
            <FormField label={tFields('externalAuditors.form.expiry')} description={tFields('externalAuditors.form.expiryHint')} required>
                <DatePicker
                    id={`${idPrefix}-expiry`}
                    value={value.expiresOn}
                    onChange={(d) => onChange({ ...value, expiresOn: d ?? null })}
                    fromDate={calendarDay(startOfUtcToday(now))}
                    toDate={calendarDay(lastExpiryDay(now))}
                    placeholder={tFields('externalAuditors.form.expiryPlaceholder')}
                />
            </FormField>
        </div>
    );
}
