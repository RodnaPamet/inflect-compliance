'use client';

/**
 * Handing a work item to an agent (Islestone module 6.3b): what the person asks
 * of it, and what will follow, said before it does: when the agent starts, at
 * once here, not before next month where the plan's AI is used up (8.1c), or
 * when it next looks elsewhere (6.3c2); an agent already at work on
 * the item stops, and an item nobody is assigned to becomes the person's, since
 * a person always answers for the work.
 */
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { delegateTextMax, type AgentStart } from '@/lib/pm/delegate/doing';

import type { DelegateWriteResult } from '../data/use-delegate';

const SAYS_WHEN = { NOW: 'startsAtOnce', NEXT_MONTH: 'startsNextMonth', ELSEWHERE: 'picksUpLater' } as const satisfies Record<AgentStart, string>;

export function HandOverDialog({
    agentName,
    starts,
    stops,
    unassigned,
    onClose,
    onHandOver,
}: {
    agentName: string;
    starts: AgentStart;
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
    const max = delegateTextMax(starts !== 'ELSEWHERE');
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
                        <p className={starts === 'NEXT_MONTH' ? 'text-sm text-content-warning' : 'text-sm'}>{tDialog(`delegate.${SAYS_WHEN[starts]}`, { agent: agentName })}</p>
                        {stops && <p className="text-sm text-content-warning">{tDialog('delegate.replaces', { agent: stops })}</p>}
                        {unassigned && <p className="text-sm">{tDialog('delegate.becomesAssignee')}</p>}
                        <FormField label={tDialog('delegate.ask')} description={`${tDialog('delegate.askHint')} ${tDialog('delegate.textMax', { max })}`}>
                            <Textarea id="pm-hand-over-text" rows={5} maxLength={max} value={text} onChange={(e) => setText(e.target.value)} />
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
