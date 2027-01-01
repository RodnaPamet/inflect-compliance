'use client';

/** Change a customer's or supplier's name, country, currency or payment terms. Documents already issued keep what they printed. */
import { useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { currencyOptions, partyEditOf, partyPath, partyUpdateBody, paymentTermsOf, type PartyEdit, type PartyRole, type PartyRow } from '@/lib/erp/parties-ui';
import { countryOptions } from '@/lib/erp/saft/saft-ui';
import { ChoiceField, TextField } from '../filings/saft/fields';
import { ActModal } from '../_shared/ActModal';
import { useErpT } from '../_shared/use-erp-ui';
import { usePartyAct } from './use-party-act';

const ID = 'erp-party-edit';

export function PartyEditModal({ role, party, onClose, onStale, onDone }: {
    role: PartyRole;
    party: PartyRow;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const act = usePartyAct(role, onStale);
    const [edit, setEdit] = useState(() => partyEditOf(party));
    const [checked, setChecked] = useState(false);
    const countries = useMemo(() => countryOptions(locale), [locale]);
    const currencies = useMemo(() => currencyOptions(party.currency, locale), [party.currency, locale]);
    const set = (change: Partial<PartyEdit>) => setEdit((now) => ({ ...now, ...change }));
    const noName = edit.legalName.trim() === '';
    const badTerms = role === 'SUPPLIER' && paymentTermsOf(edit.paymentTerms) === null;
    const body = partyUpdateBody(role, party, edit);

    const save = async () => {
        setChecked(true);
        if (noName || badTerms || !body) return;
        if (await act.send(partyPath(role, party.id), body, 'PATCH')) onDone();
    };
    return (
        <ActModal
            id={ID}
            title={t(`erp.parties.edit.title.${role}`)}
            description={t('erp.parties.edit.description')}
            confirm={t('erp.parties.edit.confirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
            disabled={body === null && !badTerms}
        >
            <TextField
                id={`${ID}-name`}
                label={t('erp.parties.field.name')}
                value={edit.legalName}
                max={200}
                error={checked && noName ? t('erp.parties.problem.name') : undefined}
                onChange={(legalName) => set({ legalName })}
            />
            <ChoiceField
                id={`${ID}-country`}
                label={t('erp.parties.field.country')}
                description={t('erp.parties.hint.countryChange')}
                options={countries}
                value={edit.countryCode}
                onChange={(countryCode) => set({ countryCode })}
                search
            />
            <ChoiceField
                id={`${ID}-currency`}
                label={t('erp.parties.field.currency')}
                description={t('erp.parties.hint.currency')}
                options={currencies}
                value={edit.currency}
                onChange={(currency) => set({ currency })}
                search
            />
            {role === 'SUPPLIER' && (
                <TextField
                    id={`${ID}-terms`}
                    label={t('erp.parties.field.paymentTerms')}
                    description={t('erp.parties.hint.paymentTerms')}
                    value={edit.paymentTerms}
                    max={3}
                    error={checked && badTerms ? t('erp.parties.problem.paymentTerms') : undefined}
                    onChange={(paymentTerms) => set({ paymentTerms })}
                />
            )}
        </ActModal>
    );
}
