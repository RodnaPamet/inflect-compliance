'use client';

/**
 * The buttons on an evidence request, and the dialogs they open (#6039).
 *
 * Built only from the request's `actions`, the server's own answer to what this
 * viewer may do: no button is offered that the API would refuse, and none is
 * hidden that it would take. The next step is the one prominent button, with
 * Return beside Accept, and everything else in a "More" menu (Infleqt Audit
 * 4Ub, owner decision 107; `requestActionLayout`).
 *
 *   Open    → the email question, then POST …/open
 *   Submit  → an optional note, then POST …/transition
 *   Return / Reopen → a reason (required), then POST …/transition
 *   Accept / Cancel → a confirmation, then POST …/transition
 *     (Accept and Return name the submission the page showed, so a decision on
 *     another one is refused)
 *   Schedule / change release (4Uj) → a day and the email choice, then POST …/release
 *   Take release off (4Uj) → POST …/release with `release: null`
 *
 * The two release acts are the audit edition's only (decision 168).
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { ActionCluster, type ActionClusterOverflowItem } from '@/components/ui/ActionCluster';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import { useAuditRequestFeatures } from '@/components/evidence-requests/use-audit-request-features';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { EmailChoiceModal } from './EmailChoiceModal';
import { ReleaseModal } from './ReleaseFields';
import { RequestDialog } from './RequestDialog';
import {
    EVIDENCE_REQUESTS_ENDPOINT,
    refusalOf,
    type EvidenceRequestRow,
    type RequestTransition,
} from './request-types';

type TextStep = 'SUBMIT' | 'RETURN' | 'REOPEN';
type ConfirmStep = 'ACCEPT' | 'CANCEL';

const TEXT_STEPS: readonly RequestTransition[] = ['SUBMIT', 'RETURN', 'REOPEN'];

/** Which offered step leads, in this order. */
const NEXT_STEP_ORDER: readonly RequestTransition[] = ['OPEN', 'SUBMIT', 'ACCEPT', 'REOPEN', 'RETURN'];

export interface RequestActionLayout {
    primary: RequestTransition | null;
    secondary: RequestTransition | null;
    /** Edit (when offered) first, then the other steps in the server's order. */
    overflow: Array<'EDIT' | RequestTransition>;
}

/**
 * The header's arrangement of the offered actions (decision 107): the next
 * step leads; on a submitted request Return sits beside Accept; Edit, Cancel
 * and anything else go in the menu. Nothing offered is dropped, and nothing
 * not offered appears. Exported for tests.
 */
export function requestActionLayout(transitions: readonly RequestTransition[], canEdit: boolean): RequestActionLayout {
    const primary = NEXT_STEP_ORDER.find((s) => transitions.includes(s)) ?? null;
    const secondary = primary === 'ACCEPT' && transitions.includes('RETURN') ? 'RETURN' : null;
    const overflow: Array<'EDIT' | RequestTransition> = [
        ...(canEdit ? (['EDIT'] as const) : []),
        ...transitions.filter((s) => s !== primary && s !== secondary),
    ];
    return { primary, secondary, overflow };
}

