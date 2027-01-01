'use client';

/**
 * The fields of a new customer or supplier: who it is, the numbers its
 * country gives it, and its address. Which numbers are asked for follows from
 * the country and from whether it is a company.
 */
import { useMemo } from 'react';
import { useLocale } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Switch } from '@/components/ui/switch';
import {
    numberingOf, numbersAskedOf, withPartyChange,
    type PartyAddressDraft, type PartyDraft, type PartyField, type PartyProblems, type PartyRole, type PartyType, type VendorAnswer,
} from '@/lib/erp/parties-ui';
import { countryOptions } from '@/lib/erp/saft/saft-ui';
import { vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';
import { ChoiceField, FieldGroup, TextField } from '../filings/saft/fields';
import { DayField } from '../tax/fields';
import { useErpT } from '../_shared/use-erp-ui';

const useProblem = (problems: PartyProblems) => {
    const t = useErpT();
    return (field: PartyField) => (problems[field] ? t(`erp.parties.problem.${problems[field]}`) : undefined);
};

export function PartyFields({ id, role, bookFirstDay, draft, onChange, problems }: {
    id: string;
    role: PartyRole;
    bookFirstDay: string;
    draft: PartyDraft;
    onChange: (draft: PartyDraft) => void;
    problems: PartyProblems;
}) {
    const t = useErpT();
    const locale = useLocale();
    const countries = useMemo(() => countryOptions(locale), [locale]);
    const problem = useProblem(problems);
    const set = (change: Partial<PartyDraft>) => onChange(withPartyChange(draft, change));
    const asked = numbersAskedOf(draft);
    const numbering = numberingOf(draft.countryCode);
    return (
        <>
            <ChoiceField
                id={`${id}-kind`}
                label={t('erp.parties.field.kind')}
                description={t('erp.parties.hint.kind')}
                options={(['COMPANY', 'PERSON'] as const).map((k) => ({ value: k, label: t(`erp.parties.kind.${k}`) }))}
                value={draft.partyKind}
                onChange={(kind) => set({ partyKind: kind as PartyType })}
            />
            <TextField
                id={`${id}-name`}
                label={t('erp.parties.field.name')}
                description={draft.partyKind === 'COMPANY' ? t('erp.parties.hint.name') : undefined}
                value={draft.legalName}
                max={200}
                error={problem('legalName')}
                onChange={(legalName) => set({ legalName })}
            />
            <ChoiceField
                id={`${id}-country`}
                label={t('erp.parties.field.country')}
                options={countries}
                value={draft.countryCode}
                error={problem('countryCode')}
                onChange={(countryCode) => set({ countryCode })}
                search
            />
            {asked.company && (
                <TextField
                    id={`${id}-company-number`}
                    label={t(numbering === 'BULGARIA' ? 'erp.parties.field.companyNumberBg' : 'erp.parties.field.companyNumber')}
                    description={numbering === 'BULGARIA' ? t('erp.parties.hint.companyNumberBg') : undefined}
                    value={draft.companyNumber}
                    max={24}
                    optional
                    error={problem('companyNumber')}
                    onChange={(companyNumber) => set({ companyNumber })}
                />
            )}
            {asked.vatSwitch && (
                <FormField label={t('erp.parties.field.vatRegistered')} description={t('erp.parties.hint.vatRegistered')} orientation="horizontal">
                    <Switch id={`${id}-vat-registered`} checked={draft.vatRegistered} onCheckedChange={(vatRegistered) => set({ vatRegistered })} />
                </FormField>
            )}
            {asked.vat && (
                <TextField
                    id={`${id}-vat-number`}
                    label={t('erp.parties.field.vatNumber')}
                    description={
                        numbering === 'BULGARIA'
                            ? t('erp.parties.hint.vatNumberBg')
                            : t(`erp.parties.hint.vatNumberEu.${role}`, { prefix: vatPrefixOfCountry(draft.countryCode) })
                    }
                    value={draft.vatNumber}
                    max={24}
                    optional={numbering !== 'BULGARIA'}
                    error={problem('vatNumber')}
                    onChange={(vatNumber) => set({ vatNumber })}
                />
            )}
            {(asked.company || asked.vat) && (
                <DayField
                    id={`${id}-valid-from`}
                    label={t('erp.parties.field.validFrom')}
                    description={t('erp.parties.hint.validFrom')}
                    value={draft.validFrom}
                    // Emptied, it is the books' first day again.
                    onChange={(day) => set({ validFrom: day || bookFirstDay })}
                    required={false}
                />
            )}
            {role === 'SUPPLIER' && (
                <TextField
                    id={`${id}-terms`}
                    label={t('erp.parties.field.paymentTerms')}
                    description={t('erp.parties.hint.paymentTerms')}
                    value={draft.paymentTerms}
                    max={3}
                    error={problem('paymentTerms')}
                    onChange={(paymentTerms) => set({ paymentTerms })}
                />
            )}
        </>
    );
}

/** The four parts of an address a document prints; the rest is added later from the record. */
export function PartyAddressFields({ id, role, address, onChange, problems, required }: {
    id: string;
    role: PartyRole;
    address: PartyAddressDraft;
    onChange: (address: PartyAddressDraft) => void;
    problems: PartyProblems;
    required: boolean;
}) {
    const t = useErpT();
    const locale = useLocale();
    const countries = useMemo(() => countryOptions(locale), [locale]);
    const problem = useProblem(problems);
    const set = (change: Partial<PartyAddressDraft>) => onChange({ ...address, ...change });
    return (
        <FieldGroup id={`${id}-address`} title={t('erp.parties.field.address')}>
            <p className="text-sm text-content-muted">{t(`erp.parties.hint.address.${role}`)}</p>
            <TextField
                id={`${id}-street`}
                label={t('erp.parties.field.street')}
                value={address.street}
                max={70}
                optional
                error={problem('street')}
                onChange={(street) => set({ street })}
            />
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <TextField
                    id={`${id}-city`}
                    label={t('erp.parties.field.city')}
                    value={address.city}
                    max={35}
                    optional={!required}
                    error={problem('city')}
                    onChange={(city) => set({ city })}
                />
                <TextField
                    id={`${id}-postal-code`}
                    label={t('erp.parties.field.postalCode')}
                    value={address.postalCode}
                    max={18}
                    optional
                    error={problem('postalCode')}
                    onChange={(postalCode) => set({ postalCode })}
                />
            </div>
            <ChoiceField
                id={`${id}-address-country`}
                label={t('erp.parties.field.addressCountry')}
                options={countries}
                value={address.country}
                error={problem('addressCountry')}
                onChange={(country) => set({ country })}
                search
            />
        </FieldGroup>
    );
}

/** A new supplier may be a company the vendor register holds: the person says which. */
export function VendorQuestion({ id, vendorId, answer, onChange, error }: {
    id: string;
    vendorId: string;
    answer: VendorAnswer;
    onChange: (answer: VendorAnswer) => void;
    error?: string;
}) {
    const t = useErpT();
    return (
        <ChoiceField
            id={`${id}-vendor`}
            label={t('erp.parties.vendor.label')}
            description={t('erp.parties.vendor.hint')}
            options={[
                { value: 'SAME', label: t('erp.parties.vendor.same') },
                { value: 'DIFFERENT', label: t('erp.parties.vendor.different') },
            ]}
            value={answer === null ? '' : answer === 'DIFFERENT' ? 'DIFFERENT' : 'SAME'}
            onChange={(v) => onChange(v === 'SAME' ? { same: vendorId } : 'DIFFERENT')}
            error={error}
        />
    );
}
