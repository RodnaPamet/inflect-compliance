'use client';

/**
 * Record what became of a reply nobody knows was sent (Inflect Business
 * P08.2b). The mailbox stopped answering while the reply was on its way, or
 * the job sending it stopped, so CRM never guesses and never sends it again:
 * its author or a sales manager looks in the mailbox's sent mail and says
 * whether it left. The answer is recorded once, with who gave it.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useCrmT } from '../_shared/use-crm-ui';
import type { CrmMailReplyRow } from './inbox-ui';

type Outcome = 'SENT' | 'NOT_SENT';
const OUTCOMES: readonly Outcome[] = ['SENT', 'NOT_SENT'];

export function ResolveReplyModal({
    reply,
    onClose,
    onResolve,
}: {
    /** The reply to resolve; none closes the dialog. */
    reply: Pick<CrmMailReplyRow, 'id' | 'recipient'> | null;
    onClose: () => void;
    /** Sends the answer; true when the server took it. */
    onResolve: (outcome: Outcome) => Promise<boolean>;
}) {
    const t = useCrmT();
    const [outcome, setOutcome] = useState<Outcome | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [openFor, setOpenFor] = useState<string | null>(null);

    // Each reply opened starts with nothing chosen.
    const openId = reply?.id ?? null;
    if (openId !== openFor) {
        setOpenFor(openId);
        setOutcome(null);
        setError(null);
    }

    async function save() {
        if (!outcome) {
            setError(t('crm.inbox.resolve.needOutcome'));
            return;
        }
        setSaving(true);
        setError(null);
        const ok = await onResolve(outcome);
        setSaving(false);
        if (!ok) setError(t('crm.inbox.resolve.failed'));
    }

    const title = t('crm.inbox.resolve.title');
    const description = t('crm.inbox.resolve.description', { recipient: reply?.recipient ?? '' });
    return (
        <Modal
            showModal={reply !== null}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('crm.inbox.resolve.label')} required>
                        <RadioGroup
                            id="crm-inbox-resolve-outcome"
                            aria-label={t('crm.inbox.resolve.label')}
                            className="space-y-1.5"
                            value={outcome ?? ''}
                            onValueChange={(v) => setOutcome((OUTCOMES as readonly string[]).includes(v) ? (v as Outcome) : null)}
                        >
                            {OUTCOMES.map((o) => (
                                <label key={o} className="flex items-start gap-compact text-sm">
                                    <RadioGroupItem value={o} id={`crm-inbox-resolve-${o.toLowerCase()}`} size="sm" className="mt-0.5" />
                                    <span className="flex flex-col">
                                        <span className="font-medium text-content-default">{t(`crm.inbox.resolve.outcome.${o}`)}</span>
                                        <span className="text-xs text-content-muted">{t(`crm.inbox.resolve.outcomeHint.${o}`)}</span>
                                    </span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-inbox-resolve-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-inbox-resolve-save">
                        {t('crm.inbox.resolve.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
