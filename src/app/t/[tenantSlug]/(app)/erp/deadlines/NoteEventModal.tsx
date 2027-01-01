'use client';

/** Something happened that starts a term: an accident at work, a change in the register. Its deadline joins the list. */
import { useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { dutyOccurrence, isPrivateDuty, NOTED_EVENTS, type NotedEvent } from '@/lib/erp/duties/catalogue';
import { DUTY_RECORDS_PATH } from '@/lib/erp/duties/duties-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { ChoiceField, DayField } from '../tax/fields';

const ID = 'erp-duty-note';

export function NoteEventModal({ bookId, today, health, onClose, onDone }: {
    bookId: string;
    today: string;
    /** Whether the person may note an accident: only somebody who reads medical papers may. */
    health: boolean;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    const act = useDocAct('duty-event', { ERP_DUTY_CHANGED: 'erp.deadlines.note.already' });
    const [event, setEvent] = useState<NotedEvent>('REGISTER_CHANGE');
    const [day, setDay] = useState(today);
    const due = day && day <= today ? dutyOccurrence(event, day) : null;
    const save = async () => {
        if (!due) return;
        if (await act.send(DUTY_RECORDS_PATH, { bookId, dutyCode: event, period: day, state: 'OPEN', expectedRecordNo: 0, commandId: act.commandId })) onDone();
    };
    return (
        <ActModal
            id={ID}
            title={t('erp.deadlines.note.title')}
            description={t('erp.deadlines.note.description')}
            confirm={t('erp.deadlines.note.confirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <ChoiceField
                id={`${ID}-event`}
                label={t('erp.deadlines.note.event')}
                options={NOTED_EVENTS.filter((e) => health || !isPrivateDuty(e)).map((value) => ({ value, label: t(`erp.deadlines.duty.${value}`) }))}
                value={event}
                onChange={(next) => setEvent(NOTED_EVENTS.find((e) => e === next) ?? 'REGISTER_CHANGE')}
            />
            <DayField id={`${ID}-day`} label={t('erp.deadlines.note.day')} description={due ? t('erp.deadlines.note.due', { day: formatDate(due.dueDay) }) : t('erp.deadlines.note.notFuture')} value={day} onChange={setDay} />
        </ActModal>
    );
}
