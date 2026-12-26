'use client';

/**
 * B5 — Evidence detail sheet.
 *
 * Pre-B5 the evidence table had no way to drill into a single
 * record — every action (Submit, Approve, Reject) was inline on the
 * row, and the underlying detail fields (description, owner,
 * retention, related control) were invisible from the list.
 *
 * This sheet opens on row click. It shows the read-only evidence
 * detail + the existing approval-flow buttons (which call back to
 * the parent's `onReview` to keep the existing optimistic-update
 * mutation pipeline intact) + an "Edit" button that delegates to
 * the parent to mount the EditEvidenceModal.
 *
 * Mirrors the established controls drill-down surface (an `<AsidePanel>`
 * quick-view) so it reads as a sibling of that pattern.
 */
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { RejectReasonModal } from './RejectReasonModal';
import { EVIDENCE_STATUS_VARIANT, evidenceStatusLabel, evidenceTypeLabel, evidenceReviewActionLabel } from '@/components/evidence/evidence-labels';
import type { EditEvidenceInitial } from './EditEvidenceModal';
import { evidenceContentRole } from '@/lib/evidence-content';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { Sheet } from '@/components/ui/sheet';
import LinkedTasksPanel from '@/components/LinkedTasksPanel';
import { Button } from '@/components/ui/button';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { CopyText } from '@/components/ui/copy-text';
import { EntityPicker } from '@/components/ui/entity-picker';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import {
    FileTypeIcon,
    resolveFileTypeIcon,
} from '@/components/ui/file-type-icon';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { Pen2, Download, Xmark, ShieldAlert, CircleHalfDottedClock } from '@inflect/ui/components/ui/icons/glyphs';
import { isScanServable, isScanInfected } from '@/lib/evidence-scan';
import Link from 'next/link';
import { textLinkVariants } from '@/components/ui/typography';
import { normaliseHref } from '@/lib/security/safe-url';
import { useTenantHref, useTenantApiUrl } from '@/lib/tenant-context-provider';
import { ownerLabel } from '@/lib/evidence-owner-label';
import { formatBytes } from '@/lib/evidence-upload-limits';
import { mayDownloadEvidenceFile } from '@/lib/evidence-download-access';
import { apiErrorMessage } from '@/lib/api-error';
import { extractMutationError } from '@/lib/mutations';
import { ShadedRow } from '@/components/ui/shaded-row';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { LazyCommentThread } from '@/components/comments/LazyCommentThread';

// formatBytes now comes from @/lib/evidence-upload-limits. Its comment used
// to say it mirrored FileDropzone's local helper — which it did, and a third
// copy in EvidenceAddForm had already drifted away from both.

// This copy omitted PENDING_UPLOAD and fell through to 'neutral', so an
// in-flight row badged differently here than in the list. Now shared.

export interface EvidenceDetailSheetProps {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    /** The clicked row id; `null` while the sheet is closed. */
    evidenceId: string | null;
    /** Tenant slug — needed for the control link picker. */
    tenantSlug: string;
    /**
     * The coarse write tier — the tier that may download a file linked to no
     * control.
     */
    canWrite: boolean;
    /**
     * The link picker and the unlink cross. Both routes require
     * `controls.edit`, which a custom role on a write-tier base can lack, so
     * the parent passes the coarse tier AND that grant. Defaults to `canWrite`.
     */
    canEditControlLinks?: boolean;
    /**
     * Edit and Submit — `updateEvidence` and the SUBMITTED review assert the
     * custom-role `evidence.edit` grant, which a custom role on a write-tier
     * base can lack. Defaults to `canWrite`.
     */
    canEdit?: boolean;
    /** The custom-role `evidence.download` grant, which the route asserts. */
    canDownload?: boolean;
    /**
     * The linked-tasks panel's CREATE affordance — `tasks.create`, which is
     * what its POST is gated on. Separate from the key below because the two
     * are separately grantable and the panel offered both on the coarse tier
     * alone (#4415). Defaults to `canWrite`.
     */
    canCreateTasks?: boolean;
    /**
     * The linked-tasks panel's row selection, which is what reveals the bulk
     * actions — `tasks.edit`. Defaults to `canWrite`.
     */
    canEditTasks?: boolean;
    canAdmin: boolean;
    /** Open the edit modal for the loaded evidence. */
    onEdit: (evidence: EditEvidenceInitial) => void;
    /**
     * Existing parent review pipeline — re-uses the optimistic mutation.
     * `comment` carries a rejection reason (required for REJECTED, threaded
     * from the reject-reason modal); omitted for SUBMITTED / APPROVED.
     * `reviewMarker` names the content the sheet showed (APPROVED / REJECTED).
     */
    onReview: (
        id: string,
        action: 'SUBMITTED' | 'APPROVED' | 'REJECTED',
        comment?: string,
        reviewMarker?: string,
    ) => void;
}

/** Linked FileRecord metadata (EP-2 — powers preview + metadata block). */
interface EvidenceFileRecord {
    id: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    retentionUntil: string | null;
    // R5-P2 #1 — AV verdict, so the sheet can badge the state and refuse to
    // auto-<img>/<object> an infected/unscanned file with no user action.
    scanStatus?: string | null;
    scannedAt?: string | null;
}

/** One EvidenceReview row for the history timeline. */
interface EvidenceReviewRow {
    id: string;
    action: string;
    comment: string | null;
    createdAt: string;
    reviewer?: { name: string | null; email: string | null } | null;
}

