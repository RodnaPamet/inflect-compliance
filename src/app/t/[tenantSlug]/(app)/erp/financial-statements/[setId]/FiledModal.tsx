'use client';

/** Records that a person filed the package (Inflect Business P18.3): the registry's number and the day. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { isStatementRef, statementsRoot, type PublicationRow } from '@/lib/erp/statements/statements-ui';
import { DayField, ReferenceField } from '../fields';
import { StatementFormModal } from '../StatementFormModal';
import { useStatementSend } from '../use-statement-send';
import { sofiaDayOf } from './set-ui';

export function FiledModal({
    bookId,
    made,
    today,
    onClose,
    onDone,
    onStale,
    onReread,
}: {
    bookId: string;
    made: PublicationRow;
    today: string;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
    onReread: () => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const [reference, setReference] = useState('');
    const [filedOn, setFiledOn] = useState('');
    const { saving, error, send } = useStatementSend({ onStale, onReread });
    const confirm = async () => {
        const answer = await send(`${statementsRoot(bookId)}/publications/${made.id}/filed`, {
            expectedVersion: made.version,
            externalReference: reference.trim(),
            filedOn,
        });
        if (answer) onDone(t('filed.done'));
    };
    return (
        <StatementFormModal
            id="erp-statement-filed"
            title={t('filed.title', { number: made.packageNo })}
            description={t('filed.description')}
            confirmLabel={t('filed.confirm')}
            disabled={!isStatementRef(reference) || !filedOn}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            <ReferenceField id="erp-statement-filed-ref" label={t('filed.reference')} description={t('filed.referenceDesc')} value={reference} onChange={setReference} />
            <DayField id="erp-statement-filed-day" label={t('filed.day')} value={filedOn} onChange={setFiledOn} from={sofiaDayOf(made.createdAt)} to={today} />
        </StatementFormModal>
    );
}
