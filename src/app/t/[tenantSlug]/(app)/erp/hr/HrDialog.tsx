'use client';

/**
 * The one dialog every employment act opens (Inflect Business P22). It sends
 * once, says a refusal in place, and never closes on a failure:
 *
 *   no answer    says so and offers sending again: the same version and the
 *                same command id, so nothing happens twice
 *   stale        the record is read again and the person is asked again with
 *                the new version, never retried for them
 *   any refusal  the server's sentence, and the record read again after a 409
 *
 * The version is held from the opening until a refusal, never taken from a
 * read in the background: after a lost answer that would turn the same change
 * into a second one. Mount it only while it is open, so each opening starts
 * clean.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { HR_STALE_REASON, type HrSendResult } from '@/lib/erp/hr/send';
import { useHrT } from './use-hr-ui';

export interface HrDialogProps {
    id: string;
    title: string;
    description?: string;
    submitLabel: string;
    /** Red: the act ends or gives something up. */
    destructive?: boolean;
    size?: 'md' | 'lg';
    /** The act is no longer offered, e.g. after the record was read again. */
    blocked?: boolean;
    /** The version of the record as last read; null when there is none yet. */
    version: number | null;
    /** Sends the act on that version, or answers the sentence saying what is missing or wrong in the form. */
    send: (version: number | null) => string | Promise<HrSendResult>;
    onDone: (body: unknown) => void;
    /** Read the record again. */
    onReread: () => void;
    onClose: () => void;
    /** What a refusal says beyond its sentence, e.g. the problems a check found. */
    refusalExtra?: (details: Readonly<Record<string, unknown>> | null) => ReactNode;
    children?: ReactNode;
}

type Outcome =
    | { kind: 'problem'; message: string }
    | { kind: 'refused'; message: string; details: Readonly<Record<string, unknown>> | null }
    | { kind: 'stale' }
    | { kind: 'noAnswer' };

export function HrDialog({
    id,
    title,
    description,
    submitLabel,
    destructive = false,
    size = 'md',
    blocked = false,
    version,
    send,
    onDone,
    onReread,
    onClose,
    refusalExtra,
    children,
}: HrDialogProps) {
    const t = useHrT();
    const [sending, setSending] = useState(false);
    const [outcome, setOutcome] = useState<Outcome | null>(null);
    const [held, setHeld] = useState(version);
    const [rereading, setRereading] = useState(false);
    const outcomeRef = useRef<HTMLDivElement>(null);
    // A long form is scrolled when it is sent: what happened is brought to the person, not left below the fold.
    useEffect(() => {
        if (outcome) outcomeRef.current?.scrollIntoView?.({ block: 'nearest' });
    }, [outcome]);
    if (rereading && version !== held) {
        setHeld(version);
        setRereading(false);
    }

    async function submit() {
        const started = send(held);
        if (typeof started === 'string') {
            setOutcome({ kind: 'problem', message: started });
            return;
        }
        setSending(true);
        setRereading(false);
        setOutcome(null);
        const result = await started;
        setSending(false);
        if (result.ok) {
            onDone(result.body);
            return;
        }
        if (result.status === 409) {
            setRereading(true);
            onReread();
        }
        if (result.reason === HR_STALE_REASON) setOutcome({ kind: 'stale' });
        else if (result.status === 0) setOutcome({ kind: 'noAnswer' });
        else setOutcome({ kind: 'refused', message: result.message, details: result.details });
    }

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !sending) onClose();
            }}
            title={title}
            description={description}
            size={size}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default" id={id}>
                    {children}
                    {outcome && (
                        <div ref={outcomeRef}>
                            {outcome.kind === 'stale' && (
                                <InlineNotice variant="warning" id={`${id}-stale`}>
                                    {blocked ? t('erp.hr.common.staleGone') : t('erp.hr.common.stale')}
                                </InlineNotice>
                            )}
                            {outcome.kind === 'noAnswer' && (
                                <InlineNotice variant="warning" id={`${id}-no-answer`}>
                                    {t('erp.hr.common.answerMissing')}
                                </InlineNotice>
                            )}
                            {(outcome.kind === 'problem' || outcome.kind === 'refused') && (
                                <div className="space-y-tight text-sm text-content-error" role="alert" id={`${id}-error`}>
                                    <p>{outcome.message}</p>
                                    {outcome.kind === 'refused' && refusalExtra?.(outcome.details)}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={sending}>
                        {t('erp.hr.common.close')}
                    </Button>
                    <Button
                        variant={destructive ? 'destructive' : 'primary'}
                        onClick={() => void submit()}
                        disabled={sending || blocked}
                        loading={sending}
                        id={`${id}-submit`}
                    >
                        {outcome?.kind === 'noAnswer' ? t('erp.hr.common.sendAgain') : submitLabel}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
