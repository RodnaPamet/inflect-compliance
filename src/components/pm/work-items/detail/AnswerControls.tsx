'use client';

/**
 * A PM work item's marked answer on the detail (Islestone module A10c;
 * Islestone's `detail/AnswerControls.tsx`, same licensor, its owner decisions
 * 113 to 118):
 *
 *   - `PinnedAnswer`: the answer under the description, with its author, and
 *     "Clear answer" for someone who may edit the item (the state stays);
 *   - `useMarkAnswer`: marking from a comment. A closed item, or an open one
 *     whose team has one Done state, is marked at once; when the team has
 *     several Done states the person chooses one, the first preselected
 *     (decision 114).
 *
 * Who may mark is the server's answer on each comment (`affordances`).
 */
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { Heading } from '@inflect/ui/components/ui/typography';
import { isClosedCategory } from '@/lib/pm/work-items/field-sets';
import type { WorkItemDetailData, WorkItemRow } from '@/lib/pm/work-items/types';

import { DraftedLine } from '../../answers/AnswerRecords';
import { ItemRichText } from '../../item-text/ItemRichText';
import { useWorkConfig } from '../data/use-work-config';
import { useWorkItemMutations } from '../data/use-work-item-mutations';
import { useWhoWrote } from './who-wrote';

export function PinnedAnswer({ item, row, canEdit }: { item: WorkItemDetailData; row: WorkItemRow; canEdit: boolean }) {
    const tAnswer = useTranslations('modules.pm.workItems');
    const nameOf = useWhoWrote();
    const mutations = useWorkItemMutations();
    const answer = item.answer;
    if (!answer) return null;
    return (
        <section aria-labelledby={`pm-answer-${item.id}`} className="space-y-tight rounded-md border border-border-emphasis p-3">
            <Heading level={3} as="h2" id={`pm-answer-${item.id}`}>
                {tAnswer('answer.title')}
            </Heading>
            <p className="text-xs text-content-muted">
                {nameOf(answer.authorUserId, answer.byAgent)} · {formatDateTime(answer.createdAt)}
            </p>
            <ItemRichText document={answer.body} mentions={answer.mentions} askedAgent={answer.askedAgent} />
            {answer.drafted && <DraftedLine drafted={answer.drafted} />}
            {canEdit && <Button id={`pm-clear-answer-${item.id}`} variant="ghost" size="sm" text={tAnswer('answer.clear')} onClick={() => mutations.clearAnswer(row, answer)} />}
        </section>
    );
}

/**
 * Mark a comment as the answer: at once, or after the person chooses a Done
 * state when the team has several. Render `dialog` once in the detail.
 */
export function useMarkAnswer(row: WorkItemRow | null) {
    const mutations = useWorkItemMutations();
    const config = useWorkConfig();
    const [pending, setPending] = useState<string | null>(null);
    const doneStates = row ? config.statesOfTeam(row.teamId).filter((s) => s.category === 'DONE') : [];

    const mark = (commentId: string) => {
        if (!row) return;
        const open = !isClosedCategory(row.stateCategory);
        if (open && doneStates.length > 1) setPending(commentId);
        else void mutations.markAnswer(row, commentId, open ? (doneStates[0]?.id ?? null) : null);
    };

    const dialog =
        row && pending ? (
            <MarkAnswerDialog
                states={doneStates}
                onCancel={() => setPending(null)}
                onConfirm={(stateId) => {
                    setPending(null);
                    void mutations.markAnswer(row, pending, stateId);
                }}
            />
        ) : null;
    return { mark, dialog };
}

function MarkAnswerDialog({ states, onCancel, onConfirm }: { states: ReadonlyArray<{ id: string; name: string }>; onCancel: () => void; onConfirm: (stateId: string) => void }) {
    const tDialog = useTranslations('modules.pm.workItems');
    const [stateId, setStateId] = useState(states[0]?.id ?? '');
    const options: ComboboxOption[] = states.map((s) => ({ value: s.id, label: s.name }));
    const submit = (e: FormEvent) => {
        e.preventDefault();
        if (stateId) onConfirm(stateId);
    };
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                const next = typeof v === 'function' ? v(true) : v;
                if (!next) onCancel();
            }}
            title={tDialog('answer.mark')}
            onClose={onCancel}
        >
            <Modal.Header title={tDialog('answer.mark')} description={tDialog('answer.dialogDescription')} />
            <Modal.Form onSubmit={submit}>
                <Modal.Body>
                    <FormField label={tDialog('answer.doneState')}>
                        <Combobox
                            id="pm-answer-done-state"
                            selected={options.find((o) => o.value === stateId) ?? null}
                            setSelected={(o) => o && setStateId(String(o.value))}
                            options={options}
                            caret
                            hideSearch
                            buttonProps={{ 'aria-label': tDialog('answer.doneState') }}
                        />
                    </FormField>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button type="button" variant="secondary" text={tDialog('detail.cancel')} onClick={onCancel} />
                        <Button id="pm-answer-confirm-btn" type="submit" variant="primary" text={tDialog('answer.mark')} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
