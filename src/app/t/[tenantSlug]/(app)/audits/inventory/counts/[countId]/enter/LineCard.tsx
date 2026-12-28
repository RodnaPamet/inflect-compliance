'use client';

/**
 * One line to count (Infleqt Audit 7b), on the page itself, so it stays on the screen
 * when the keyboard opens. It says what this person recorded and that others did, and
 * never what the book has or what anybody else counted.
 */
import { memo, useCallback, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import type { OwnEntry, SheetLine } from '@/app-layer/usecases/audit-inventory-counting';
import { hasQuantity, type LineState } from '@/lib/audit-inventory/count';
import { EMPTY_DRAFT, stateWith, type DraftProblem, type EntryDraft } from '@/lib/audit-inventory/entry-draft';
import type { WaitingNumber, WaitingWords } from '@/lib/audit-inventory/waiting-numbers';

import { useCountWords } from '../../_components/count-ui';
import type { Kept, Waiting } from '../../_components/use-waiting';
import { EntryForm } from './EntryForm';
import { KeptNumber } from './KeptNumber';

const VARIANT: Record<LineState, StatusBadgeVariant> = { TO_COUNT: 'neutral', COUNTED: 'success', NOT_COUNTED: 'warning', WITHDRAWN: 'neutral' };

/** One of the person's own entries, as they typed it. */
function Own({ entry, unit, mayCorrect, onCorrect }: { entry: OwnEntry; unit: string | null; mayCorrect: boolean; onCorrect: () => void }) {
    const words = useCountWords();
    const { t, decimal, day, moment } = words;
    const facts = [
        entry.typedAs,
        entry.remarkCode && t(`remark.${entry.remarkCode}`),
        entry.spot,
        ...(['notClients', 'damaged', 'cameIn', 'wentOut'] as const).map((field) => (entry[field] === '0' ? null : `${t(`enter.detail.${field}`)}: ${decimal(entry[field])}`)),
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
            {mayCorrect && (hasQuantity(entry.kind) || entry.kind === 'NOT_COUNTED') && (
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
    problem: DraftProblem | null;
    mayCount: boolean;
    waiting: Waiting;
    onDraft: (lineId: string, draft: EntryDraft | null) => void;
    /** False: something in it stops it. */
    onSave: (line: SheetLine) => boolean;
    onMark: (line: SheetLine, kind: 'ASKED_AGAIN' | 'WITHDRAWN') => void;
    onTakeBack: (line: SheetLine, number: WaitingNumber, said: WaitingWords | null) => void;
    /** The number's field, while the card has one. */
    onField: (lineId: string, field: HTMLInputElement | null) => void;
}

export const LineCard = memo(function LineCard({ line, kept, draft, problem, mayCount, waiting, onDraft, onSave, onMark, onTakeBack, onField }: LineCardProps) {
    const words = useCountWords();
    const { t, moment } = words;
    const [adding, setAdding] = useState(false);
    const inputRef = useCallback((field: HTMLInputElement | null) => onField(line.id, field), [onField, line.id]);
    const state = stateWith(line.state, kept.map(({ number }) => number));
    const waits = kept.some(({ number, words: said }) => number.refused === null && said !== null);
    const stopped = kept.some(({ number, words: said }) => number.refused !== null || said === null);
    const name = line.name ?? line.code ?? '';
    // A number that was not accepted is answered first.
    const typing = mayCount && !stopped && (state === 'TO_COUNT' || adding || draft !== undefined);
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
                <StatusBadge size="sm" variant={stopped ? 'error' : waits ? 'warning' : VARIANT[state]}>
                    {t(stopped ? 'enter.notAccepted' : waits ? 'enter.waiting' : `lineState.${state}`)}
                </StatusBadge>
            </div>
            {line.askedAgain && state === 'TO_COUNT' && <p className="text-sm text-content-default">{t('enter.askedAgain')}</p>}
            {kept.map((one) => (
                <KeptNumber key={one.number.commandKey} kept={one} line={line} waiting={waiting} onTakeBack={(number, said) => onTakeBack(line, number, said)} />
            ))}
            {line.mine.map((entry) => (
                <Own
                    key={entry.id}
                    entry={entry}
                    unit={line.unit}
                    mayCorrect={mayCount && !stopped && draft?.corrects !== entry.id && !kept.some(({ number }) => number.replacesEntryId === entry.id)}
                    onCorrect={() => onDraft(line.id, { ...EMPTY_DRAFT, corrects: entry.id })}
                />
            ))}
            {line.others.map(({ by, at }, i) => (
                <p key={i} className="text-sm text-content-muted wrap-anywhere">
                    {t('enter.other', { name: by.name ?? words.tData('someone'), at: moment(at) })}
                </p>
            ))}
            {typing && (
                <>
                    {draft?.corrects && <p className="text-sm text-content-muted">{t('enter.correcting')}</p>}
                    <EntryForm
                        lineId={line.id}
                        unit={line.unit}
                        draft={draft ?? EMPTY_DRAFT}
                        onChange={(next) => onDraft(line.id, next)}
                        onSave={() => {
                            if (onSave(line)) setAdding(false);
                        }}
                        onCancel={state !== 'TO_COUNT' || draft?.corrects ? close : undefined}
                        problem={problem}
                        inputRef={inputRef}
                    />
                </>
            )}
            {mayCount && !typing && !stopped && (
                <div className="flex flex-wrap gap-tight">
                    {state !== 'WITHDRAWN' && (
                        <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
                            {t(state === 'NOT_COUNTED' ? 'enter.countAfterAll' : 'enter.anotherPart')}
                        </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => onMark(line, 'ASKED_AGAIN')}>
                        {t('enter.askAgain')}
                    </Button>
                </div>
            )}
            {mayCount && line.canWithdraw && state !== 'WITHDRAWN' && !stopped && (
                <Button variant="ghost" size="sm" onClick={() => onMark(line, 'WITHDRAWN')}>
                    {t('enter.withdraw')}
                </Button>
            )}
        </ShadedRow>
    );
});
