'use client';

/**
 * THE AUDIT TEAM'S REVIEW OF A FINDING, inside its panel (#6036).
 *
 * Shows the review state (Draft, Prepared, Reviewed), who prepared and who
 * reviewed it, and the reviewer's notes, and offers exactly the steps the
 * server takes (`offeredFindingReviewActions` / `findingTextRefusal` from
 * `src/lib/finding-review.ts`, the functions `usecases/finding-review.ts`
 * refuses by): Prepare, Approve, Return (with notes), and, for the person who
 * raised a Draft finding, Edit text. Renders nothing for a finding that is not
 * on the track.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/hooks';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { ownerDisplayName } from '@/lib/owner-display';
import {
    findingTextRefusal,
    isFindingReviewState,
    offeredFindingReviewActions,
    type FindingReviewAction,
} from '@/lib/finding-review';

export interface ReviewPerson {
    id: string;
    name: string | null;
    email: string | null;
}

export interface FindingReviewFacts {
    id: string;
    title: string;
    description: string;
    type: string;
    severity: string;
    reviewState: string | null;
    raisedByUserId: string | null;
    preparedByUserId: string | null;
    preparedAt: string | null;
    reviewedByUserId: string | null;
    reviewedAt: string | null;
    reviewNotes: string | null;
    assigneeUserId: string | null;
    reviewPeople?: {
        raisedBy: ReviewPerson | null;
        preparedBy: ReviewPerson | null;
        reviewedBy: ReviewPerson | null;
    };
}

/** Who is looking, as the page computes it on the server. */
export interface FindingReviewViewer {
    userId: string;
    /** The audit fieldwork floor (`mayDoAuditFieldwork`). */
    mayDoFieldwork: boolean;
    /** `canRead` and `audits.fieldwork` (`holdsAuditFieldworkKey`). */
    holdsFieldworkKey: boolean;
    /** `canWrite` and `findings.edit`: the register's own edit. */
    editsFindings: boolean;
}

const STATE_VARIANT: Record<string, StatusBadgeVariant> = {
    DRAFT: 'neutral',
    PREPARED: 'info',
    REVIEWED: 'success',
};

const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
const TYPES = ['NONCONFORMITY', 'OBSERVATION', 'OPPORTUNITY'] as const;

