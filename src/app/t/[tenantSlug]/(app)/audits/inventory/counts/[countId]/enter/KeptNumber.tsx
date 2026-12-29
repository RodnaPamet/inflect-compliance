'use client';

/**
 * One number of a line that is not saved yet (Infleqt Audit 7b): waiting, or not
 * accepted with why and what can be done. What another person counted is never said,
 * only that they did.
 */
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import type { SheetLine } from '@/app-layer/usecases/audit-inventory-counting';
import { COUNT_NOTE_MAX, ENTRIES_PER_LINE, SPOT_MAX, hasQuantity, readQuantity } from '@/lib/audit-inventory/count';
import { isTypedKind } from '@/lib/audit-inventory/entry-draft';
import { discardWaiting, type WaitingNumber, type WaitingWords } from '@/lib/audit-inventory/waiting-numbers';

import { useCountWords } from '../../_components/count-ui';
import type { Kept, Waiting } from '../../_components/use-waiting';

/** What sending it again cannot mend. */
const FINAL: ReadonlySet<string> = new Set(['COUNT_ROUND_UNKNOWN', 'COUNT_PART_CHANGED', 'CORRECTED_ROUND_OVER', 'NOT_CORRECTABLE', 'COUNT_NOTHING_TO_REPEAT', 'COUNT_LINE_WAS_DRAWN', 'COUNT_ENTRIES_MAX', 'COUNT_SET_ASIDE', 'COMMAND_KEY_REUSED']);
/** What is mended by typing it again. */
const TO_CHANGE: ReadonlySet<string> = new Set(['COUNT_DAY_IN_FUTURE', 'QUANTITY_INVALID', 'QUANTITY_NOT_COUNTED', 'PARTS_OVER_QUANTITY', 'REMARK_NEEDED', 'NOTE_NEEDED']);

/** For the numbers refused for their day. */
export interface RightDay {
    day: string;
    /** How many of them there are. */
    count: number;
    use: () => void;
}

export interface KeptNumberProps {
    kept: Kept;
    /** No later one of the line stands on it. */
    isLast: boolean;
    /** Nothing else is being typed into the line: taken back into the field, it would replace that. */
    isFree: boolean;
    line: SheetLine;
    waiting: Waiting;
    onTakeBack: (number: WaitingNumber, said: WaitingWords | null) => void;
    rightDay: RightDay | null;
}

