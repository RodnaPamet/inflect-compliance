'use client';

/**
 * The codes НАП's file states of a contract and nothing else here uses
 * (Inflect Business P32.2). None is required to keep a contract: the file says
 * which of them it still needs.
 */
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { CHANGE_ONLY_BASES, HOURS_BASES, REGISTER_BASES, type HoursBasis } from '@/lib/erp/hr/register-codes';
import type { ContractDraft } from './contract-draft';
import { useHrT } from './use-hr-ui';

export function RegisterTermsFields({ draft, onChange, first, idPrefix }: {
    draft: ContractDraft;
    onChange: (next: ContractDraft) => void;
    /** A person's first contract, which no ground of a change fits. */
    first: boolean;
    idPrefix: string;
}) {
    const t = useHrT();
    const set = <K extends keyof ContractDraft>(key: K, value: ContractDraft[K]) => onChange({ ...draft, [key]: value });
    const bases: ComboboxOption[] = REGISTER_BASES.filter((code) => !first || !CHANGE_ONLY_BASES.includes(code)).map((code) => ({
        value: code,
        label: `${code} · ${t(`erp.registerFile.basis.b${code}`)}`,
    }));
    const hours: ComboboxOption[] = HOURS_BASES.map((h) => ({ value: h, label: t(`erp.registerFile.hoursBasis.${h}`) }));

    return (
        <div role="group" aria-labelledby={`${idPrefix}-register`} className="space-y-compact">
            <div className="space-y-tight">
                <p id={`${idPrefix}-register`} className="text-sm font-medium text-content-default">{t('erp.registerFile.terms.title')}</p>
                <p className="text-sm text-content-muted">{t('erp.registerFile.terms.hint')}</p>
            </div>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <FormField
                    label={t(first ? 'erp.official.field.registerBasis' : 'erp.registerFile.terms.changeBasis')}
                    description={first ? undefined : t('erp.registerFile.terms.changeBasisHint')}
                    className="sm:col-span-2"
                >
                    <Combobox
                        id={`${idPrefix}-register-basis`}
                        options={bases}
                        selected={bases.find((o) => o.value === draft.registerBasis) ?? null}
                        setSelected={(o) => set('registerBasis', o?.value ?? '')}
                        placeholder={t('erp.registerFile.choose')}
                        searchPlaceholder={t('erp.registerFile.searchBasis')}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
                <FormField label={t('erp.official.field.activityCode')} description={t('erp.registerFile.terms.activityCodeHint')}>
                    <Input id={`${idPrefix}-activity`} value={draft.activityCode} onChange={(e) => set('activityCode', e.target.value)} inputMode="numeric" maxLength={4} />
                </FormField>
                <FormField label={t('erp.official.field.workplaceCode')} description={t('erp.registerFile.terms.workplaceCodeHint')}>
                    <Input id={`${idPrefix}-workplace`} value={draft.workplaceCode} onChange={(e) => set('workplaceCode', e.target.value)} inputMode="numeric" maxLength={5} />
                </FormField>
                <FormField label={t('erp.official.field.hoursBasis')} description={t('erp.registerFile.terms.hoursBasisHint')}>
                    <Combobox
                        hideSearch
                        id={`${idPrefix}-hours-basis`}
                        options={hours}
                        selected={hours.find((o) => o.value === draft.hoursBasis) ?? null}
                        setSelected={(o) => set('hoursBasis', (o?.value as HoursBasis | undefined) ?? '')}
                        placeholder={t('erp.registerFile.choose')}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
            </div>
        </div>
    );
}
