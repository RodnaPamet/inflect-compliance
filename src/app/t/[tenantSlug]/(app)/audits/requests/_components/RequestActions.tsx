'use client';

/**
 * The buttons on an evidence request, and the dialogs they open (#6039).
 *
 * Built only from the request's `actions`, the server's own answer to what this
 * viewer may do: no button is offered that the API would refuse, and none is
 * hidden that it would take.
 *
 *   Open    → the email question, then POST …/open
 *   Submit  → an optional note, then POST …/transition
 *   Return / Reopen → a reason (required), then POST …/transition
 *   Accept / Cancel → a confirmation, then POST …/transition
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { EmailChoiceModal } from './EmailChoiceModal';
import { RequestDialog } from './RequestDialog';
import {
    EVIDENCE_REQUESTS_ENDPOINT,
    refusalMessage,
    type EvidenceRequestRow,
    type RequestTransition,
} from './request-types';

type TextStep = 'SUBMIT' | 'RETURN' | 'REOPEN';
type ConfirmStep = 'ACCEPT' | 'CANCEL';

const TEXT_STEPS: readonly RequestTransition[] = ['SUBMIT', 'RETURN', 'REOPEN'];

export function RequestActions({
    request,
    onChanged,
    onEdit,
}: {
    request: EvidenceRequestRow;
    onChanged: (row: EvidenceRequestRow) => void;
    onEdit?: () => void;
}) {
    const t = useTranslations('audits');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const [busy, setBusy] = useState(false);
    const [askEmail, setAskEmail] = useState(false);
    const [textStep, setTextStep] = useState<TextStep | null>(null);
    const [confirmStep, setConfirmStep] = useState<ConfirmStep | null>(null);
    const [text, setText] = useState('');
    const [error, setError] = useState('');

    const base = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(request.id)}`;

    async function post(path: string, body: unknown): Promise<boolean> {
        setBusy(true);
        setError('');
        try {
            const res = await fetch(apiUrl(path), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const message = await refusalMessage(res, t('evidenceRequests.act.failed'));
                setError(message);
                toast.error(message);
                return false;
            }
            const data = (await res.json()) as EvidenceRequestRow | { opened: EvidenceRequestRow[] };
            const row = 'opened' in data ? data.opened[0] : data;
            if (row) onChanged(row);
            return true;
        } catch {
            toast.error(t('evidenceRequests.act.failed'));
            return false;
        } finally {
            setBusy(false);
        }
    }

    async function open(notifyByEmail: boolean) {
        if (await post(`${EVIDENCE_REQUESTS_ENDPOINT}/open`, { requestIds: [request.id], notifyByEmail })) {
            setAskEmail(false);
            toast.success(t('evidenceRequests.email.opened', { count: 1 }));
        }
    }

    async function transition(step: Exclude<RequestTransition, 'OPEN'>, extra: Record<string, unknown> = {}) {
        if (await post(`${base}/transition`, { transition: step, ...extra })) {
            setTextStep(null);
            setConfirmStep(null);
            setText('');
            toast.success(t('evidenceRequests.act.done'));
        }
    }

    function start(step: RequestTransition) {
        setError('');
        setText('');
        if (step === 'OPEN') setAskEmail(true);
        else if (TEXT_STEPS.includes(step)) setTextStep(step as TextStep);
        else setConfirmStep(step as ConfirmStep);
    }

    const needsReason = textStep === 'RETURN' || textStep === 'REOPEN';
    const textTitle =
        textStep === 'SUBMIT'
            ? t('evidenceRequests.act.submitTitle')
            : textStep === 'RETURN'
              ? t('evidenceRequests.act.returnTitle')
              : t('evidenceRequests.act.reopenTitle');

    return (
        <>
            <div className="flex flex-wrap gap-tight" id="evidence-request-actions">
                {request.actions.edit && onEdit && (
                    <Button variant="secondary" size="sm" onClick={onEdit} id="evidence-request-edit">
                        {t('evidenceRequests.detail.edit')}
                    </Button>
                )}
                {request.actions.transitions.map((step) => (
                    <Button
                        key={step}
                        variant="secondary"
                        size="sm"
                        onClick={() => start(step)}
                        disabled={busy}
                        id={`evidence-request-${step.toLowerCase()}`}
                    >
                        {t(`evidenceRequests.transition.${step}`)}
                    </Button>
                ))}
            </div>

            <EmailChoiceModal
                open={askEmail}
                count={1}
                busy={busy}
                onChoose={(notify) => void open(notify)}
                onClose={() => setAskEmail(false)}
            />

            <RequestDialog
                open={textStep !== null}
                idPrefix="evidence-request-act"
                title={textTitle}
                error={error}
                busy={busy}
                onClose={() => setTextStep(null)}
                text={{
                    label: needsReason ? t('evidenceRequests.act.reasonLabel') : t('evidenceRequests.act.noteLabel'),
                    hint: needsReason ? t('evidenceRequests.act.reasonHint') : t('evidenceRequests.act.noteHint'),
                    required: needsReason,
                    value: text,
                    onChange: setText,
                }}
                primary={{
                    label: textStep ? t(`evidenceRequests.transition.${textStep}`) : '',
                    id: 'evidence-request-act-confirm',
                    disabled: needsReason && !text.trim(),
                    onClick: () => {
                        if (!textStep) return;
                        void transition(
                            textStep,
                            textStep === 'SUBMIT' ? { responseNote: text.trim() || null } : { reason: text.trim() },
                        );
                    },
                }}
            />

            <ConfirmDialog
                showModal={confirmStep !== null}
                setShowModal={(v) => {
                    if (!v) setConfirmStep(null);
                }}
                tone="warning"
                title={confirmStep === 'ACCEPT' ? t('evidenceRequests.act.acceptTitle') : t('evidenceRequests.act.cancelTitle')}
                description={confirmStep === 'ACCEPT' ? t('evidenceRequests.act.acceptDesc') : t('evidenceRequests.act.cancelDesc')}
                confirmLabel={confirmStep ? t(`evidenceRequests.transition.${confirmStep}`) : ''}
                cancelLabel={t('evidenceRequests.act.keep')}
                onConfirm={async () => {
                    if (confirmStep) await transition(confirmStep);
                }}
            />
        </>
    );
}
