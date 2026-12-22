'use client';

/**
 * One audit, in a side sheet over the Internal Audit list.
 *
 * Opened by a click on a list row, or by `?selected=<auditId>` on the page's
 * URL — the address the findings register's Source column and the calendar
 * link to. There is no `/audits/[id]` route; the sheet is that address.
 *
 * What it holds is what the master/detail pane beside the old card list held,
 * unchanged in behaviour: the status moves, the read-only notice for a
 * completed or cancelled audit, the audit's context, its checklist with the
 * result pickers, its evidence requests, its findings, and the Edit, Cancel
 * and new-finding dialogs. A checklist item's discussion opens in a sheet
 * nested over this one.
 *
 * The audit is component state, not an SWR entry: it is ONE record chosen by
 * click. The list's SWR key is passed in so the shared PUT revalidates the row
 * the write changed (status, counts) without this file knowing the key.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useTenantMutation } from '@/lib/hooks/use-tenant-mutation';
import type { CappedList } from '@/lib/list-backfill-cap';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { Button } from '@/components/ui/button';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { CardHeader } from '@/components/ui/card-header';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { LazyCommentThread } from '@/components/comments/LazyCommentThread';
import { useToast } from '@inflect/ui/components/ui/hooks/use-toast';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import {
    RECORDABLE_CHECKLIST_RESULTS,
    isChecklistResult,
    type ChecklistResultValue,
} from '@/lib/audit-checklist-results';
import {
    AUDIT_STATUS_MOVES,
    AUDIT_STATUS_VARIANT,
    CHECKLIST_RESULT_VARIANT,
    DEFAULT_STATUS_VARIANT,
    NO_STATUS_MOVES,
} from './_lib/status-variants';
import { auditWriteErrorFrom, auditWriteFailureMessage } from './_lib/audit-write-error';
import { checklistPromptText } from './_lib/checklist-prompt';
import { buildAuditStatusLabels } from './filter-defs';
import { NewFindingModal } from './NewFindingModal';
import { EditAuditModal } from './EditAuditModal';

/**
 * The audit's evidence requests (#6039), loaded when an audit is open: the
 * request form brings the date and people pickers, which the list never
 * needs, so they stay out of the page's first load.
 */
const AuditRequestsPanel = dynamic(
    () => import('./requests/_components/AuditRequestsPanel').then((m) => m.AuditRequestsPanel),
    { ssr: false },
);

// getAudit → AuditRepository.getById (full Audit + ordered checklist + findings).
interface AuditChecklistItemRow {
    id: string;
    prompt: string;
    result: string;
    notes: string | null;
    /** Its discussion threads (#6037), for the Comments button. */
    commentCount?: number;
}
interface AuditFindingRow {
    id: string;
    title: string;
    severity: string;
}
export interface AuditDetail {
    id: string;
    title: string;
    status: string;
    auditScope: string | null;
    /** Free text collected at creation; shown in the sheet and editable. */
    auditors?: string | null;
    // Editable metadata — carried so `<EditAuditModal>` can seed from the
    // audit already on screen instead of re-fetching it.
    criteria?: string | null;
    schedule?: string | null;
    departments?: string | null;
    frameworkKey?: string | null;
    auditCycleId?: string | null;
    checklist: AuditChecklistItemRow[];
    /** Absent for a reader without `findings.view`. */
    findings?: AuditFindingRow[];
}

/**
 * A finding's severity tone, the same as the findings register's (#4962), so
 * one finding never looks different on the two pages.
 */
const FINDING_SEVERITY_VARIANT: Record<string, StatusBadgeVariant> = {
    LOW: 'info',
    MEDIUM: 'warning',
    HIGH: 'error',
    CRITICAL: 'error',
};

export interface AuditDetailSheetProps {
    /** The audit to show; `null` closes the sheet. */
    auditId: string | null;
    onClose: () => void;
    tenantSlug: string;
    /** The list's SWR key — the shared PUT revalidates it after a write. */
    listKey: string;
    /** Cycle names, already read by the list (id → name). */
    cycleName: (id: string) => string | undefined;
    /** Framework names, already read by the list (key → name). */
    frameworkName: (key: string) => string;
    /** The coarse write tier: status moves, Edit, Cancel. */
    canWrite: boolean;
    /** The fieldwork floor (#6035): the checklist result pickers. */
    mayDoFieldwork: boolean;
    /** `findings.create` and the fieldwork floor: the Finding button. */
    mayRaiseFindings: boolean;
    /** A write landed; the list's counts may have moved. */
    onChanged: () => void;
}