interface EvidenceDetailPayload {
    id: string;
    title: string;
    /**
     * The note body (TEXT) / target URL (LINK) / storage pathKey (FILE).
     * The sheet previously read a `description` field that does not exist
     * on the model, so the body block could never render. See
     * @/lib/evidence-content for what this holds per type.
     */
    content: string | null;
    type: string;
    status: string;
    /** Names the content shown here; a review sends it back. */
    reviewMarker?: string;
    fileName: string | null;
    fileSize: number | null;
    fileRecordId: string | null;
    nextReviewDate: string | null;
    retentionUntil: string | null;
    expiredAt: string | null;
    /** Archived evidence's file is refused by the download route. */
    isArchived?: boolean;
    reviewCycle: string | null;
    owner: string | null;
    ownerUserId: string | null;
    ownerUser?: { id: string; name: string | null; email: string | null } | null;
    /** EP-3 — persisted classification. */
    category: string | null;
    /** #5018 — what the evidence shows; plain text. */
    description?: string | null;
    /** B8 follow-up — folder label (null = unfoldered). */
    folder: string | null;
    /** Tags — the second organisation dimension beside `folder`. */
    tags?: Array<{ id: string; tag: string }>;
    /** Risks this evidence is attached to (many-to-many). */
    evidenceRiskLinks?: Array<{
        id: string;
        riskId: string;
        risk: { id: string; key: string | null; title: string };
    }>;
    /** Assets this evidence is attached to (many-to-many). */
    evidenceAssetLinks?: Array<{
        id: string;
        assetId: string;
        asset: { id: string; key: string | null; name: string };
    }>;
    /** Set when the record's file is an agent recertification's and the viewer may not read it. */
    fileWithheld?: boolean;
    /** #6038 — how many audit evidence requests it answers (download gate). */
    _count?: { evidenceRequestLinks?: number };
    /** EP-3 — the controls this evidence satisfies (many-to-many). */
    evidenceControlLinks: Array<{
        id: string;
        controlId: string;
        control: {
            id: string;
            name: string;
            annexId?: string | null;
            code?: string | null;
        };
    }>;
    taskId: string | null;
    /** Source task / risk / asset — set when uploaded from that entity. */
    task?: { id: string; key: string | null; title: string } | null;
    riskId: string | null;
    risk?: { id: string; key: string | null; title: string } | null;
    assetId: string | null;
    asset?: { id: string; key: string | null; name: string } | null;
    createdAt: string;
    updatedAt: string;
    /** EP-2 — linked file metadata (name/size/MIME/SHA-256 + retention). */
    fileRecord?: EvidenceFileRecord | null;
    /** EP-2 — review-history rows (newest first), reviewer name/email joined. */
    reviews?: EvidenceReviewRow[];
    /** SP-3 — present when imported from SharePoint. */
    sharePoint?: { sourceUrl: string; lastSyncedAt: string | null; syncStatus: string } | null;
}

