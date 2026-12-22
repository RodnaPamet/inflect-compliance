'use client';
/* TODO(swr-migration): this file has fetch-on-mount + setState
 * patterns flagged by react-hooks/set-state-in-effect. Each call site
 * carries an inline disable directive; collectively they should
 * migrate to useTenantSWR (Epic 69 shape) so the rule can lift. */

import { normaliseHref } from '@/lib/security/safe-url';
import { formatDate } from '@inflect/ui/lib/format-date';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { useEntityListIds } from '@/lib/hooks/use-entity-list-ids';
import { useEffect, useState, useCallback } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { humanizeDetail } from '@/components/controls-shared/PanelActivityFeed';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { useTenantApiUrl, useTenantHref, useTenantContext } from '@/lib/tenant-context-provider';
import { Button } from '@/components/ui/button';
import { TextButton } from '@/components/ui/text-link';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { buttonVariants } from '@/components/ui/button-variants';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import type { PolicyDetailDTO, PolicyVersionDTO, AuditLogEntry } from '@/lib/dto';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import {
    parseYMD,
    startOfUtcDay,
    toYMD,
} from '@/components/ui/date-picker/date-utils';
import { NumberStepper } from '@/components/ui/number-stepper';
import { sanitizeRichTextHtml } from '@/lib/security/sanitize';
import { enrichPolicyHtml, renderPolicyMarkdown } from '@/lib/policy/policy-content';
import type { RichTextContentType } from '@/components/ui/RichTextEditor';
import { ApprovalBanner } from '@/components/ui/ApprovalBanner';
import { VersionDiff } from '@/components/ui/VersionDiff';
import { PolicyAcknowledgementsPanel } from '@/components/policies/PolicyAcknowledgementsPanel';
import { AppIcon, type AppIconName } from '@/components/icons/AppIcon';
import { Modal } from '@/components/ui/modal';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { MetaStrip } from '@/components/ui/meta-strip';
import { POLICY_STATUS_VARIANT } from '@/app-layer/domain/entity-status-mapping';
import { Card, cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Tooltip } from '@/components/ui/tooltip';
import { useToast } from '@/components/ui/hooks';
import { cn } from '@inflect/ui/lib/cn';
import { InheritedMappingsPanel } from '@/components/InheritedMappingsPanel';
import LinkedTasksPanel from '@/components/LinkedTasksPanel';
import { apiErrorMessage, apiRefusalMessage } from '@/lib/api-error';
import {
    isApprovalDecidable,
    isRevisionOf,
    liveVersion as liveVersionOf,
    newestVersion,
    publishableVersionId,
} from '@/lib/policy/publication-state';
import { buildPolicyStatusLabels } from '../filter-defs';
import { PolicySharePointSection } from './PolicySharePointSection';
import { PolicyEvidenceChecklist } from './PolicyEvidenceChecklist';
import { FormField } from '@/components/ui/form-field';
import { useContentText } from '@/lib/content-i18n/use-content-text';

// Lazy-load loading states rendered via next-intl (module-scope dynamic()
// loading fns can't call the hook directly, so they route through a component).
function TraceabilityLoading() {
    const t = useTranslations('policies');
    return <div className="text-center text-content-subtle animate-pulse py-8">{t('detail.loadingTraceability')}</div>;
}
function EditorLoading() {
    const t = useTranslations('policies');
    return (
        <Card elevation="inset" density="compact" className="text-center text-sm text-content-muted">
            {t('detail.loadingEditor')}
        </Card>
    );
}

// Read-only traceability panel (linked controls + inherited risks/assets).
// Lazy — only the Traceability tab needs it.
const PolicyTraceabilityPanel = dynamic(() => import('@/components/PolicyTraceabilityPanel'), {
    ssr: false,
    loading: () => <TraceabilityLoading />,
});

// Lazy-load Tiptap. The editor + ProseMirror chunks land at
// ~200KB gzipped; deferring the import means the static parts of
// the policy detail page (current view, versions, activity) stay
// light unless the operator opens the Editor tab.
const RichTextEditor = dynamic(
    () => import('@/components/ui/RichTextEditor').then((m) => m.RichTextEditor),
    {
        ssr: false,
        loading: () => <EditorLoading />,
    },
);

// Polish PR-1 — STATUS_BADGE moved to shared domain mapping as
// POLICY_STATUS_VARIANT in @/app-layer/domain/entity-status-mapping.
const APPROVAL_BADGE: Record<string, StatusBadgeVariant> = {
    PENDING: 'info', APPROVED: 'success', REJECTED: 'error',
};

/**
 * Approval status → label, reusing the SAME `approval.*` keys the
 * `<ApprovalBanner>` renders so the two surfaces speak with one vocabulary.
 * Falls back to the raw value for an unmapped status rather than rendering
 * blank.
 */
function approvalStatusLabel(
    status: string,
    tApproval: (key: string) => string,
): string {
    switch (status) {
        case 'APPROVED': return tApproval('approved');
        case 'REJECTED': return tApproval('rejected');
        case 'PENDING': return tApproval('pendingReview');
        default: return status;
    }
}
// Real icon components (not string tokens) per event action. POLICY_REVIEWED
// (fired by markPolicyReviewed) is now mapped.
const EVENT_ICONS: Record<string, AppIconName> = {
    POLICY_CREATED: 'create', POLICY_VERSION_CREATED: 'versions', POLICY_UPDATED: 'edit',
    POLICY_APPROVAL_REQUESTED: 'userCheck', POLICY_APPROVED: 'checkCircle', POLICY_REJECTED: 'error',
    POLICY_PUBLISHED: 'publish', POLICY_ARCHIVED: 'archive',
    POLICY_REVIEWED: 'refresh', POLICY_REVIEW_OVERDUE: 'warning',
    POLICY_ATTESTED: 'userCheck', POLICY_ACK_REQUESTED: 'userCheck',
    POLICY_CONTROL_LINKED: 'link', POLICY_CONTROL_UNLINKED: 'link',
    POLICY_ROLLED_BACK: 'refresh',
};

// i18n keys for event titles (localized instead of raw enum tokens).
const EVENT_LABEL_KEYS: Record<string, string> = {
    POLICY_CREATED: 'detail.event.created', POLICY_VERSION_CREATED: 'detail.event.versionCreated',
    POLICY_UPDATED: 'detail.event.updated', POLICY_APPROVAL_REQUESTED: 'detail.event.approvalRequested',
    POLICY_APPROVED: 'detail.event.approved', POLICY_REJECTED: 'detail.event.rejected',
    POLICY_PUBLISHED: 'detail.event.published', POLICY_ARCHIVED: 'detail.event.archived',
    POLICY_REVIEWED: 'detail.event.reviewed', POLICY_REVIEW_OVERDUE: 'detail.event.reviewOverdue',
    POLICY_ATTESTED: 'detail.event.attested', POLICY_ACK_REQUESTED: 'detail.event.ackRequested',
    POLICY_CONTROL_LINKED: 'detail.event.controlLinked', POLICY_CONTROL_UNLINKED: 'detail.event.controlUnlinked',
    POLICY_ROLLED_BACK: 'detail.event.rolledBack',
    // #4695 — every action the policy usecases write has a label; an action
    // without one reads "Changed", never its code.
    POLICY_UNARCHIVED: 'detail.event.unarchived',
    POLICY_APPROVAL_SUPERSEDED: 'detail.event.approvalSuperseded',
    POLICY_PUBLISH_BYPASS: 'detail.event.publishBypass',
    POLICY_EVIDENCE_LINKED: 'detail.event.evidenceLinked',
    POLICY_EVIDENCE_UNLINKED: 'detail.event.evidenceUnlinked',
    POLICY_EVIDENCE_ITEM_ADDED: 'detail.event.evidenceItemAdded',
    POLICY_ACK_CARRIED_FORWARD: 'detail.event.ackCarriedForward',
    POLICY_LINKED_SHAREPOINT: 'detail.event.sharepointLinked',
    POLICY_UNLINKED_SHAREPOINT: 'detail.event.sharepointUnlinked',
    POLICY_SYNCED_TO_SHAREPOINT: 'detail.event.sharepointSyncedTo',
    POLICY_SYNCED_FROM_SHAREPOINT: 'detail.event.sharepointSyncedFrom',
    POLICY_EXTERNAL_CHANGE_PROPOSED: 'detail.event.externalChangeProposed',
    SOFT_DELETE: 'detail.event.deleted',
};