export function AuditDetailSheet({
    auditId,
    onClose,
    tenantSlug,
    listKey,
    cycleName,
    frameworkName,
    canWrite,
    mayDoFieldwork,
    mayRaiseFindings,
    onChanged,
}: AuditDetailSheetProps) {
    const tx = useTranslations('audits');
    const tComments = useTranslations('comments');
    const tc = useContentText();
    const toast = useToast();
    const apiUrl = (path: string) => `/api/t/${tenantSlug}${path}`;

    const [selected, setSelected] = useState<AuditDetail | null>(null);
    const [isFindingOpen, setIsFindingOpen] = useState(false);
    const [isEditOpen, setIsEditOpen] = useState(false);
    const [isCancelOpen, setIsCancelOpen] = useState(false);
    // #6037 — the checklist item whose comments are open in the nested sheet.
    const [commentsItem, setCommentsItem] = useState<AuditChecklistItemRow | null>(null);

    // The latest audit asked for. Two quick clicks race: whichever response
    // arrives last used to win, so a slow first audit could replace the second
    // one the user chose (#4962). Only the latest request may fill the sheet.
    const latestLoad = useRef(0);
    const loadAudit = async (id: string) => {
        const seq = ++latestLoad.current;
        try {
            const res = await fetch(apiUrl(`/audits/${id}`));
            if (seq !== latestLoad.current) return;
            // #4 — a 500 envelope is not an audit.
            if (!res.ok) {
                toast.error(tx('detail.loadError'));
                return;
            }
            const audit = (await res.json()) as AuditDetail;
            if (seq !== latestLoad.current) return;
            setSelected(audit);
        } catch {
            if (seq === latestLoad.current) toast.error(tx('detail.loadError'));
        }
    };

    useEffect(() => {
        if (!auditId) {
            // A closed sheet forgets its audit, so reopening another never
            // flashes the previous one; a late answer for it is dropped.
            latestLoad.current++;
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setSelected(null);
            return;
        }
        if (selected?.id !== auditId) setSelected(null);
        void loadAudit(auditId);
        // loadAudit is re-created every render; the id is what decides a read.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [auditId]);

    /**
     * The audit PUT, once. Status, checklist results and the edit form all go
     * through it; `useTenantMutation` owns the request lifecycle and the LIST
     * revalidation, and the sheet's own optimistic status flip stays local.
     */
    const auditWrite = useTenantMutation<
        CappedList<unknown>,
        { auditId: string; body: Record<string, unknown> }
    >({
        key: listKey,
        mutationFn: async ({ auditId: id, body }) => {
            const res = await fetch(apiUrl(`/audits/${id}`), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            // The refusal's reason rides the error, so each caller can show it
            // instead of its own generic sentence.
            if (!res.ok) throw await auditWriteErrorFrom(res);
            return res.json().catch(() => null);
        },
    });

    const statusLabels = useMemo(
        () => buildAuditStatusLabels((k) => tx(k as Parameters<typeof tx>[0])),
        [tx],
    );
    const statusLabel = (status: string) =>
        (statusLabels as Record<string, string>)[status] ?? status;

    // The update carries the RESULT only. `notes` is left out, not sent as
    // `''`: the usecase writes any string note it receives and leaves an
    // absent one alone, and this page has no way to write a note.
    const updateChecklist = async (itemId: string, result: string) => {
        if (!selected) return;
        try {
            await auditWrite.trigger({
                auditId: selected.id,
                body: { checklistUpdates: [{ id: itemId, result }] },
            });
            toast.success(tx('detail.checklistSaved'));
            void loadAudit(selected.id);
        } catch (err) {
            toast.error(auditWriteFailureMessage(err, tx('detail.checklistError'), tx));
        }
    };

    // Flip the badge optimistically, and put it back when the PUT fails so it
    // never sticks on the unsaved value. Resolves to whether the write landed,
    // so the Cancel confirmation can stay open on a refusal.
    const updateAuditStatus = async (status: string): Promise<boolean> => {
        if (!selected) return false;
        const prevStatus = selected.status;
        setSelected((s) => (s ? { ...s, status } : s));
        try {
            await auditWrite.trigger({ auditId: selected.id, body: { status } });
            toast.success(tx('detail.statusChanged', { status: statusLabel(status) }));
            return true;
        } catch (err) {
            setSelected((s) => (s ? { ...s, status: prevStatus } : s));
            toast.error(auditWriteFailureMessage(err, tx('detail.statusError'), tx));
            return false;
        }
    };

    const backLabel = (status: 'PLANNED' | 'IN_PROGRESS') =>
        status === 'PLANNED' ? tx('detail.backToPlanned') : tx('detail.backToInProgress');

    const statusMoves = selected ? (AUDIT_STATUS_MOVES[selected.status] ?? NO_STATUS_MOVES) : NO_STATUS_MOVES;
    // A completed or cancelled audit is read-only (#4531): no Edit, no result
    // pickers, no new finding. Its status moves (Completed → In Progress) stay,
    // because reopening is how a completed audit is changed. The server holds
    // the same rule (`auditWriteRefusal`).
    const readOnly = selected ? isAuditReadOnly(selected.status) : false;
    const forwardStatus = statusMoves.forward;
    const backStatus = statusMoves.back;

    // Every stored result has a label (a missing one fails `tsc`), and the
    // picker offers only the results a person may record (#6035).
    const resultLabels = useMemo<Record<ChecklistResultValue, string>>(
        () => ({
            NOT_TESTED: tx('notTested'),
            PASS: tx('pass'),
            FAIL: tx('fail'),
            NOT_APPLICABLE: tx('notApplicable'),
        }),
        [tx],
    );
    const resultLabel = (result: string) => (isChecklistResult(result) ? resultLabels[result] : result);
    const resultOptions = useMemo<ComboboxOption[]>(
        () => RECORDABLE_CHECKLIST_RESULTS.map((value) => ({ value, label: resultLabels[value] })),
        [resultLabels],
    );
    // A stored result the picker does not offer is never handed to it as the
    // selection: the Combobox lists its selection among the options, which
    // would offer the value for picking. The trigger names it instead.
    const selectedResultOption = (result: string): ComboboxOption | null =>
        resultOptions.find((o) => o.value === result) ?? null;

    // The open audit's own cycle and framework, by name (#4962).
    const selectedCycleName = selected?.auditCycleId ? cycleName(selected.auditCycleId) : undefined;

    return (
        <>
            <Sheet
                open={auditId !== null}
                onOpenChange={(open) => {
                    if (!open) onClose();
                }}
                size="lg"
                title={selected?.title ?? tx('title')}
            >
                {selected ? (
                    <>
                        <Sheet.Header
                            title={selected.title}
                            description={
                                <StatusBadge
                                    variant={AUDIT_STATUS_VARIANT[selected.status] ?? DEFAULT_STATUS_VARIANT}
                                    id="audit-detail-status"
                                >
                                    {statusLabel(selected.status)}
                                </StatusBadge>
                            }
                        >
                            {/* One step forward, one step back, and Cancel while
                                the audit is not yet done (AUDIT_STATUS_MOVES). */}
                            {canWrite && (forwardStatus || backStatus || statusMoves.cancellable || !readOnly) && (
                                <div className="mt-2 flex flex-wrap gap-tight" id="audit-detail-actions">
                                    {forwardStatus && (
                                        <Button variant="secondary" size="sm" id="audit-status-forward-btn" onClick={() => updateAuditStatus(forwardStatus)}>
                                            {statusLabel(forwardStatus)}
                                        </Button>
                                    )}
                                    {backStatus && (
                                        <Button variant="ghost" size="sm" id="audit-status-back-btn" onClick={() => updateAuditStatus(backStatus)}>
                                            {backLabel(backStatus)}
                                        </Button>
                                    )}
                                    {statusMoves.cancellable && (
                                        <Button variant="ghost" size="sm" id="cancel-audit-btn" onClick={() => setIsCancelOpen(true)}>
                                            {tx('detail.cancelAudit')}
                                        </Button>
                                    )}
                                    {!readOnly && (
                                        <Button variant="ghost" size="sm" id="edit-audit-btn" onClick={() => setIsEditOpen(true)}>
                                            {tx('editModal.trigger')}
                                        </Button>
                                    )}
                                </div>
                            )}
                        </Sheet.Header>
                        <Sheet.Body>
                            <div className="space-y-section" data-testid="audit-detail">
                                {readOnly && (
                                    <InlineNotice variant="info" id="audit-read-only-notice">
                                        {tx(selected.status === 'CANCELLED' ? 'detail.readOnlyCancelled' : 'detail.readOnlyCompleted')}
                                    </InlineNotice>
                                )}

                                {(selected.auditScope ||
                                    selected.frameworkKey ||
                                    selectedCycleName ||
                                    selected.schedule ||
                                    selected.auditors) && (
                                    <div className="space-y-default">
                                        {selected.auditScope && (
                                            <p className="text-sm text-content-muted">{selected.auditScope}</p>
                                        )}
                                        {/* What the audit is against and when (#4962). */}
                                        {(selected.frameworkKey || selectedCycleName || selected.schedule) && (
                                            <dl className="grid grid-cols-[auto_1fr] gap-x-compact gap-y-1 text-sm" id="audit-context">
                                                {selected.frameworkKey && (
                                                    <>
                                                        <dt className="text-content-muted">{tx('newModal.framework')}</dt>
                                                        <dd className="text-content-default">{frameworkName(selected.frameworkKey)}</dd>
                                                    </>
                                                )}
                                                {selectedCycleName && (
                                                    <>
                                                        <dt className="text-content-muted">{tx('newModal.cycle')}</dt>
                                                        <dd className="text-content-default">{selectedCycleName}</dd>
                                                    </>
                                                )}
                                                {selected.schedule && (
                                                    <>
                                                        <dt className="text-content-muted">{tx('editModal.labelSchedule')}</dt>
                                                        <dd className="text-content-default">{formatDate(selected.schedule)}</dd>
                                                    </>
                                                )}
                                            </dl>
                                        )}
                                        {selected.auditors && (
                                            <dl className="flex flex-wrap gap-x-compact text-sm" id="audit-auditors">
                                                <dt className="text-content-muted">{tx('auditors')}</dt>
                                                <dd className="text-content-default">{selected.auditors}</dd>
                                            </dl>
                                        )}
                                    </div>
                                )}

                                <section className="space-y-tight" id="audit-checklist">
                                    <CardHeader
                                        title={`${tx('checklist')} (${selected.checklist?.length || 0})`}
                                    />
                                    {selected.checklist?.map((item) => (
                                        <ShadedRow key={item.id} className="flex flex-col sm:flex-row items-start gap-compact">
                                            {/* A read-only viewer, or a completed or cancelled
                                                audit, gets no picker: the badge at the row's end
                                                already states the result. */}
                                            {mayDoFieldwork && !readOnly && (
                                                <Combobox
                                                    hideSearch
                                                    options={resultOptions}
                                                    selected={selectedResultOption(item.result)}
                                                    placeholder={resultLabel(item.result)}
                                                    setSelected={(opt) => opt && updateChecklist(item.id, opt.value)}
                                                    matchTriggerWidth
                                                    // On `buttonProps`: the Combobox names its trigger from
                                                    // there and ignores a top-level `aria-label` (#4531).
                                                    buttonProps={{
                                                        className: 'w-full sm:w-auto text-xs',
                                                        'aria-label': tx('list.resultFor', { prompt: checklistPromptText(item.prompt, tc) }),
                                                    }}
                                                    caret
                                                />
                                            )}
                                            <div className="flex-1">
                                                <p className="text-sm text-content-default">{checklistPromptText(item.prompt, tc)}</p>
                                                {item.notes && <p className="text-xs text-content-subtle mt-1">{item.notes}</p>}
                                            </div>
                                            {/* The result restates the picker beside it, so it reads subtle. */}
                                            <StatusBadge tone="subtle" variant={isChecklistResult(item.result) ? CHECKLIST_RESULT_VARIANT[item.result] : DEFAULT_STATUS_VARIANT}>
                                                {resultLabel(item.result)}
                                            </StatusBadge>
                                            {/* #6037 — the item's discussion, in a nested sheet. */}
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                id={`checklist-comments-${item.id}`}
                                                onClick={() => setCommentsItem(item)}
                                            >
                                                {tComments('open', { count: item.commentCount ?? 0 })}
                                            </Button>
                                        </ShadedRow>
                                    ))}
                                </section>

                                <AuditRequestsPanel
                                    tenantSlug={tenantSlug}
                                    auditId={selected.id}
                                    readOnly={readOnly}
                                    mayDoFieldwork={mayDoFieldwork}
                                />

                                {(selected.findings || mayRaiseFindings) && (
                                <section className="space-y-tight" aria-labelledby="audit-findings-heading">
                                    <div className="flex items-center justify-between gap-compact">
                                        <Heading level={3} id="audit-findings-heading">
                                            {tx('findingsTab')}{selected.findings ? ` (${selected.findings.length})` : ''}
                                        </Heading>
                                        {mayRaiseFindings && !readOnly && (
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                icon={<Plus />}
                                                onClick={() => setIsFindingOpen(true)}
                                                id="new-audit-finding-btn"
                                            >
                                                {tx('findingModal.trigger')}
                                            </Button>
                                        )}
                                    </div>
                                    {selected.findings?.map((f) => (
                                        <ShadedRow key={f.id}>
                                            <div className="flex items-center justify-between gap-compact">
                                                {/* Opens the finding in the register (#4962),
                                                    which links back here by its source. */}
                                                <Link
                                                    href={`/t/${tenantSlug}/findings?finding=${f.id}`}
                                                    className="text-sm font-medium text-content-default underline-offset-2 hover:underline"
                                                    id={`audit-finding-link-${f.id}`}
                                                >
                                                    {tc(f.title)}
                                                </Link>
                                                {/* The severity's label, not the stored enum value. */}
                                                <StatusBadge variant={FINDING_SEVERITY_VARIANT[f.severity] ?? 'info'}>
                                                    {tx.has(`findingModal.severityOptions.${f.severity}`) ? tx(`findingModal.severityOptions.${f.severity}`) : f.severity}
                                                </StatusBadge>
                                            </div>
                                        </ShadedRow>
                                    ))}
                                </section>
                                )}
                            </div>
                        </Sheet.Body>
                    </>
                ) : (
                    <>
                        <Sheet.Header title={tx('loading')} />
                        <Sheet.Body>
                            <div className="space-y-default" aria-busy="true">
                                <Skeleton className="h-5 w-2/3" />
                                <Skeleton className="h-16 w-full" />
                                <Skeleton className="h-16 w-full" />
                            </div>
                        </Sheet.Body>
                    </>
                )}

                {/* #6037 — a checklist item's discussion. Closing it reloads the
                    audit, so the row's count follows what was posted. */}
                <Sheet
                    nested
                    open={commentsItem !== null}
                    onOpenChange={(open) => {
                        if (!open) {
                            setCommentsItem(null);
                            if (selected) void loadAudit(selected.id);
                        }
                    }}
                    size="md"
                    title={tComments('sheetTitle')}
                >
                    <Sheet.Header title={tComments('sheetTitle')} />
                    <Sheet.Body>
                        {commentsItem && (
                            <div className="space-y-default">
                                <p className="text-sm text-content-default">{checklistPromptText(commentsItem.prompt, tc)}</p>
                                <LazyCommentThread
                                    targetType="AUDIT_CHECKLIST_ITEM"
                                    targetId={commentsItem.id}
                                    idPrefix="checklist-item-comments"
                                />
                            </div>
                        )}
                    </Sheet.Body>
                </Sheet>
            </Sheet>

            {selected && (
                <NewFindingModal
                    open={isFindingOpen}
                    setOpen={setIsFindingOpen}
                    auditId={selected.id}
                    apiUrl={apiUrl}
                    onCreated={() => {
                        // #8 — reload the audit AND the list, so the row's
                        // finding count does not go stale.
                        void loadAudit(selected.id);
                        onChanged();
                    }}
                />
            )}

            {selected && (
                <ConfirmDialog
                    showModal={isCancelOpen}
                    setShowModal={setIsCancelOpen}
                    tone="warning"
                    title={tx('detail.cancelConfirm.title')}
                    description={tx('detail.cancelConfirm.description')}
                    confirmLabel={tx('detail.cancelConfirm.confirm')}
                    cancelLabel={tx('detail.cancelConfirm.keep')}
                    onConfirm={async () => {
                        // A refusal keeps the dialog open; its toast says why.
                        if (!(await updateAuditStatus('CANCELLED'))) {
                            throw new Error('audit_cancel_refused');
                        }
                    }}
                />
            )}

            {selected && (
                <EditAuditModal
                    open={isEditOpen}
                    setOpen={setIsEditOpen}
                    audit={selected}
                    // The same PUT the checklist and status writes go through,
                    // keyed on the list, so the row the edit changed revalidates.
                    save={(body) => auditWrite.trigger({ auditId: selected.id, body })}
                    onSaved={() => {
                        void loadAudit(selected.id);
                    }}
                />
            )}
        </>
    );
}
