'use client';

/**
 * The company's details for НАП's file (Inflect Business P35.2), checked by
 * the rules the server uses. A person nobody changed keeps the number that is
 * stored: the form holds only its last four digits.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import { citProfilePath } from '@/lib/erp/cit/cit-ui';
import { CIT_ACCOUNTANT_TIES, CIT_ENTITY_KINDS, CIT_REPRESENTATIVES_MAX, checkCitProfile } from '@/lib/erp/cit/profile';
import type { FieldProblem } from '@/lib/erp/field-checks';
import { CitFormModal } from './CitFormModal';
import { blankCompany, companyFieldWord, companyInput, companyToCheck, type CompanyForm } from './company-form';
import type { CitPageProps } from './CorporateTaxClient';
import { CheckLine, ChoiceField } from './fields';
import { useCitSend } from './use-cit-send';

export function CompanyModal({ bookId, data, onClose, onDone, onStale }: CitPageProps & { onClose: () => void; onDone: (message: string) => void; onStale: () => void }) {
    const t = useTranslations('modules.erp.corporateTax');
    const { value, revision, entityLabel } = data.profile;
    const [form, setForm] = useState<CompanyForm>(() => blankCompany(value, entityLabel));
    const [problem, setProblem] = useState<FieldProblem | null>(null);
    const { saving, error, send } = useCitSend(onStale);
    const set = (change: Partial<CompanyForm>) => {
        setForm((had) => ({ ...had, ...change }));
        setProblem(null);
    };
    const errorOf = (field: string) => (problem?.field === field ? t(`company.problem.${problem.code}`) : undefined);
    const text = (field: string, label: string, current: string, onChange: (next: string) => void, more: { description?: string; required?: boolean; max?: number } = {}) => (
        <FormField label={label} description={more.description} error={errorOf(field)} required={more.required ?? true}>
            <Input id={`erp-cit-company-${field}`} value={current} maxLength={more.max ?? 200} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
    const person = (i: number, change: Partial<CompanyForm['representatives'][number]>) => set({ representatives: form.representatives.map((p, at) => (at === i ? { ...p, ...change } : p)) });

    const submit = async () => {
        const checked = checkCitProfile(companyToCheck(form));
        if (!checked.ok) {
            setProblem(checked.problem);
            return;
        }
        const answer = await send(citProfilePath, { bookId, expectedRevision: revision, profile: companyInput(form) }, 'PUT');
        if (answer) onDone(t('company.done'));
    };
    return (
        <CitFormModal
            id="erp-cit-company-form"
            title={t('company.formTitle')}
            description={t('company.formDesc')}
            confirmLabel={t('company.confirm')}
            saving={saving}
            error={problem ? t('refusedField', { field: t(`company.field.${companyFieldWord(problem.field)}`) }) : error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {text('companyName', t('company.name'), form.companyName, (companyName) => set({ companyName }))}
            <ChoiceField id="erp-cit-company-kind" label={t('company.kind')} options={CIT_ENTITY_KINDS.map((k) => ({ value: k, label: t(`company.kindOf.${k}`) }))} value={form.entityKind} onChange={(entityKind) => set({ entityKind })} />
            <section className="space-y-compact" aria-labelledby="erp-cit-company-address-title">
                <Heading level={3} id="erp-cit-company-address-title">{t('company.address')}</Heading>
                {text('address.city', t('company.field.city'), form.city, (city) => set({ city }))}
                {text('address.street', t('company.field.street'), form.street, (street) => set({ street }), { max: 500 })}
                <div className="grid grid-cols-1 gap-compact sm:grid-cols-3">
                    {text('address.postalCode', t('company.field.postalCode'), form.postalCode, (postalCode) => set({ postalCode }), { required: false, max: 4 })}
                    {text('address.municipality', t('company.field.municipality'), form.municipality, (municipality) => set({ municipality }), { required: false })}
                    {text('address.region', t('company.field.region'), form.region, (region) => set({ region }), { required: false })}
                </div>
            </section>
            <section className="space-y-compact" aria-labelledby="erp-cit-company-people-title">
                <Heading level={3} id="erp-cit-company-people-title">{t('company.representatives')}</Heading>
                {form.representatives.map((p, i) => (
                    <div key={i} className="space-y-compact">
                        <div className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                            {text(`representatives.${i}.name`, t('company.field.personName'), p.name, (name) => person(i, { name }))}
                            {text(`representatives.${i}.personalNumber`, t('company.field.personalNumber'), p.personalNumber, (personalNumber) => person(i, { personalNumber }), { description: t('company.numberHint'), max: 10 })}
                        </div>
                        {form.representatives.length > 1 && (
                            <Button variant="ghost" size="sm" id={`erp-cit-company-person-${i}-remove`} onClick={() => set({ representatives: form.representatives.filter((_, at) => at !== i) })}>
                                {t('company.removePerson', { name: p.name || String(i + 1) })}
                            </Button>
                        )}
                    </div>
                ))}
                {form.representatives.length < CIT_REPRESENTATIVES_MAX && (
                    <Button variant="secondary" size="sm" icon={<Plus />} id="erp-cit-company-person-add" onClick={() => set({ representatives: [...form.representatives, { name: '', personalNumber: '' }] })}>
                        {t('company.addPerson')}
                    </Button>
                )}
            </section>
            <section className="space-y-compact" aria-labelledby="erp-cit-company-accountant-title">
                <Heading level={3} id="erp-cit-company-accountant-title">{t('company.accountant')}</Heading>
                <ChoiceField id="erp-cit-company-accountant-kind" label={t('company.accountantKind')} options={(['PERSON', 'FIRM'] as const).map((k) => ({ value: k, label: t(`company.accountantOf.${k}`) }))} value={form.accountantKind} onChange={(accountantKind) => set({ accountantKind })} />
                {text('accountant.name', t('company.field.accountantName'), form.accountantName, (accountantName) => set({ accountantName }))}
                {form.accountantKind === 'FIRM'
                    ? text('accountant.companyNumber', t('company.field.companyNumber'), form.accountantNumber, (accountantNumber) => set({ accountantNumber }), { max: 13 })
                    : text('accountant.personalNumber', t('company.field.personalNumber'), form.accountantNumber, (accountantNumber) => set({ accountantNumber }), { description: t('company.numberHint'), max: 10 })}
                {form.accountantKind === 'PERSON' && (
                    <ChoiceField id="erp-cit-company-accountant-tie" label={t('company.tie')} options={CIT_ACCOUNTANT_TIES.map((k) => ({ value: k, label: t(`company.tieOf.${k}`) }))} value={form.accountantTie} onChange={(accountantTie) => set({ accountantTie })} />
                )}
            </section>
            <section className="space-y-compact" aria-labelledby="erp-cit-company-activity-title">
                <Heading level={3} id="erp-cit-company-activity-title">{t('company.activity')}</Heading>
                {text('activityCode', t('company.field.activityCode'), form.activityCode, (activityCode) => set({ activityCode }), { description: t('company.activityHint'), max: 6 })}
                {text('activityName', t('company.field.activityName'), form.activityName, (activityName) => set({ activityName }))}
                <CheckLine id="erp-cit-company-place-abroad" label={t('company.placeAbroad')} checked={form.hasPlaceAbroad} onChange={(hasPlaceAbroad) => set({ hasPlaceAbroad })} />
                <CheckLine id="erp-cit-company-income-abroad" label={t('company.incomeAbroad')} checked={form.hasIncomeAbroad} onChange={(hasIncomeAbroad) => set({ hasIncomeAbroad })} />
            </section>
            <section className="space-y-compact" aria-labelledby="erp-cit-company-refund-title">
                <Heading level={3} id="erp-cit-company-refund-title">{t('company.refund')}</Heading>
                <p className="text-sm text-content-muted">{t('company.refundHint')}</p>
                {text('refund.bankName', t('company.field.bankName'), form.bankName, (bankName) => set({ bankName }), { required: false })}
                {text('refund.iban', t('company.field.iban'), form.iban, (iban) => set({ iban }), { required: false, max: 50 })}
                {text('refund.bic', t('company.field.bic'), form.bic, (bic) => set({ bic }), { required: false, max: 11 })}
            </section>
        </CitFormModal>
    );
}
