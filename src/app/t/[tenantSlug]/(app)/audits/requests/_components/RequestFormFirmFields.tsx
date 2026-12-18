'use client';

/**
 * THE FORM'S FIELDS SECTION (Infleqt Audit 4Ug, #6450; owner decisions
 * 124-127): one picker for each of the audit firm's named request fields,
 * holding one value from the firm's list or none.
 *
 * The lists are the firm's, read once (`/audits/evidence-requests/firm-fields`);
 * a workspace outside an audit firm, or a firm that has named no field, gets
 * no section. A picker offers the live values, plus the request's own value
 * when it has been retired since, so editing never drops a value by accident.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import type { FirmFieldDefinition } from '@/lib/audit-evidence-requests/firm-fields-shape';

/** A value id per slot; '' is none. */
export type FirmFieldPicks = Record<'1' | '2' | '3', string>;

export const NO_FIRM_FIELD_PICKS: FirmFieldPicks = { '1': '', '2': '', '3': '' };

/** The options of one field: none, then the live values, then a retired one the request holds. */
export function firmFieldOptions(
    field: FirmFieldDefinition,
    picked: string,
    noneLabel: string,
    retiredLabel: (label: string) => string,
): ComboboxOption[] {
    const live = field.values.filter((v) => !v.retired).map((v) => ({ value: v.id, label: v.label }));
    const held = field.values.find((v) => v.id === picked && v.retired);
    return [
        { value: '', label: noneLabel },
        ...live,
        ...(held ? [{ value: held.id, label: retiredLabel(held.label) }] : []),
    ];
}

/**
 * What a save sends for the fields: on a new request every named slot, on an
 * edit only the slots that changed. Absent when nothing is to be sent.
 */
export function firmFieldsBody(
    fields: readonly FirmFieldDefinition[],
    picks: FirmFieldPicks,
    before: FirmFieldPicks | null,
): Partial<Record<'1' | '2' | '3', string | null>> | undefined {
    const out: Partial<Record<'1' | '2' | '3', string | null>> = {};
    for (const f of fields) {
        if (!f.name) continue;
        const key = String(f.slot) as '1' | '2' | '3';
        if (before && before[key] === picks[key]) continue;
        out[key] = picks[key] || null;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

export function RequestFormFirmFields({
    fields,
    picks,
    onChange,
}: {
    fields: readonly FirmFieldDefinition[];
    picks: FirmFieldPicks;
    onChange: (next: FirmFieldPicks) => void;
}) {
    const t = useTranslations('audits');
    const named = useMemo(() => fields.filter((f) => f.name), [fields]);
    if (named.length === 0) return null;
    return (
        <FormSection eyebrow={t('evidenceRequests.firmFields.formSection')} data-testid="evidence-request-form-firm-fields">
            <div className="grid grid-cols-1 gap-default sm:grid-cols-3">
                {named.map((f) => {
                    const key = String(f.slot) as '1' | '2' | '3';
                    const options = firmFieldOptions(f, picks[key], t('evidenceRequests.form.none'), (label) =>
                        t('evidenceRequests.firmFields.retiredValue', { label }),
                    );
                    return (
                        <FormField key={f.slot} label={f.name ?? ''}>
                            <Combobox
                                id={`evidence-request-firm-field-${f.slot}`}
                                options={options}
                                selected={options.find((o) => o.value === picks[key]) ?? options[0]}
                                setSelected={(o) => onChange({ ...picks, [key]: o?.value ?? '' })}
                                matchTriggerWidth
                                forceDropdown
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    );
                })}
            </div>
        </FormSection>
    );
}
