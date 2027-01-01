'use client';

/**
 * One duty: its day and why it may be another, the text it rests on, when it
 * is owed, how it stands, and what a person may do about it here: open its
 * task, record what the authority gave, or say it is not owed. What ERP keeps
 * in its own register is recorded there.
 */
import { useState } from 'react';
import Link from 'next/link';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { DUTY_SHOWN_VARIANT, DUTY_TASKS_PATH, dutyHistoryPath, dutyShown, KEEPER_PAGE, type DutyHistoryWire, type DutyRowWire } from '@/lib/erp/duties/duties-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { useClosePeople } from '../close/use-people';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { RecordDutyModal, type DutyAnswer } from './RecordDutyModal';
import { useDutyPeriod } from './use-duty-period';

export function DutySheet({ row, bookId, today, userId, canRecord, canOpenTask, onClose, onChanged }: {
    row: DutyRowWire;
    bookId: string;
    today: string;
    userId: string;
    canRecord: boolean;
    canOpenTask: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useErpT();
    const toast = useToast();
    const href = useTenantHref();
    const period = useDutyPeriod();
    const nameOf = useClosePeople(userId);
    const [answer, setAnswer] = useState<DutyAnswer | null>(null);
    const history = useTenantSWR<DutyHistoryWire>(row.count === null && row.standing !== 'KEPT_ELSEWHERE' ? dutyHistoryPath(bookId, row.code, row.period) : null);
    const task = useDocAct('duty-task', {});
    const shown = dutyShown(row, today);
    const records = history.data?.records ?? [];
    const own = records.find((r) => r.period === row.period) ?? null;
    // The newest record of each period decides; an older one is only its history.
    const standing = records.filter((r, i) => r.state !== 'WITHDRAWN' && records.findIndex((x) => x.period === r.period) === i);
    const reload = () => {
        void history.mutate();
        onChanged();
    };
    const openTask = async () => {
        if (await task.send(DUTY_TASKS_PATH, { bookId, dutyCode: row.code, period: row.period })) {
            toast.success(t('erp.deadlines.task.done'));
            onChanged();
        }
    };
    const closed = row.standing === 'DONE' || row.standing === 'NOT_OWED';
    return (
        <>
            <RecordSheet
                id="erp-duty-sheet"
                title={t(`erp.deadlines.duty.${row.code}`)}
                description={row.count === null ? period(row.period) : t('erp.deadlines.events', { count: row.count })}
                failed={false}
                ready
                onClose={onClose}
            >
                <SheetSection id="erp-duty-when" title={t('erp.deadlines.sheet.when')}>
                    <Facts
                        rows={[
                            [t('erp.deadlines.col.authority'), t(`erp.deadlines.authority.${row.authority}`)],
                            [t('erp.deadlines.col.due'), formatDate(row.dueDay)],
                            ...(row.moved ? [[t('erp.deadlines.sheet.nominal'), formatDate(row.nominalDay)] as const] : []),
                            [t('erp.deadlines.sheet.owed'), t(`erp.deadlines.when.${row.code}`)],
                            [
                                t('erp.deadlines.sheet.source'),
                                <a key="source" href={row.source.url} target="_blank" rel="noopener noreferrer" className="text-content-emphasis underline" id="erp-duty-source">
                                    {row.source.text}
                                </a>,
                            ],
                        ]}
                    />
                    {row.doubts.length > 0 && (
                        <InlineNotice variant="warning" title={t('erp.deadlines.unconfirmed')} id="erp-duty-doubts">
                            {row.doubts.map((d) => t(`erp.deadlines.doubt.${d}`, { day: row.possiblyUntil ? formatDate(row.possiblyUntil) : '' })).join(' ')}
                        </InlineNotice>
                    )}
                </SheetSection>

                <SheetSection id="erp-duty-standing" title={t('erp.deadlines.col.standing')}>
                    <div className="space-y-compact">
                        <StatusBadge variant={DUTY_SHOWN_VARIANT[shown]}>{t(`erp.deadlines.shown.${shown}`)}</StatusBadge>
                        <p className="text-sm text-content-muted">{t(`erp.deadlines.shownHint.${shown}`)}</p>
                        {row.changedSince && (
                            <InlineNotice variant="warning" id="erp-duty-changed">{t('erp.deadlines.sheet.changedSince')}</InlineNotice>
                        )}
                        {(row.reference || row.doneOn) && (
                            <Facts
                                rows={[
                                    ...(row.reference ? [[t('erp.deadlines.record.reference'), row.reference] as const] : []),
                                    ...(row.doneOn ? [[t('erp.deadlines.record.doneOn'), formatDate(row.doneOn)] as const] : []),
                                ]}
                            />
                        )}
                        {row.keeper && (
                            <p className="text-sm">
                                <Link href={href(KEEPER_PAGE[row.keeper])} prefetch={false} className="text-content-emphasis underline" id="erp-duty-keeper">
                                    {t(`erp.deadlines.keeper.${row.keeper}`)}
                                </Link>
                            </p>
                        )}
                        {history.error && <InlineNotice variant="error" id="erp-duty-history-failed">{t('erp.deadlines.historyFailed')}</InlineNotice>}
                        {canRecord && row.recordable && history.data && (
                            <div className="flex flex-wrap gap-compact">
                                {!closed && (
                                    <>
                                        <Button variant="secondary" size="sm" id="erp-duty-done" onClick={() => setAnswer('DONE')}>{t('erp.deadlines.record.action.DONE')}</Button>
                                        <Button variant="secondary" size="sm" id="erp-duty-not-owed" onClick={() => setAnswer('NOT_OWED')}>{t('erp.deadlines.record.action.NOT_OWED')}</Button>
                                    </>
                                )}
                                {standing.length > 0 && (
                                    <Button variant="ghost" size="sm" id="erp-duty-withdraw" onClick={() => setAnswer('WITHDRAWN')}>{t('erp.deadlines.record.action.WITHDRAWN')}</Button>
                                )}
                            </div>
                        )}
                    </div>
                </SheetSection>

                {row.keeper !== 'EMPLOYMENT' && (
                    <SheetSection id="erp-duty-task" title={t('erp.deadlines.col.task')} hint={t('erp.deadlines.task.hint')}>
                        {row.task ? (
                            <p className="text-sm">
                                <Link href={href(`/tasks/${row.task.id}`)} prefetch={false} className="text-content-emphasis underline" id="erp-duty-task-link">
                                    {row.task.key}
                                </Link>
                            </p>
                        ) : canOpenTask && !closed ? (
                            <Button variant="secondary" size="sm" id="erp-duty-task-open" loading={task.saving} onClick={() => void openTask()}>{t('erp.deadlines.task.open')}</Button>
                        ) : (
                            <p className="text-sm text-content-muted">{t('erp.deadlines.task.none')}</p>
                        )}
                        {task.error && <InlineNotice variant="error" id="erp-duty-task-refused">{task.error}</InlineNotice>}
                    </SheetSection>
                )}

                {records.length > 0 && (
                    <SheetSection id="erp-duty-history" title={t('erp.deadlines.sheet.history')}>
                        <ul className="space-y-tight text-sm text-content-muted">
                            {records.map((r) => (
                                <li key={`${r.period}-${r.recordNo}`}>
                                    {formatDateTime(r.createdAt)}, {nameOf(r.recordedByUserId, 'by')}: {t(`erp.deadlines.record.state.${r.state}`)}
                                    {r.period !== row.period ? ` (${r.period})` : ''}
                                    {r.authorityReference ? `, ${r.authorityReference}` : ''}
                                </li>
                            ))}
                        </ul>
                    </SheetSection>
                )}
            </RecordSheet>
            {answer && (
                <RecordDutyModal
                    answer={answer}
                    row={row}
                    bookId={bookId}
                    today={today}
                    records={standing}
                    ownRecordNo={own?.recordNo ?? 0}
                    onClose={() => setAnswer(null)}
                    onStale={() => {
                        setAnswer(null);
                        toast.error(t('erp.deadlines.refusal.changed'));
                        reload();
                    }}
                    onDone={() => {
                        setAnswer(null);
                        toast.success(t('erp.deadlines.record.saved'));
                        reload();
                    }}
                />
            )}
        </>
    );
}
