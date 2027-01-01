'use client';

/** What VIES's own page answered, written down with its consultation number. */
import { useState } from 'react';
import { consultationLooksRight, VAT_CHECK_TYPED_PATH, VIES_PAGE_URL } from '@/lib/erp/checks/checks-ui';
import { registrationText, type RegistrationRow } from '@/lib/erp/parties-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { TextField } from '../filings/saft/fields';
import { ChoiceField, DayField } from '../tax/fields';

const ID = 'erp-vat-check-form';

export function VatCheckModal({ registration, bookId, today, onClose, onDone }: {
    registration: RegistrationRow;
    bookId: string;
    today: string;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    const act = useDocAct('vat-check-typed', {});
    const [outcome, setOutcome] = useState<'VALID' | 'INVALID'>('VALID');
    const [number, setNumber] = useState('');
    const [day, setDay] = useState(today);
    const [checked, setChecked] = useState(false);
    const save = async () => {
        setChecked(true);
        if (!consultationLooksRight(number) || !day || day > today) return;
        const body = { registrationId: registration.id, bookId, outcome, consultationNumber: number.trim(), answeredOn: day, commandId: act.commandId };
        if (await act.send(VAT_CHECK_TYPED_PATH, body)) onDone();
    };
    return (
        <ActModal
            id={ID}
            title={t('erp.checks.record.title')}
            description={t('erp.checks.record.description', { number: registrationText(registration) })}
            confirm={t('erp.checks.record.confirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <p className="text-sm">
                <a href={VIES_PAGE_URL} target="_blank" rel="noopener noreferrer" className="text-content-emphasis underline" id={`${ID}-page`}>
                    {t('erp.checks.record.page')}
                </a>
            </p>
            <ChoiceField
                id={`${ID}-outcome`}
                label={t('erp.checks.record.outcome')}
                options={(['VALID', 'INVALID'] as const).map((value) => ({ value, label: t(`erp.checks.outcome.${value}`) }))}
                value={outcome}
                onChange={(next) => setOutcome(next === 'INVALID' ? 'INVALID' : 'VALID')}
            />
            <TextField
                id={`${ID}-number`}
                label={t('erp.checks.record.number')}
                description={t('erp.checks.record.numberHint')}
                value={number}
                max={60}
                error={checked && !consultationLooksRight(number) ? t('erp.checks.record.numberWrong') : undefined}
                onChange={setNumber}
            />
            <DayField id={`${ID}-day`} label={t('erp.checks.record.day')} value={day} onChange={setDay} />
        </ActModal>
    );
}