export function FindingReviewPanel({
    finding,
    viewer,
    tenantSlug,
    onChanged,
}: {
    finding: FindingReviewFacts;
    viewer: FindingReviewViewer;
    tenantSlug: string;
    onChanged: () => Promise<void> | void;
}) {
    const t = useTranslations('findings.review');
    const tf = useTranslations('findings');
    const toast = useToast();
    const [busy, setBusy] = useState<FindingReviewAction | null>(null);
    const [returnOpen, setReturnOpen] = useState(false);
    const [textOpen, setTextOpen] = useState(false);

    if (!isFindingReviewState(finding.reviewState)) return null;

    const actions = offeredFindingReviewActions(finding, { userId: viewer.userId, mayDoFieldwork: viewer.mayDoFieldwork });
    // The register's own Edit already covers an editor; this is the Auditor's.
    const offersTextEdit =
        !viewer.editsFindings &&
        findingTextRefusal(finding, {
            userId: viewer.userId,
            editsFindings: false,
            holdsFieldworkKey: viewer.holdsFieldworkKey,
        }) === null;

    const person = (p: ReviewPerson | null | undefined) => ownerDisplayName(p?.name, p?.email) ?? t('unknownPerson');

    async function post(path: string, body: unknown, action: FindingReviewAction, done: string) {
        setBusy(action);
        try {
            const res = await fetch(`/api/t/${tenantSlug}/findings/${finding.id}/${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const payload = await res.json().catch(() => null);
                toast.error(apiErrorMessage(payload, t('failed')));
                return false;
            }
            toast.success(done);
            await onChanged();
            return true;
        } catch {
            toast.error(t('failed'));
            return false;
        } finally {
            setBusy(null);
        }
    }

    return (
        <section className="space-y-default" data-testid="finding-review-panel" aria-labelledby="finding-review-heading">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <p
                    id="finding-review-heading"
                    className="text-xs font-medium uppercase tracking-widest text-content-subtle"
                >
                    {t('heading')}
                </p>
                <StatusBadge variant={STATE_VARIANT[finding.reviewState] ?? 'neutral'} id="finding-review-state">
                    {t(`state.${finding.reviewState}`)}
                </StatusBadge>
            </div>

            <dl className="grid grid-cols-1 gap-1 text-sm">
                {finding.reviewPeople?.raisedBy && (
                    <div className="flex items-baseline justify-between gap-default">
                        <dt className="text-content-muted">{t('raisedBy')}</dt>
                        <dd className="text-right text-content-default">{person(finding.reviewPeople.raisedBy)}</dd>
                    </div>
                )}
                {finding.preparedAt && (
                    <div className="flex items-baseline justify-between gap-default">
                        <dt className="text-content-muted">{t('preparedBy')}</dt>
                        <dd className="text-right text-content-default" id="finding-review-prepared">
                            {t('byOn', { person: person(finding.reviewPeople?.preparedBy), when: formatDateTime(finding.preparedAt) })}
                        </dd>
                    </div>
                )}
                {finding.reviewedAt && (
                    <div className="flex items-baseline justify-between gap-default">
                        <dt className="text-content-muted">{t('reviewedBy')}</dt>
                        <dd className="text-right text-content-default" id="finding-review-reviewed">
                            {t('byOn', { person: person(finding.reviewPeople?.reviewedBy), when: formatDateTime(finding.reviewedAt) })}
                        </dd>
                    </div>
                )}
            </dl>

            {finding.reviewNotes && (
                <div className="space-y-tight">
                    <p className="text-xs font-medium uppercase tracking-widest text-content-subtle">{t('notes')}</p>
                    <p className="whitespace-pre-wrap text-sm text-content-default" id="finding-review-notes">
                        {finding.reviewNotes}
                    </p>
                </div>
            )}

            <p className="text-sm text-content-muted">{t(`explain.${finding.reviewState}`)}</p>

            {(actions.length > 0 || offersTextEdit) && (
                <div className="flex flex-wrap gap-tight">
                    {offersTextEdit && (
                        <Button variant="secondary" size="sm" id="finding-review-edit-text" onClick={() => setTextOpen(true)}>
                            {t('editText')}
                        </Button>
                    )}
                    {actions.includes('PREPARE') && (
                        <Button
                            variant="secondary"
                            size="sm"
                            id="finding-review-prepare"
                            loading={busy === 'PREPARE'}
                            onClick={() => void post('prepare', {}, 'PREPARE', t('prepared'))}
                        >
                            {t('prepare')}
                        </Button>
                    )}
                    {actions.includes('APPROVE') && (
                        <Button
                            variant="secondary"
                            size="sm"
                            id="finding-review-approve"
                            loading={busy === 'APPROVE'}
                            onClick={() => void post('review', { decision: 'APPROVE' }, 'APPROVE', t('approved'))}
                        >
                            {t('approve')}
                        </Button>
                    )}
                    {actions.includes('RETURN') && (
                        <Button variant="secondary" size="sm" id="finding-review-return" onClick={() => setReturnOpen(true)}>
                            {t('return')}
                        </Button>
                    )}
                </div>
            )}

            <ReturnModal
                open={returnOpen}
                setOpen={setReturnOpen}
                busy={busy === 'RETURN'}
                onSubmit={async (notes) => {
                    const ok = await post('review', { decision: 'RETURN', notes }, 'RETURN', t('returned'));
                    if (ok) setReturnOpen(false);
                }}
            />
            {offersTextEdit && (
                <TextModal
                    open={textOpen}
                    setOpen={setTextOpen}
                    finding={finding}
                    tenantSlug={tenantSlug}
                    severityLabel={(v) => tf(`severityOptions.${v}`)}
                    typeLabel={(v) => tf(`typeOptions.${v}`)}
                    onSaved={async () => {
                        setTextOpen(false);
                        await onChanged();
                    }}
                />
            )}
        </section>
    );
}

function ReturnModal({
    open,
    setOpen,
    busy,
    onSubmit,
}: {
    open: boolean;
    setOpen: React.Dispatch<React.SetStateAction<boolean>>;
    busy: boolean;
    onSubmit: (notes: string) => Promise<void>;
}) {
    const tReturn = useTranslations('findings.review');
    const [notes, setNotes] = useState('');
    return (
        <Modal showModal={open} setShowModal={setOpen} title={tReturn('returnTitle')} description={tReturn('returnDescription')} preventDefaultClose={busy}>
            <Modal.Header title={tReturn('returnTitle')} description={tReturn('returnDescription')} />
            <Modal.Form
                id="finding-review-return-form"
                onSubmit={(e) => {
                    e.preventDefault();
                    if (notes.trim()) void onSubmit(notes.trim());
                }}
            >
                <Modal.Body>
                    <FormField label={tReturn('notes')} required>
                        <Textarea
                            id="finding-review-return-notes"
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            rows={4}
                            required
                        />
                    </FormField>
                </Modal.Body>
                <Modal.Actions>
                    <Button variant="secondary" size="sm" onClick={() => setOpen(false)} disabled={busy}>
                        {tReturn('cancel')}
                    </Button>
                    <Button type="submit" variant="secondary" size="sm" loading={busy} disabled={!notes.trim()} id="finding-review-return-submit">
                        {tReturn('return')}
                    </Button>
                </Modal.Actions>
            </Modal.Form>
        </Modal>
    );
}

function TextModal({
    open,
    setOpen,
    finding,
    tenantSlug,
    severityLabel,
    typeLabel,
    onSaved,
}: {
    open: boolean;
    setOpen: React.Dispatch<React.SetStateAction<boolean>>;
    finding: FindingReviewFacts;
    tenantSlug: string;
    severityLabel: (v: string) => string;
    typeLabel: (v: string) => string;
    onSaved: () => Promise<void>;
}) {
    const tText = useTranslations('findings.review');
    const toast = useToast();
    const [title, setTitle] = useState(finding.title);
    const [description, setDescription] = useState(finding.description ?? '');
    const [type, setType] = useState(finding.type);
    const [severity, setSeverity] = useState(finding.severity);
    const [saving, setSaving] = useState(false);
    const severityOptions = useMemo<ComboboxOption[]>(() => SEVERITIES.map((v) => ({ value: v, label: severityLabel(v) })), [severityLabel]);
    const typeOptions = useMemo<ComboboxOption[]>(() => TYPES.map((v) => ({ value: v, label: typeLabel(v) })), [typeLabel]);

    async function save(e: React.FormEvent) {
        e.preventDefault();
        const body: Record<string, string> = {};
        if (title.trim() !== finding.title) body.title = title.trim();
        if (description.trim() !== (finding.description ?? '')) body.description = description.trim();
        if (type !== finding.type) body.type = type;
        if (severity !== finding.severity) body.severity = severity;
        if (Object.keys(body).length === 0) {
            setOpen(false);
            return;
        }
        setSaving(true);
        try {
            const res = await fetch(`/api/t/${tenantSlug}/findings/${finding.id}/text`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const payload = await res.json().catch(() => null);
                toast.error(apiErrorMessage(payload, tText('failed')));
                return;
            }
            toast.success(tText('textSaved'));
            await onSaved();
        } catch {
            toast.error(tText('failed'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Modal showModal={open} setShowModal={setOpen} title={tText('editText')} preventDefaultClose={saving}>
            <Modal.Header title={tText('editText')} description={tText('editTextDescription')} />
            <Modal.Form id="finding-review-text-form" onSubmit={save}>
                <Modal.Body>
                    <fieldset disabled={saving} className="m-0 space-y-default border-0 p-0">
                        <FormField label={tText('fieldTitle')} required>
                            <Input id="finding-review-text-title" value={title} onChange={(e) => setTitle(e.target.value)} required />
                        </FormField>
                        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                            <FormField label={tText('fieldType')}>
                                <Combobox
                                    hideSearch
                                    options={typeOptions}
                                    selected={typeOptions.find((o) => o.value === type) ?? null}
                                    setSelected={(o) => o && setType(o.value)}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full', 'aria-label': tText('fieldType') }}
                                    caret
                                />
                            </FormField>
                            <FormField label={tText('fieldSeverity')}>
                                <Combobox
                                    hideSearch
                                    options={severityOptions}
                                    selected={severityOptions.find((o) => o.value === severity) ?? null}
                                    setSelected={(o) => o && setSeverity(o.value)}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full', 'aria-label': tText('fieldSeverity') }}
                                    caret
                                />
                            </FormField>
                        </div>
                        <FormField label={tText('fieldDescription')}>
                            <Textarea id="finding-review-text-description" value={description} onChange={(e) => setDescription(e.target.value)} rows={5} />
                        </FormField>
                    </fieldset>
                </Modal.Body>
                <Modal.Actions>
                    <Button variant="secondary" size="sm" onClick={() => setOpen(false)} disabled={saving}>
                        {tText('cancel')}
                    </Button>
                    <Button type="submit" variant="secondary" size="sm" loading={saving} disabled={!title.trim()} id="finding-review-text-save">
                        {tText('save')}
                    </Button>
                </Modal.Actions>
            </Modal.Form>
        </Modal>
    );
}
