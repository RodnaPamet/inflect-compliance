'use client';

import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';

import { StatusBadge } from '@/components/ui/status-badge';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { isDiffReviewable, type ProposalDiff } from '@/lib/agentic/proposal-diff-status';
import { isProposalDay, proposalFieldLabelKey, proposalFieldValueKey } from '@/lib/agentic/proposal-labels';
import { ModuleProposalPreview } from '@/components/agentic/module-proposal-previews';
import { ProcessMapProposalPreview } from '@/components/agentic/ProcessMapProposalPreview';
import { ShadedRow } from '@/components/ui/shaded-row';
import { useContentText } from '@/lib/content-i18n/use-content-text';

/**
 * A code run's file, shown only on an EVIDENCE proposal (agent code
 * execution, Step 5). Loaded on demand: this panel is hosted by every page
 * that reviews a proposal or a checkpoint, and a static import put the view
 * in all of their First Load JS for a kind most of them never show.
 */
const CodeFileView = dynamic(
    () => import('@/components/agentic/CodeFileView').then((m) => m.CodeFileView),
    { loading: () => <div aria-hidden="true" className="h-8 w-full animate-pulse rounded bg-bg-subtle" /> },
);

/**
 * The fields whose value can be catalogue text: a control, risk or policy
 * installed from a template still carries the template's own wording. Such a
 * value is shown in the reader's language, in BOTH columns, so an unchanged
 * field still reads the same on each side. Every other field is shown as
 * stored.
 */
const CATALOGUE_TEXT_FIELDS: ReadonlySet<string> = new Set([
    'title',
    'name',
    'description',
    'category',
    'threat',
    'vulnerability',
    'objective',
    'successCriteria',
    'testingMethodology',
]);

/** A field's value as the reviewer reads it. Display only: approval sends nothing from here. */
function useFieldValue(): (field: string, value: string | null) => string | null {
    const t = useTranslations('agents');
    const tc = useContentText();
    return (field, value) => {
        const key = proposalFieldValueKey(field, value);
        if (key) return t(key);
        if (isProposalDay(field, value)) return formatDate(value);
        return CATALOGUE_TEXT_FIELDS.has(field) ? tc(value) ?? null : value;
    };
}

/**
 * A field's name as a reviewer reads it ("Treatment notes"), not as it is stored
 * (`treatmentNotes`). A name not on the closed list is shown as stored. The
 * testids keep the stored name: they address the field, they do not label it.
 */
function useFieldLabel(): (field: string) => string {
    const t = useTranslations('agents');
    return (field) => {
        const key = proposalFieldLabelKey(field);
        return key ? t(key) : field;
    };
}

/**
 * The review surface for ONE proposal's diff - and the only place the approve
 * control is allowed to be rendered.
 *
 * ## Two mounts, one invariant (#3472)
 *
 * `/agents/proposals` renders this per queued row. The process canvas renders
 * it per proposal of a run parked on a HUMAN_CHECKPOINT, so a reviewer can
 * decide without leaving the map. They are different surfaces with different
 * chrome and the SAME approve control, because the plan's constraint is "no
 * second approval path" and a second copy of this file would be exactly that
 * - the structural invariant below holds only as long as there is one place it
 * is written down.
 *
 * ## The invariant this component exists to make structural
 *
 * `approveAction` is a slot, and it is rendered from EXACTLY ONE place in this
 * file: inside the branch that has just rendered a diff body. Every other
 * branch renders `approveBlocked` instead. That is deliberate and it is the
 * whole point of the component's shape.
 *
 * The alternative - an approve button in the card header beside a diff that may
 * or may not have rendered - is the failure restated: a reviewer reaches the
 * control without the evidence, the click still writes an audit row saying a
 * human approved it, and the queue has manufactured consent nobody gave. Under
 * volume that is not a hypothetical; it is how automation bias operates
 * (OWASP ASI09).
 *
 * So the button cannot be positioned beside an unrendered diff, because it is
 * not a sibling of the diff - it is a child of it.
 *
 * ## "Nothing changed" and "we could not work out what changed" are different
 *
 * They get different testids, different copy, different tone, and - the part
 * that matters - different answers from `isDiffReviewable`. A NO_CHANGES
 * proposal is a computed, truthful answer and stays approvable (approving it is
 * a no-op; rejecting it is usually what a reviewer wants). TARGET_MISSING and
 * PAYLOAD_UNREADABLE are not answers, so approval is withdrawn entirely.
 *
 * ## "This release does not approve this kind" is a third thing (#5053)
 *
 * KIND_NOT_APPROVABLE is a well-formed row of a kind this release reads but
 * does not approve - typically written by a newer container mid-rollout. It is
 * neither "nothing changed" nor "could not be worked out", so it gets its own
 * heading, badge and sentence: telling the reviewer the content is broken and
 * to reject it would be false. Approval is withheld; reject stays available.
 */
