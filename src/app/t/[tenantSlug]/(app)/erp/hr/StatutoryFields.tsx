'use client';

/** The name, number and account the register and the payroll need, as a form (Inflect Business P22.1). */
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import type { IdentifierKind } from '@/lib/erp/hr/wire';
import { IDENTIFIER_KINDS, type StatutoryDraft } from './statutory-draft';
import { useHrT } from './use-hr-ui';

export function StatutoryFields({
    draft,
    onChange,
    mayWriteBank,
    required,
    idPrefix,
}: {
    draft: StatutoryDraft;
    onChange: (next: StatutoryDraft) => void;
    /** Holds the bank key: without it the account field is not there at all. */
    mayWriteBank: boolean;
    required: boolean;
    idPrefix: string;
}) {
    const t = useHrT();
    const set = <K extends keyof StatutoryDraft>(key: K, value: StatutoryDraft[K]) => onChange({ ...draft, [key]: value });
    const kinds: ComboboxOption[] = IDENTIFIER_KINDS.map((k) => ({ value: k, label: t(`erp.hr.identifierKind.${k}`) }));
    return (
        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
            <FormField label={t('erp.hr.field.statutoryName')} description={t('erp.hr.field.statutoryNameHint')} required={required} className="sm:col-span-2">
                <Input id={`${idPrefix}-name`} value={draft.statutoryName} onChange={(e) => set('statutoryName', e.target.value)} maxLength={200} autoComplete="off" />
            </FormField>
            <FormField label={t('erp.hr.field.identifierKind')} required={required}>
                <Combobox
                    hideSearch
                    id={`${idPrefix}-kind`}
                    options={kinds}
                    selected={kinds.find((o) => o.value === draft.identifierKind) ?? null}
                    setSelected={(o) => o && set('identifierKind', o.value as IdentifierKind)}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            <FormField label={t('erp.hr.field.personalIdentifier')} required={required}>
                <Input
                    id={`${idPrefix}-number`}
                    value={draft.personalIdentifier}
                    onChange={(e) => set('personalIdentifier', e.target.value)}
                    inputMode="numeric"
                    maxLength={14}
                    autoComplete="off"
                />
            </FormField>
            {mayWriteBank && (
                <FormField label={t('erp.hr.field.bankIban')} className="sm:col-span-2">
                    <Input id={`${idPrefix}-iban`} value={draft.bankIban} onChange={(e) => set('bankIban', e.target.value)} maxLength={42} autoComplete="off" />
                </FormField>
            )}
        </div>
    );
}