export function EvidenceDetailSheet({
    open,
    setOpen,
    evidenceId,
    tenantSlug,
    canWrite,
    canEditControlLinks = canWrite,
    canEdit = canWrite,
    canDownload = true,
    canCreateTasks = canWrite,
    canEditTasks = canWrite,
    canAdmin,
    onEdit,
    onReview,
}: EvidenceDetailSheetProps) {
    const t = useTranslations('evidence');
    const tc = useContentText();
    const toast = useToast();
    const tenantHref = useTenantHref();
    const tenantApiUrl = useTenantApiUrl();
    const triggerUndoToast = useToastWithUndo();
    // ep1 review gate — required-reason prompt for the sheet's Reject.
    const [rejectOpen, setRejectOpen] = useState(false);
    // EP-3 — control link picker state.
    const [linkControlId, setLinkControlId] = useState('');
    const [linking, setLinking] = useState(false);
    const [linkError, setLinkError] = useState<string | null>(null);

    const detailQuery = useTenantSWR<EvidenceDetailPayload>(
        open && evidenceId ? CACHE_KEYS.evidence.detail(evidenceId) : null,
    );

    const evidence = detailQuery.data;
    const { mutate: mutateDetail } = detailQuery;
    // `downloadEvidenceFile`'s record gates. The preview reads the same
    // route, so it is gated with the download rather than left to 403.
    const downloadAllowed = evidence && !evidence.fileWithheld
        ? mayDownloadEvidenceFile(
              {
                  isArchived: evidence.isArchived,
                  controlLinkCount: (evidence.evidenceControlLinks ?? []).length,
                  requestLinkCount: evidence._count?.evidenceRequestLinks ?? 0,
              },
              { canWrite, canDownload },
          )
        : false;
    // What `content` means for this row — note / url / internal pathKey.
    const contentRole = evidenceContentRole(evidence?.type);

    // EP-3 — unlink a control (Epic 67 undo-toast: optimistic remove +
    // 5s deferred DELETE + undo). The evidence row survives.
    const handleUnlinkControl = (controlId: string) => {
        if (!evidence) return;
        const previous = evidence;
        // Optimistic remove so the row vanishes immediately.
        void mutateDetail(
            (cur) =>
                cur
                    ? {
                          ...cur,
                          evidenceControlLinks: (cur.evidenceControlLinks ?? []).filter(
                              (l) => l.controlId !== controlId,
                          ),
                      }
                    : cur,
            { revalidate: false },
        );
        triggerUndoToast({
            message: t('detail.controlUnlinked'),
            undoMessage: t('detail.undo'),
            action: async () => {
                const res = await fetch(
                    tenantApiUrl(
                        `/evidence/${previous.id}/controls/${controlId}`,
                    ),
                    { method: 'DELETE' },
                );
                if (!res.ok) {
                    const err = await res.json().catch(() => null);
                    throw new Error(apiErrorMessage(err, t('detail.unlinkFailed')));
                }
                await mutateDetail();
            },
            undoAction: () => {
                void mutateDetail(previous, { revalidate: false });
            },
            onError: (err) => {
                // The control comes back AND the user is told why — restoring
                // it silently read as the unlink having been undone.
                void mutateDetail(previous, { revalidate: false });
                toast.error(err instanceof Error ? err.message : t('detail.unlinkFailed'));
            },
        });
    };

    // EP-3 — link a new control. Idempotent POST, then revalidate.
    const handleLinkControl = async () => {
        if (!evidence || !linkControlId) return;
        setLinking(true);
        setLinkError(null);
        try {
            const res = await fetch(
                tenantApiUrl(`/evidence/${evidence.id}/controls`),
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ controlId: linkControlId }),
                },
            );
            if (!res.ok) {
                // The server's reason (e.g. a control from another tenant);
                // the generic sentence only when it gave none.
                const err = await res.json().catch(() => null);
                setLinkError(apiErrorMessage(err, t('detail.linkControlFailed')));
                return;
            }
            setLinkControlId('');
            await mutateDetail();
        } catch {
            setLinkError(t('detail.linkControlFailed'));
        } finally {
            setLinking(false);
        }
    };

    const metaRows = useMemo(() => {
        if (!evidence) return [];
        const rows: Array<{ label: string; value: React.ReactNode }> = [];
        rows.push({ label: t('detail.metaType'), value: evidenceTypeLabel(evidence.type, t) });
        // Resolved owner — the assigned USER, falling back to the legacy
        // free-text column. This rendered `evidence.owner` alone, so an owner
        // set through the edit modal's picker (which writes `ownerUserId`)
        // never appeared here.
        const owner = ownerLabel(evidence);
        if (owner) rows.push({ label: t('detail.metaOwner'), value: owner });
        if (evidence.category) {
            rows.push({ label: t('detail.metaCategory'), value: evidence.category });
        }
        if (evidence.description) {
            // Plain text, rendered as text: React escapes it, and the
            // whitespace class keeps the author's line breaks.
            rows.push({
                label: t('detail.metaDescription'),
                value: <span className="whitespace-pre-wrap" data-testid="evidence-detail-description">{evidence.description}</span>,
            });
        }
        if (evidence.task) {
            // Back-reference — which task this evidence was uploaded from.
            rows.push({
                label: t('detail.fromTask'),
                value: (
                    <Link
                        href={tenantHref(`/tasks/${evidence.task.id}`)}
                        className={textLinkVariants({ tone: 'link' })}
                    >
                        {evidence.task.key ? `${evidence.task.key} — ` : ''}
                        {tc(evidence.task.title)}
                    </Link>
                ),
            });
        }
        if (evidence.risk) {
            rows.push({
                label: t('detail.fromRisk'),
                value: (
                    <Link
                        href={tenantHref(`/risks/${evidence.risk.id}`)}
                        className={textLinkVariants({ tone: 'link' })}
                    >
                        {evidence.risk.key ? `${evidence.risk.key} — ` : ''}
                        {tc(evidence.risk.title)}
                    </Link>
                ),
            });
        }
        if (evidence.asset) {
            rows.push({
                label: t('detail.fromAsset'),
                value: (
                    <Link
                        href={tenantHref(`/assets/${evidence.asset.id}`)}
                        className={textLinkVariants({ tone: 'link' })}
                    >
                        {evidence.asset.key ? `${evidence.asset.key} — ` : ''}
                        {evidence.asset.name}
                    </Link>
                ),
            });
        }
        if (evidence.nextReviewDate) {
            rows.push({
                label: t('detail.nextReview'),
                value: formatDate(new Date(evidence.nextReviewDate)),
            });
        }
        rows.push({
            label: t('detail.updated'),
            value: formatDate(new Date(evidence.updatedAt)),
        });
        if (evidence.sharePoint?.sourceUrl) {
            rows.push({
                label: t('detail.source'),
                value: (
                    <a
                        href={evidence.sharePoint.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-content-link"
                    >
                        {t('detail.viewInSharePoint')}
                    </a>
                ),
            });
        }
        return rows;
    }, [evidence, tenantHref, t, tc]);

    return (
        <Sheet
            open={open}
            onOpenChange={setOpen}
            size="md"
            title={evidence?.title ?? t('detail.sheetTitle')}
        >
            {/* The error branch comes FIRST. A failed first load leaves
                `evidence` undefined, so a loading-first check (`isLoading ||
                !evidence`) always won and a `?ev=` link to a deleted record
                showed "Loading…" for ever. */}
            {detailQuery.error ? (
                <>
                    <Sheet.Header title={t('detail.errorTitle')} />
                    <Sheet.Body>
                        <div
                            className="rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error"
                            role="alert"
                            data-testid="evidence-sheet-error"
                        >
                            {extractMutationError(detailQuery.error, t('detail.loadFailed'))}
                        </div>
                    </Sheet.Body>
                </>
            ) : detailQuery.isLoading || !evidence ? (
                <>
                    <Sheet.Header title={t('detail.loadingTitle')} />
                    <Sheet.Body>
                        <div className="flex h-40 items-center justify-center text-sm text-content-muted">
                            {t('detail.loadingBody')}
                        </div>
                    </Sheet.Body>
                </>
            ) : (
                <>
                    <Sheet.Header title={evidence.title} />
                    <Sheet.Body>
                        <div className="space-y-default">
                            <div className="flex items-center gap-tight">
                                <StatusBadge
                                    variant={
                                        EVIDENCE_STATUS_VARIANT[evidence.status] ??
                                        'neutral'
                                    }
                                    id="evidence-sheet-status"
                                >
                                    {evidenceStatusLabel(evidence.status, t)}
                                </StatusBadge>
                            </div>

                            {/* EP-2 — inline file preview (image / PDF /
                                icon fallback), reusing the shared file-type
                                resolver. Uses the existing tenant-scoped
                                download route as the source URL, asked as a
                                PREVIEW: it loads with no click, so it is
                                recorded as EVIDENCE_PREVIEWED rather than as
                                a download (#4277). */}
                            <EvidenceFilePreview
                                evidence={evidence}
                                fileUrl={
                                    evidence.fileRecordId && downloadAllowed
                                        ? tenantApiUrl(
                                              `/evidence/files/${evidence.fileRecordId}/download?purpose=preview`,
                                          )
                                        : null
                                }
                                t={t}
                            />

                            {/* Download affordance — R5-P2 #1: gated on the AV
                                scan verdict so an infected/pending file shows its
                                state instead of a link that 404/403s. */}
                            {evidence.fileRecordId && !downloadAllowed && (
                                // The route would refuse — say why instead of
                                // offering a download that fails silently.
                                <p
                                    className="text-sm text-content-muted"
                                    id="evidence-sheet-download-refused"
                                >
                                    {!canDownload
                                        ? t('detail.downloadNotGranted')
                                        : evidence.fileWithheld
                                        ? t('detail.downloadAgentCampaign')
                                        : evidence.isArchived
                                          ? t('detail.downloadArchived')
                                          : t('detail.downloadNeedsControl')}
                                </p>
                            )}
                            {evidence.fileRecordId && downloadAllowed && (
                                isScanServable(evidence.fileRecord?.scanStatus) ? (
                                    <a
                                        href={tenantApiUrl(
                                            `/evidence/files/${evidence.fileRecordId}/download`,
                                        )}
                                        download
                                        className="inline-flex items-center gap-tight rounded-md border border-border-default bg-bg-default px-3 py-1.5 text-sm font-medium text-content-emphasis transition-colors hover:bg-bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        id="evidence-sheet-download-btn"
                                    >
                                        <Download className="size-4" />
                                        {t('detail.download')}
                                    </a>
                                ) : (
                                    <span
                                        className={`inline-flex items-center gap-tight rounded-md border px-3 py-1.5 text-sm font-medium ${isScanInfected(evidence.fileRecord?.scanStatus) ? 'border-border-error text-content-error' : 'border-border-default text-content-subtle'}`}
                                        id="evidence-sheet-scan-state"
                                    >
                                        {isScanInfected(evidence.fileRecord?.scanStatus)
                                            ? <><ShieldAlert className="size-4" />{t('scan.infected')}</>
                                            : <><CircleHalfDottedClock className="size-4 animate-pulse" />{t('scan.pending')}</>}
                                    </span>
                                )
                            )}

                            {metaRows.length > 0 && (
                                <dl className="grid grid-cols-1 gap-1">
                                    {metaRows.map((row) => (
                                        <div
                                            key={row.label}
                                            className="flex items-baseline justify-between gap-default text-sm"
                                        >
                                            <dt className="text-content-muted">
                                                {row.label}
                                            </dt>
                                            <dd className="text-content-default text-right">
                                                {row.value}
                                            </dd>
                                        </div>
                                    ))}
                                </dl>
                            )}

                            {/* EP-3 — where-used: the controls this
                                evidence satisfies. Each row links to the
                                control + carries an unlink affordance
                                (undo-toast). A picker + Link button adds a
                                new control link. */}
                            <div
                                className="space-y-tight"
                                data-testid="evidence-sheet-controls"
                            >
                                <p className="text-xs font-medium uppercase tracking-widest text-content-subtle">
                                    {t('detail.usedByControls', {
                                        count: (evidence.evidenceControlLinks ?? []).length,
                                    })}
                                </p>
                                {(evidence.evidenceControlLinks ?? []).length === 0 ? (
                                    <p className="text-sm text-content-muted">
                                        {t('detail.noControlsLinked')}
                                    </p>
                                ) : (
                                    <ul className="space-y-tight">
                                        {(evidence.evidenceControlLinks ?? []).map((l) => {
                                            const prefix =
                                                l.control.annexId ||
                                                l.control.code ||
                                                '';
                                            return (
                                                <li
                                                    key={l.id}
                                                    className="flex items-center justify-between gap-default"
                                                >
                                                    <Link
                                                        href={tenantHref(
                                                            `/controls/${l.controlId}`,
                                                        )}
                                                        className={textLinkVariants({
                                                            tone: 'link',
                                                        })}
                                                    >
                                                        {prefix
                                                            ? `${prefix}: ${tc(l.control.name)}`
                                                            : tc(l.control.name)}
                                                    </Link>
                                                    {canEditControlLinks && (
                                                        <button
                                                            type="button"
                                                            aria-label={t(
                                                                'detail.unlinkControl',
                                                            )}
                                                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-content-muted transition-colors hover:bg-bg-muted hover:text-content-error focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                            id={`unlink-control-${l.controlId}`}
                                                            onClick={() =>
                                                                handleUnlinkControl(
                                                                    l.controlId,
                                                                )
                                                            }
                                                        >
                                                            <Xmark className="size-3.5" />
                                                        </button>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                                {canEditControlLinks && (
                                    <div className="flex items-end gap-tight pt-tight">
                                        <div className="min-w-0 flex-1">
                                            <EntityPicker
                                                id="evidence-link-control-input"
                                                tenantSlug={tenantSlug}
                                                entityType="CONTROL"
                                                value={linkControlId}
                                                onChange={setLinkControlId}
                                                placeholder={t(
                                                    'detail.linkControlPlaceholder',
                                                )}
                                                testId="evidence-link-control-picker"
                                            />
                                        </div>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            id="evidence-link-control-btn"
                                            disabled={!linkControlId || linking}
                                            onClick={() =>
                                                void handleLinkControl()
                                            }
                                        >
                                            {linking
                                                ? t('detail.linking')
                                                : t('detail.linkControlButton')}
                                        </Button>
                                    </div>
                                )}
                                {linkError && (
                                    <p
                                        className="text-xs text-content-error"
                                        role="alert"
                                    >
                                        {linkError}
                                    </p>
                                )}
                            </div>

                            {/* The body. Rendered from `content`, which is
                                the note for TEXT and the URL for LINK — and
                                the internal storage pathKey for FILE, which
                                must NOT be shown. Labelled as the forms label
                                it (a note's "Content", a link's "Address"),
                                never "Description", which is the evidence's
                                own Description row above (#5764). */}
                            {evidence.content && contentRole !== 'internal' && (
                                <div className="space-y-tight">
                                    <p
                                        className="text-xs font-medium uppercase tracking-widest text-content-subtle"
                                        data-testid="evidence-sheet-content-label"
                                    >
                                        {contentRole === 'url' ? t('edit.addressLabel') : t('text.contentLabel')}
                                    </p>
                                    {/* A link opens only when its address is safe to
                                        follow (`normaliseHref`: never `javascript:`,
                                        `data:`, `vbscript:` or `file:`); otherwise
                                        the address is still shown, as text. */}
                                    {contentRole === 'url' && normaliseHref(evidence.content) ? (
                                        <a
                                            href={normaliseHref(evidence.content)!}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="text-sm text-content-link underline underline-offset-2 break-all"
                                            id="evidence-sheet-link-target"
                                        >
                                            {evidence.content}
                                        </a>
                                    ) : contentRole === 'url' ? (
                                        <p
                                            className="text-sm text-content-default break-all"
                                            id="evidence-sheet-link-unsafe"
                                        >
                                            {evidence.content}
                                        </p>
                                    ) : (
                                        <p
                                            className="text-sm text-content-default whitespace-pre-wrap"
                                            data-testid="evidence-sheet-content"
                                        >
                                            {evidence.content}
                                        </p>
                                    )}
                                </div>
                            )}

                            {/* Where-used footprint. One artifact now
                                reuses across controls, risks AND assets, so
                                the sheet reports all three rather than a
                                single "uploaded from" source. */}
                            <div className="space-y-tight" data-testid="evidence-footprint">
                                <p className="text-xs font-medium uppercase tracking-widest text-content-subtle">
                                    {t('detail.usedByLabel')}
                                </p>
                                <p className="text-sm text-content-default">
                                    {t('detail.usedBySummary', {
                                        controls: evidence.evidenceControlLinks?.length ?? 0,
                                        risks: evidence.evidenceRiskLinks?.length ?? 0,
                                        assets: evidence.evidenceAssetLinks?.length ?? 0,
                                    })}
                                </p>
                            </div>

                            {(evidence.tags?.length ?? 0) > 0 && (
                                <div className="space-y-tight" data-testid="evidence-tags">
                                    <p className="text-xs font-medium uppercase tracking-widest text-content-subtle">
                                        {t('detail.tagsLabel')}
                                    </p>
                                    <div className="flex flex-wrap gap-tight">
                                        {(evidence.tags ?? []).map((tg) => (
                                            <StatusBadge
                                                key={tg.id}
                                                variant="info"
                                                tone="subtle"
                                                data-testid={`evidence-tag-${tg.tag}`}
                                            >
                                                {tg.tag}
                                            </StatusBadge>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* EP-2 — file metadata block (filename, size,
                                MIME, SHA-256, retention/expiry, next review). */}
                            <EvidenceFileMetadata evidence={evidence} t={t} />

                            {/* File-version lineage. `replaceEvidenceFile`
                                has always written the chain; until now
                                nothing read it, so a replaced file looked
                                like it had simply changed and v1 was
                                unreachable. */}
                            {evidence.fileRecordId && (
                                <EvidenceFileVersions
                                    evidenceId={evidence.id}
                                    open={open}
                                    t={t}
                                    tenantApiUrl={tenantApiUrl}
                                    downloadAllowed={downloadAllowed}
                                />
                            )}

                            {/* EP-2 — review-history timeline. Rows are
                                written on every transition but were invisible
                                until now. */}
                            <EvidenceReviewTimeline
                                reviews={evidence.reviews ?? []}
                                t={t}
                            />

                            {/* Linked tasks — evidence had no surface showing
                                the tasks raised against it, so a remediation
                                task reconciled back to this evidence was
                                invisible from the evidence side. This sheet is
                                evidence's detail surface, so the shared panel
                                mounts here (same component the control / risk /
                                asset / incident detail pages use). */}
                            {evidenceId && (
                                <LinkedTasksPanel
                                    apiBase={`/api/t/${tenantSlug}`}
                                    entityType="EVIDENCE"
                                    entityId={evidenceId}
                                    tenantHref={(p) => `/t/${tenantSlug}${p}`}
                                    canWrite={canWrite}
                                    // `tasks.create` and `tasks.edit`, which
                                    // the panel's two affordances ask
                                    // separately (#4415).
                                    canCreateTasks={canCreateTasks}
                                    canEditTasks={canEditTasks}
                                />
                            )}

                            {/* #6037 — discussion on the evidence. Commenting
                                never grants editing it. */}
                            {evidenceId && (
                                <LazyCommentThread targetType="EVIDENCE" targetId={evidenceId} idPrefix="evidence-comments" />
                            )}
                        </div>
                    </Sheet.Body>
                    <Sheet.Footer>
                        <div className="flex flex-wrap items-center gap-tight">
                            {canEdit && (
                                <Button
                                    variant="secondary"
                                    size="icon"
                                    onClick={() =>
                                        onEdit({
                                            id: evidence.id,
                                            title: evidence.title,
                                            content: evidence.content,
                                            ownerUserId: evidence.ownerUserId,
                                            // EP-3 — seed the multi-select
                                            // from the linked controls.
                                            controlLinks:
                                                (evidence.evidenceControlLinks ?? []).map(
                                                    (l) => ({
                                                        id: l.control.id,
                                                        name: l.control.name,
                                                        annexId:
                                                            l.control.annexId ??
                                                            null,
                                                        code:
                                                            l.control.code ?? null,
                                                    }),
                                                ),
                                            category: evidence.category,
                                            description: evidence.description ?? null,
                                            folder: evidence.folder ?? null,
                                            tags: (evidence.tags ?? []).map((tg) => tg.tag),
                                            retentionUntil: evidence.retentionUntil,
                                            type: evidence.type,
                                            fileRecordId: evidence.fileRecordId,
                                        })
                                    }
                                    id="evidence-sheet-edit-btn"
                                    aria-label={t('detail.editAria')}
                                >
                                    <Pen2 className="size-4" />
                                </Button>
                            )}
                            {/* Approval flow — existing parent mutation
                                runs the optimistic update + audit
                                emission; the sheet just routes the
                                button click back to the parent.

                                B5 primary-action discipline + modal
                                action-order rule:
                                  - Author-side corrections (Submit /
                                    Re-submit / Re-certify) render as
                                    `secondary`. They're rendered
                                    FIRST so the affirmative action
                                    on the SUBMITTED branch ends the
                                    JSX last.
                                  - Reviewer's destructive Reject
                                    sits before the approving CTA so
                                    the LAST button on every visible
                                    branch is the most-affirmative
                                    action (matches the modal-
                                    action-order rule). */}
                            {canEdit && evidence.status === 'DRAFT' && (
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => onReview(evidence.id, 'SUBMITTED')}
                                    id="evidence-sheet-submit-btn"
                                >
                                    {t('detail.submitForReview')}
                                </Button>
                            )}
                            {canEdit && evidence.status === 'REJECTED' && (
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => onReview(evidence.id, 'SUBMITTED')}
                                    id="evidence-sheet-resubmit-btn"
                                >
                                    {t('detail.resubmit')}
                                </Button>
                            )}
                            {canEdit && evidence.status === 'NEEDS_REVIEW' && (
                                // EP-2 Part 5 — first-class "Re-review"
                                // affordance (distinct label from the generic
                                // Submit). Functionally NEEDS_REVIEW →
                                // SUBMITTED, but named for renewal so it's
                                // discoverable.
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => onReview(evidence.id, 'SUBMITTED')}
                                    id="evidence-sheet-rereview-btn"
                                >
                                    {t('detail.reReview')}
                                </Button>
                            )}
                            {canAdmin && evidence.status === 'SUBMITTED' && (
                                <>
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => setRejectOpen(true)}
                                        id="evidence-sheet-reject-btn"
                                    >
                                        {t('detail.reject')}
                                    </Button>
                                    <Button
                                        variant="primary"
                                        size="sm"
                                        onClick={() => onReview(evidence.id, 'APPROVED', undefined, evidence.reviewMarker)}
                                        id="evidence-sheet-approve-btn"
                                    >
                                        {t('detail.approve')}
                                    </Button>
                                </>
                            )}
                        </div>
                    </Sheet.Footer>
                    <RejectReasonModal
                        open={rejectOpen}
                        onClose={() => setRejectOpen(false)}
                        onConfirm={(reason) => onReview(evidence.id, 'REJECTED', reason, evidence.reviewMarker)}
                    />
                </>
            )}
        </Sheet>
    );
}

// ─── EP-2 sub-components ─────────────────────────────────────────────

type Tx = (key: string, values?: Record<string, string | number>) => string;

/**
 * Inline file preview: image thumbnail for image MIME types, a PDF
 * embed where the browser supports it, or a file-type-icon fallback
 * otherwise. Renders nothing for non-file evidence (no fileRecordId).
 */
function EvidenceFilePreview({
    evidence,
    fileUrl,
    t,
}: {
    evidence: EvidenceDetailPayload;
    fileUrl: string | null;
    t: Tx;
}) {
    if (!evidence.fileRecordId || !fileUrl) return null;

    // R5-P2 #1 — do NOT auto-fetch <img src>/<object data> for a file the AV
    // gate would block: opening the sheet requested an infected/unscanned file
    // with zero user action. Render the scan state instead; the download is
    // gated below the same way.
    const scan = evidence.fileRecord?.scanStatus;
    if (!isScanServable(scan)) {
        const infected = isScanInfected(scan);
        return (
            <div
                className={`flex flex-col items-center justify-center gap-tight rounded-lg border p-6 text-center text-sm ${infected ? 'border-border-error bg-bg-error text-content-error' : 'border-border-default bg-bg-muted text-content-muted'}`}
                data-testid="evidence-sheet-preview-scan-blocked"
                role={infected ? 'alert' : undefined}
            >
                {infected ? <ShieldAlert className="size-8" /> : <CircleHalfDottedClock className="size-8 animate-pulse" />}
                <span>{infected ? t('scan.infectedPreview') : t('scan.pendingPreview')}</span>
            </div>
        );
    }

    const fileName = evidence.fileRecord?.originalName ?? evidence.fileName ?? null;
    const mime = evidence.fileRecord?.mimeType ?? null;
    const match = resolveFileTypeIcon(fileName, mime, evidence.type);
    const isImage = match.label === 'Image';
    const isPdf = match.label === 'PDF';

    return (
        <div
            className="overflow-hidden rounded-lg border border-border-default bg-bg-muted"
            data-testid="evidence-sheet-preview"
        >
            {isImage ? (
                // eslint-disable-next-line @next/next/no-img-element -- runtime tenant-scoped /api download URL with auth cookies; next/image needs a remote-pattern allowlist + known dimensions, neither of which fits a per-tenant evidence thumbnail.
                <img
                    src={fileUrl}
                    alt={evidence.title}
                    loading="lazy"
                    decoding="async"
                    className="max-h-80 w-full object-contain"
                    data-testid="evidence-sheet-preview-image"
                />
            ) : isPdf ? (
                <object
                    data={fileUrl}
                    type="application/pdf"
                    className="h-80 w-full"
                    aria-label={evidence.title}
                    data-testid="evidence-sheet-preview-pdf"
                >
                    {/* Graceful fallback where inline PDF embedding is
                        unsupported — the download link below still works. */}
                    <div className="flex h-full flex-col items-center justify-center gap-tight p-6 text-center text-sm text-content-muted">
                        <FileTypeIcon fileName="x.pdf" size={48} />
                        {t('detail.previewUnavailable')}
                    </div>
                </object>
            ) : (
                <div
                    className="flex flex-col items-center justify-center gap-tight p-6 text-center text-sm text-content-muted"
                    data-testid="evidence-sheet-preview-fallback"
                >
                    <FileTypeIcon
                        fileName={fileName}
                        mime={mime}
                        domainKind={evidence.type}
                        size={48}
                    />
                    {t('detail.previewUnavailable')}
                </div>
            )}
        </div>
    );
}

/**
 * File-metadata block: filename, size, MIME, SHA-256 (copyable),
 * retention/expiry, and next review date. Sourced from the linked
 * FileRecord + the evidence row itself. Renders nothing when there is
 * no file and no schedule metadata to show.
 */
function EvidenceFileMetadata({
    evidence,
    t,
}: {
    evidence: EvidenceDetailPayload;
    t: Tx;
}) {
    const locale = useLocale();
    const fr = evidence.fileRecord ?? null;
    const rows: Array<{ label: string; value: React.ReactNode }> = [];

    if (fr) {
        rows.push({ label: t('detail.fileName'), value: fr.originalName });
        rows.push({ label: t('detail.fileSize'), value: formatBytes(fr.sizeBytes, locale) });
        rows.push({ label: t('detail.fileMime'), value: fr.mimeType });
        rows.push({
            label: t('detail.fileHash'),
            value: (
                <CopyText
                    value={fr.sha256}
                    label={t('detail.copyHash')}
                    truncate
                    className="max-w-[16rem] font-mono text-xs"
                >
                    {fr.sha256}
                </CopyText>
            ),
        });
    }
    const retention = evidence.retentionUntil ?? fr?.retentionUntil ?? null;
    if (retention) {
        rows.push({
            label: t('detail.retentionUntil'),
            value: formatDate(new Date(retention)),
        });
    }
    if (evidence.expiredAt) {
        rows.push({
            label: t('detail.expiry'),
            value: formatDate(new Date(evidence.expiredAt)),
        });
    }
    if (evidence.nextReviewDate) {
        rows.push({
            label: t('detail.nextReview'),
            value: formatDate(new Date(evidence.nextReviewDate)),
        });
    }

    if (rows.length === 0) return null;

    return (
        <div className="space-y-tight" data-testid="evidence-sheet-file-meta">
            <p className="text-xs font-medium uppercase tracking-widest text-content-subtle">
                {t('detail.fileMetaTitle')}
            </p>
            <dl className="grid grid-cols-1 gap-1">
                {rows.map((row) => (
                    <div
                        key={row.label}
                        className="flex items-baseline justify-between gap-default text-sm"
                    >
                        <dt className="text-content-muted">{row.label}</dt>
                        <dd className="text-content-default text-right">
                            {row.value}
                        </dd>
                    </div>
                ))}
            </dl>
        </div>
    );
}

/**
 * Review-history timeline: renders the EvidenceReview rows (reviewer,
 * action, comment, timestamp) as a simple vertical timeline. Action
 * labels are localized via the shared status-label group.
 */
function EvidenceReviewTimeline({
    reviews,
    t,
}: {
    reviews: EvidenceReviewRow[];
    t: Tx;
}) {
    return (
        <div className="space-y-tight" data-testid="evidence-sheet-review-history">
            <p className="text-xs font-medium uppercase tracking-widest text-content-subtle">
                {t('detail.reviewHistoryTitle')}
            </p>
            {reviews.length === 0 ? (
                <p className="text-sm text-content-muted">
                    {t('detail.noReviewHistory')}
                </p>
            ) : (
                <ol className="space-y-default">
                    {reviews.map((r) => {
                        const who =
                            r.reviewer?.name ||
                            r.reviewer?.email ||
                            t('detail.reviewerUnknown');
                        return (
                            <li
                                key={r.id}
                                className="flex gap-tight"
                                data-testid={`evidence-review-${r.id}`}
                            >
                                <span
                                    className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-content-subtle"
                                    aria-hidden
                                />
                                <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-tight">
                                        <span className="text-sm font-medium text-content-emphasis">
                                            {evidenceReviewActionLabel(r.action, t)}
                                        </span>
                                        <span className="text-xs text-content-muted">
                                            {who}
                                        </span>
                                        <span className="text-xs text-content-subtle">
                                            {formatDateTime(new Date(r.createdAt))}
                                        </span>
                                    </div>
                                    {r.comment && (
                                        <p className="mt-0.5 text-sm text-content-default whitespace-pre-wrap">
                                            {r.comment}
                                        </p>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ol>
            )}
        </div>
    );
}


/** One entry of the file-version lineage. */
interface EvidenceFileVersionRow {
    id: string;
    version: number;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    createdAt: string;
    isCurrent: boolean;
}

/**
 * File-version history for a FILE evidence row.
 *
 * Renders the current version as a badge and every superseded version
 * beneath it, each downloadable. Only fetched while the sheet is open —
 * most evidence has a single version, so this stays off the critical path
 * for the common case.
 */
function EvidenceFileVersions({
    evidenceId,
    open,
    t,
    tenantApiUrl,
    downloadAllowed,
}: {
    evidenceId: string;
    open: boolean;
    t: ReturnType<typeof useTranslations>;
    tenantApiUrl: (path: string) => string;
    /** Every version is served under the record's gates (see the sheet). */
    downloadAllowed: boolean;
}) {
    const locale = useLocale();
    const versionsQuery = useTenantSWR<{
        fileVersion: number;
        versions: EvidenceFileVersionRow[];
    }>(open ? CACHE_KEYS.evidence.fileVersions(evidenceId) : null);

    const data = versionsQuery.data;
    // Tolerate a payload without `versions` — an older cached response, or
    // any consumer that hands this component a partial shape. Rendering
    // nothing is the right fallback for a supplementary panel.
    const versions = data?.versions;
    if (!data || !Array.isArray(versions)) return null;

    const prior = versions.filter((v) => !v.isCurrent);

    return (
        <div className="space-y-tight" data-testid="evidence-file-versions">
            <div className="flex items-center gap-tight">
                <p className="text-xs font-medium uppercase tracking-widest text-content-subtle">
                    {t('detail.versionsLabel')}
                </p>
                <StatusBadge variant="info" tone="subtle" data-testid="evidence-file-version-badge">
                    {t('detail.versionBadge', { version: data.fileVersion })}
                </StatusBadge>
            </div>

            {prior.length === 0 ? (
                <p className="text-xs text-content-subtle">
                    {t('detail.versionsSingle')}
                </p>
            ) : (
                <ul className="space-y-tight">
                    {prior.map((v) => (
                        <ShadedRow as="li" padding="none"
                            key={v.id}
                            className="flex items-center justify-between gap-tight px-2 py-1.5"
                            data-testid={`evidence-file-version-${v.version}`}
                        >
                            <span className="min-w-0">
                                <span className="block truncate text-xs text-content-default">
                                    {t('detail.versionBadge', { version: v.version })} · {v.originalName}
                                </span>
                                <span className="block text-xs text-content-subtle">
                                    {formatDateTime(v.createdAt)} · {formatBytes(v.sizeBytes, locale)}
                                </span>
                            </span>
                            {downloadAllowed && (
                            <a
                                href={tenantApiUrl(`/evidence/files/${v.id}/download`)}
                                download
                                className="shrink-0 text-content-muted hover:text-content-emphasis"
                                aria-label={t('detail.versionDownloadAria', { version: v.version })}
                                id={`evidence-version-download-${v.version}`}
                            >
                                <Download className="size-4" />
                            </a>
                            )}
                        </ShadedRow>
                    ))}
                </ul>
            )}
        </div>
    );
}