export function ProposalDiffPanel({
    proposalId,
    diff,
    approveAction,
}: {
    proposalId: string;
    diff: ProposalDiff;
    /** The approve control. Rendered ONLY where a diff body has been rendered. */
    approveAction: React.ReactNode;
}) {
    const t = useTranslations('agents');
    const reviewable = isDiffReviewable(diff);
    const kindWithheld = diff.status === 'KIND_NOT_APPROVABLE';

    return (
        <div
            data-testid={`proposal-diff-${proposalId}`}
            data-diff-status={diff.status}
            className="space-y-default"
        >
            <div className="flex items-center gap-tight">
                <span className="text-sm font-medium text-content-default">
                    {kindWithheld
                        ? t('proposals.diff.kindNotApprovableHeading')
                        : diff.status === 'CREATE'
                          ? t('proposals.diff.createHeading')
                          : t('proposals.diff.updateHeading')}
                </span>
                {diff.status === 'NO_CHANGES' && (
                    <StatusBadge variant="warning">{t('proposals.diff.noChangesBadge')}</StatusBadge>
                )}
                {!reviewable && (
                    <StatusBadge variant={kindWithheld ? 'warning' : 'error'}>
                        {kindWithheld
                            ? t('proposals.diff.kindNotApprovableBadge')
                            : t('proposals.diff.blockedBadge')}
                    </StatusBadge>
                )}
            </div>

            {kindWithheld ? (
                <div
                    data-testid={`proposal-diff-withheld-${proposalId}`}
                    data-reason={diff.status}
                    className="rounded border border-border-subtle bg-bg-subtle p-3 text-sm"
                >
                    <p className="font-medium text-content-warning">
                        {t('proposals.diff.kindNotApprovableTitle')}
                    </p>
                    <p className="text-content-muted">{t('proposals.diff.reasonKindNotApprovable')}</p>
                </div>
            ) : diff.status === 'PAYLOAD_UNREADABLE' ? (
                <UncomputableNotice
                    proposalId={proposalId}
                    reason={diff.status}
                    title={t('proposals.diff.uncomputableTitle')}
                    body={t('proposals.diff.reasonPayloadUnreadable')}
                />
            ) : diff.status === 'TARGET_MISSING' ? (
                <>
                    <UncomputableNotice
                        proposalId={proposalId}
                        reason={diff.status}
                        title={t('proposals.diff.uncomputableTitle')}
                        body={t('proposals.diff.reasonTargetMissing')}
                    />
                    {/*
                      The proposed values are still listed, under the refusal and
                      never beside a before-column: an operator triaging this
                      needs to see WHAT was proposed against the record that
                      vanished. Rendering them as a two-column diff would read as
                      "this creates all of these", which is the wrong story.
                    */}
                    <ProposedOnlyList proposalId={proposalId} diff={diff} variant="orphaned" />
                </>
            ) : diff.status === 'CREATE' && diff.processMap ? (
                // A process map is reviewed as its numbered steps and arrows,
                // not as two text fields (#5053). The preview carries the name
                // and description `fields` would have listed.
                <ProcessMapProposalPreview proposalId={proposalId} preview={diff.processMap} />
            ) : diff.status === 'CREATE' && diff.evidenceFile ? (
                // An evidence file is reviewed as the file approval uploads,
                // beside its title, hash and controls (code execution, Step 5).
                <>
                    <ProposedOnlyList proposalId={proposalId} diff={diff} variant="create" />
                    <CodeFileView
                        runId={diff.evidenceFile.runId}
                        artefactId={diff.evidenceFile.artefactId}
                        fileName={diff.evidenceFile.fileName}
                        display={diff.evidenceFile.display}
                        showRunLink
                    />
                </>
            ) : diff.status === 'CREATE' && diff.modulePreview ? (
                // The module's own drawing (7.1a), over the same fields in plain
                // lines, which stand in for as long as it is not there.
                <ModuleProposalPreview
                    preview={diff.modulePreview}
                    fallback={<ProposedOnlyList proposalId={proposalId} diff={diff} variant="create" />}
                />
            ) : diff.status === 'CREATE' ? (
                <ProposedOnlyList proposalId={proposalId} diff={diff} variant="create" />
            ) : (
                <>
                    {diff.status === 'NO_CHANGES' && (
                        <div
                            data-testid={`proposal-diff-nochanges-${proposalId}`}
                            className="rounded border border-border-subtle bg-bg-subtle p-3 text-sm"
                        >
                            <p className="font-medium text-content-warning">
                                {t('proposals.diff.noChangesTitle')}
                            </p>
                            <p className="text-content-muted">{t('proposals.diff.noChangesBody')}</p>
                        </div>
                    )}
                    <BeforeAfterList proposalId={proposalId} diff={diff} />
                </>
            )}

            {reviewable && diff.approvalNote && (
                <p
                    data-testid={`proposal-approval-note-${proposalId}`}
                    className="rounded border border-border-subtle bg-bg-subtle p-3 text-sm text-content-default"
                >
                    {t(`proposals.approvalNote.${diff.approvalNote}`)}
                </p>
            )}

            <div
                data-testid={`proposal-actions-${proposalId}`}
                className="flex items-center justify-end gap-tight border-t border-border-subtle pt-default"
            >
                {reviewable ? (
                    approveAction
                ) : (
                    <span
                        data-testid={`proposal-blocked-${proposalId}`}
                        className="text-xs text-content-error"
                    >
                        {kindWithheld
                            ? t('proposals.diff.approveBlockedKind')
                            : t('proposals.diff.approveBlocked')}
                    </span>
                )}
            </div>
        </div>
    );
}

