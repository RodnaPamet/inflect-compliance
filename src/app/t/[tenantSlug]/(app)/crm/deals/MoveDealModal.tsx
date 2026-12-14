'use client';

/**
 * Move one deal, saying what the move needs (Inflect Business P04.3): the
 * destination, a reason code to lose it, and a sentence to reopen a won or
 * lost deal. The same dialog corrects a deal's latest move: the destination
 * is then the stage the move came from, the sentence is required, and the
 * server records a compensating change rather than rewriting the history.
 *
 * Sending goes through the board's one move command, so a correction and a
 * dialog move are optimistic, reconciled and retried exactly as a drag is.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { useCrmT } from '../_shared/use-crm-ui';
import { CRM_DEAL_LOST_REASONS, moveNeeds, type CrmDealLostReasonValue, type CrmDealRow, type CrmStageRow } from './deal-ui';
import type { MoveExtras } from './use-deal-moves';

export interface MoveRequest {
    deal: CrmDealRow;
    /** The destination already chosen (a drag, a menu item), if any. */
    to?: CrmStageRow;
    /** Correct the deal's latest move: back to the stage it came from. */
    correction?: { changeId: string; to: CrmStageRow };
}

export function MoveDealModal({
    request,
    destinations,
    onClose,
    onSend,
}: {
    request: MoveRequest;
    destinations: readonly CrmStageRow[];
    onClose: () => void;
    onSend: (deal: CrmDealRow, to: CrmStageRow, extras: MoveExtras) => void;
}) {
    const t = useCrmT();
    const { deal, correction } = request;
    const [toId, setToId] = useState<string | null>(correction?.to.id ?? request.to?.id ?? null);
    const [lostReason, setLostReason] = useState<CrmDealLostReasonValue | null>(null);
    const [note, setNote] = useState('');
    const [error, setError] = useState<string | null>(null);

    const choices = useMemo(() => destinations.filter((s) => s.id !== deal.stageId), [destinations, deal.stageId]);
    const stageOptions: ComboboxOption[] = choices.map((s) => ({ value: s.id, label: s.name }));
    const reasonOptions: ComboboxOption[] = CRM_DEAL_LOST_REASONS.map((r) => ({ value: r, label: t(`crm.deals.lostReason.${r}`) }));
    const to = correction ? correction.to : choices.find((s) => s.id === toId) ?? null;
    const needs = to ? moveNeeds(deal.stageKind, to.kind) : { lostReason: false, note: false };
    const noteRequired = needs.note || Boolean(correction);

    function submit() {
        if (!to) {
            setError(t('crm.deals.move.needStage'));
            return;
        }
        if (needs.lostReason && !lostReason) {
            setError(t('crm.deals.move.needLostReason'));
            return;
        }
        if (noteRequired && !note.trim()) {
            setError(t(correction ? 'crm.deals.move.needCorrectionNote' : 'crm.deals.move.needReopenNote'));
            return;
        }
        onClose();
        onSend(deal, to, {
            lostReason: needs.lostReason ? lostReason : null,
            note: note.trim() || null,
            correctsChangeId: correction?.changeId ?? null,
        });
    }

    const title = correction ? t('crm.deals.move.correctTitle') : t('crm.deals.move.title');
    const description = t('crm.deals.move.description', { title: deal.title, stage: deal.stageName });
    return (
        <Modal showModal setShowModal={(next) => !next && onClose()} title={title} description={description}>
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('crm.deals.move.toLabel')} required>
                        {correction ? (
                            <p className="text-sm font-medium text-content-default" id="crm-deal-move-to-fixed">
                                {correction.to.name}
                            </p>
                        ) : (
                            <Combobox
                                hideSearch={stageOptions.length <= 8}
                                id="crm-deal-move-to"
                                options={stageOptions}
                                selected={stageOptions.find((o) => o.value === toId) ?? null}
                                setSelected={(o) => setToId(o?.value ?? null)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        )}
                    </FormField>
                    {needs.lostReason && (
                        <FormField label={t('crm.deals.field.lostReason')} required>
                            <Combobox
                                hideSearch
                                id="crm-deal-move-lost-reason"
                                options={reasonOptions}
                                selected={reasonOptions.find((o) => o.value === lostReason) ?? null}
                                setSelected={(o) => setLostReason((o?.value as CrmDealLostReasonValue | undefined) ?? null)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    <FormField
                        label={t('crm.deals.move.noteLabel')}
                        description={noteRequired ? t(correction ? 'crm.deals.move.correctionNoteHint' : 'crm.deals.move.reopenNoteHint') : undefined}
                        required={noteRequired}
                    >
                        <Textarea id="crm-deal-move-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={10_000} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-deal-move-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={submit} id="crm-deal-move-save">
                        {t('crm.deals.move.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