// No file upload: the editor's former "File Upload" mode posted to an
// endpoint that only accepts JSON, so it always failed, and even a success
// would have stored the text `File: <name>` with no file attached (#4127).
// Versions saved that way are MARKDOWN rows and still render as text.
type ContentMode = 'MARKDOWN' | 'EXTERNAL_LINK';

export default function PolicyDetailPage() {
    const t = useTranslations('policies');
    const tc = useContentText();
    const locale = useLocale();
    // Same namespace the ApprovalBanner uses, so the per-version approval badge
    // reads with identical vocabulary instead of the raw enum.
    const tApproval = useTranslations('approval');
    const params = useParams();
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const tenant = useTenantContext();
    const toast = useToast();
    const policyId = params?.policyId as string;
    // Ordered ids for the prev/next stepper beside the name — list order,
    // so stepping walks the sequence the user just saw.
    const policyIds = useEntityListIds(CACHE_KEYS.policies.list());

    const [policy, setPolicy] = useState<PolicyDetailDTO | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [tab, setTab] = useState<'current' | 'versions' | 'mappings' | 'traceability' | 'acknowledgements' | 'tasks' | 'editor' | 'activity'>('current');

    // Editor state
    const [contentMode, setContentMode] = useState<ContentMode>('MARKDOWN');
    const [editorContent, setEditorContent] = useState('');
    // Epic 45.2 — when the operator toggles the rich editor's
    // markdown ↔ WYSIWYG switch, the editor reports the new type.
    // We persist that as `contentType` on the version so rendering
    // can branch correctly between markdown-as-text and HTML.
    const [editorContentType, setEditorContentType] =
        useState<RichTextContentType>('MARKDOWN');
    const [externalUrl, setExternalUrl] = useState('');
    const [changeSummary, setChangeSummary] = useState('');
    const [saving, setSaving] = useState(false);

    // Review editing
    const [editingReview, setEditingReview] = useState(false);
    const [reviewDays, setReviewDays] = useState('');
    const [nextReview, setNextReview] = useState('');
    const [savingReview, setSavingReview] = useState(false);

    // Activity feed
    const [activities, setActivities] = useState<AuditLogEntry[]>([]);
    const [activitiesLoading, setActivitiesLoading] = useState(false);

    // Action state
    const [actionLoading, setActionLoading] = useState('');
    // Emergency publish-bypass modal (admin-only "Publish without approval").
    /**
     * Bumped after publish / rollback to force the acknowledgement panel to
     * refetch. Both operations run `carryForwardAckCampaign`, which re-opens
     * everyone's acknowledgement against the new version — so a mounted panel
     * that does not refetch keeps telling the viewer they are compliant when
     * the server has just recorded that they are not.
     */
    const [ackRefreshToken, setAckRefreshToken] = useState(0);
    const [archiveOpen, setArchiveOpen] = useState(false);
    const [bypassOpen, setBypassOpen] = useState(false);
    const [bypassReason, setBypassReason] = useState('');
    // A4 — rollback confirmation (names the target version before committing).
    const [rollbackOpen, setRollbackOpen] = useState(false);

    const fetchPolicy = useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetch(apiUrl(`/policies/${policyId}`));
            if (!res.ok) throw new Error(t('detail.notFound'));
            const data = await res.json();
            setPolicy(data);
            setReviewDays(data.reviewFrequencyDays?.toString() || '');
            setNextReview(data.nextReviewAt ? data.nextReviewAt.substring(0, 10) : '');
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setLoading(false);
        }
    }, [apiUrl, policyId, t]);

    const fetchActivity = useCallback(async () => {
        setActivitiesLoading(true);
        try {
            const res = await fetch(apiUrl(`/policies/${policyId}/activity`));
            if (res.ok) setActivities(await res.json());
        } catch {
            // A network failure keeps what is shown, as a non-ok response does.
        } finally {
            setActivitiesLoading(false);
        }
    }, [apiUrl, policyId]);

    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { void fetchPolicy(); }, [fetchPolicy]);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { if (tab === 'activity') void fetchActivity(); }, [tab, fetchActivity]);

    /**
     * Load a version into the editor — always the NEWEST one (#4127).
     *
     * This used to read `currentVersion`, the published pointer, which does not
     * move when a version is saved. Once a draft had been edited, the editor
     * reopened on the OLD text, and saving from it silently overwrote the newer
     * version's changes. Text versions open in the rich editor (HTML in
     * WYSIWYG); an external-link version opens with its address.
     */
    const seedEditor = (v: PolicyVersionDTO | null) => {
        if (v?.contentType === 'EXTERNAL_LINK' && v.externalUrl) {
            setContentMode('EXTERNAL_LINK');
            setExternalUrl(v.externalUrl);
            setEditorContent('');
            return;
        }
        const isText = v?.contentType === 'HTML' || v?.contentType === 'MARKDOWN';
        setContentMode('MARKDOWN');
        setEditorContent(isText ? v?.contentText ?? '' : '');
        setEditorContentType(v?.contentType === 'HTML' ? 'HTML' : 'MARKDOWN');
    };

    // Pre-load the newest version into the editor when the Editor tab is
    // opened directly (the "+ Version" button already seeds it on its own
    // click). Without this, opening the tab showed an empty editor and the
    // operator couldn't edit the existing policy.
    useEffect(() => {
        if (tab !== 'editor' || editorContent || externalUrl) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        seedEditor(newestVersion(policy?.versions));
        // editorContent / externalUrl intentionally omitted — re-seeding on
        // every keystroke would fight the operator's edits; the guard above
        // runs it once per opening.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab, policy]);

    // ── Actions ──

    /**
     * A policy is LIVE when a new version would otherwise withdraw it.
     *
     * `createPolicyVersion` demotes PUBLISHED/APPROVED policies to DRAFT. On a
     * PUBLISHED policy that is a withdrawal: `attestPolicy` requires PUBLISHED,
     * so every outstanding acknowledgement stops being possible and the policy
     * drops out of coverage — from the editor, with no warning.
     */
    const policyIsLive = policy?.status === 'PUBLISHED' || policy?.status === 'APPROVED';

    const createVersion = async () => {
        if (contentMode === 'MARKDOWN' && !editorContent.trim()) return;
        if (contentMode === 'EXTERNAL_LINK' && !externalUrl.trim()) return;
        setSaving(true);
        setError('');
        try {
            // Epic 45.2 — when the editor is in WYSIWYG mode the
            // payload is HTML, not markdown. The backend's
            // `sanitizePolicyContent` allowlists HTML on write, so
            // the wire format simply needs the right `contentType`.
            const wireContentType =
                contentMode === 'MARKDOWN' ? editorContentType : contentMode;
            const body: Record<string, unknown> = {
                contentType: wireContentType,
                changeSummary: changeSummary || null,
                // Save as a PROPOSAL on a live policy rather than demoting it.
                // The flag has existed on the usecase all along for exactly
                // this (the SharePoint pull uses it so an external edit never
                // un-publishes a live policy); the editor simply never asked
                // for it. The live version keeps serving acknowledgements
                // until the proposal is approved and published.
                proposeOnly: policyIsLive,
            };

            if (contentMode === 'MARKDOWN') {
                body.contentText = editorContent;
            } else if (contentMode === 'EXTERNAL_LINK') {
                body.contentType = 'EXTERNAL_LINK';
                body.externalUrl = externalUrl;
                body.contentText = `External document: ${externalUrl}`;
            }

            const res = await fetch(apiUrl(`/policies/${policyId}/versions`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                // The error body is `{ error: { code, message } }`; reading
                // `data.error` as the message rendered "[object Object]".
                throw new Error(apiRefusalMessage(data, t('detail.errCreateVersion')));
            }
            setEditorContent(''); setExternalUrl(''); setChangeSummary(''); setEditorContentType('MARKDOWN');
            setTab('versions');
            toast.success(
                policyIsLive
                    ? t('detail.versionProposedToast')
                    : t('detail.versionCreatedToast'),
            );
            await fetchPolicy();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('detail.errUnknown'));
        } finally {
            setSaving(false);
        }
    };

    /** The cadence the stepper shows — and so the one Save sends. */
    const reviewDaysShown = reviewDays === '' ? 30 : Number(reviewDays) || 30;

    const saveReview = async () => {
        setSavingReview(true);
        setError('');
        try {
            // Save what the editor shows (#5313). The stepper shows 30 for a
            // policy with no cadence, and that 30 used to be dropped; a cleared
            // date used to be dropped too, so it could never be cleared.
            const body: Record<string, unknown> = {
                reviewFrequencyDays: reviewDaysShown,
                nextReviewAt: nextReview || null,
            };
            const res = await fetch(apiUrl(`/policies/${policyId}`), {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            // A refused save used to close the form as if it had worked — the
            // response was never checked — so the schedule silently stayed
            // unchanged. Keep the form open and say why instead.
            if (!res.ok) {
                const d = await res.json().catch(() => ({}));
                throw new Error(apiErrorMessage(d, t('detail.errSaveReview')));
            }
            setEditingReview(false);
            await fetchPolicy();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('detail.errSaveReview'));
        } finally {
            setSavingReview(false);
        }
    };

    const markReviewed = async () => {
        setActionLoading('review');
        try {
            const res = await fetch(apiUrl(`/policies/${policyId}/review`), { method: 'POST' });
            if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(apiErrorMessage(d, t('detail.errFailed'))); }
            const updated = await res.json().catch(() => null);
            await fetchPolicy();
            // "Mark reviewed" stamps the periodic review date — it does NOT
            // change publication status. The toast makes the (otherwise
            // subtle) success visible and reinforces what it did.
            const next = updated?.nextReviewAt;
            toast.success(
                next ? t('detail.markedReviewedNext', { date: formatDate(next) }) : t('detail.markedReviewed'),
            );
        } catch (err: unknown) { setError(err instanceof Error ? err.message : t('detail.errUnknown')); } finally { setActionLoading(''); }
    };

    const requestApproval = async (versionId: string) => {
        setActionLoading('approve-' + versionId);
        try {
            const res = await fetch(apiUrl(`/policies/${policyId}/approval`), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ versionId }),
            });
            if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(apiErrorMessage(d, t('detail.errFailed'))); }
            await fetchPolicy();
        } catch (err: unknown) { setError(err instanceof Error ? err.message : t('detail.errUnknown')); } finally { setActionLoading(''); }
    };

    /**
     * `comment` is the reviewer's note from the approval banner. It used to be
     * dropped here — only `{ decision }` was sent, though the route accepts a
     * comment — so a reason typed for a rejection was thrown away.
     */
    const decideApproval = async (approvalId: string, decision: 'APPROVED' | 'REJECTED', comment?: string) => {
        setActionLoading('decide-' + approvalId);
        try {
            const trimmed = comment?.trim() ?? '';
            const res = await fetch(apiUrl(`/policies/${policyId}/approval/${approvalId}/decide`), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ decision, ...(trimmed ? { comment: trimmed } : {}) }),
            });
            if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(apiErrorMessage(d, t('detail.errFailed'))); }
            await fetchPolicy();
        } catch (err: unknown) { setError(err instanceof Error ? err.message : t('detail.errUnknown')); } finally { setActionLoading(''); }
    };

    const publishVersion = async (versionId: string, bypassApprovalReason?: string) => {
        setActionLoading('publish-' + versionId);
        try {
            const res = await fetch(apiUrl(`/policies/${policyId}/publish`), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ versionId, ...(bypassApprovalReason ? { bypassApprovalReason } : {}) }),
            });
            if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(apiErrorMessage(d, t('detail.errFailed'))); }
            setBypassOpen(false);
            setBypassReason('');
            setAckRefreshToken((n) => n + 1);
            await fetchPolicy();
        } catch (err: unknown) { setError(err instanceof Error ? err.message : t('detail.errUnknown')); } finally { setActionLoading(''); }
    };

    const rollbackToPrevious = async () => {
        setActionLoading('rollback');
        try {
            const res = await fetch(apiUrl(`/policies/${policyId}/rollback`), { method: 'POST' });
            if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(apiErrorMessage(d, t('detail.errFailed'))); }
            setAckRefreshToken((n) => n + 1);
            await fetchPolicy();
        } catch (err: unknown) { setError(err instanceof Error ? err.message : t('detail.errUnknown')); } finally { setActionLoading(''); }
    };

    const archivePolicy = async () => {
        setActionLoading('archive');
        try {
            const res = await fetch(apiUrl(`/policies/${policyId}/archive`), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
            });
            if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(apiErrorMessage(d, t('detail.errFailed'))); }
            await fetchPolicy();
        } catch (err: unknown) { setError(err instanceof Error ? err.message : t('detail.errUnknown')); } finally { setActionLoading(''); }
    };

    /**
     * Reverse an archive. Lands the policy in DRAFT (see `unarchivePolicy`),
     * so the normal review path applies before it can go live again.
     */
    const unarchivePolicyAction = async () => {
        setActionLoading('unarchive');
        try {
            const res = await fetch(apiUrl(`/policies/${policyId}/unarchive`), { method: 'POST' });
            if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(apiErrorMessage(d, t('detail.errFailed'))); }
            toast.success(t('detail.unarchivedToast'));
            await fetchPolicy();
        } catch (err: unknown) {
            toast.error(err instanceof Error ? err.message : t('detail.errUnknown'));
        } finally { setActionLoading(''); }
    };

    // ── Helpers ──

    const renderVersionContent = (v: PolicyVersionDTO) => {
        if (v.contentType === 'EXTERNAL_LINK' && v.externalUrl) {
            // Followable only when safe; an unsafe address is shown as text.
            if (!normaliseHref(v.externalUrl)) {
                return <p className="text-sm text-content-default break-all">{v.externalUrl}</p>;
            }
            return (
                <a href={normaliseHref(v.externalUrl)!} target="_blank" rel="noopener noreferrer"
                    className="text-[var(--brand-default)] hover:text-[var(--brand-muted)] underline flex items-center gap-1">
                    {v.externalUrl}
                </a>
            );
        }
        // Both HTML and MARKDOWN versions render as a styled document:
        //   - HTML  → sanitise the stored markup.
        //   - MARKDOWN → parse to HTML (marked), THEN sanitise — so the
        //     imported ciso-toolkit + legacy markdown policies get the same
        //     headers / lists / page breaks as native-HTML policies instead
        //     of rendering as a wall of raw markdown text.
        // The sanitised body is then enriched (heading anchors + auto Table
        // of Contents) and rendered inside `.policy-content` (the document
        // stylesheet: centred page, headers, page-break divider, print CSS).
        const rawHtml =
            v.contentType === 'HTML'
                ? v.contentText ?? ''
                : renderPolicyMarkdown(v.contentText);
        const safe = sanitizeRichTextHtml(rawHtml);
        if (!safe.trim()) {
            return <span className="text-content-subtle italic">{t('detail.contentEmpty')}</span>;
        }
        // The document is in the policy's own language (a template's English,
        // by default), which can differ from the page's: it is marked with it
        // (WCAG 3.1.2), and the Contents block's labels with the page's (#5924).
        const contentLang = policy?.language || undefined;
        const enriched = enrichPolicyHtml(safe, {
            title: t('detail.tocTitle'),
            ariaLabel: t('detail.tocAria'),
            lang: contentLang && contentLang !== locale ? locale : undefined,
            contentLang,
        });
        return (
            <div
                className="policy-content"
                lang={contentLang}
                data-testid={`policy-version-html-${v.id}`}
                dangerouslySetInnerHTML={{ __html: enriched }}
            />
        );
    };

    const relativeTime = (date: string) => {
        const d = new Date(date);
        // `Date.now()` inside a callback that runs at render-string time
        // (`relativeTime(activity.createdAt)`). The label is allowed to be
        // mildly stale until the next re-render — used in an audit log,
        // not a high-precision context.
        // eslint-disable-next-line react-hooks/purity
        const diff = Date.now() - d.getTime();
        const mins = Math.floor(diff / 60000);
        if (mins < 1) return t('detail.relJustNow');
        if (mins < 60) return t('detail.relMinAgo', { mins });
        const hrs = Math.floor(mins / 60);
        if (hrs < 24) return t('detail.relHrAgo', { hrs });
        const days = Math.floor(hrs / 24);
        return days === 1 ? t('detail.relYesterday') : t('detail.relDaysAgo', { days });
    };

    const isOverdue = policy?.nextReviewAt && new Date(policy.nextReviewAt) < new Date() && policy.status !== 'ARCHIVED';

    // ── Render ──

    const breadcrumbs = [
        { label: t('list.dashboard'), href: tenantHref('/dashboard') },
        { label: t('detail.crumbPolicies'), href: tenantHref('/policies') },
        { label: tc(policy?.title) ?? t('detail.crumbFallback') },
    ];
    if (loading) {
        return (
            <EntityDetailLayout loading title="" breadcrumbs={breadcrumbs}>
                <></>
            </EntityDetailLayout>
        );
    }
    if (error && !policy) {
        return (
            <EntityDetailLayout error={error} title="" breadcrumbs={breadcrumbs}>
                <></>
            </EntityDetailLayout>
        );
    }
    if (!policy) {
        return (
            <EntityDetailLayout empty={{ message: t('detail.notFoundEmpty') }} title="" breadcrumbs={breadcrumbs}>
                <></>
            </EntityDetailLayout>
        );
    }

    const versions = policy.versions || [];
    const canWrite = tenant.permissions.canWrite;
    const canAdmin = tenant.permissions.canAdmin;
    // Each policy action asks the coarse tier AND the policy key its usecase
    // asserts (#5276), as the list page does (#4279). The tier alone offered
    // a custom role without `policies.edit` or `policies.approve` every
    // button, and every click was refused with an AUTHZ_DENIED row.
    //   - edit: `assertCanWritePolicies` (versions, approval requests, review)
    //   - lifecycle: `assertCanAdminPolicies` (publish, rollback, restore)
    //   - archive: that, and the route's `admin.manage`
    //   - decide: `assertCanApprovePolicies`
    const canEditPolicy = canWrite && tenant.appPermissions.policies.edit;
    const canManagePolicy = canAdmin && tenant.appPermissions.policies.edit;
    const canArchivePolicy = canManagePolicy && tenant.appPermissions.admin.manage;
    const canDecideApproval = canAdmin && tenant.appPermissions.policies.approve;
    // A1 — client-side separation-of-duties: a reviewer may not approve a
    // change they requested OR authored. Mirrors the server-side refusal in
    // decidePolicyApproval so the button is disabled before the round-trip.
    const currentUserId = tenant.userId;

    /**
     * Which version each action acts on (#4127). The rules live in
     * `@/lib/policy/publication-state`, which the usecases also call, so a
     * button here and the server's check cannot pick different versions.
     *
     * The header used to act on `currentVersionId` — the PUBLISHED pointer,
     * which does not move when a version is saved — so once a draft had been
     * edited, Request Approval asked about the old text and an emergency
     * publish published it, skipping the newer version entirely.
     */
    const publication = {
        status: policy.status,
        currentVersionId: policy.currentVersionId ?? null,
        versions,
        approvals: (policy.approvals ?? []).map((a) => ({
            policyVersionId: a.policyVersionId ?? null,
            status: a.status,
            createdAt: typeof a.createdAt === 'string' ? a.createdAt : null,
            decidedAt: a.decidedAt ?? null,
        })),
    };
    // The newest version: what the editor starts from, what the header's
    // Request Approval asks about, and what an emergency publish publishes.
    const newest = newestVersion(versions);
    // The version staff follow now — only while the policy is PUBLISHED.
    const live = liveVersionOf(publication);
    // The Current tab: the published version if there is one, else the newest.
    const currentVersion = live ?? newest;
    // The one version a publish without a bypass would be accepted for:
    // the approved version of an APPROVED policy, or an approved revision of
    // a PUBLISHED one.
    const publishableId = publishableVersionId(publication);
    // One open request per policy at a time — the server refuses a second.
    const policyHasPending = publication.approvals.some((a) => a.status === 'PENDING');
    // The version the header's Request Approval asks about: the newest one,
    // unless it is already the live one. On a PUBLISHED policy that newest
    // version is a revision and goes through approval while the policy stays
    // PUBLISHED.
    const requestTarget = newest && newest.id !== live?.id ? newest : null;
    /**
     * Request Approval is offered on a version the server would accept a
     * request for: no request already open, not the live version, not the
     * version that is already approved and waiting to be published, not an
     * archived policy — and, while PUBLISHED, only a revision (newer than the
     * live version).
     */
    const canRequestApprovalFor = (v: PolicyVersionDTO) =>
        canEditPolicy &&
        !policyHasPending &&
        policy.status !== 'ARCHIVED' &&
        v.id !== live?.id &&
        v.id !== publishableId &&
        (policy.status !== 'PUBLISHED' || isRevisionOf(live, v));
    const canRequestApproval = !!requestTarget && canRequestApprovalFor(requestTarget);
    /**
     * Publish is offered ONLY for the version the server accepts.
     *
     * This once read `headerHasApproved && !headerIsPublished` with no regard
     * for the policy's own status, so it lit up on a DRAFT policy whose old
     * version still carried an APPROVED row, and every click was refused.
     * `publishableVersionId` is the server's own rule.
     */
    const canPublishNow = canManagePolicy && !!publishableId;
    const publishableVersion = versions.find((v) => v.id === publishableId) ?? null;
    /**
     * Publish without approval publishes the NEWEST version. Not offered when
     * that version is already live, or is the approved one (Publish does it
     * without a bypass), or while the policy is APPROVED: the server binds an
     * APPROVED policy's publish to its approved version even with a bypass.
     */
    const canBypassPublish =
        canManagePolicy &&
        !!newest &&
        policy.status !== 'ARCHIVED' &&
        policy.status !== 'APPROVED' &&
        newest.id !== live?.id &&
        newest.id !== publishableId;
    // The acknowledgement roster is keyed on the published pointer.
    const ackVersion = versions.find((v) => v.id === policy.currentVersionId) ?? versions[0] ?? policy.currentVersion;
    const statusLabels = buildPolicyStatusLabels((key) => t(key));
    /**
     * The next step, shown on the Current tab (a request under review is
     * already explained by the ApprovalBanner):
     *   - an approved version waiting to be published — only for those who
     *     CAN publish; an Editor was told "ready to publish" with no way to;
     *   - a draft — for anyone who can request approval;
     *   - a revision of a published policy not yet sent for approval.
     */
    const currentGuide: { variant: 'success' | 'info'; title: string; body: string } | null =
        canPublishNow && publishableVersion
            ? { variant: 'success', title: t('detail.guideApprovedTitle'), body: t('detail.guideApprovedBody', { n: publishableVersion.versionNumber }) }
            : canEditPolicy && policy.status === 'DRAFT'
              ? { variant: 'info', title: t('detail.guideDraftTitle'), body: t('detail.guideDraftBody') }
              : canRequestApproval && live && requestTarget
                ? {
                      variant: 'info',
                      title: t('detail.guideRevisionTitle'),
                      body: t('detail.guideRevisionBody', { n: requestTarget.versionNumber, live: live.versionNumber }),
                  }
                : null;

    type PolicyTab = 'current' | 'versions' | 'mappings' | 'traceability' | 'acknowledgements' | 'tasks' | 'editor' | 'activity';
    const tabs: ReadonlyArray<{ key: PolicyTab; label: string }> = [
        { key: 'current', label: t('detail.tabCurrent') },
        { key: 'versions', label: t('detail.tabVersions') },
        { key: 'mappings', label: t('detail.tabMappings') },
        { key: 'traceability', label: t('detail.tabTraceability') },
        { key: 'acknowledgements', label: t('detail.tabAcknowledgements') },
        { key: 'tasks', label: t('detail.tabTasks') },
        ...(canEditPolicy ? ([{ key: 'editor' as const, label: t('detail.tabEditor') }]) : []),
        { key: 'activity', label: t('detail.tabActivity') },
    ];

    // Epic 45.3 — surface the active pending approval (if any) above
    // the page chrome so reviewers see it on first paint. Approvals
    // come back nested per-version on `policy.approvals`; we pick the
    // most recent PENDING row + augment it with the version number
    // the banner displays.
    const pendingApproval = (() => {
        const all = policy.approvals ?? [];
        const pending = all.find((a) => a.status === 'PENDING');
        // Only a request that can still be decided: one on an IN_REVIEW
        // policy, or one asking about a revision of a PUBLISHED policy.
        if (!pending || !isApprovalDecidable(publication, { status: pending.status, policyVersionId: pending.policyVersionId ?? null })) return null;
        const matchingVersion = (policy.versions ?? []).find(
            (v) => v.id === pending.policyVersionId,
        );
        return {
            id: pending.id,
            status: 'PENDING' as const,
            requestedBy: pending.requestedBy ?? null,
            approvedBy: pending.approvedBy ?? null,
            decidedAt: pending.decidedAt ?? null,
            // `comment` is declared on the DTO now, so no cast.
            comment: pending.comment ?? null,
            versionNumber: matchingVersion?.versionNumber ?? null,
            // SoD: the banner must also block the version's AUTHOR from
            // approving, exactly as the per-version card and the server do.
            versionAuthor: matchingVersion?.createdBy ?? null,
        };
    })();

    return (
        <EntityDetailLayout
            id="policy-detail-page"
            back={{ smart: true }}
            breadcrumbs={breadcrumbs}
            tabs={tabs}
            activeTab={tab}
            onTabChange={setTab}
            // Wraps on a phone, truncates from `sm`. A bare `truncate` on an
            // inline span only kept the title on one line (an inline box
            // never clips), so a long title pushed the record pager off the
            // screen (#5879).
            title={<span className="block sm:truncate" id="policy-title">{tc(policy.title)}</span>}
            prevNext={{
                ids: policyIds,
                currentId: policyId,
                hrefFor: (id) => tenantHref(`/policies/${id}`),
                labelSingular: 'policy',
            }}
            meta={
                <MetaStrip
                    items={[
                        {
                            kind: 'status',
                            id: 'policy-status',
                            label: t('detail.metaStatus'),
                            // The shared status labels (en + bg), not the
                            // raw enum — this showed e.g. "IN_REVIEW".
                            value: statusLabels[policy.status] ?? policy.status,
                            variant:
                                POLICY_STATUS_VARIANT[policy.status] ??
                                'neutral',
                        },
                        ...(policy.owner
                            ? [
                                  {
                                      label: t('detail.metaOwner'),
                                      value: policy.owner.name,
                                  } as const,
                              ]
                            : []),
                        ...(policy.nextReviewAt
                            ? [
                                  {
                                      label: t('detail.metaNextReview'),
                                      value: formatDate(
                                          policy.nextReviewAt,
                                      ),
                                      tone: isOverdue
                                          ? ('critical' as const)
                                          : undefined,
                                  } as const,
                              ]
                            : []),
                    ]}
                />
            }
            actions={
                <>
                    {/* B9 — Export PDF. Uses a plain anchor so the
                        browser handles the download natively; the
                        route streams a `Content-Disposition:
                        attachment` PDF carrying cover + TOC + body
                        + classification chrome. */}
                    <a
                        href={apiUrl(`/policies/${policyId}/export`)}
                        id="export-policy-pdf-btn"
                        data-testid="export-policy-pdf-btn"
                        className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                    >
                        {t('detail.exportPdf')}
                    </a>
                    {/* Prompt-2.4 — state-advancing verbs promoted from the
                        per-version cards. Each acts on the version the
                        server would accept (see `publication` above). */}
                    {canRequestApproval && (
                        <Button variant="secondary" size="sm" onClick={() => requestTarget && requestApproval(requestTarget.id)} disabled={!!actionLoading} id="header-request-approval">
                            {t('detail.requestApproval')}
                        </Button>
                    )}
                    {/* Restore. Archiving used to be a one-way door — there was
                        no inverse anywhere in the product, and an archived
                        policy could not be edited, reviewed or published, so it
                        was effectively destroyed by a single unconfirmed
                        click. Offered on the same tier that archived it. */}
                    {canManagePolicy && policy.status === 'ARCHIVED' && (
                        <Button variant="secondary" size="sm" onClick={unarchivePolicyAction} disabled={!!actionLoading} id="unarchive-btn">
                            {actionLoading === 'unarchive' ? t('detail.restoring') : t('detail.restoreFromArchive')}
                        </Button>
                    )}
                    {canPublishNow && (
                        <Button variant="secondary" size="sm" onClick={() => publishableId && publishVersion(publishableId)} disabled={!!actionLoading} id="header-publish">
                            {t('detail.publish')}
                        </Button>
                    )}
                    {canBypassPublish && (
                        <Button variant="secondary" size="sm" onClick={() => setBypassOpen(true)} disabled={!!actionLoading} id="header-publish-bypass">
                            {t('detail.publishWithoutApproval')}
                        </Button>
                    )}
                    {canEditPolicy && policy.status !== 'ARCHIVED' && (
                        <button onClick={() => {
                            setTab('editor');
                            seedEditor(newest);
                        }} className={buttonVariants({ variant: 'primary' })} id="new-version-btn"><Plus />{t('detail.version')}</button>
                    )}
                    {canArchivePolicy && policy.status !== 'ARCHIVED' && (
                        <Button variant="ghost" size="sm" className="text-content-muted hover:text-content-error" onClick={() => setArchiveOpen(true)} disabled={actionLoading === 'archive'} loading={actionLoading === 'archive'} id="archive-btn">
                            {t('detail.archive')}
                        </Button>
                    )}
                </>
            }
        >
            {/* Approval banner (Epic 45.3) — only mounts when an
                approval row is PENDING and can still be decided: the
                policy is IN_REVIEW, or it is PUBLISHED and the request is
                for a revision (`pendingApproval` holds that check).
                Reviewer-only actions are gated by `canDecideApproval`;
                non-reviewers still see status + requester so the page is
                informative. The reviewer's comment travels with the
                decision. */}
            {pendingApproval && (
                <ApprovalBanner
                    approval={pendingApproval}
                    canDecide={canDecideApproval}
                    currentUserId={currentUserId}
                    busy={!!actionLoading && actionLoading.startsWith('decide-')}
                    onDecide={(approvalId, decision, comment) =>
                        decideApproval(approvalId, decision, comment)
                    }
                />
            )}

            {error && (
                <InlineNotice variant="error" icon={null} onDismiss={() => setError('')}>
                    {error}
                </InlineNotice>
            )}

            {/* Description + meta + review-schedule */}
            <div className={cardVariants()}>
                <div className="flex items-start justify-between gap-default">
                    <div className="flex-1 min-w-0">
                        {policy.description && <p className="text-sm text-content-muted mb-3">{policy.description}</p>}
                        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-content-subtle">
                            {policy.category && <span>{tc(policy.category)}</span>}
                            {policy.owner && <span>{policy.owner.name}</span>}
                            {policy.nextReviewAt && (
                                <span className={isOverdue ? 'text-content-error' : ''}>
                                    {t('detail.review', { date: formatDate(policy.nextReviewAt) })}
                                </span>
                            )}
                            {policy.reviewFrequencyDays && <span>{t('detail.everyDays', { days: policy.reviewFrequencyDays })}</span>}
                            {policy.lastReviewedAt && <span>{t('detail.lastReviewed', { date: formatDate(policy.lastReviewedAt) })}</span>}
                            {isOverdue && <span className="text-content-error font-medium">{t('detail.reviewOverdue')}</span>}
                            <span>{t('detail.versionsCount', { count: versions.length })}</span>
                        </div>
                        {/* Review controls */}
                        {canEditPolicy && !editingReview && (
                            <div className="flex items-center gap-default mt-2">
                                <TextButton
                                    tone="brand"
                                    onClick={() => setEditingReview(true)}
                                    className="text-xs"
                                    data-testid="policy-edit-review-schedule"
                                >
                                    {t('detail.editReviewSchedule')}
                                </TextButton>
                                {policy.status !== 'ARCHIVED' && (
                                    <Tooltip content={t('detail.markReviewedTooltip')}>
                                        <Button
                                            variant="secondary"
                                            size="xs"
                                            onClick={markReviewed}
                                            disabled={actionLoading === 'review'}
                                            id="mark-reviewed-btn"
                                        >
                                            {actionLoading === 'review' ? '…' : t('detail.markReviewed')}
                                        </Button>
                                    </Tooltip>
                                )}
                            </div>
                        )}
                        {editingReview && (
                            <div className="flex gap-tight items-end mt-2">
                                <div>
                                    <label
                                        className="block text-center text-xs text-content-subtle mb-1"
                                        htmlFor="policy-review-frequency-input"
                                    >
                                        {t('detail.freqDaysLabel')}
                                    </label>
                                    {/* Epic 60 — NumberStepper gives us +/- buttons,
                                        ArrowUp/Down keyboard, bounded clamping, and
                                        a single accessible spinbutton. `reviewDays`
                                        stays a string in state so saveReview()'s
                                        parseInt() path is unchanged. The value is the
                                        bare number ("− 30 +") — the unit lives in the
                                        label, not inside the counter. */}
                                    <NumberStepper
                                        id="policy-review-frequency-input"
                                        className="w-32"
                                        size="sm"
                                        ariaLabel={t('detail.freqAria')}
                                        value={reviewDaysShown}
                                        onChange={(v) => setReviewDays(String(v))}
                                        min={1}
                                        max={3650}
                                    />
                                </div>
                                <div>
                                    <label
                                        className="block text-xs text-content-subtle mb-1"
                                        htmlFor="policy-next-review-input"
                                    >
                                        {t('detail.nextReviewLabel')}
                                    </label>
                                    {/*
                                      Epic 58 — replaces the previous
                                      native date input with the shared
                                      DatePicker. `nextReview` keeps its
                                      YMD-string shape so `saveReview()`
                                      posts the same payload as before.
                                    */}
                                    <DatePicker
                                        id="policy-next-review-input"
                                        className="w-44 text-sm"
                                        placeholder={t('detail.pickDate')}
                                        clearable
                                        align="start"
                                        value={parseYMD(nextReview)}
                                        onChange={(next) => {
                                            setNextReview(toYMD(next) ?? '');
                                        }}
                                        disabledDays={{
                                            before: startOfUtcDay(new Date()),
                                        }}
                                        aria-label={t('detail.nextReviewAria')}
                                    />
                                </div>
                                <Button variant="secondary" size="xs" onClick={() => setEditingReview(false)}>{t('detail.cancel')}</Button>
                                {/* Secondary (#5333): a field-level inline edit beside its
                                    Cancel, which is a row-action-sized save, not the page's
                                    primary action (the R7-PR1 rule). */}
                                <Button variant="secondary" size="xs" onClick={saveReview} disabled={savingReview}>
                                    {savingReview ? '…' : t('detail.save')}
                                </Button>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Polish PR-5 — tab strip is now owned by EntityDetailLayout
                via the `tabs` slot. The shell paints a tablist with the
                same #tab-current / #tab-versions / #tab-editor /
                #tab-activity DOM ids E2E selectors rely on. */}

            {/* ── Current Version ── */}
            {/* Publication-flow guide — the next step (see `currentGuide`). */}
            {tab === 'current' && currentGuide && (
                <InlineNotice
                    variant={currentGuide.variant}
                    title={currentGuide.title}
                >
                    <div className="flex items-center justify-between gap-default flex-wrap">
                        <span>{currentGuide.body}</span>
                        <Button variant="secondary" size="sm" onClick={() => setTab('versions')} id="goto-versions-btn">
                            {t('detail.gotoVersions')}
                        </Button>
                    </div>
                </InlineNotice>
            )}
            {tab === 'current' && (
                <div className={cn(cardVariants(), 'space-y-default')}>
                    {currentVersion ? (
                        <>
                            <div className="flex items-center justify-between mb-4">
                                <div className="text-sm text-content-muted">
                                    {t('detail.versionMeta', { n: currentVersion.versionNumber, name: currentVersion.createdBy?.name ?? '', date: formatDate(currentVersion.createdAt) })}
                                    {currentVersion.contentType === 'EXTERNAL_LINK' && <StatusBadge variant="info" className="ml-2">{t('detail.externalBadge')}</StatusBadge>}
                                </div>
                            </div>
                            {renderVersionContent(currentVersion)}
                        </>
                    ) : (
                        <div className="text-center text-content-subtle py-8">
                            <p>{t('detail.versionEmpty')}</p>
                            {canEditPolicy && <p className="text-sm mt-1">{t('detail.createVersionHint')}</p>}
                        </div>
                    )}
                </div>
            )}

            {/* SP-4 — SharePoint link (renders nothing if SharePoint isn't set up) */}
            {/* Mounted for a writer with no items yet, so its add control can
                create the first one (#5278); the checklist hides itself for a
                reader with nothing to show. */}
            {tab === 'current' && ((policy.evidenceItems?.length ?? 0) > 0 || canWrite) && (
                <PolicyEvidenceChecklist
                    policyId={policyId}
                    items={policy.evidenceItems ?? []}
                    canWrite={canWrite}
                    onChanged={fetchPolicy}
                />
            )}

            {/* Every SharePoint route on a policy — the status read included —
                takes `policies.edit` (and the usecase the write tier), so a
                viewer without it was offered link, push, pull and unlink that
                the server refused (#5313). */}
            {tab === 'current' && canEditPolicy && <PolicySharePointSection policyId={policyId} />}

            {/* ── Version History ── */}
            {tab === 'versions' && (
                <div className="space-y-compact" id="version-history">
                    {/* Prompt-3.1 — published lineage + rollback to the previous
                        published version (targets recorded in lifecycleHistoryJson). */}
                    {(policy.lifecycleHistoryJson?.length ?? 0) > 0 && (
                        <div className="flex items-center justify-between rounded-lg border border-border-subtle p-3">
                            <span className="text-sm text-content-muted">
                                {t('detail.rollbackHint', { count: policy.lifecycleHistoryJson!.length })}
                            </span>
                            {canManagePolicy && (
                                <Button variant="secondary" size="sm" onClick={() => setRollbackOpen(true)} disabled={!!actionLoading} id="policy-rollback-btn">
                                    {actionLoading === 'rollback' ? '…' : t('detail.rollback')}
                                </Button>
                            )}
                        </div>
                    )}
                    {/* Version diff (Epic 45.3) — defaults to
                        previous-vs-current so a reviewer's first
                        impression is always meaningful. The picker
                        in the diff card lets them pick any pair. */}
                    {versions.length >= 2 && (
                        <VersionDiff
                            versions={versions.map((v) => ({
                                id: v.id,
                                versionNumber: v.versionNumber,
                                contentType: v.contentType,
                                text: v.contentText ?? '',
                            }))}
                        />
                    )}
                    {versions.length === 0 ? (
                        <Card className="text-center text-content-subtle">{t('detail.versionsEmpty')}</Card>
                    ) : versions.map((v: PolicyVersionDTO) => {
                        const vApprovals = (v.approvals || []).filter((a) => a.status === 'PENDING' || a.status === 'APPROVED' || a.status === 'REJECTED');
                        // `currentVersionId` is the published pointer, and it
                        // does NOT mean the policy is currently published (it is
                        // also seeded when a policy is created with content). A
                        // version is "Published" only when it is that pointer AND
                        // the policy is PUBLISHED (the same rule as `live`).
                        // "Current" marks the version the Current tab shows when
                        // nothing is published: the newest one.
                        const isCurrentVersion = policy.currentVersionId === v.id;
                        const isPublishedVersion = isCurrentVersion && policy.status === 'PUBLISHED';
                        const isCurrentTabVersion = v.id === currentVersion?.id;

                        return (
                            <div key={v.id} className={cn(cardVariants({ density: 'compact' }), 'space-y-compact')}>
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-compact">
                                        <span className="text-sm font-semibold text-[var(--brand-default)]">v{v.versionNumber}</span>
                                        {isPublishedVersion && <StatusBadge variant="success">{t('detail.published')}</StatusBadge>}
                                        {isCurrentTabVersion && !isPublishedVersion && (
                                            <span className="text-xs font-medium text-content-subtle">{t('detail.current')}</span>
                                        )}
                                        {v.contentType === 'EXTERNAL_LINK' && <StatusBadge variant="info">{t('detail.externalLink')}</StatusBadge>}
                                        <span className="text-xs text-content-subtle">
                                            {v.createdBy?.name} · {formatDate(v.createdAt)}
                                        </span>
                                    </div>
                                    <div className="flex gap-tight">
                                        {canRequestApprovalFor(v) && (
                                            <Button variant="secondary" size="sm" onClick={() => requestApproval(v.id)} disabled={!!actionLoading} loading={actionLoading === 'approve-' + v.id} id={`request-approval-${v.versionNumber}`}>
                                                {t('detail.requestApproval')}
                                            </Button>
                                        )}
                                        {/* Only on the version a publish would be
                                            accepted for. This read "has any APPROVED
                                            row", so a version approved in an earlier
                                            cycle kept the button and every click was
                                            refused. */}
                                        {canManagePolicy && v.id === publishableId && (
                                            <Button variant="secondary" size="sm" onClick={() => publishVersion(v.id)} disabled={!!actionLoading} loading={actionLoading === 'publish-' + v.id} id={`publish-version-${v.versionNumber}`}>
                                                {t('detail.publish')}
                                            </Button>
                                        )}
                                    </div>
                                </div>
                                {v.changeSummary && <p className="text-sm text-content-muted italic">{v.changeSummary}</p>}
                                <details className="group">
                                    <summary className="text-xs text-[var(--brand-default)] cursor-pointer hover:text-[var(--brand-muted)]">{t('detail.showContent')}</summary>
                                    <div className="mt-2 border-t border-border-default pt-2">{renderVersionContent(v)}</div>
                                </details>
                                {vApprovals.length > 0 && (
                                    <div className="border-t border-border-default/50 pt-2 space-y-1">
                                        <p className="text-xs font-semibold text-content-subtle">{t('detail.approvalsLabel')}</p>
                                        {vApprovals.map((a) => {
                                            // Decidable while the policy is IN_REVIEW, or while
                                            // it is PUBLISHED and this request is for a revision.
                                            const decidable = isApprovalDecidable(publication, { status: a.status, policyVersionId: v.id });
                                            return (
                                                <div key={a.id} className="text-xs">
                                                    <div className="flex items-center justify-between">
                                                        <div className="flex items-center gap-tight">
                                                            <StatusBadge variant={APPROVAL_BADGE[a.status]}>{approvalStatusLabel(a.status, tApproval)}</StatusBadge>
                                                            <span className="text-content-muted">
                                                                {t('detail.approvalBy', { name: a.requestedBy?.name || t('detail.unknown') })}
                                                                {a.decidedAt && ` · ${formatDate(a.decidedAt)}`}
                                                            </span>
                                                        </div>
                                                        {/* A PENDING row the policy has moved past is stale:
                                                            the server refuses to decide it, because doing so
                                                            would rewrite the policy's status out from under
                                                            whatever moved it (publishing left rows PENDING, so
                                                            one later Reject dropped a LIVE policy to DRAFT and
                                                            stranded its acknowledgements). Show the row, but
                                                            not an action that will be refused. */}
                                                        {canDecideApproval && a.status === 'PENDING' && !decidable && (
                                                            <span className="text-xs text-content-subtle" data-testid={`approval-stale-${a.id}`}>
                                                                {t('detail.approvalNoLongerCurrent')}
                                                            </span>
                                                        )}
                                                        {canDecideApproval && decidable && (() => {
                                                            // Client-side SoD mirror: block Approve when the viewer
                                                            // requested this approval or authored the version. The
                                                            // requester/author ids come off the nested refs
                                                            // (`requestedBy.id` / `createdBy.id`).
                                                            const isSelfApproval =
                                                                (a.requestedBy?.id != null && a.requestedBy.id === currentUserId) ||
                                                                (v.createdBy?.id != null && v.createdBy.id === currentUserId);
                                                            // Secondary: a row action in the approval list, and a
                                                            // four-eyes approve, as the parameter-sets page's is
                                                            // (primary-secondary-ratio, 2026-10-31).
                                                            const approveBtn = (
                                                                <Button variant="secondary" size="xs" onClick={isSelfApproval ? undefined : () => decideApproval(a.id, 'APPROVED')} disabled={isSelfApproval || !!actionLoading} loading={actionLoading === 'decide-' + a.id} id={`approve-${a.id}`}>
                                                                    {t('detail.approve')}
                                                                </Button>
                                                            );
                                                            return (
                                                                <div className="flex gap-1">
                                                                    {isSelfApproval ? (
                                                                        <Tooltip content={t('detail.sodApproveBlocked')}>
                                                                            <span className="inline-flex">{approveBtn}</span>
                                                                        </Tooltip>
                                                                    ) : approveBtn}
                                                                    <Button variant="destructive" size="xs" onClick={() => decideApproval(a.id, 'REJECTED')} disabled={!!actionLoading}>{t('detail.reject')}</Button>
                                                                </div>
                                                            );
                                                        })()}
                                                    </div>
                                                    {/* The reviewer's comment, shown with the decision. */}
                                                    {a.comment && (
                                                        <p className="mt-1 text-content-muted italic" data-testid={`approval-comment-${a.id}`}>
                                                            {a.comment}
                                                        </p>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {/* ── Editor ── */}
            {tab === 'editor' && canEditPolicy && (
                <div className={cn(cardVariants(), 'space-y-default')}>
                    <div className="flex items-center justify-between">
                        <Heading level={3}>{t('detail.createNewVersion')}</Heading>
                    </div>

                    {/* Content type selector */}
                    <div className="flex gap-tight">
                        {([
                            { key: 'MARKDOWN' as const, label: t('detail.modeMarkdown'), icon: '' },
                            { key: 'EXTERNAL_LINK' as const, label: t('detail.externalLink'), icon: '' },
                        ]).map(opt => (
                            <button key={opt.key} onClick={() => setContentMode(opt.key)}
                                className={`px-3 py-1.5 text-xs rounded-lg border transition ${contentMode === opt.key
                                        ? 'border-[var(--brand-default)] bg-[var(--brand-subtle)] text-[var(--brand-default)]'
                                        : 'border-border-default text-content-muted hover:text-content-emphasis'
                                    }`} id={`mode-${opt.key.toLowerCase()}`}>{opt.label}</button>
                        ))}
                    </div>

                    {/* Markdown / WYSIWYG editor (Epic 45.2) */}
                    {contentMode === 'MARKDOWN' && (
                        <RichTextEditor
                            id="version-editor"
                            value={editorContent}
                            contentType={editorContentType}
                            placeholder={t('detail.editorPlaceholder')}
                            onChange={(value, contentType) => {
                                setEditorContent(value);
                                setEditorContentType(contentType);
                            }}
                        />
                    )}

                    {/* External link input */}
                    {contentMode === 'EXTERNAL_LINK' && (
                        <FormField label={t('detail.externalUrlLabel')} description={t('detail.externalUrlHint')}>
                            <input type="url" className="input w-full" value={externalUrl}
                                onChange={e => setExternalUrl(e.target.value)}
                                placeholder="https://docs.google.com/..." id="external-url-input" />
                        </FormField>
                    )}

                    <FormField label={t('detail.changeSummaryLabel')}>
                        <input className="input w-full" value={changeSummary} onChange={e => setChangeSummary(e.target.value)}
                            placeholder={t('detail.changeSummaryPlaceholder')} id="change-summary-input" />
                    </FormField>

                    {/* Say what saving will do BEFORE it happens. Editing a live
                        policy used to withdraw it silently — the editor gave no
                        indication that pressing Save would stop every outstanding
                        acknowledgement. It now saves as a proposal instead, which
                        is only reassuring if the user is told — and told the
                        real next step: the new version goes through Request
                        Approval → approve → Publish while the policy stays
                        published. An APPROVED policy is not live yet; its notice
                        says that the approved version stays publishable. */}
                    {policyIsLive && (
                        <InlineNotice variant="info" icon={null}>
                            {policy.status === 'PUBLISHED'
                                ? t('detail.liveEditProposalNotice')
                                : t('detail.approvedEditNotice')}
                        </InlineNotice>
                    )}

                    <Button variant="primary" icon={saving ? undefined : <Plus />} onClick={createVersion} disabled={saving} id="save-version-btn">
                        {saving ? t('detail.saving') : t('detail.version')}
                    </Button>
                </div>
            )}

            {/* ── Activity Feed ── */}
            {tab === 'mappings' && (
                <InheritedMappingsPanel
                    endpoint={apiUrl(`/policies/${policyId}/mappings`)}
                    tenantHref={tenantHref}
                    entityLabel="policy"
                />
            )}
            {tab === 'traceability' && (
                <PolicyTraceabilityPanel
                    endpoint={apiUrl(`/policies/${policyId}/traceability`)}
                    tenantHref={tenantHref}
                    policyId={policyId}
                    apiUrl={apiUrl}
                    canWrite={canWrite && tenant.appPermissions.controls.edit}
                />
            )}
            {tab === 'acknowledgements' && (
                <PolicyAcknowledgementsPanel
                    policyId={policyId}
                    // OWNER / ADMIN / AUDITOR read the roster (`canAudit`, as the
                    // server's `assertCanAudit`); requesting stays `canAdmin`.
                    canViewRoster={tenant.permissions.canAudit}
                    canAdmin={canAdmin}
                    isPublished={policy.status === 'PUBLISHED'}
                    refreshToken={ackRefreshToken}
                    currentVersionNumber={ackVersion?.versionNumber ?? null}
                />
            )}
            {tab === 'tasks' && (
                <div className={cardVariants()}>
                    <LinkedTasksPanel
                        apiBase={apiUrl('')}
                        entityType="POLICY"
                        entityId={policyId}
                        tenantHref={tenantHref}
                        canWrite={canWrite}
                        // `tasks.create` for the create affordance,
                        // `tasks.edit` for the bulk actions behind row
                        // selection — the two keys the server asks, which the
                        // coarse tier alone could not express (#4415).
                        canCreateTasks={canWrite && tenant.appPermissions.tasks.create}
                        canEditTasks={canWrite && tenant.appPermissions.tasks.edit}
                    />
                </div>
            )}
            {tab === 'activity' && (
                <div className={cardVariants()} id="activity-feed">
                    <Heading level={3} className="mb-4">{t('detail.activityTimeline')}</Heading>
                    {activitiesLoading ? (
                        <div className="text-center text-content-subtle animate-pulse py-8">{t('detail.loadingActivity')}</div>
                    ) : activities.length === 0 ? (
                        <div className="text-center text-content-subtle py-8">{t('detail.activityEmpty')}</div>
                    ) : (
                        <div className="space-y-compact">
                            {activities.map((evt: AuditLogEntry) => (
                                <div key={evt.id} className="flex items-start gap-compact text-sm">
                                    <AppIcon name={EVENT_ICONS[evt.action] ?? 'activity'} size={16} className="mt-0.5 text-content-muted shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-tight">
                                            <span className="font-medium text-content-emphasis text-xs">
                                                {EVENT_LABEL_KEYS[evt.action]
                                                    ? t(EVENT_LABEL_KEYS[evt.action])
                                                    : t('detail.event.other')}
                                            </span>
                                            <span className="text-xs text-content-subtle">{relativeTime(evt.createdAt)}</span>
                                        </div>
                                        <p className="text-xs text-content-muted mt-0.5 truncate">
                                            {evt.user?.name || t('detail.systemActor')}
                                            {humanizeDetail(evt.details) ? ` — ${humanizeDetail(evt.details)}` : ''}
                                        </p>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Prompt-2.5 — emergency publish-bypass. Admin-only; requires a
                typed reason forwarded as bypassApprovalReason (audited). */}
            {bypassOpen && (
                <Modal showModal={bypassOpen} setShowModal={setBypassOpen}>
                    <Modal.Header title={t('detail.bypassTitle')} />
                    <Modal.Body>
                        <div className="space-y-default">
                            {/* Names the version it publishes — the newest one. */}
                            <p className="text-sm text-content-muted" data-testid="policy-bypass-body">{t('detail.bypassBody', { n: newest?.versionNumber ?? '' })}</p>
                            <FormField label={t('detail.bypassReasonLabel')} required>
                                <textarea
                                    className="input"
                                    rows={3}
                                    value={bypassReason}
                                    onChange={(e) => setBypassReason(e.target.value)}
                                    placeholder={t('detail.bypassReasonPlaceholder')}
                                    data-testid="policy-bypass-reason"
                                />
                            </FormField>
                        </div>
                    </Modal.Body>
                    <Modal.Footer>
                        <Button variant="secondary" onClick={() => setBypassOpen(false)}>{t('detail.cancel')}</Button>
                        <Button
                            variant="primary"
                            onClick={() => newest && publishVersion(newest.id, bypassReason.trim())}
                            disabled={!bypassReason.trim() || !!actionLoading}
                            data-testid="policy-bypass-confirm"
                        >
                            {t('detail.publishWithoutApproval')}
                        </Button>
                    </Modal.Footer>
                </Modal>
            )}

            {/* A4 — rollback confirmation. Names the exact version that will
                become live (the newest recorded lifecycle-history entry) before
                committing. tone="warning": rollback re-publishes a prior version,
                it is not a destructive delete. */}
            {/* Archive confirmation.
                Archiving keeps the policy on the list as Archived and refuses
                a new version, an approval request and a rollback
                (createPolicyVersion, requestPolicyApproval, rollbackPolicy) —
                consequential enough to confirm, as the rollback below already
                did. The body says only that (#4279): metadata and the owner
                stay editable. `tone="warning"` rather than "danger" because it
                is reversible via Restore. */}
            <ConfirmDialog
                showModal={archiveOpen}
                setShowModal={setArchiveOpen}
                tone="warning"
                title={t('detail.archiveConfirmTitle')}
                description={t('detail.archiveConfirmBody')}
                confirmLabel={t('detail.archiveConfirmLabel')}
                onConfirm={archivePolicy}
            />

            <ConfirmDialog
                showModal={rollbackOpen}
                setShowModal={setRollbackOpen}
                tone="warning"
                title={t('detail.rollbackConfirmTitle', {
                    n: policy.lifecycleHistoryJson?.[policy.lifecycleHistoryJson.length - 1]?.versionNumber ?? '',
                })}
                description={t('detail.rollbackConfirmBody', {
                    n: policy.lifecycleHistoryJson?.[policy.lifecycleHistoryJson.length - 1]?.versionNumber ?? '',
                })}
                confirmLabel={t('detail.rollbackConfirmLabel', {
                    n: policy.lifecycleHistoryJson?.[policy.lifecycleHistoryJson.length - 1]?.versionNumber ?? '',
                })}
                onConfirm={rollbackToPrevious}
            />
        </EntityDetailLayout>
    );
}
