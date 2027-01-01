'use client';

/** One more number of a customer or supplier: a company that registered for VAT, or one whose number changed. */
import { useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import {
    nextValidFrom, numberingOf, partyRegistrationsPath, registrationBody, registrationProblem,
    type PartyRole, type PartyRow, type RegistrationKind, type RegistrationRow,
} from '@/lib/erp/parties-ui';
import { countryOptions } from '@/lib/erp/saft/saft-ui';
import { vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';
import { ChoiceField, TextField } from '../filings/saft/fields';
import { ActModal } from '../_shared/ActModal';
import { useErpT } from '../_shared/use-erp-ui';
import { DayField } from '../tax/fields';
import { usePartyAct } from './use-party-act';

const ID = 'erp-party-number-add';

export function AddRegistrationModal({ role, party, registrations, bookFirstDay, onClose, onDone }: {
    role: PartyRole;
    party: PartyRow;
    registrations: readonly RegistrationRow[];
    bookFirstDay: string;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const act = usePartyAct(role);
    const countries = useMemo(() => countryOptions(locale), [locale]);
    const [kind, setKind] = useState<RegistrationKind>('VAT');
    const [country, setCountry] = useState(party.countryCode);
    const [number, setNumber] = useState('');
    const [chosenDay, setChosenDay] = useState('');
    const [checked, setChecked] = useState(false);
    const validFrom = chosenDay || nextValidFrom(registrations, kind, bookFirstDay);
    const problem = registrationProblem(kind, country, number);

    const save = async () => {
        setChecked(true);
        if (problem) return;
        if (await act.send(partyRegistrationsPath(role, party.id), registrationBody(kind, country, number, validFrom))) onDone();
    };
    return (
        <ActModal
            id={ID}
            title={t('erp.parties.numbers.addTitle')}
            description={t('erp.parties.numbers.addDescription', { name: party.legalName })}
            confirm={t('erp.parties.numbers.addConfirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <ChoiceField
                id={`${ID}-kind`}
                label={t('erp.parties.numbers.kind')}
                options={[
                    { value: 'VAT', label: t('erp.parties.field.vatNumber') },
                    { value: 'COMPANY', label: t('erp.parties.field.companyNumber') },
                ]}
                value={kind}
                onChange={(next) => setKind(next === 'COMPANY' ? 'COMPANY' : 'VAT')}
            />
            <ChoiceField
                id={`${ID}-country`}
                label={t('erp.parties.numbers.country')}
                description={t('erp.parties.numbers.countryHint')}
                options={countries}
                value={country}
                onChange={setCountry}
                search
            />
            <TextField
                id={`${ID}-number`}
                label={t('erp.parties.numbers.number')}
                description={kind === 'VAT' && numberingOf(country) !== 'ELSEWHERE' ? t('erp.parties.numbers.vatShape', { prefix: vatPrefixOfCountry(country) }) : undefined}
                value={number}
                max={24}
                error={checked && problem ? t(`erp.parties.problem.${problem}`) : undefined}
                onChange={setNumber}
            />
            <DayField
                id={`${ID}-from`}
                label={t('erp.parties.field.validFrom')}
                description={t('erp.parties.hint.validFrom')}
                value={validFrom}
                onChange={setChosenDay}
                required={false}
            />
        </ActModal>
    );
}