function UncomputableNotice({
    proposalId,
    reason,
    title,
    body,
}: {
    proposalId: string;
    reason: string;
    title: string;
    body: string;
}) {
    return (
        <div
            data-testid={`proposal-diff-uncomputable-${proposalId}`}
            data-reason={reason}
            className="rounded border border-border-emphasis bg-bg-subtle p-3 text-sm"
        >
            <p className="font-medium text-content-error">{title}</p>
            <p className="text-content-muted">{body}</p>
        </div>
    );
}

/**
 * A one-column rendering: field -> proposed value, with no before-column at
 * all. Used for a CREATE (there is no prior state) and for an orphaned UPDATE
 * (there is prior state, but we could not read it). The absent column is the
 * honest signal in both cases.
 */
function ProposedOnlyList({
    proposalId,
    diff,
    variant,
}: {
    proposalId: string;
    diff: ProposalDiff;
    variant: 'create' | 'orphaned';
}) {
    const t = useTranslations('agents');
    const fieldLabel = useFieldLabel();
    const fieldValue = useFieldValue();
    return (
        <ul
            data-testid={`proposal-diff-content-${proposalId}`}
            data-variant={variant}
            className="space-y-tight"
        >
            {diff.fields.map((f) => (
                <ShadedRow as="li" padding="sm"
                    key={f.field}
                    data-testid={`proposal-diff-field-${proposalId}-${f.field}`}
                >
                    <span className="block text-xs font-medium text-content-subtle">{fieldLabel(f.field)}</span>
                    <span
                        data-testid={`proposal-diff-after-${proposalId}-${f.field}`}
                        className="block whitespace-pre-wrap break-words text-sm text-content-default"
                    >
                        {fieldValue(f.field, f.after) ?? t('proposals.diff.emptyValue')}
                    </span>
                </ShadedRow>
            ))}
        </ul>
    );
}

/** The two-column rendering: what the record says now, next to what it would say. */
function BeforeAfterList({ proposalId, diff }: { proposalId: string; diff: ProposalDiff }) {
    const t = useTranslations('agents');
    const fieldLabel = useFieldLabel();
    const fieldValue = useFieldValue();
    return (
        <ul
            data-testid={`proposal-diff-fields-${proposalId}`}
            className="space-y-tight"
        >
            {diff.fields.map((f) => (
                <li
                    key={f.field}
                    data-testid={`proposal-diff-field-${proposalId}-${f.field}`}
                    data-changed={f.changed ? 'true' : 'false'}
                    className={cn(
                        'rounded border p-2',
                        f.changed
                            ? 'border-border-emphasis bg-bg-subtle'
                            : // Quieter by its edge and ground alone: faded, its text fell
                              // under 4.5:1, and what stays is part of what is approved.
                              'border-border-subtle',
                    )}
                >
                    <span className="block text-xs font-medium text-content-subtle">
                        {fieldLabel(f.field)}
                        {!f.changed && ` · ${t('proposals.diff.unchanged')}`}
                    </span>
                    {/* One column that may shrink, so a word longer than a phone breaks instead of widening the page. */}
                    <div className="grid grid-cols-1 gap-tight sm:grid-cols-2">
                        <div>
                            <span className="block text-xs uppercase tracking-wide text-content-subtle">
                                {t('proposals.diff.beforeColumn')}
                            </span>
                            <span
                                data-testid={`proposal-diff-before-${proposalId}-${f.field}`}
                                className="block whitespace-pre-wrap break-words text-sm text-content-muted"
                            >
                                {fieldValue(f.field, f.before) ?? t('proposals.diff.emptyValue')}
                            </span>
                        </div>
                        <div>
                            <span className="block text-xs uppercase tracking-wide text-content-subtle">
                                {t('proposals.diff.afterColumn')}
                            </span>
                            <span
                                data-testid={`proposal-diff-after-${proposalId}-${f.field}`}
                                className="block whitespace-pre-wrap break-words text-sm text-content-default"
                            >
                                {fieldValue(f.field, f.after) ?? t('proposals.diff.emptyValue')}
                            </span>
                        </div>
                    </div>
                </li>
            ))}
        </ul>
    );
}