export function RequestActions({
    request,
    onChanged,
    onEdit,
    readSubmittedAt,
    awaitingRead = false,
    onStale,
}: {
    request: EvidenceRequestRow;
    onChanged: (row: EvidenceRequestRow) => void;
    onEdit?: () => void;
    /** The submission the person read (`useReadSubmission`), sent with their decision. */
    readSubmittedAt?: string | null;
    /** A newer submission waits to be read: neither Accept nor Return is offered until it is. */
    awaitingRead?: boolean;
    /** The server says the request is no longer as shown: read it again. */
    onStale?: () => void;
}) {
    const t = useTranslations('audits');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const auditFeatures = useAuditRequestFeatures();
    const [busy, setBusy] = useState(false);
    const [askEmail, setAskEmail] = useState(false);
    const [askRelease, setAskRelease] = useState(false);
    const [textStep, setTextStep] = useState<TextStep | null>(null);
    const [confirmStep, setConfirmStep] = useState<ConfirmStep | null>(null);
    const [text, setText] = useState('');
    const [error, setError] = useState('');

    const base = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(request.id)}`;
    const offered = awaitingRead
        ? request.actions.transitions.filter((s) => s !== 'ACCEPT' && s !== 'RETURN')
        : request.actions.transitions;
    const layout = requestActionLayout(offered, !!(request.actions.edit && onEdit));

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
                const { message, reason } = await refusalOf(res, t('evidenceRequests.act.failed'));
                setError(message);
                toast.error(message);
                if (reason === 'EVIDENCE_REQUEST_CHANGED' || reason === 'WRONG_STATUS') onStale?.();
                return false;
            }
            const data = (await res.json()) as
                | EvidenceRequestRow
                | { opened: EvidenceRequestRow[] }
                | { requests: EvidenceRequestRow[] };
            const row = 'opened' in data ? data.opened[0] : 'requests' in data ? data.requests[0] : data;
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

    /** Schedule (or, with null, take off) this draft's release (4Uj). */
    async function setRelease(release: { on: string; notifyByEmail: boolean } | null) {
        if (await post(`${EVIDENCE_REQUESTS_ENDPOINT}/release`, { requestIds: [request.id], release })) {
            setAskRelease(false);
            toast.success(release ? t('evidenceRequests.release.scheduled', { count: 1 }) : t('evidenceRequests.release.cleared'));
        }
    }

    async function transition(step: Exclude<RequestTransition, 'OPEN'>, extra: Record<string, unknown> = {}) {
        const decided =
            step === 'ACCEPT' || step === 'RETURN'
                ? { expectedSubmittedAt: readSubmittedAt ?? request.submittedAt ?? undefined }
                : {};
        if (await post(`${base}/transition`, { transition: step, ...extra, ...decided })) {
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

    const overflowItem = (entry: 'EDIT' | RequestTransition): ActionClusterOverflowItem =>
        entry === 'EDIT'
            ? { label: t('evidenceRequests.detail.edit'), onClick: () => onEdit?.(), id: 'evidence-request-edit' }
            : {
                  label: t(`evidenceRequests.transition.${entry}`),
                  onClick: () => start(entry),
                  disabled: busy,
                  id: `evidence-request-${entry.toLowerCase()}`,
                  tone: entry === 'CANCEL' ? 'destructive' : 'default',
              };

    const needsReason = textStep === 'RETURN' || textStep === 'REOPEN';
    const textTitle =
        textStep === 'SUBMIT'
            ? t('evidenceRequests.act.submitTitle')
            : textStep === 'RETURN'
              ? t('evidenceRequests.act.returnTitle')
              : t('evidenceRequests.act.reopenTitle');

    return (
        <>
            <ActionCluster
                data-testid="evidence-request-actions"
                primary={
                    layout.primary
                        ? {
                              label: t(`evidenceRequests.transition.${layout.primary}`),
                              onClick: () => start(layout.primary!),
                              disabled: busy,
                              id: `evidence-request-${layout.primary.toLowerCase()}`,
                          }
                        : undefined
                }
                secondary={
                    layout.secondary
                        ? {
                              label: t(`evidenceRequests.transition.${layout.secondary}`),
                              onClick: () => start(layout.secondary!),
                              disabled: busy,
                              id: `evidence-request-${layout.secondary.toLowerCase()}`,
                          }
                        : undefined
                }
                overflow={[
                    ...layout.overflow.filter((entry) => entry !== 'CANCEL').map(overflowItem),
                    // A release date (4Uj): offered to whoever may open the draft now.
                    ...(auditFeatures && request.actions.transitions.includes('OPEN')
                        ? [
                              {
                                  label: request.release
                                      ? t('evidenceRequests.release.change')
                                      : t('evidenceRequests.release.scheduleAction'),
                                  onClick: () => {
                                      setError('');
                                      setAskRelease(true);
                                  },
                                  disabled: busy,
                                  id: 'evidence-request-release',
                              },
                          ]
                        : []),
                    ...(auditFeatures && request.release && request.actions.edit
                        ? [
                              {
                                  label: t('evidenceRequests.release.clear'),
                                  onClick: () => void setRelease(null),
                                  disabled: busy,
                                  id: 'evidence-request-release-clear',
                              },
                          ]
                        : []),
                    // Cancelling stays last, after what is done more often.
                    ...layout.overflow.filter((entry) => entry === 'CANCEL').map(overflowItem),
                ]}
            />

            <ReleaseModal
                // A fresh dialog each time it opens, starting from the draft's release.
                key={askRelease ? `open:${request.release?.on ?? ''}` : 'closed'}
                open={askRelease}
                count={1}
                initial={request.release ?? null}
                busy={busy}
                error={error}
                onSchedule={(release) => void setRelease(release)}
                onClose={() => setAskRelease(false)}
            />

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
