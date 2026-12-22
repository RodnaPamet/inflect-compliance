'use client';

/**
 * A reviewer's answer to a review step (Islestone module A13d3; Islestone's
 * `RespondDialog` of `ReviewSteps.tsx`, same licensor): Sign off, with a
 * remark if they wish, or Return, which needs its reason; the same dialog
 * changes an answer while the step is open.
 */
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';

import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-steps';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import type { ReviewOutcomeValue, ReviewStepData } from '@/lib/pm/work-items/types';

import type { ReviewWriteResult } from '../data/use-review';

export function RespondDialog({
    step,
    outcome,
    previous,
    onClose,
    onSave,
}: {
    step: ReviewStepData;
    outcome: ReviewOutcomeValue;
    /** The viewer's response so far, when they are changing it. */
    previous: { outcome: ReviewOutcomeValue; text: string | null } | null;
    onClose: () => void;
    onSave: (outcome: ReviewOutcomeValue, text: string) => Promise<ReviewWriteResult>;
}) {
    const tRespond = useTranslations('modules.pm.workItems.review');
    const [text, setText] = useState(previous && previous.outcome === outcome ? (previous.text ?? '') : '');
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const returning = outcome === 'RETURNED';

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        // The server refuses a Return without text too (`RETURN_NEEDS_TEXT`); saying so here saves a round trip.
        if (returning && !text.trim()) return setError(tRespond('respond.textRequired'));
        setSaving(true);
        const failure = await onSave(outcome, text);
        setSaving(false);
        if (failure) setError(failure);
        else onClose();
    };

    const title = returning ? tRespond('respond.returnTitle', { step: step.name }) : tRespond('respond.signOffTitle', { step: step.name });
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!(typeof v === 'function' ? v(true) : v)) onClose();
            }}
            title={title}
            onClose={onClose}
        >
            <Modal.Header title={title} description={returning ? tRespond('respond.returnDescription') : tRespond('respond.signOffDescription')} />
            <Modal.Form onSubmit={submit}>
                <Modal.Body>
                    <div className="space-y-default">
                        {previous && <p className="text-sm text-content-muted">{tRespond('respond.changing', { outcome: tRespond(`outcome.${previous.outcome}`) })}</p>}
                        <FormField label={returning ? tRespond('respond.textReturn') : tRespond('respond.textSignOff')} required={returning}>
                            <Textarea id="pm-review-response-text" rows={4} maxLength={REVIEW_LIMITS.responseTextMax} value={text} onChange={(e) => setText(e.target.value)} />
                        </FormField>
                        {error && (
                            <p role="alert" className="text-sm text-content-error">
                                {error}
                            </p>
                        )}
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button type="button" variant="secondary" text={tRespond('cancel')} onClick={onClose} />
                        <Button type="submit" variant="primary" text={returning ? tRespond('respond.return') : tRespond('respond.signOff')} loading={saving} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
