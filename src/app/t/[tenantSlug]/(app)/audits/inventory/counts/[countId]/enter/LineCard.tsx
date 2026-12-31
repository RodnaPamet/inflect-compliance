'use client';

/**
 * One line to count (Infleqt Audit 7b), on the page itself, so it stays on the screen
 * when the keyboard opens. It says what this person recorded and that others did, and
 * never what the book has or what anybody else counted.
 */
import { memo, useCallback, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import type { OwnEntry, SheetLine } from '@/app-layer/usecases/audit-inventory-counting';
import type { CountMoment, LineState } from '@/lib/audit-inventory/count';
import { EMPTY_DRAFT, dayOfDraft, draftOfEntry, isTypedKind, stateWith, type DraftProblem, type EntryDraft } from '@/lib/audit-inventory/entry-draft';
import type { WaitingNumber, WaitingWords } from '@/lib/audit-inventory/waiting-numbers';

import { useCountWords } from '../../_components/count-ui';
import type { Kept, Waiting } from '../../_components/use-waiting';
import { EntryForm, detailKey } from './EntryForm';
import { KeptNumber, type RightDay } from './KeptNumber';

const VARIANT: Record<LineState, StatusBadgeVariant> = { TO_COUNT: 'neutral', COUNTED: 'success', NOT_COUNTED: 'warning', WITHDRAWN: 'neutral' };

/** One of the person's own entries, as they typed it. */
function Own({ entry, unit, countMoment, onCorrect }: { entry: OwnEntry; unit: string | null; countMoment: CountMoment; /** Absent: it cannot be corrected now. */ onCorrect?: () => void }) {
    const words = useCountWords();
    const { t, decimal, day, moment } = words;
    const facts = [
        entry.typedAs,
        entry.remarkCode && t(`remark.${entry.remarkCode}`),
        entry.spot,
        ...(['notClients', 'damaged', 'cameIn', 'wentOut'] as const).map((field) => (entry[field] === '0' ? null : `${t(detailKey(field, countMoment))}: ${decimal(entry[field])}`)),
        entry.note,
        entry.fromPaper ? t('enter.fromPaper') : null,
        `${day(entry.countedOn)}`,
        t('enter.savedAt', { at: moment(entry.recordedAt) }),
    ].filter((fact): fact is string => Boolean(fact));
    return (
        <div className="flex flex-wrap items-start justify-between gap-tight text-sm">
            <div className="min-w-0 wrap-anywhere">
                <p className="tabular-nums text-content-emphasis">{entry.quantity !== null ? `${decimal(entry.quantity)}${unit ? ` ${unit}` : ''}` : t(`enter.recorded.${entry.kind}`)}</p>
                <p className="text-xs text-content-muted">{facts.join(' · ')}</p>
            </div>
            {onCorrect && isTypedKind(entry.kind) && (
                <Button variant="ghost" size="sm" onClick={onCorrect}>
                    {t('enter.correct')}
                </Button>
            )}
        </div>
    );
}

export interface LineCardProps {
    line: SheetLine;
    kept: readonly Kept[];
    draft: EntryDraft | undefined;
    /** A note or a spot was typed with it before the page was opened again, and is gone. */
    wordsLost: boolean;
    /** The day the page counts for, and what of it the books say. */
    countedOn: string;
    countMoment: CountMoment;
    problem: DraftProblem | null;
    mayCount: boolean;
    waiting: Waiting;
    onDraft: (lineId: string, draft: EntryDraft | null) => void;
    /** False: something in it stops it. */
    onSave: (line: SheetLine) => boolean;
    onMark: (line: SheetLine, kind: 'ASKED_AGAIN' | 'WITHDRAWN') => void;
    onTakeBack: (line: SheetLine, number: WaitingNumber, said: WaitingWords | null) => void;
    /** Null: the day of the page has not come either. */
    rightDay: RightDay | null;
    /** The number's field, while the card has one. */
    onField: (lineId: string, field: HTMLInputElement | null) => void;
}

export const LineCard = memo(function LineCard({ line, kept, draft, wordsLost, countedOn, countMoment, problem, mayCount, waiting, onDraft, onSave, onMark, onTakeBack, rightDay, onField }: LineCardProps) {
    const words = useCountWords();
    const { t, moment, day, decimal } = words;
    const [adding, setAdding] = useState(false);
    const [more, setMore] = useState(false);
    const [reading, setReading] = useState(false);
    const [asking, setAsking] = useState<'ASKED_AGAIN' | 'WITHDRAWN' | null>(null);
    const inputRef = useCallback((field: HTMLInputElement | null) => onField(line.id, field), [onField, line.id]);
    const state = stateWith(line.state, kept.map(({ number }) => number));
    const waits = kept.some(({ number, words: said }) => number.refused === null && said !== null);
    const stopped = kept.some(({ number, words: said }) => number.refused !== null || said === null);
    const name = line.name ?? line.code ?? '';
    // A number that was not accepted is answered first.
    const typing = mayCount && !stopped && (state === 'TO_COUNT' || adding || draft !== undefined);
    const forDay = draft && dayOfDraft(draft, countedOn);
    // The words of a number: `40 pcs`.
    const whatOf = ({ quantity, kind }: OwnEntry) => (quantity === null ? t(`enter.recorded.${kind}`) : `${decimal(quantity)}${line.unit ? ` ${line.unit}` : ''}`);
    const counted = line.mine.filter(({ kind }) => isTypedKind(kind)).map(whatOf).join(', ');
    const others = [...new Set(line.others.map(({ by }) => by.name ?? words.tData('someone')))].join(', ');
    const withdraw = mayCount && line.canWithdraw && state !== 'WITHDRAWN' && !stopped && (
        <Button variant="ghost" size="sm" onClick={() => setAsking('WITHDRAWN')} id={`count-withdraw-${line.id}`}>
            {t('enter.withdraw')}
        </Button>
    );
    const close = () => {
        setAdding(false);
        onDraft(line.id, null);
    };
    return (
        <ShadedRow as="li" className="space-y-compact" id={`count-line-${line.id}`} data-testid="count-line" data-state={state}>
            <div className="flex items-start justify-between gap-compact">
                <div className="min-w-0">
                    <p className="font-medium text-content-emphasis wrap-anywhere">{name}</p>
                    {line.name && line.code && <p className="text-sm text-content-muted wrap-anywhere">{line.code}</p>}
                </div>
                <StatusBadge size="sm" variant={stopped ? 'error' : draft || waits ? 'warning' : VARIANT[state]}>
                    {t(stopped ? 'enter.notAccepted' : draft ? 'enter.notSaved' : waits ? 'enter.waiting' : `lineState.${state}`)}
                </StatusBadge>
            </div>
            {line.askedAgain && state === 'TO_COUNT' && <p className="text-sm text-content-default">{t('enter.askedAgain')}</p>}
            {kept.map((one, i) => (
                <KeptNumber key={one.number.commandKey} kept={one} isLast={i === kept.length - 1} isFree={draft === undefined} line={line} waiting={waiting} rightDay={rightDay} onTakeBack={(number, said) => onTakeBack(line, number, said)} />
            ))}
            {line.mine.map((entry) => (
                <Own
                    key={entry.id}
                    entry={entry}
                    unit={line.unit}
                    countMoment={countMoment}
                    onCorrect={mayCount && !stopped && draft === undefined && !kept.some(({ number }) => number.replacesEntryId === entry.id) ? () => onDraft(line.id, draftOfEntry(entry)) : undefined}
                />
            ))}
            {line.earlier.length > 0 && (
                <div className="space-y-tight">
                    <Button variant="ghost" size="sm" onClick={() => setReading((now) => !now)} aria-expanded={reading} id={`count-earlier-${line.id}`}>
                        {t('enter.earlier', { count: line.earlier.length })}
                    </Button>
                    {reading && line.earlier.map((entry) => <Own key={entry.id} entry={entry} unit={line.unit} countMoment={countMoment} />)}
                </div>
            )}
            {line.others.map(({ by, at }, i) => (
                <p key={i} className="text-sm text-content-muted wrap-anywhere">
                    {t('enter.other', { name: by.name ?? words.tData('someone'), at: moment(at) })}
                </p>
            ))}
            {typing && (
                <>
                    {draft?.corrects && (
                        <p className="text-sm text-content-muted">
                            {t('enter.correcting')} {forDay !== countedOn && t('enter.correctingDay', { day: day(forDay!) })}
                        </p>
                    )}
                    {wordsLost && <p className="text-sm text-content-default">{t('enter.wordsNotKept')}</p>}
                    <EntryForm
                        lineId={line.id}
                        unit={line.unit}
                        moment={countMoment}
                        draft={draft ?? EMPTY_DRAFT}
                        onChange={(next) => onDraft(line.id, next)}
                        onSave={() => {
                            if (onSave(line)) setAdding(false);
                        }}
                        onCancel={state !== 'TO_COUNT' || draft?.corrects ? close : undefined}
                        problem={problem}
                        inputRef={inputRef}
                    >
                        {withdraw}
                    </EntryForm>
                    {problem?.field === 'day' && (
                        <p role="alert" className="text-sm text-content-error" id={`count-day-problem-${line.id}`}>
                            {problem.why === 'DAY_CHANGED' ? t('enter.dayChanged', { day: day(forDay ?? countedOn) }) : `${t('refused.COUNT_DAY_IN_FUTURE')} ${t('enter.dayFirst')}`}
                        </p>
                    )}
                </>
            )}
            {mayCount && !typing && !stopped && (
                <div className="flex flex-wrap gap-tight">
                    {state !== 'WITHDRAWN' && (
                        <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
                            {t(state === 'NOT_COUNTED' ? 'enter.countAfterAll' : 'enter.anotherPart')}
                        </Button>
                    )}
                    {more ? (
                        <>
                            <Button variant="ghost" size="sm" onClick={() => setAsking('ASKED_AGAIN')} id={`count-ask-again-${line.id}`}>
                                {t('enter.askAgain')}
                            </Button>
                            {withdraw}
                        </>
                    ) : (
                        <Button variant="ghost" size="sm" onClick={() => setMore(true)} id={`count-more-of-${line.id}`}>
                            {t('enter.more')}
                        </Button>
                    )}
                </div>
            )}
            {!mayCount && draft && (
                // Typed before the count was closed. It cannot be saved any more.
                <div className="flex flex-wrap items-center gap-tight text-sm">
                    <span className="tabular-nums text-content-default wrap-anywhere">{draft.typed || t(`enter.recorded.${draft.kind}`)}</span>
                    <Button variant="ghost" size="sm" onClick={close}>
                        {t('enter.discard')}
                    </Button>
                </div>
            )}
            <ConfirmDialog
                showModal={asking !== null}
                setShowModal={() => setAsking(null)}
                tone="warning"
                title={t(asking === 'WITHDRAWN' ? 'enter.withdrawTitle' : 'enter.askAgainTitle', { name })}
                description={[
                    asking === 'WITHDRAWN' ? t('enter.withdrawText') : t('enter.askAgainText'),
                    counted !== '' && t('enter.stopsMine', { what: counted }),
                    others !== '' && t('enter.stopsOthers', { names: others }),
                ]
                    .filter(Boolean)
                    .join(' ')}
                confirmLabel={t(asking === 'WITHDRAWN' ? 'enter.withdraw' : 'enter.askAgain')}
                cancelLabel={t('enter.cancel')}
                onConfirm={async () => {
                    if (asking) onMark(line, asking);
                    setMore(false);
                }}
            />
        </ShadedRow>
    );
});
