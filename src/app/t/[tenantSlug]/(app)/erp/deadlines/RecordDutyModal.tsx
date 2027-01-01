'use client';

/** What became of a duty: the authority's number and day, that it is not owed, or that the last record was wrong. */
import { useState } from 'react';
import { DUTY_RECORDS_PATH, wholeYearOf, type DutyHistoryWire, type DutyRowWire } from '@/lib/erp/duties/duties-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct, type DocRefusal } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { TextField } from '../filings/saft/fields';
import { ChoiceField, DayField } from '../tax/fields';
import { useDutyPeriod } from './use-duty-period';

export type DutyAnswer = 'DONE' | 'NOT_OWED' | 'WITHDRAWN';
const ID = 'erp-duty-record';
const REFUSALS = { ERP_DUTY_KEPT_ELSEWHERE: 'erp.deadlines.refusal.keptElsewhere', ERP_SECRET_REFUSED: 'erp.deadlines.refusal.secret' } as const;

export function RecordDutyModal({ answer, row, bookId, today, records, ownRecordNo, onClose, onStale, onDone }: {
    answer: DutyAnswer;
    row: DutyRowWire;
    bookId: string;
    today: string;
    /** The records that stand now, the newest of each period. */
    records: DutyHistoryWire['records'];
    ownRecordNo: number;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    const period = useDutyPeriod();
    const act = useDocAct('duty', REFUSALS, {
        explain: (refusal: DocRefusal) => {
            if (refusal.reason === 'ERP_DUTY_CHANGED') onStale();
            return null;
        },
    });
    const year = wholeYearOf(row);
    // What is taken back is what stands: the duty's own record, or else the whole year's.
    const stands = records.find((r) => r.period === row.period) ?? records.find((r) => r.period === year);
    const [scope, setScope] = useState<string>(answer === 'WITHDRAWN' && stands ? stands.period : row.period);
    const [reference, setReference] = useState('');
    const [doneOn, setDoneOn] = useState(today);
    const [checked, setChecked] = useState(false);
    const save = async () => {
        setChecked(true);
        if (answer === 'DONE' && (!reference.trim() || !doneOn || doneOn > today)) return;
        const expectedRecordNo = scope === row.period ? ownRecordNo : records.find((r) => r.period === scope)?.recordNo ?? 0;
        const body = {
            bookId, dutyCode: row.code, period: scope, state: answer, expectedRecordNo, commandId: act.commandId,
            ...(answer === 'DONE' ? { authorityReference: reference.trim(), doneOn } : {}),
        };
        if (await act.send(DUTY_RECORDS_PATH, body)) onDone();
    };
    return (
        <ActModal
            id={ID}
            title={t(`erp.deadlines.record.title.${answer}`)}
            description={t(`erp.deadlines.record.description.${answer}`, { duty: t(`erp.deadlines.duty.${row.code}`), period: period(scope) })}
            confirm={t(`erp.deadlines.record.confirm.${answer}`)}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            {answer === 'DONE' && (
                <>
                    <TextField
                        id={`${ID}-reference`}
                        label={t('erp.deadlines.record.reference')}
                        description={t(`erp.deadlines.record.referenceHint.${row.act}`)}
                        value={reference}
                        max={120}
                        error={checked && !reference.trim() ? t('erp.deadlines.record.referenceNeeded') : undefined}
                        onChange={setReference}
                    />
                    <DayField id={`${ID}-day`} label={t('erp.deadlines.record.doneOn')} value={doneOn} onChange={setDoneOn} />
                </>
            )}
            {answer === 'NOT_OWED' && year && (
                <ChoiceField
                    id={`${ID}-scope`}
                    label={t('erp.deadlines.record.scope')}
                    options={[{ value: row.period, label: period(row.period) }, { value: year, label: t('erp.deadlines.record.wholeYear', { year }) }]}
                    value={scope}
                    onChange={(next) => next && setScope(next)}
                />
            )}
        </ActModal>
    );
}
