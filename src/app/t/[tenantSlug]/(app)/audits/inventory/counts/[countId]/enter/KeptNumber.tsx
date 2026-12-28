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
import { COUNT_NOTE_MAX, SPOT_MAX, hasQuantity, readQuantity } from '@/lib/audit-inventory/count';
import { discardWaiting, type WaitingNumber, type WaitingWords } from '@/lib/audit-inventory/waiting-numbers';

import { useCountWords } from '../../_components/count-ui';
import type { Kept, Waiting } from '../../_components/use-waiting';

export function KeptNumber({ kept: { number, words: said }, line, waiting, onTakeBack }: { kept: Kept; line: SheetLine; waiting: Waiting; onTakeBack: (number: WaitingNumber, said: WaitingWords | null) => void }) {
    const words = useCountWords();
    const { t, decimal } = words;
    const { scope, keep, sending } = waiting;
    const [note, setNote] = useState('');
    const [spot, setSpot] = useState('');
    const [asking, setAsking] = useState(false);
    const { refused } = number;
    const wordsLost = said === null;
    const read = number.typed === null ? null : readQuantity(number.typed);
    const what = hasQuantity(number.kind) ? `${number.typed}${read?.ok && read.isSum ? ` = ${decimal(read.value)}` : ''}${line.unit ? ` ${line.unit}` : ''}` : t(`enter.recorded.${number.kind}`);

    const again = (change: Partial<WaitingNumber>, with_?: WaitingWords) => keep({ ...number, refused: null, ...change }, with_);
    /** Written again, or left out: what goes is the same number with the same key. */
    const withWords = () => {
        const written = { note: note.trim() || null, spot: hasQuantity(number.kind) ? spot.trim() || null : null };
        again({ hadWords: true }, written);
    };
    const reason = wordsLost ? 'WORDS_LOST' : refused?.reason;
    return (
        <div className="space-y-tight rounded-md bg-bg-muted p-compact text-sm" data-testid="count-kept">
            <div className="flex flex-wrap items-center gap-tight">
                <span className="tabular-nums text-content-emphasis wrap-anywhere">{what}</span>
                <StatusBadge size="sm" variant={reason ? 'error' : 'warning'}>
                    {t(reason ? 'enter.notAccepted' : 'enter.waiting')}
                </StatusBadge>
            </div>
            {reason && <p className="text-content-default">{t.has(`refused.${reason}`) ? t(`refused.${reason}`) : t('refused.OTHER')}</p>}
            {wordsLost && (
                <div className="space-y-tight">
                    {hasQuantity(number.kind) && (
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
                {wordsLost ? (
                    <Button variant="secondary" size="sm" onClick={withWords}>
                        {t('enter.send')}
                    </Button>
                ) : refused?.reason === 'COUNT_LINE_HAS_ANOTHER_PART' ? (
                    <>
                        <Button variant="secondary" size="sm" onClick={() => again({ knownParts: refused.parts ?? line.parts, round: refused.round ?? line.round })}>
                            {t('enter.anotherPlace')}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => again({ again: true, knownParts: refused.parts ?? line.parts, round: refused.round ?? line.round })}>
                            {t('enter.sameGoods')}
                        </Button>
                    </>
                ) : refused?.reason === 'COUNT_ROUND_OVER' && number.replacesEntryId === null ? (
                    <Button variant="secondary" size="sm" onClick={() => again({ round: refused.round ?? line.round, knownParts: line.round === refused.round ? line.parts : 0 })}>
                        {t('enter.toNewRound')}
                    </Button>
                ) : refused ? (
                    <Button variant="secondary" size="sm" onClick={() => again({})}>
                        {t('enter.tryAgain')}
                    </Button>
                ) : (
                    hasQuantity(number.kind) && (
                        <Button variant="ghost" size="sm" disabled={sending} onClick={() => onTakeBack(number, said)}>
                            {t('enter.change')}
                        </Button>
                    )
                )}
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
