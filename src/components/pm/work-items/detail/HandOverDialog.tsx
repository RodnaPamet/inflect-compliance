'use client';

/**
 * Handing a work item to an agent (Islestone module 6.3b): what the person asks
 * of it, and what will follow, said before it does: an agent already at work on
 * the item stops, and an item nobody is assigned to becomes the person's, since
 * a person always answers for the work.
 */
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { DELEGATE_LIMITS } from '@/lib/pm/delegate/types';

import type { DelegateWriteResult } from '../data/use-delegate';

export function HandOverDialog({
    agentName,
    stops,
    unassigned,
    onClose,
    onHandOver,
}: {
    agentName: string;
    /** The agent at work on the item now, which this one replaces. */
    stops: string | null;
    unassigned: boolean;
    onClose: () => void;
    onHandOver: (text: string) => Promise<DelegateWriteResult>;
}) {
    const tDialog = useTranslations('modules.pm.workItems');
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setSaving(true);
        const failure = await onHandOver(text);
        setSaving(false);
        if (failure) setError(failure);
        else onClose();
    };

    const title = tDialog('delegate.handOverTitle', { agent: agentName });
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!(typeof v === 'function' ? v(true) : v)) onClose();
            }}
            title={title}
            onClose={onClose}
        >
            <Modal.Header title={title} description={tDialog('delegate.handOverDescription')} />
            <Modal.Form onSubmit={submit}>
                <Modal.Body>
                    <div className="space-y-default">
                        {stops && <p className="text-sm text-content-warning">{tDialog('delegate.replaces', { agent: stops })}</p>}
                        {unassigned && <p className="text-sm">{tDialog('delegate.becomesAssignee')}</p>}
                        <FormField label={tDialog('delegate.ask')} description={tDialog('delegate.askHint')}>
                            <Textarea id="pm-hand-over-text" rows={5} maxLength={DELEGATE_LIMITS.entryText} value={text} onChange={(e) => setText(e.target.value)} />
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
                        <Button type="button" variant="secondary" text={tDialog('detail.cancel')} onClick={onClose} />
                        <Button id="pm-hand-over-btn" type="submit" variant="primary" text={tDialog('delegate.handOver')} loading={saving} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
