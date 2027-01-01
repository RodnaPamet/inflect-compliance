'use client';

/** The last day a number was valid. It stays on record, and documents up to that day still see it. */
import { useState } from 'react';
import { endRegistrationPath, registrationText, type PartyRole, type RegistrationRow } from '@/lib/erp/parties-ui';
import { ActModal } from '../_shared/ActModal';
import { useErpT } from '../_shared/use-erp-ui';
import { DayField } from '../tax/fields';
import { usePartyAct } from './use-party-act';

export function EndRegistrationModal({ role, registration, today, onClose, onDone }: {
    role: PartyRole;
    registration: RegistrationRow;
    today: string;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    const act = usePartyAct(role);
    const from = registration.validFrom.slice(0, 10);
    const [validTo, setValidTo] = useState(today < from ? from : today);
    const save = async () => {
        if (await act.send(endRegistrationPath(registration.id), { validTo })) onDone();
    };
    return (
        <ActModal
            id="erp-party-number-end"
            title={t('erp.parties.numbers.endTitle')}
            description={t('erp.parties.numbers.endDescription', { number: registrationText(registration) })}
            confirm={t('erp.parties.numbers.endConfirm')}
            danger
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
            disabled={validTo === ''}
        >
            <DayField
                id="erp-party-number-end-day"
                label={t('erp.parties.numbers.lastDay')}
                description={t('erp.parties.numbers.lastDayHint')}
                value={validTo}
                onChange={setValidTo}
                before={from}
            />
        </ActModal>
    );
}