export function KeptNumber({ kept: { number, words: said }, isLast, isFree, line, waiting, onTakeBack, rightDay }: KeptNumberProps) {
    const words = useCountWords();
    const { t, decimal, number: figure } = words;
    const { scope, keep, sending } = waiting;
    const [note, setNote] = useState('');
    const [spot, setSpot] = useState('');
    const [asking, setAsking] = useState(false);
    const { refused } = number;
    const wordsLost = said === null;
    const counts = hasQuantity(number.kind);
    const read = number.typed === null ? null : readQuantity(number.typed);
    const what = counts ? `${number.typed}${read?.ok && read.isSum ? ` = ${decimal(read.value)}` : ''}${line.unit ? ` ${line.unit}` : ''}` : t(`enter.recorded.${number.kind}`);

    const again = (change: Partial<WaitingNumber>, with_?: WaitingWords) => keep({ ...number, refused: null, ...change }, with_);
    /** Written again, or left out: what goes is the same number with the same key. */
    const withWords = () => {
        const written = { note: note.trim() || null, spot: counts ? spot.trim() || null : null };
        again({ hadWords: true }, written);
    };
    /** With the parts there are now known. */
    const known = { knownParts: refused?.parts ?? line.parts, round: refused?.round ?? line.round };
    // The last number of this person that was saved, when the answer to it was lost and they typed it again.
    const isMine = refused?.areMine === true && isTypedKind(number.kind);
    const mine = isMine ? line.mine.filter(({ kind }) => hasQuantity(kind)).at(-1) : undefined;
    const reason = wordsLost
        ? 'WORDS_LOST'
        : refused?.reason === 'COUNT_LINE_HAS_ANOTHER_PART'
          ? isMine
              ? 'MINE_WAS_SAVED'
              : counts
                ? refused.reason
                : `COUNTED_MEANWHILE_${number.kind}`
          : refused?.reason === 'COUNT_ROUND_OVER' && number.replacesEntryId !== null
            ? 'CORRECTED_ROUND_OVER'
            : refused?.reason;
    const why = reason && (t.has(`refused.${reason}`) ? t(`refused.${reason}`, { max: figure(ENTRIES_PER_LINE), known: mine ? 'yes' : 'no', what: mine?.quantity ? `${decimal(mine.quantity)}${line.unit ? ` ${line.unit}` : ''}` : '' }) : t('refused.OTHER'));
    const button = (text: string, onClick: () => void) => (
        <Button key={text} variant="secondary" size="sm" onClick={onClick}>
            {text}
        </Button>
    );
    const change = isTypedKind(number.kind) && (
        <Button key="change" variant={refused ? 'secondary' : 'ghost'} size="sm" disabled={sending || !isFree} onClick={() => onTakeBack(number, said)}>
            {t('enter.change')}
        </Button>
    );
    const answers = () => {
        if (wordsLost) return button(t('enter.send'), withWords);
        if (!refused) {
            // A mark is taken back whole.
            return change || (isLast && (
                <Button variant="ghost" size="sm" disabled={sending} onClick={() => discardWaiting(scope, number)}>
                    {t('enter.takeBack')}
                </Button>
            ));
        }
        if (refused.reason === 'COUNT_LINE_HAS_ANOTHER_PART') {
            if (isMine) {
                // Until the sheet is read again there is nothing to correct.
                return mine && [button(t('enter.correctIt'), () => again({ ...known, replacesEntryId: mine.id, remarkCode: number.kind === 'COUNTED' ? 'TYPING_MISTAKE' : number.remarkCode })), counts && button(t('enter.anotherPlace'), () => again(known))];
            }
            if (!counts) return button(t(number.kind === 'WITHDRAWN' ? 'enter.withdrawAnyway' : 'enter.recordToo'), () => again(known));
            return [button(t('enter.anotherPlace'), () => again(known)), button(t('enter.sameGoods'), () => again({ ...known, again: true }))];
        }
        if (reason === 'COUNT_ROUND_OVER') return button(t('enter.toNewRound'), () => again({ round: known.round, knownParts: line.round === refused.round ? line.parts : 0 }));
        if (refused.reason === 'COUNT_DAY_IN_FUTURE' && rightDay) return [button(t('enter.rightDay', { count: rightDay.count, day: words.day(rightDay.day) }), rightDay.use), change];
        if (TO_CHANGE.has(refused.reason)) return change;
        return !FINAL.has(reason!) && button(t('enter.tryAgain'), () => again({}));
    };
    return (
        <div className="space-y-tight rounded-md bg-bg-muted p-compact text-sm" data-testid="count-kept">
            <div className="flex flex-wrap items-center gap-tight">
                <span className="tabular-nums text-content-emphasis wrap-anywhere">{what}</span>
                <StatusBadge size="sm" variant={reason ? 'error' : 'warning'}>
                    {t(reason ? 'enter.notAccepted' : 'enter.waiting')}
                </StatusBadge>
            </div>
            {why && <p className="text-content-default">{why}</p>}
            {wordsLost && (
                <div className="space-y-tight">
                    {counts && (
                        <FormField label={t('enter.spot')}>
                            <Input id={`count-lost-spot-${number.commandKey}`} value={spot} maxLength={SPOT_MAX} autoComplete="off" onChange={(e) => setSpot(e.target.value)} />
                        </FormField>
                    )}
                    <FormField label={t('enter.note')}>
                        <Textarea id={`count-lost-note-${number.commandKey}`} rows={2} value={note} maxLength={COUNT_NOTE_MAX} onChange={(e) => setNote(e.target.value)} />
                    </FormField>
                </div>
            )}
            <div className="flex flex-wrap gap-tight">
                {answers()}
                {(refused || wordsLost) && (
                    <Button variant="ghost" size="sm" onClick={() => setAsking(true)}>
                        {t('enter.discard')}
                    </Button>
                )}
            </div>
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                tone="danger"
                title={t('enter.discardTitle')}
                description={t('enter.discardText', { what })}
                confirmLabel={t('enter.discardConfirm')}
                cancelLabel={t('enter.keepIt')}
                onConfirm={async () => discardWaiting(scope, number)}
            />
        </div>
    );
}
