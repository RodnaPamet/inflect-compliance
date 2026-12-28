'use client';

import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useSWRConfig } from 'swr';
import { textLinkVariants } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantMutation } from '@/lib/hooks/use-tenant-mutation';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { useEntityListIds } from '@/lib/hooks/use-entity-list-ids';
import { useTenantApiUrl, useTenantHref, useTenantContext } from '@/lib/tenant-context-provider';
import { Button } from '@/components/ui/button';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { DataTable, createColumns } from '@/components/ui/table';
import { LinkedVendorsPanel } from '@/components/LinkedVendorsPanel';
import {
    EntityPicker,
    type EntityPickerKind,
} from '@/components/ui/entity-picker';
import { useToastWithUndo, useToast } from '@/components/ui/hooks';
import { SkeletonLine } from '@/components/ui/skeleton';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { UserCombobox } from '@/components/ui/user-combobox';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Combobox, ComboboxOption } from '@/components/ui/combobox';
import { Modal } from '@/components/ui/modal';
import { FormField } from '@/components/ui/form-field';
import { CopyText } from '@/components/ui/copy-text';
import {
    TERMINAL_TASK_STATUSES,
    TASK_TRANSITIONS,
    type TaskStatusValue,
} from '@/app-layer/domain/task-status';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { MetaStrip } from '@/components/ui/meta-strip';
import { TASK_SEVERITY_VARIANT } from '@/app-layer/domain/entity-status-mapping';
import { taskStatusVariant, TASK_STATUS_BADGE } from '@/lib/task-status-badge';
import { cardVariants } from '@/components/ui/card';
// Shared evidence sub-table — lives under the control detail route's
// `_tabs/` (kept there so existing guard exemptions + a unit test keyed
// on that path stay valid). Imported here via the `@/app` alias.
import { EvidenceSubTable, type EvidenceTabData } from '@/components/controls-shared/EvidenceSubTable';
import { EvidenceAddForm } from '@/components/EvidenceAddForm';
// TP-4 — the task edit surface is now the shared inline autosave
// TaskEditPanel (form variant), retiring the divergent EditTaskModal.
import { TaskEditPanel } from '@/components/controls-shared/TaskEditPanel';
import {
    TaskChecklistPanel,
    parseTaskChecklist,
    parseTaskTemplateGuidance,
} from '@/components/controls-shared/TaskChecklistPanel';
import { Pen2, Xmark } from '@inflect/ui/components/ui/icons/glyphs';
import { IconAction } from '@/components/ui/icon-action';
import { Textarea } from '@/components/ui/textarea';
import { LEGACY_RECORD_PAGE, offeredValues } from '@/lib/modules/legacy-surfaces';
import { useOffersPage } from '@/lib/modules/use-offered-pages';
import { cn } from '@inflect/ui/lib/cn';
import { goesInPieces, sendInPieces } from '@/lib/upload/any-size';
import { useUploadSaved } from '@/lib/upload/use-upload-saved';
import { apiErrorMessage } from '@/lib/api-error';
// Shared with the list's Severity column and the Severity filter — this
// page rendered the raw enum (`CRITICAL`) next to a filter chip reading
// "Critical".
import { taskSeverityLabels } from '../filter-defs';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { composedContentLabel } from '../content-label';

// Status tone AND label both come from the shared `TASK_STATUS_BADGE` map
// (TP-1) — tone via `taskStatusVariant`, copy via the map's `labelKey`.
// Deriving the label record from that map (rather than hand-listing the
// statuses) is what keeps IN_REVIEW — the reviewer-gate linchpin — from
// silently going missing: adding a TaskStatus now populates every
// surface automatically. Severity tone stays `TASK_SEVERITY_VARIANT`.
const buildStatusLabels = (t: (k: string) => string): Record<string, string> =>
    Object.fromEntries(
        Object.entries(TASK_STATUS_BADGE).map(([status, spec]) => [status, t(spec.labelKey)]),
    );
const buildPriorityLabels = (t: (k: string) => string): Record<string, string> => ({
    P0: t('priorityLabels.P0'), P1: t('priorityLabels.P1'), P2: t('priorityLabels.P2'), P3: t('priorityLabels.P3'),
});
const buildTypeLabels = (t: (k: string) => string): Record<string, string> => ({
    AUDIT_FINDING: t('typeLabels.AUDIT_FINDING'), CONTROL_GAP: t('typeLabels.CONTROL_GAP'),
    INCIDENT: t('typeLabels.INCIDENT'), IMPROVEMENT: t('typeLabels.IMPROVEMENT'), TASK: t('typeLabels.TASK'),
});
// Every option here MUST resolve in `<EntityPicker>` — an offered target the
// picker can't fetch renders an empty dropdown and cannot be linked.
// `FILE` is deliberately absent: `TaskLinkEntityType` accepts it, but there is
// no file LIST endpoint (a file is reached through the record that holds it),
// so it can't be picked. Files are attached through the Evidence tab instead.
// Re-add it here the day a file list endpoint exists.
//
// `FRAMEWORK_REQUIREMENT` is absent for the same reason: the picker only
// resolves it when the caller supplies a `frameworkKey` in `extraQuery` (there
// is no global "all requirements" endpoint — only per-framework
// `/frameworks/{key}/tree`), and this page passes none, so it rendered an empty
// dropdown. Re-add it once the picker grows a framework selector; requirements
// remain linkable from the framework tree in the meantime.
const ENTITY_TYPE_OPTIONS = ['CONTROL', 'RISK', 'ASSET', 'EVIDENCE', 'POLICY', 'VENDOR', 'AUDIT_PACK', 'INCIDENT'];
const RELATION_OPTIONS = ['RELATES_TO', 'CAUSED_BY', 'MITIGATED_BY', 'EVIDENCE_FOR'];
// RESOLVED retired from the picker — it was redundant with CLOSED.
// Kept in STATUS_LABELS so a legacy RESOLVED task still shows the right
// badge; just not offered as a choice (a RESOLVED task is closed via
// the CLOSED option). CLOSED + CANCELED prompt for a resolution note.
const SELECTABLE_STATUSES = ['OPEN', 'TRIAGED', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'CLOSED', 'CANCELED'];
// `|| val` fallback — a status missing from the label map renders its raw
// value rather than a BLANK option. (Before the map derived from
// TASK_STATUS_BADGE, IN_REVIEW hit exactly this hole and shipped an
// unlabelled, unpickable entry in the status combobox.)
/**
 * Options the picker offers from `current`.
 *
 * The picker used to list every SELECTABLE_STATUSES entry regardless of
 * where the task actually was, so it advertised moves the server rejects:
 * a CLOSED task (terminal — no legal transitions out) still offered all
 * seven, and picking one 400'd. Filtering against the same
 * TASK_TRANSITIONS graph the usecase enforces means the menu can
 * only ever contain moves that will be accepted.
 *
 * `current` itself is always retained: the Combobox resolves its
 * displayed selection by finding `task.status` in this list, so dropping
 * it would blank the control. It is not a legal transition (`from ===
 * to` is a no-op the gate rejects) — it is the "you are here" entry, and
 * `requestStatusChange` ignores a re-pick of it.
 */
const buildTaskStatusCbOptions = (
    statusLabels: Record<string, string>,
    current?: string,
): ComboboxOption[] => {
    const reachable =
        current && current in TASK_TRANSITIONS
            ? TASK_TRANSITIONS[current as TaskStatusValue]
            : null;
    const offered = SELECTABLE_STATUSES.filter(
        (val) => !reachable || val === current || reachable.has(val as TaskStatusValue),
    );
    // A status no longer offered as a choice (a legacy RESOLVED) is still
    // where the task IS; dropping it left the control blank (#5313).
    if (current && !offered.includes(current)) offered.unshift(current);
    return offered.map((val) => ({ value: val, label: statusLabels[val] || val }));
};

/**
 * Terminal status → the imperative verb for the confirm dialog. Kept
 * separate from STATUS_LABELS, which holds the past-tense STATE names
 * ("Closed") used on badges — the two are different registers and
 * conflating them is what produced "Closed task?" as an action prompt.
 */
/**
 * Message to show for a caught error, falling back to localized copy.
 *
 * The call sites used to spell `e instanceof Error ? e.message : t(...)`
 * inline. Every throw site here constructs an Error, so the `t(...)` arm
 * was unreachable — and the arm that DID run happily rendered an empty
 * string when the Error carried no message (`new Error()`, or a server
 * body whose `error` field was ""), producing a blank toast. Checking the
 * message itself rather than the instance makes the fallback reachable
 * for the case that actually occurs.
 */
function errorMessage(e: unknown, fallback: string): string {
    return e instanceof Error && e.message.trim() ? e.message : fallback;
}

/**
 * Single `res.ok` gate for every mutation on this page.
 *
 * Each `useTenantMutation` `mutationFn` funnels through here: a non-2xx
 * response becomes a `throw`, which is what drives BOTH halves of the
 * contract — SWR rolls the optimistic cache write back (`rollbackOnError`,
 * the hook default) and `trigger()` re-throws so the caller can surface
 * the reason (toast or inline banner). A `mutationFn` that resolves on a
 * 4xx would paint success over a write that never happened, which is the
 * exact regression `tests/rendered/task-detail-mutation-failures.test.tsx`
 * fails on.
 *
 * The server's own message is preferred over `fallback` so a reviewer-gate
 * 403 or a missing-resolution 400 reaches the user verbatim. It sits at
 * `error.message` in the API envelope (`{ error: { code, message } }`);
 * reading only a string `error` fell through to `fallback` on every real
 * refusal.
 */
async function okOrThrow(res: Response, fallback: string): Promise<Response> {
    if (res.ok) return res;
    const data: unknown = await res.json().catch(() => null);
    throw new Error(apiErrorMessage(data, fallback));
}

const TERMINAL_STATUS_VERB_KEY: Record<string, string> = {
    CLOSED: 'detail.close',
    CANCELED: 'detail.cancelVerb',
};

/**
 * The assignee and reviewer rows: label, current name, a people picker and
 * its button. The row wraps; below `sm` the picker and the button each take
 * a full line, so neither can be pushed past the edge of a phone.
 */
const ASSIGNMENT_ROW = 'flex flex-wrap items-center gap-compact';
const ASSIGNMENT_PICKER = 'w-full sm:w-64';
const ASSIGNMENT_BUTTON = 'w-full sm:w-auto';

type Tab = 'overview' | 'evidence' | 'links' | 'comments' | 'activity';

const buildFindingSourceLabels = (t: (k: string) => string): Record<string, string> => ({
    INTERNAL: t('findingSourceLabels.INTERNAL'), EXTERNAL_AUDITOR: t('findingSourceLabels.EXTERNAL_AUDITOR'), PEN_TEST: t('findingSourceLabels.PEN_TEST'), INCIDENT: t('findingSourceLabels.INCIDENT'),
});
const buildGapTypeLabels = (t: (k: string) => string): Record<string, string> => ({
    DESIGN: t('gapTypeLabels.DESIGN'), OPERATING_EFFECTIVENESS: t('gapTypeLabels.OPERATING_EFFECTIVENESS'), DOCUMENTATION: t('gapTypeLabels.DOCUMENTATION'),
});


// getTask → TaskRepository.getById (full Task + relations + _count).
interface TaskDetail {
    id: string;
    title: string;
    description: string | null;
    type: string;
    severity: string;
    priority: string;
    status: string;
    dueAt: string | null;
    createdAt: string;
    completedAt: string | null;
    resolution: string | null;
    key: string | null;
    assigneeUserId: string | null;
    reviewerUserId: string | null;
    metadataJson: { findingSource?: string | null; controlGapType?: string | null } | null;
    // The authored steps of a template task (TaskChecklistSchema). Untyped
    // here on purpose: `parseTaskChecklist` is the one reader.
    checklistJson?: unknown;
    assignee: { name: string | null } | null;
    createdBy: { name: string | null } | null;
    // TP-6 — reviewer + watchers, both returned by getById.
    reviewer: { id: string; name: string | null; email: string | null } | null;
    /**
     * #4278 — whether the reviewer can sign this task off (`null` with no
     * reviewer). False for a reviewer named before the rule whose role
     * cannot edit tasks, or one no longer an active member.
     */
    reviewerCanSignOff?: boolean | null;
    watchers: {
        id: string;
        userId: string;
        user: { id: string; name: string | null; email: string | null } | null;
    }[];
    control: { id: string; code: string | null; name: string } | null;
    // TP-4 — the originating source(s), for the provenance back-link.
    findingId: string | null;
    finding: { id: string; title: string; status: string } | null;
    remediatedVulnerabilities: {
        id: string;
        cveId: string;
        status: string;
        asset: { id: string; name: string } | null;
    }[];
    _count: { evidence: number; links: number; comments: number };
}

// Comments tab — TaskCommentRepository.listByTask (include createdBy).
interface TaskCommentRow {
    id: string;
    body: string;
    createdAt: string;
    createdBy: { name: string | null } | null;
}

// Activity tab — auditLog.findMany (include user).
interface TaskActivityRow {
    id: string;
    action: string;
    details: string | null;
    createdAt: string;
    user: { name: string | null } | null;
}

export default function TaskDetailPage() {
    const t = useTranslations('tasks');
    const tc = useContentText();
    const STATUS_LABELS = buildStatusLabels(t);
    const PRIORITY_LABELS = buildPriorityLabels(t);
    const TYPE_LABELS = buildTypeLabels(t);
    const FINDING_SOURCE_LABELS = buildFindingSourceLabels(t);
    const GAP_TYPE_LABELS = buildGapTypeLabels(t);
    const SEVERITY_LABELS = taskSeverityLabels(t);
    // The link form's choices by name, not as stored codes (#5313): each has
    // a label at `tasks.linkEntity.<TYPE>` / `tasks.linkRelation.<RELATION>`.
    // None in an EXPLICIT module workspace, which has no GRC record to link.
    const offersPage = useOffersPage();
    const ENTITY_TYPE_CB_OPTIONS: ComboboxOption[] = offeredValues(
        ENTITY_TYPE_OPTIONS,
        LEGACY_RECORD_PAGE,
        offersPage,
    ).map((v) => ({
        value: v,
        label: t(`linkEntity.${v}` as Parameters<typeof t>[0]),
    }));
    const RELATION_CB_OPTIONS: ComboboxOption[] = RELATION_OPTIONS.map((v) => ({
        value: v,
        label: t(`linkRelation.${v}` as Parameters<typeof t>[0]),
    }));
    const params = useParams();
    const router = useRouter();
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const { permissions, appPermissions, tenantSlug, userId } = useTenantContext();
    const taskId = params?.taskId as string;
    // Ordered ids for the prev/next stepper beside the name — list order,
    // so stepping walks the sequence the user just saw.
    const taskIds = useEntityListIds(CACHE_KEYS.tasks.list());
    const triggerUndoToast = useToastWithUndo();
    const toast = useToast();

    const [tab, setTab] = useState<Tab>('overview');

    // Mutation in-flight flags (UI-disable only — not data).
    const [changingStatus, setChangingStatus] = useState(false);
    // Terminal-status close prompt: the status awaiting a resolution
    // note (null = no prompt open) + the note draft + last error.
    const [pendingTerminalStatus, setPendingTerminalStatus] = useState<string | null>(null);
    const [resolutionDraft, setResolutionDraft] = useState('');
    const [statusError, setStatusError] = useState('');
    const [assigning, setAssigning] = useState(false);
    // Assignee-picker draft. `undefined` = untouched (mirror the
    // task's persisted assignee); `string | null` = an explicit pick.
    const [assigneeDraft, setAssigneeDraft] = useState<string | null | undefined>(undefined);
    // TP-6 — reviewer-picker draft (same three-state contract as the
    // assignee draft) + in-flight flag.
    const [reviewerDraft, setReviewerDraft] = useState<string | null | undefined>(undefined);
    const [savingReviewer, setSavingReviewer] = useState(false);
    // TP-6 — watch/unwatch in-flight flag (UI-disable only).
    const [watchPending, setWatchPending] = useState(false);
    // The checklist step whose tick is in flight (one at a time per step).
    const [pendingChecklistItemId, setPendingChecklistItemId] = useState<string | null>(null);

    // Link form state.
    const [showLinkForm, setShowLinkForm] = useState(false);
    const [linkEntityType, setLinkEntityType] = useState('CONTROL');
    const [linkEntityId, setLinkEntityId] = useState('');
    const [linkRelation, setLinkRelation] = useState('RELATES_TO');
    const [savingLink, setSavingLink] = useState(false);

    // Evidence form state — mirrors the control "+ Evidence" form: a
    // single form that either uploads a file OR links a URL.
    const [showEvidenceForm, setShowEvidenceForm] = useState(false);
    const [evidenceUrl, setEvidenceUrl] = useState('');
    const [evidenceNote, setEvidenceNote] = useState('');
    const [fileToUpload, setFileToUpload] = useState<File | null>(null);
    const [fileUploadTitle, setFileUploadTitle] = useState('');
    const [evidenceError, setEvidenceError] = useState('');
    const [savingEvidence, setSavingEvidence] = useState(false);
    const fileUploadRef = useRef<HTMLInputElement>(null);

    // Comment form state.
    const [commentBody, setCommentBody] = useState('');
    const [savingComment, setSavingComment] = useState(false);

    // Edit-task modal state — hosts the shared inline autosave
    // TaskEditPanel (form variant). No local form/save state: the panel
    // owns its own autosave lifecycle.
    const [showEditModal, setShowEditModal] = useState(false);

    // `POST /tasks/:id/comments` asks `tasks.edit`, and so does
    // `assertCanCommentOnTasks` — that key and nothing else (owner decision,
    // 2026-11-12, #5376). So AUDITOR and AI_ADMIN, whose sets hold no
    // `tasks.edit`, get no comment box, and a custom role that grants it does,
    // whatever its base role.
    const canComment = appPermissions.tasks.edit;
    // `DELETE /tasks/:id` asks `admin.manage` and `tasks.edit`, and `deleteTask`
    // asserts the admin tier, so Delete is offered on all of them, as the Tasks list's bulk
    // delete is. On the write tier alone an EDITOR was offered it and refused
    // after the undo window (owner decision, 2026-10-26).
    const canDeleteTask =
        !!permissions.canAdmin && appPermissions.admin.manage && appPermissions.tasks.edit;

    // #4360 — each write control asks the key its route checks, on top of
    // the write tier, as the Tasks list does. The write tier alone let a
    // custom role built on Editor, but without the key, open a control the
    // server then refused. Built-in roles hold every key their tier implies,
    // so they see no change.
    const canEditTask = !!permissions.canWrite && appPermissions.tasks.edit;
    const canAssignTask = !!permissions.canWrite && appPermissions.tasks.assign;
    // A file goes to `/evidence/uploads` (`evidence.upload`); a URL link and
    // an unlink go to the task's own evidence routes (`tasks.edit`).
    const canUploadTaskEvidence = !!permissions.canWrite && appPermissions.evidence.upload;

    // #102 item 5 — the page read the task and each tab via raw
    // useState + useEffect + fetch, and every mutation re-fetched the
    // whole task. Migrated to `useTenantSWR` (Epic 69 — the pattern
    // this file's own TODO asked for, and the one the sibling
    // control-detail page uses). Tab data fetches lazily through a
    // null SWR key while its tab is inactive; mutations write the
    // cache through `mutate` — optimistic for instant feedback, then
    // revalidate to reconcile server-derived fields.
    const taskQuery = useTenantSWR<TaskDetail>(taskId ? `/tasks/${taskId}` : null);
    const task = taskQuery.data ?? null;
    const loading = taskQuery.isLoading;
    const error = taskQuery.error
        ? errorMessage(taskQuery.error, t('detail.notFound'))
        : '';

    const linksQuery = useTenantSWR<TaskLinkRow[]>(
        taskId && tab === 'links' ? `/tasks/${taskId}/links` : null,
    );
    const links = linksQuery.data ?? [];
    const linksLoading = linksQuery.isLoading;

    // Task Evidence tab — same `{ links, evidence }` payload the control
    // evidence tab fetches, so the shared <EvidenceSubTable> renders it.
    const evidenceQuery = useTenantSWR<EvidenceTabData>(
        taskId && tab === 'evidence' ? `/tasks/${taskId}/evidence` : null,
    );

    const commentsQuery = useTenantSWR<TaskCommentRow[]>(
        taskId && tab === 'comments' ? `/tasks/${taskId}/comments` : null,
    );
    const comments = commentsQuery.data ?? [];
    const commentsLoading = commentsQuery.isLoading;

    const activityQuery = useTenantSWR<TaskActivityRow[]>(
        taskId && tab === 'activity' ? `/tasks/${taskId}/activity` : null,
    );
    const activity = activityQuery.data ?? [];
    const activityLoading = activityQuery.isLoading;

    // B3-4 — reach the LIST + KPI caches, not just this page's four keys.
    //
    // Every mutation here used to write only `taskQuery` / `linksQuery` /
    // `evidenceQuery` / `commentsQuery`. Change a status or an assignee,
    // press Back, and the table row AND the KPI strip above it still showed
    // the old values until a hard reload — the list is a SEPARATE SWR key
    // per filter variant, and `/tasks/metrics` is a third key computed
    // server-side over the whole register.
    //
    // A predicate (not `useTenantMutation`'s `invalidate:` array) is
    // required: that array does an EXACT key match, and the list cache holds
    // one entry per filter combination (`/tasks?status=OPEN`, …). Only a
    // prefix predicate reaches them all. This mirrors `invalidateAllTasks`
    // in `TasksClient` — which is a component-local `useCallback` there, so
    // it cannot be imported (the audit's claim that it is exported is
    // wrong). Hoisting the two into one shared hook is the follow-up; it
    // touches `TasksClient`, which is out of this change's scope.
    const { mutate: swrMutate } = useSWRConfig();
    const invalidateTaskLists = useCallback(() => {
        const listPrefix = apiUrl(CACHE_KEYS.tasks.list());
        const metricsUrl = apiUrl(CACHE_KEYS.tasks.metrics());
        return swrMutate(
            (key) =>
                typeof key === 'string' &&
                (key === listPrefix ||
                    key.startsWith(`${listPrefix}?`) ||
                    key === metricsUrl ||
                    key.startsWith(`${metricsUrl}?`)),
            undefined,
            { revalidate: true },
        );
    }, [apiUrl, swrMutate]);

    // ─── Mutations (B3-4 — useTenantMutation) ────────────────────────
    //
    // Seven of the page's eleven fetch mutations are one round trip:
    // predict → POST → reconcile. Those are exactly the shape the hook
    // owns, so the hand-rolled `mutate(patch, {revalidate:false})` +
    // `try/catch/finally { mutate() }` dance is gone — `optimisticUpdate`
    // paints, `rollbackOnError` (default) reverts on throw, and the
    // post-success revalidation picks up server-derived fields.
    //
    // The other four (`removeWatcher`, `removeLink`, `removeEvidence`,
    // `handleDeleteTask`) are Epic 67 DELAYED-commit flows and deliberately
    // stay hand-rolled. The hook snapshots the cache when `trigger()` runs;
    // in an undo-toast flow that is 5 s AFTER the optimistic removal, so
    // `rollbackOnError` would "restore" the already-filtered list and the
    // row would stay gone on a failed commit. Their snapshots are taken
    // before the paint, which is why they are correct today.
    const statusMutation = useTenantMutation<
        TaskDetail,
        { status: string; resolution: string | null },
        Response
    >({
        key: `/tasks/${taskId}`,
        mutationFn: async ({ status, resolution }) =>
            okOrThrow(
                await fetch(apiUrl(`/tasks/${taskId}/status`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(
                        resolution ? { status, resolution } : { status },
                    ),
                }),
                t('detail.failedStatus'),
            ),
        optimisticUpdate: (cur, { status }) => (cur ? { ...cur, status } : cur),
    });

    const assignMutation = useTenantMutation<TaskDetail, string | null, Response>({
        key: `/tasks/${taskId}`,
        mutationFn: async (assigneeUserId) =>
            okOrThrow(
                await fetch(apiUrl(`/tasks/${taskId}/assign`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ assigneeUserId }),
                }),
                t('detail.assignFailed'),
            ),
        optimisticUpdate: (cur, assigneeUserId) =>
            cur ? { ...cur, assigneeUserId } : cur,
    });

    const reviewerMutation = useTenantMutation<TaskDetail, string | null, Response>({
        key: `/tasks/${taskId}`,
        mutationFn: async (reviewerUserId) =>
            okOrThrow(
                await fetch(apiUrl(`/tasks/${taskId}`), {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ reviewerUserId }),
                }),
                t('detail.reviewerFailed'),
            ),
        optimisticUpdate: (cur, reviewerUserId) =>
            cur ? { ...cur, reviewerUserId } : cur,
    });

    const checklistMutation = useTenantMutation<
        TaskDetail,
        { itemId: string; done: boolean },
        Response
    >({
        key: `/tasks/${taskId}`,
        mutationFn: async ({ itemId, done }) =>
            okOrThrow(
                await fetch(apiUrl(`/tasks/${taskId}/checklist/${encodeURIComponent(itemId)}`), {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ done }),
                }),
                t('checklist.toggleFailed'),
            ),
        optimisticUpdate: (cur, { itemId, done }) =>
            cur
                ? {
                      ...cur,
                      checklistJson: parseTaskChecklist(cur.checklistJson).map((item) =>
                          item.id === itemId ? { ...item, done } : item,
                      ),
                  }
                : cur,
    });

    // No `optimisticUpdate`: the watchers array is server-shaped (it carries
    // the display name the POST response resolves), so predicting it would
    // paint a row the reconcile immediately replaces.
    const watchMutation = useTenantMutation<
        TaskDetail,
        { watching: boolean },
        Response
    >({
        key: `/tasks/${taskId}`,
        mutationFn: async ({ watching }) =>
            okOrThrow(
                watching
                    ? await fetch(
                          apiUrl(
                              `/tasks/${taskId}/watchers?userId=${encodeURIComponent(userId)}`,
                          ),
                          { method: 'DELETE' },
                      )
                    : await fetch(apiUrl(`/tasks/${taskId}/watchers`), {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: '{}',
                      }),
                t('detail.watchFailed'),
            ),
    });

    // `invalidate` carries the TASK key here (exact match, no query string)
    // because the Links tab badge reads `task._count.links`, not `links`.
    const addLinkMutation = useTenantMutation<
        TaskLinkRow[],
        { entityType: string; entityId: string; relation: string },
        Response
    >({
        key: `/tasks/${taskId}/links`,
        mutationFn: async (input) =>
            okOrThrow(
                await fetch(apiUrl(`/tasks/${taskId}/links`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(input),
                }),
                t('detail.addLinkFailed'),
            ),
        invalidate: [`/tasks/${taskId}`],
    });

    const addEvidenceMutation = useTenantMutation<
        EvidenceTabData,
        { file: File; title: string } | { url: string; note?: string },
        Response
    >({
        key: `/tasks/${taskId}/evidence`,
        mutationFn: async (input) => {
            if ('file' in input) {
                const formData = new FormData();
                formData.append('file', input.file);
                if (input.title) formData.append('title', input.title);
                formData.append('taskId', taskId);
                return okOrThrow(
                    await fetch(apiUrl('/evidence/uploads'), {
                        method: 'POST',
                        body: formData,
                    }),
                    t('detail.uploadFailed'),
                );
            }
            return okOrThrow(
                await fetch(apiUrl(`/tasks/${taskId}/evidence`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ url: input.url, note: input.note }),
                }),
                t('detail.linkEvidenceFailed'),
            );
        },
        invalidate: [`/tasks/${taskId}`],
    });

    const addCommentMutation = useTenantMutation<
        TaskCommentRow[],
        string,
        Response
    >({
        key: `/tasks/${taskId}/comments`,
        mutationFn: async (body) =>
            okOrThrow(
                await fetch(apiUrl(`/tasks/${taskId}/comments`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ body }),
                }),
                t('detail.addCommentFailed'),
            ),
        invalidate: [`/tasks/${taskId}`],
    });

    // Effective assignee for the picker — the draft if the user has
    // touched it, otherwise the task's persisted assignee.
    const assigneeValue: string | null =
        assigneeDraft !== undefined
            ? assigneeDraft
            : (task?.assigneeUserId ?? null);

    // A terminal status (CLOSED / CANCELED) requires a resolution note
    // server-side (S8 audit control). Picking one opens a small prompt
    // for the note; non-terminal changes commit immediately.
    const requestStatusChange = (status: string) => {
        setStatusError('');
        // Re-picking the status the task already has is a no-op the
        // server rejects (`from === to`). The option is only in the list
        // so the Combobox can display the current selection.
        if (status === taskQuery.data?.status) return;
        if ((TERMINAL_TASK_STATUSES as readonly string[]).includes(status)) {
            setResolutionDraft('');
            setPendingTerminalStatus(status);
            return;
        }
        void commitStatus(status, null);
    };

    const commitStatus = async (status: string, resolution: string | null) => {
        setChangingStatus(true);
        setStatusError('');
        try {
            await statusMutation.trigger({ status, resolution });
            setPendingTerminalStatus(null);
            // The list row AND the KPI strip both key off status.
            await invalidateTaskLists();
        } catch (e) {
            const message = errorMessage(e, t('detail.failedStatus'));
            setStatusError(message);
            // `statusError` only renders inside the terminal-status modal.
            // A non-terminal change (OPEN → IN_PROGRESS, a reviewer-gate
            // 403, …) has no modal open, so the banner had nowhere to
            // show. Toast covers that path; the modal keeps its inline
            // banner, which stays visible next to the note field.
            if (pendingTerminalStatus === null) {
                toast.error(message);
            }
        } finally {
            setChangingStatus(false);
        }
    };

    const handleAssign = async () => {
        setAssigning(true);
        try {
            await assignMutation.trigger(assigneeValue || null);
            await invalidateTaskLists();
        } catch (e) {
            toast.error(errorMessage(e, t('detail.assignFailed')));
            // Drop the rejected pick. `assigneeValue` prefers the draft
            // over the server value, so leaving it set would keep showing
            // the assignee the server just refused — while the rollback
            // reverts `task.assigneeUserId` to the real one. The label and
            // the picker would name two different people until the page
            // remounts. `undefined` (not null) is the reset: null is a
            // real value meaning "unassigned".
            setAssigneeDraft(undefined);
        } finally {
            setAssigning(false);
        }
    };

    // TP-6 — set/clear the reviewer via the shared task update path
    // (PATCH /tasks/:id { reviewerUserId }). Surfaces failures via toast.
    const reviewerValue: string | null =
        reviewerDraft !== undefined
            ? reviewerDraft
            : (task?.reviewerUserId ?? null);
    const handleAssignReviewer = async () => {
        setSavingReviewer(true);
        try {
            await reviewerMutation.trigger(reviewerValue || null);
            await invalidateTaskLists();
        } catch (e) {
            toast.error(errorMessage(e, t('detail.reviewerFailed')));
            // Same reset as handleAssign — see the note there.
            setReviewerDraft(undefined);
        } finally {
            setSavingReviewer(false);
        }
    };

    // One checklist step at a time. Optimistic, like status: the tick lands
    // at once and `okOrThrow` rolls it back if the write is refused.
    const toggleChecklistItem = async (itemId: string, done: boolean) => {
        setPendingChecklistItemId(itemId);
        try {
            await checklistMutation.trigger({ itemId, done });
        } catch (e) {
            toast.error(errorMessage(e, t('checklist.toggleFailed')));
        } finally {
            setPendingChecklistItemId(null);
        }
    };

    // TP-6 — watch/unwatch toggle for the current user, plus per-row
    // remove. Both revalidate the task detail (its `watchers` array
    // drives the list). Failures surface via toast; no fire-and-forget.
    const isWatching = !!task?.watchers?.some((w) => w.userId === userId);
    const toggleWatch = async () => {
        setWatchPending(true);
        try {
            await watchMutation.trigger({ watching: isWatching });
        } catch (e) {
            toast.error(errorMessage(e, t('detail.watchFailed')));
        } finally {
            setWatchPending(false);
        }
    };

    // Epic 67 — delayed-commit watcher removal, matching `removeLink` and
    // `removeEvidence`. This was a bare fire-and-forget DELETE: one click
    // and the watcher was gone with no confirm and no way back, even
    // though the undo-toast hook was already imported and used by the two
    // sibling remove flows on this very page.
    const removeWatcher = (watcherUserId: string) => {
        const previous = taskQuery.data;
        // Optimistic drop so the row disappears on click; the undo path
        // and the failure path both restore this snapshot.
        void taskQuery.mutate(
            (cur: TaskDetail | undefined) =>
                cur
                    ? {
                          ...cur,
                          watchers: (cur.watchers ?? []).filter(
                              (w) => w.userId !== watcherUserId,
                          ),
                      }
                    : cur,
            { revalidate: false },
        );
        triggerUndoToast({
            message: t('detail.watcherRemoved'),
            undoMessage: t('detail.undo'),
            action: async () => {
                const res = await fetch(
                    apiUrl(
                        `/tasks/${taskId}/watchers?userId=${encodeURIComponent(watcherUserId)}`,
                    ),
                    { method: 'DELETE' },
                );
                if (!res.ok) throw new Error(t('detail.watchFailed'));
                await taskQuery.mutate();
            },
            undoAction: () => {
                void taskQuery.mutate(previous, { revalidate: false });
            },
            onError: () => {
                void taskQuery.mutate(previous, { revalidate: false });
            },
        });
    };

    /**
     * Delete this task (soft — recoverable from the list's Deleted view).
     *
     * Navigates back to the list immediately: leaving the user on the
     * detail page of a row that is now deleted would be a dead end. The
     * undo window still runs from the list, and Undo simply cancels the
     * commit — nothing to restore, because the DELETE never fired.
     */
    const handleDeleteTask = () => {
        const title = taskQuery.data?.title ?? '';
        router.push(tenantHref('/tasks'));
        triggerUndoToast({
            message: t('detail.taskDeleted', { title: tc(title) }),
            undoMessage: t('detail.undo'),
            action: async () => {
                const res = await fetch(apiUrl(`/tasks/${taskId}`), {
                    method: 'DELETE',
                });
                await okOrThrow(res, t('detail.deleteFailed'));
                // The row must leave the list and the KPI counters must
                // drop — neither is this page's SWR key.
                await invalidateTaskLists();
            },
            onError: (err: unknown) => {
                toast.error(
                    errorMessage(err, t('detail.deleteFailed')),
                );
            },
        });
    };

    const addLink = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!linkEntityId.trim()) return;
        setSavingLink(true);
        try {
            await addLinkMutation.trigger({
                entityType: linkEntityType,
                entityId: linkEntityId,
                relation: linkRelation,
            });
            setLinkEntityId('');
            setShowLinkForm(false);
        } catch (e) {
            // A failed link add used to be swallowed, leaving the form
            // "succeeding" with nothing linked. Surface it.
            toast.error(errorMessage(e, t('detail.addLinkFailed')));
        } finally {
            setSavingLink(false);
        }
    };

    // Epic 67 — delayed-commit link removal. Optimistic SWR cache
    // filter so the row disappears immediately; undo restores it,
    // commit-failure rolls back.
    const removeLink = (linkId: string) => {
        const previous = linksQuery.data ?? [];
        void linksQuery.mutate(
            previous.filter((l) => l.id !== linkId),
            { revalidate: false },
        );
        triggerUndoToast({
            message: t('detail.linkRemoved'),
            undoMessage: t('detail.undo'),
            action: async () => {
                const res = await fetch(
                    apiUrl(`/tasks/${taskId}/links/${linkId}`),
                    { method: 'DELETE' },
                );
                if (!res.ok) throw new Error(t('detail.removeLinkFailed'));
                // The Links tab badge reads `task._count.links`, which
                // lives on the TASK payload — not on `linksQuery`. Without
                // this the row vanished but the badge kept the old count
                // until a full reload. Mirrors `removeEvidence`.
                await Promise.all([linksQuery.mutate(), taskQuery.mutate()]);
            },
            undoAction: () => {
                void linksQuery.mutate(previous, { revalidate: false });
            },
            onError: () => {
                void linksQuery.mutate(previous, { revalidate: false });
            },
        });
    };

    const resetEvidenceForm = () => {
        setEvidenceUrl('');
        setEvidenceNote('');
        setFileToUpload(null);
        setFileUploadTitle('');
        setEvidenceError('');
        if (fileUploadRef.current) fileUploadRef.current.value = '';
        setShowEvidenceForm(false);
    };

    // A large file is sent in pieces and arrives later (the uploads panel).
    useUploadSaved(() => void evidenceQuery.mutate());

    // Unified "+ Evidence" submit — mirrors the control evidence form. A
    // chosen file uploads via /evidence/uploads (FileRecord + Evidence
    // tagged with this taskId); otherwise a non-empty URL links a LINK
    // evidence row to the task. Both land in this task's Evidence tab
    // AND the Evidence Library.
    const addEvidence = async (e: React.FormEvent) => {
        e.preventDefault();
        setEvidenceError('');
        const input = fileToUpload
            ? { file: fileToUpload, title: fileUploadTitle }
            : { url: evidenceUrl.trim(), note: evidenceNote || undefined };
        if (!('file' in input) && !input.url) {
            setEvidenceError(t('detail.chooseFileOrUrl'));
            return;
        }
        setSavingEvidence(true);
        try {
            if (fileToUpload && goesInPieces(fileToUpload)) {
                await sendInPieces(apiUrl('/uploads'), fileToUpload, {
                    purpose: 'EVIDENCE_FILE',
                    details: { taskId, title: fileUploadTitle.trim() || undefined },
                });
                resetEvidenceForm();
                return;
            }
            await addEvidenceMutation.trigger(input);
            resetEvidenceForm();
        } catch (err: unknown) {
            // Inline (not toast): the form stays open with the user's
            // URL/file still in it, so the reason belongs next to it.
            setEvidenceError(
                errorMessage(
                    err,
                    'file' in input
                        ? t('detail.uploadFailed')
                        : t('detail.linkEvidenceFailed'),
                ),
            );
        } finally {
            setSavingEvidence(false);
        }
    };

    // Epic 67 — delayed-commit evidence removal (detach Evidence.taskId).
    // Optimistic SWR filter so the row disappears immediately; undo
    // restores it, commit-failure rolls back.
    const removeEvidence = (evidenceId: string) => {
        const previous = evidenceQuery.data;
        void evidenceQuery.mutate(
            previous
                ? { ...previous, evidence: (previous.evidence ?? []).filter((ev) => ev.id !== evidenceId) }
                : previous,
            { revalidate: false },
        );
        triggerUndoToast({
            message: t('detail.evidenceRemoved'),
            undoMessage: t('detail.undo'),
            action: async () => {
                const res = await fetch(
                    apiUrl(`/tasks/${taskId}/evidence/${evidenceId}`),
                    { method: 'DELETE' },
                );
                if (!res.ok) throw new Error(t('detail.removeEvidenceFailed'));
                await Promise.all([evidenceQuery.mutate(), taskQuery.mutate()]);
            },
            undoAction: () => {
                void evidenceQuery.mutate(previous, { revalidate: false });
            },
            onError: () => {
                void evidenceQuery.mutate(previous, { revalidate: false });
            },
        });
    };

    const addComment = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!commentBody.trim()) return;
        setSavingComment(true);
        try {
            await addCommentMutation.trigger(commentBody);
            setCommentBody('');
        } catch (e) {
            // Surface a failed comment post instead of clearing the box
            // as if it succeeded.
            toast.error(errorMessage(e, t('detail.addCommentFailed')));
        } finally {
            setSavingComment(false);
        }
    };

    const breadcrumbs = [
        { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
        { label: t('crumb.tasks'), href: tenantHref('/tasks') },
        { label: tc(task?.title) ?? t('detail.crumbTaskFallback') },
    ];
    if (loading) {
        return (
            <EntityDetailLayout loading title="" breadcrumbs={breadcrumbs}>
                <></>
            </EntityDetailLayout>
        );
    }
    if (error) {
        return (
            <EntityDetailLayout error={error} title="" breadcrumbs={breadcrumbs}>
                <></>
            </EntityDetailLayout>
        );
    }
    if (!task) {
        return (
            <EntityDetailLayout empty={{ message: t('detail.notFoundEmpty') }} title="" breadcrumbs={breadcrumbs}>
                <></>
            </EntityDetailLayout>
        );
    }

    const tabs: { key: Tab; label: string; count?: number }[] = [
        { key: 'overview', label: t('detail.tabOverview') },
        ...(offersPage(LEGACY_RECORD_PAGE.EVIDENCE)
            ? [{ key: 'evidence' as const, label: t('detail.tabEvidence'), count: evidenceQuery.data?.evidence?.length ?? task._count?.evidence }]
            : []),
        { key: 'links', label: t('detail.tabLinks'), count: task._count?.links ?? links.length },
        { key: 'comments', label: t('detail.tabComments'), count: task._count?.comments ?? comments.length },
        { key: 'activity', label: t('detail.tabActivity') },
    ];

    // The confirm title needs the IMPERATIVE verb ("Close task"), not the
    // status LABEL — interpolating STATUS_LABELS gave "Closed task" /
    // "Canceled task", which reads as a description of a finished state
    // rather than the action about to be taken. TERMINAL_STATUS_VERB_KEY
    // maps each terminal status to its verb.
    const terminalActionTitle = t('detail.terminalTitle', {
        verb:
            pendingTerminalStatus &&
            TERMINAL_STATUS_VERB_KEY[pendingTerminalStatus]
                ? t(TERMINAL_STATUS_VERB_KEY[pendingTerminalStatus])
                : t('detail.close'),
    });

    // Built here, not at the top of the component, because it depends on
    // the CURRENT status — the reachable set differs per task, and `task`
    // is only non-null past the guards above.
    const TASK_STATUS_CB_OPTIONS = buildTaskStatusCbOptions(
        STATUS_LABELS,
        task.status,
    );

    const isOverdue = task.dueAt && new Date(task.dueAt) < new Date() && !(TERMINAL_TASK_STATUSES as readonly string[]).includes(task.status);
    const metadata = task.metadataJson || {};

    // TP-4 — resolve the task's provenance into a single prominent
    // back-link + a plain-language "why this task exists / what
    // completing it does" line. Priority: vulnerability → finding →
    // control-gap (mostly mutually exclusive; a NIS2 gap-task carries
    // both a control and a finding, and closing the finding is the
    // meaningful completion effect, so finding wins over control).
    const primaryVuln = task.remediatedVulnerabilities?.[0] ?? null;
    const source: {
        label: string;
        href: string | null;
        why: string;
        linkId: string;
    } | null = primaryVuln
        ? {
              label: primaryVuln.asset
                  ? t('source.vulnLabel', { cve: primaryVuln.cveId, asset: primaryVuln.asset.name })
                  : t('source.vulnLabelNoAsset', { cve: primaryVuln.cveId }),
              href: primaryVuln.asset ? tenantHref(`/assets/${primaryVuln.asset.id}`) : null,
              why: t('source.vulnWhy', { cve: primaryVuln.cveId }),
              linkId: 'task-source-vuln-link',
          }
        : task.finding
          ? {
                label: t('source.findingLabel', { title: tc(task.finding.title) }),
                href: tenantHref('/findings'),
                why: t('source.findingWhy', { title: tc(task.finding.title) }),
                linkId: 'task-source-finding-link',
            }
          : task.control && task.type === 'CONTROL_GAP'
            ? {
                  label: task.control.code
                      ? t('source.controlLabel', { control: `${task.control.code} — ${tc(task.control.name)}` })
                      : t('source.controlLabel', { control: tc(task.control.name) }),
                  href: tenantHref(`/controls/${task.control.id}`),
                  why: t('source.controlWhy', {
                      control: task.control.code ?? tc(task.control.name),
                  }),
                  linkId: 'task-source-control-link',
              }
            : null;

    return (
        <EntityDetailLayout
            id="task-detail-page"
            back={{ smart: true }}
            breadcrumbs={breadcrumbs}

            title={<span id="task-title">{tc(task.title)}</span>}
            prevNext={{
                ids: taskIds,
                currentId: taskId,
                hrefFor: (id) => tenantHref(`/tasks/${id}`),
                labelSingular: 'task',
            }}
            meta={
                <MetaStrip
                    items={[
                        ...(task.key
                            ? [
                                  {
                                      label: t('detail.keyLabel'),
                                      value: (
                                          <CopyText
                                              value={task.key}
                                              label={t('detail.copyKeyAria', { key: task.key })}
                                              successMessage={t('detail.keyCopied')}
                                              className="text-xs text-content-subtle"
                                          >
                                              {task.key}
                                          </CopyText>
                                      ),
                                  } as const,
                              ]
                            : []),
                        {
                            kind: 'status' as const,
                            id: 'task-status',
                            label: t('detail.status'),
                            value:
                                STATUS_LABELS[task.status] ?? task.status,
                            variant: taskStatusVariant(task.status),
                        },
                        {
                            kind: 'status' as const,
                            id: 'task-severity',
                            label: t('detail.severity'),
                            value: SEVERITY_LABELS[task.severity] ?? task.severity,
                            variant:
                                TASK_SEVERITY_VARIANT[task.severity] ??
                                'neutral',
                        },
                        {
                            label: t('detail.type'),
                            value: TYPE_LABELS[task.type] ?? task.type,
                        },
                        ...(isOverdue
                            ? [
                                  {
                                      kind: 'status' as const,
                                      label: t('detail.sla'),
                                      value: t('detail.overdue'),
                                      variant: 'error' as const,
                                  },
                              ]
                            : []),
                    ]}
                />
            }
            actions={
                permissions.canWrite && (
                    <div className="flex items-center gap-tight">
                        {/* `POST /tasks/:id/status` asks `tasks.edit`. */}
                        {canEditTask && (
                            <Combobox
                                hideSearch
                                id="task-status-select"
                                selected={TASK_STATUS_CB_OPTIONS.find(o => o.value === task.status) ?? null}
                                setSelected={(opt) => { if (opt) requestStatusChange(opt.value); }}
                                options={TASK_STATUS_CB_OPTIONS}
                                disabled={changingStatus}
                                placeholder={t('detail.statusPlaceholder')}
                                // Item 29 — brand-color the status action (matches the
                                // primary "+ …" create buttons).
                                buttonProps={{ variant: 'primary', className: 'text-sm' }}
                            />
                        )}
                        {/* Single-task delete. `deleteTask` has existed in
                            the usecase layer all along with no UI reaching
                            it, so the only way to delete one task was to
                            select it in the list and use the bulk bar.
                            Soft delete → Epic 67 undo-toast, same as every
                            other routine destructive action here. */}
                        {canDeleteTask && (
                            <Button
                                variant="secondary"
                                size="sm"
                                id="delete-task-btn"
                                onClick={handleDeleteTask}
                            >
                                {t('detail.deleteTask')}
                            </Button>
                        )}
                    </div>
                )
            }
            tabs={tabs}
            activeTab={tab}
            onTabChange={(next) => setTab(next as Tab)}
        >
            {/* TP-4 — provenance banner: front-and-center back-link to
                the source that raised this task + a plain-language
                explanation of what completing the task does. Generic
                manual tasks (no source) render no banner. */}
            {source && (
                <div
                    className={cn(cardVariants({ density: 'compact' }), 'border-border-emphasis space-y-1')}
                    id="task-source-banner"
                    data-testid="task-source-banner"
                >
                    <div className="flex items-center gap-tight">
                        <span className="text-xs text-content-subtle uppercase">{t('source.heading')}</span>
                        {source.href ? (
                            <Link href={source.href} className={textLinkVariants({ tone: 'link' })} id={source.linkId}>
                                {source.label}
                            </Link>
                        ) : (
                            <span className="text-sm font-medium text-content-emphasis" id={source.linkId}>
                                {source.label}
                            </span>
                        )}
                    </div>
                    <p className="text-sm text-content-muted">{source.why}</p>
                </div>
            )}

            {/* Assignee / reviewer / watcher cards belong to the Overview
                tab — previously they rendered on every tab (evidence, links,
                comments, activity). Guarded here so they only show on Overview. */}
            {tab === 'overview' && (
            <>
            {/* Assignment controls — `POST /tasks/:id/assign` asks `tasks.assign`. */}
            {canAssignTask && (
                <div className={cardVariants({ density: 'compact' })}>
                    {/* The row WRAPS, and below `sm` the picker and its button
                        each take the full width. It was a fixed-width picker in
                        a row that never wrapped, which pushed Assign past the
                        right edge of a phone, where the shell's clip hid it. */}
                    <div className={ASSIGNMENT_ROW} id="task-assign-row">
                        <span className="text-sm text-content-muted">{t('detail.assigneeLabel')}</span>
                        <span className="min-w-0 break-words text-sm text-content-emphasis font-medium" id="task-assignee">
                            {task.assignee?.name || task.assigneeUserId || t('detail.unassigned')}
                        </span>
                        <div className={ASSIGNMENT_PICKER}>
                            <UserCombobox
                                id="task-assignee-input"
                                name="assigneeUserId"
                                tenantSlug={tenantSlug}
                                selectedId={assigneeValue}
                                onChange={(userId) =>
                                    setAssigneeDraft(userId ?? null)
                                }
                                placeholder={t('detail.unassigned')}
                                forceDropdown={false}
                            />
                        </div>
                        <Button variant="secondary" className={ASSIGNMENT_BUTTON} onClick={handleAssign} disabled={assigning} id="assign-task-btn">
                            {assigning ? t('detail.saving') : t('detail.assign')}
                        </Button>
                    </div>
                </div>
            )}

            {/* TP-6 — Reviewer assignment. Surfaces the previously
                dead `reviewerUserId` field: a people-picker to set the
                reviewer + a display of the current one. Wired through the
                shared task update path (PATCH /tasks/:id, `tasks.edit`).
                Who the reviewer is shows to everyone who can open the task;
                only a role that can edit tasks gets the picker (owner
                decision, 2026-10-26), and once a reviewer is named, only
                that reviewer or an admin, as the server decides it. */}
            <div className={cardVariants({ density: 'compact' })} id="task-reviewer-card">
                <div className={ASSIGNMENT_ROW} id="task-reviewer-row">
                    <span className="text-sm text-content-muted">{t('detail.reviewerLabel')}</span>
                    <span className="min-w-0 break-words text-sm text-content-emphasis font-medium" id="task-reviewer">
                        {task.reviewer?.name || task.reviewerUserId || t('detail.noReviewer')}
                    </span>
                    {canEditTask && (!task.reviewerUserId || task.reviewerUserId === userId || permissions.canAdmin) && (
                        <>
                            <div className={ASSIGNMENT_PICKER}>
                                <UserCombobox
                                    id="task-reviewer-input"
                                    name="reviewerUserId"
                                    tenantSlug={tenantSlug}
                                    // Only members whose role can edit tasks —
                                    // the server refuses anyone else (#4278).
                                    audience="task-reviewer"
                                    selectedId={reviewerValue}
                                    onChange={(uid) => setReviewerDraft(uid ?? null)}
                                    placeholder={t('detail.noReviewer')}
                                    forceDropdown={false}
                                />
                            </div>
                            <Button variant="secondary" className={ASSIGNMENT_BUTTON} onClick={handleAssignReviewer} disabled={savingReviewer} id="assign-reviewer-btn">
                                {savingReviewer ? t('detail.saving') : t('detail.setReviewer')}
                            </Button>
                        </>
                    )}
                </div>
                {/* #4278 — a reviewer named before the rule, whose
                    role cannot edit tasks (or who has left), can never
                    sign the task off. Existing tasks were not
                    migrated; this is where it is said. An admin has the
                    picker that fixes it. */}
                {canEditTask && task.reviewerCanSignOff === false && (
                    <p className="mt-2 text-sm text-content-warning" id="task-reviewer-cannot-sign-off" role="status">
                        {t('detail.reviewerCannotSignOff')}
                    </p>
                )}
            </div>

            {/* TP-6 — Watchers. Surfaces the previously dead
                TaskWatcher model: a watch/unwatch toggle for the current
                user + the watcher list with per-row remove (own row, or
                any row for a member who may edit tasks). */}
            <div className={cardVariants({ density: 'compact' })} id="task-watchers">
                <div className="flex items-center gap-compact flex-wrap">
                    <span className="text-sm text-content-muted">{t('detail.watchersLabel')}</span>
                    {(task.watchers ?? []).length === 0 ? (
                        <span className="text-sm text-content-subtle" id="task-watchers-empty">{t('detail.noWatchers')}</span>
                    ) : (
                        <div className="flex items-center gap-compact flex-wrap">
                            {(task.watchers ?? []).map((w) => {
                                // Unsubscribing YOURSELF needs no write
                                // permission — it only changes your own
                                // notification feed. Removing someone else
                                // still does: `removeTaskWatcher` asserts
                                // the write tier AND `tasks.edit` for that.
                                // (#5313: it also asked OWNER/ADMIN, which the
                                // server does not, so an Editor was not offered it.)
                                const canRemove = w.userId === userId || canEditTask;
                                return (
                                    <span key={w.id} className="inline-flex items-center gap-tight">
                                        <StatusBadge variant="neutral">
                                            {w.user?.name || w.user?.email || t('detail.unknown')}
                                        </StatusBadge>
                                        {canRemove && (
                                            // IconAction, not a bare <button> with a
                                            // "×" text glyph: it supplies the tooltip,
                                            // the aria-label, and the focus ring the
                                            // raw element lacked.
                                            <IconAction
                                                variant="ghost"
                                                icon={<Xmark className="size-3.5" />}
                                                label={t('detail.removeWatcher')}
                                                className="text-content-subtle hover:text-content-error"
                                                id={`remove-watcher-${w.userId}`}
                                                onClick={() => removeWatcher(w.userId)}
                                            />
                                        )}
                                    </span>
                                );
                            })}
                        </div>
                    )}
                    {/* No `canWrite` gate: this toggle only ever
                        subscribes/unsubscribes the CURRENT user, which is a
                        personal notification preference rather than a change
                        to the task. Gating it on write rendered the watcher
                        card for READERS with a permanently inert control.
                        SECONDARY in both states (#3680): a personal preference
                        is not the task's primary action, and the label and
                        `aria-pressed` carry the state the variant used to. It
                        pays for the tenant-skill editor's save under
                        `primary-secondary-ratio`. */}
                    {(
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={toggleWatch}
                            disabled={watchPending}
                            aria-pressed={isWatching}
                            id="watch-toggle-btn"
                        >
                            {isWatching ? t('detail.unwatch') : t('detail.watch')}
                        </Button>
                    )}
                </div>
            </div>
            </>
            )}

            {/* Overview Tab */}
            {tab === 'overview' && (
                <div className={cn(cardVariants(), 'space-y-default')}>
                    {/* Overview header with Edit button — mirrors the
                        control detail overview edit affordance. */}
                    {canEditTask && (
                        <div className="flex justify-end -mt-1 -mb-2">
                            <Button
                                variant="secondary"
                                size="icon"
                                onClick={() => setShowEditModal(true)}
                                data-testid="task-edit-button"
                                id="task-edit-button"
                                aria-label={t('detail.editAria')}
                                title={t('detail.editAria')}
                            >
                                <Pen2 className="size-4" />
                            </Button>
                        </div>
                    )}
                    <div className="grid grid-cols-2 gap-section">
                        <div className="col-span-2">
                            <span className="text-xs text-content-subtle uppercase">{t('detail.description')}</span>
                            <p className="text-sm text-content-default mt-1 whitespace-pre-wrap">{tc(task.description) || t('detail.descriptionEmpty')}</p>
                        </div>
                        <div>
                            <span className="text-xs text-content-subtle uppercase">{t('detail.type')}</span>
                            <p className="text-sm text-content-default mt-1">{TYPE_LABELS[task.type] || task.type}</p>
                        </div>
                        <div>
                            <span className="text-xs text-content-subtle uppercase">{t('detail.priority')}</span>
                            <p className="text-sm text-content-default mt-1">{PRIORITY_LABELS[task.priority] || task.priority}</p>
                        </div>
                        <div>
                            <span className="text-xs text-content-subtle uppercase">{t('detail.assignee')}</span>
                            <p className="text-sm text-content-default mt-1">{task.assignee?.name || '—'}</p>
                        </div>
                        {/* "Reporter" removed — it bound the same createdBy.name
                            as "Created By" below (no separate reporter concept on
                            the Task model), so the row was a pure duplicate. */}
                        <div>
                            <span className="text-xs text-content-subtle uppercase">{t('detail.dueDate')}</span>
                            <p className="text-sm text-content-default mt-1">{task.dueAt ? formatDate(task.dueAt) : '—'}</p>
                        </div>
                        <div>
                            <span className="text-xs text-content-subtle uppercase">{t('detail.created')}</span>
                            <p className="text-sm text-content-default mt-1">{formatDateTime(task.createdAt)}</p>
                        </div>
                        <div>
                            <span className="text-xs text-content-subtle uppercase">{t('detail.createdBy')}</span>
                            <p className="text-sm text-content-default mt-1">{task.createdBy?.name || '—'}</p>
                        </div>
                        {task.control && (
                            <div>
                                <span className="text-xs text-content-subtle uppercase">{t('detail.control')}</span>
                                <p className="text-sm mt-1">
                                    <Link
                                        href={tenantHref(`/controls/${task.control.id}`)}
                                        className={textLinkVariants({ tone: 'link' })}
                                        id="task-control-link"
                                    >
                                        {task.control.code} — {tc(task.control.name)}
                                    </Link>
                                </p>
                            </div>
                        )}
                        {task.completedAt && (
                            <div>
                                <span className="text-xs text-content-subtle uppercase">{t('detail.completedAt')}</span>
                                <p className="text-sm text-content-success mt-1">{formatDateTime(task.completedAt)}</p>
                            </div>
                        )}
                        {task.resolution && (
                            <div className="col-span-2">
                                <span className="text-xs text-content-subtle uppercase">{t('detail.resolution')}</span>
                                <p className="text-sm text-content-default mt-1 whitespace-pre-wrap">{task.resolution}</p>
                            </div>
                        )}
                    </div>

                    <TaskChecklistPanel
                        items={parseTaskChecklist(task.checklistJson)}
                        guidance={parseTaskTemplateGuidance(task.metadataJson)}
                        canEdit={canEditTask}
                        onToggle={toggleChecklistItem}
                        pendingItemId={pendingChecklistItemId}
                    />

                    {/* Audit / Finding Fields from metadataJson */}
                    {(task.type === 'AUDIT_FINDING' || task.type === 'CONTROL_GAP') && (metadata.findingSource || metadata.controlGapType) && (
                        <div className="border-t border-border-default pt-4 mt-4">
                            <Heading level={3} className="mb-3">{t('detail.auditDetails')}</Heading>
                            <div className="grid grid-cols-2 gap-default">
                                {metadata.findingSource && (
                                    <div>
                                        <span className="text-xs text-content-subtle uppercase">{t('detail.findingSource')}</span>
                                        <p className="text-sm text-content-default mt-1">{FINDING_SOURCE_LABELS[metadata.findingSource] || metadata.findingSource}</p>
                                    </div>
                                )}
                                {metadata.controlGapType && (
                                    <div>
                                        <span className="text-xs text-content-subtle uppercase">{t('detail.controlGapType')}</span>
                                        <p className="text-sm text-content-default mt-1">{GAP_TYPE_LABELS[metadata.controlGapType] || metadata.controlGapType}</p>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Evidence Tab — same look + behaviour as the control
                Evidence tab: upload a file OR link a URL, both scoped to
                this task via Evidence.taskId. */}
            {tab === 'evidence' && (
                <div className="space-y-default">
                    <EvidenceAddForm
                        ids={{
                            trigger: 'add-evidence-btn',
                            form: 'task-evidence-form',
                            title: 'task-upload-title',
                            file: 'evidence-file-input',
                            url: 'evidence-url-input',
                            note: 'evidence-note-input',
                            error: 'task-evidence-error',
                            submit: 'submit-evidence-btn',
                        }}
                        canWrite={canEditTask || canUploadTaskEvidence}
                        canUpload={canUploadTaskEvidence}
                        canLink={canEditTask}
                        show={showEvidenceForm}
                        onToggleShow={() => setShowEvidenceForm(!showEvidenceForm)}
                        file={fileToUpload}
                        onFileChange={(f) => {
                            setFileToUpload(f);
                            if (f && !fileUploadTitle) setFileUploadTitle(f.name);
                        }}
                        fileInputRef={fileUploadRef}
                        title={fileUploadTitle}
                        onTitleChange={setFileUploadTitle}
                        url={evidenceUrl}
                        onUrlChange={setEvidenceUrl}
                        note={evidenceNote}
                        onNoteChange={setEvidenceNote}
                        onSubmit={addEvidence}
                        error={evidenceError}
                        uploading={savingEvidence && !!fileToUpload}
                        saving={savingEvidence && !fileToUpload}
                    />
                    {evidenceQuery.error ? (
                        <InlineEmptyState
                            title={t('detail.evidenceLoadErrorTitle')}
                            description={t('detail.evidenceLoadErrorDesc')}
                        />
                    ) : (
                        /* No `onUnlink` prop: that handler detaches a
                           ControlEvidenceLink join row, and tasks have no
                           such join — `getTaskEvidenceTab` always returns
                           `links: []` because evidence points at a task
                           directly via `Evidence.taskId`. This used to pass
                           `() => {}`, wiring a visible "Remove" button to a
                           no-op. Removing a task's evidence goes through
                           `onUnlinkEvidence`. */
                        <EvidenceSubTable
                            data={evidenceQuery.data}
                            loading={evidenceQuery.isLoading && !evidenceQuery.data}
                            canWrite={canEditTask}
                            onUnlinkEvidence={removeEvidence}
                            tenantHref={tenantHref}
                        />
                    )}
                </div>
            )}

            {/* Links Tab */}
            {tab === 'links' && (
                <div className="space-y-default">
                    {canEditTask && ENTITY_TYPE_CB_OPTIONS.length > 0 && (
                        <div className="flex justify-end">
                            {/* SECONDARY (#3712), as the vendor page's link
                                toggle: a disclosure toggle on screen with the
                                primary submit of the form it reveals
                                (`submit-link-btn`). Pays for one of the intake
                                dialogs' primaries under `primary-secondary-ratio`. */}
                            <Button variant="secondary" icon={<Plus />} onClick={() => setShowLinkForm(!showLinkForm)} id="add-link-btn">
                                {t('detail.addLink')}
                            </Button>
                        </div>
                    )}
                    {showLinkForm && canEditTask && (
                        <form onSubmit={addLink} className={cn(cardVariants({ density: 'compact' }), 'space-y-compact')}>
                            <div className="grid grid-cols-3 gap-compact">
                                <Combobox hideSearch id="link-entity-type" selected={ENTITY_TYPE_CB_OPTIONS.find(o => o.value === linkEntityType) ?? null} setSelected={(opt) => setLinkEntityType(opt?.value ?? linkEntityType)} options={ENTITY_TYPE_CB_OPTIONS} matchTriggerWidth />
                                {/* PR-D — entity picker replaces the
                                    legacy "Paste ID" `<input>`. The
                                    type Combobox to the left drives
                                    which candidate set the picker
                                    fetches; selecting from the list
                                    writes the cuid into linkEntityId
                                    so the existing addLink handler
                                    is unchanged. */}
                                <EntityPicker
                                    tenantSlug={tenantSlug}
                                    entityType={linkEntityType as EntityPickerKind}
                                    value={linkEntityId}
                                    onChange={setLinkEntityId}
                                    id="link-entity-id"
                                    testId="task-link-entity-picker"
                                    placeholder={t('detail.selectEntity')}
                                />
                                <Combobox hideSearch id="link-relation" selected={RELATION_CB_OPTIONS.find(o => o.value === linkRelation) ?? null} setSelected={(opt) => setLinkRelation(opt?.value ?? linkRelation)} options={RELATION_CB_OPTIONS} matchTriggerWidth />
                            </div>
                            <Button type="submit" variant="primary" icon={savingLink ? undefined : <Plus />} disabled={savingLink} id="submit-link-btn">
                                {savingLink ? t('detail.linking') : t('detail.link')}
                            </Button>
                        </form>
                    )}
                    <TaskLinksTable
                        links={links}
                        loading={linksLoading}
                        canWrite={canEditTask}
                        onRemove={removeLink}
                        tenantHref={tenantHref}
                    />
                    {offersPage(LEGACY_RECORD_PAGE.VENDOR) && <div className="border-t border-border-subtle pt-default">
                        {/* entityType="ISSUE" is CORRECT here, not a bug: the
                            vendor-link system keys tasks under ISSUE (issue ids
                            ARE task ids — issues redirect to tasks), and
                            VendorLinkEntityType has no TASK member. Passing "TASK"
                            would 400 at the /vendors/linked route. Verified against
                            vendor.ts (type==='ISSUE' → db.task.findMany). */}
                        <LinkedVendorsPanel entityType="ISSUE" entityId={taskId} />
                    </div>}
                </div>
            )}

            {/* Comments Tab */}
            {tab === 'comments' && (
                <div className="space-y-default">
                    {canComment && (
                        <form onSubmit={addComment} className={cn(cardVariants({ density: 'compact' }), 'space-y-compact')}>
                            <Textarea
                                rows={3}
                                placeholder={t('detail.commentPlaceholder')}
                                value={commentBody}
                                onChange={e => setCommentBody(e.target.value)}
                                required
                                id="comment-body"
                            />
                            {/* SECONDARY (Inflect Business P03.2b): posting a
                                comment adds a line to the thread above it, as a
                                CRM timeline note does. Pays for a CRM form's
                                save under `primary-secondary-ratio`. */}
                            <Button type="submit" variant="secondary" icon={savingComment ? undefined : <Plus />} disabled={savingComment} id="submit-comment-btn">
                                {savingComment ? t('detail.posting') : t('detail.comment')}
                            </Button>
                        </form>
                    )}
                    <div className={cn(cardVariants({ density: 'none' }), 'overflow-hidden')} id="comments-list">
                        {commentsLoading ? (
                            <div className="p-4 space-y-compact">
                                {Array.from({ length: 3 }).map((_, i) => (
                                    <div key={i} className="space-y-1">
                                        <SkeletonLine className="w-32" />
                                        <SkeletonLine className="w-full" />
                                    </div>
                                ))}
                            </div>
                        ) : comments.length === 0 ? (
                            <InlineEmptyState
                                title={t('detail.commentsEmptyTitle')}
                                description={t('detail.commentsEmptyDesc')}
                            />
                        ) : (
                            <div className="divide-y divide-border-default/50">
                                {comments.map((c) => (
                                    <div key={c.id} className="px-5 py-3">
                                        <div className="flex items-center gap-tight mb-1">
                                            <span className="text-sm font-medium text-content-emphasis">{c.createdBy?.name || t('detail.unknown')}</span>
                                            <span className="text-xs text-content-subtle">{formatDateTime(c.createdAt)}</span>
                                        </div>
                                        <p className="text-sm text-content-default whitespace-pre-wrap">{c.body}</p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Activity Tab */}
            {tab === 'activity' && (
                <div className={cn(cardVariants({ density: 'none' }), 'overflow-hidden')} id="activity-list">
                    {activityLoading ? (
                        <div className="p-4 space-y-compact">
                            {Array.from({ length: 4 }).map((_, i) => (
                                <div key={i} className="flex items-start gap-compact">
                                    <div className="animate-pulse rounded-full bg-bg-elevated/60 w-2 h-2 mt-2" />
                                    <div className="flex-1 space-y-1">
                                        <SkeletonLine className="w-48" />
                                        <SkeletonLine className="w-full" />
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : activity.length === 0 ? (
                        <InlineEmptyState
                            title={t('detail.activityEmptyTitle')}
                            description={t('detail.activityEmptyDesc')}
                        />
                    ) : (
                        <div className="divide-y divide-border-default/50">
                            {activity.map((evt) => (
                                <div key={evt.id} className="px-5 py-3 flex items-start gap-compact">
                                    <div className="w-2 h-2 rounded-full bg-[var(--brand-default)] mt-2 shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-tight mb-0.5">
                                            <span className="text-sm font-medium text-content-emphasis">{evt.user?.name || t('detail.system')}</span>
                                            <StatusBadge variant="neutral">{evt.action?.replace(/_/g, ' ')}</StatusBadge>
                                        </div>
                                        <p className="text-xs text-content-muted truncate">{evt.details?.split('\n')[0]}</p>
                                        <span className="text-xs text-content-subtle">{formatDateTime(evt.createdAt)}</span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Resolution prompt — moving a task to a terminal status
                (CLOSED / CANCELED) records a resolution note on the
                audit trail (S8). Collected here so closing actually
                works instead of silently reverting on the 4xx. */}
            <Modal
                showModal={pendingTerminalStatus !== null}
                setShowModal={(next) => {
                    if (next === false && !changingStatus) {
                        setPendingTerminalStatus(null);
                    }
                }}
                size="sm"
                title={terminalActionTitle}
                description={t('detail.terminalDesc')}
                preventDefaultClose={changingStatus}
            >
                <Modal.Header
                    title={terminalActionTitle}
                    description={t('detail.terminalHeaderDesc')}
                />
                <Modal.Body>
                    {statusError && (
                        <div
                            className="mb-4 rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error"
                            role="alert"
                            id="task-status-error"
                        >
                            {statusError}
                        </div>
                    )}
                    <FormField label={t('detail.resolution')} required>
                        <Textarea
                            id="task-resolution-input"
                            rows={3}
                            placeholder={t('detail.resolutionPlaceholder')}
                            value={resolutionDraft}
                            onChange={(e) => setResolutionDraft(e.target.value)}
                            disabled={changingStatus}
                        />
                    </FormField>
                </Modal.Body>
                <Modal.Actions>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setPendingTerminalStatus(null)}
                        disabled={changingStatus}
                        id="task-status-cancel-btn"
                    >
                        {t('detail.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        id="confirm-task-status-btn"
                        disabled={!resolutionDraft.trim() || changingStatus}
                        onClick={() =>
                            pendingTerminalStatus &&
                            commitStatus(
                                pendingTerminalStatus,
                                resolutionDraft.trim(),
                            )
                        }
                    >
                        {changingStatus
                            ? t('detail.savingEllipsis')
                            : terminalActionTitle}
                    </Button>
                </Modal.Actions>
            </Modal>

            {/* TP-4 — the ONE task edit surface: the shared inline
                autosave TaskEditPanel (form variant), hosted in a modal
                container. Full field set (title / description / status /
                type / severity / priority / due / assignee), autosave on
                change, no explicit Save button. Status routes through
                setTaskStatus (state machine + TP-3 reconciliation). */}
            <Modal
                showModal={showEditModal}
                setShowModal={setShowEditModal}
                size="lg"
                title={t('edit.title')}
                description={t('edit.desc')}
            >
                <Modal.Header title={t('edit.title')} description={t('edit.desc')} />
                <Modal.Body>
                    <TaskEditPanel
                        variant="form"
                        tenantSlug={tenantSlug}
                        task={{
                            id: task.id,
                            title: task.title,
                            status: task.status,
                            severity: task.severity,
                            key: task.key ?? undefined,
                        }}
                        // Its fields PATCH `/tasks/:id` (`tasks.edit`).
                        canWrite={canEditTask}
                        // Its assignee picker POSTs to `/tasks/:id/assign`
                        // (`tasks.assign`). The form variant shows no
                        // evidence box; its gate is passed so it holds if
                        // one is ever shown here — as the two facts the panel
                        // ANDs, rather than pre-combined (#4389).
                        canUploadEvidence={appPermissions.evidence.upload}
                        canWriteTier={!!permissions.canWrite}
                        canAssign={canAssignTask}
                        onSaved={() => void taskQuery.mutate()}
                    />
                </Modal.Body>
            </Modal>
        </EntityDetailLayout>
    );
}

// R11-PR8 — task links sub-table routed through DataTable. Inline
// columns derive from the same fields the prior raw <table> rendered;
// canWrite gates the Remove action column. `loading` proxies to
// DataTable's built-in skeleton (which inherits R11-PR2's shimmer).
interface TaskLinkRow {
    id: string;
    entityType: string;
    entityId: string;
    relation?: string | null;
    createdAt: string;
    // TP-4 — resolved by the loader (listByTaskResolved).
    name?: string | null;
    path?: string | null;
}

// Linked records the links loader names with a code or key in front
// (`A.5.1 — Access control`): a control, a risk, a framework requirement.
const CODE_LED_LINK_TYPES = new Set(['CONTROL', 'RISK', 'FRAMEWORK_REQUIREMENT']);

/**
 * A linked record's name. A control, risk, requirement or policy can be named
 * by catalogue text (installed from a template); the rest are named by a person.
 */
function LinkedEntityName({ entityType, name }: { entityType: string; name: string }) {
    const tc = useContentText();
    if (CODE_LED_LINK_TYPES.has(entityType)) return <>{composedContentLabel(name, ' — ', tc)}</>;
    return <>{entityType === 'POLICY' ? tc(name) : name}</>;
}

function TaskLinksTable({
    links,
    loading,
    canWrite,
    onRemove,
    tenantHref,
}: {
    links: TaskLinkRow[];
    loading: boolean;
    canWrite: boolean;
    onRemove: (id: string) => void;
    tenantHref: (path: string) => string;
}) {
    const t = useTranslations('tasks');
    const columns = useMemo(
        () =>
            createColumns<TaskLinkRow>([
                {
                    id: 'entityType',
                    header: t('detail.linkTypeHeader'),
                    // #4698 — the type and relation in words, not the stored codes.
                    cell: ({ row }) => (
                        <StatusBadge variant="info">
                            {t.has(`linkEntity.${row.original.entityType}`)
                                ? t(`linkEntity.${row.original.entityType}`)
                                : row.original.entityType}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'entityId',
                    // TP-4 — render the resolved entity NAME as a real
                    // link, not a raw cuid. Falls back to the id (mono)
                    // only when the entity could not be resolved.
                    header: t('detail.linkEntityHeader'),
                    cell: ({ row }) => {
                        const { name, path, entityId, entityType } = row.original;
                        if (name && path) {
                            return (
                                <Link
                                    href={tenantHref(path)}
                                    className={textLinkVariants({ tone: 'link' })}
                                >
                                    <LinkedEntityName entityType={entityType} name={name} />
                                </Link>
                            );
                        }
                        if (name) {
                            return (
                                <span className="text-sm text-content-default">
                                    <LinkedEntityName entityType={entityType} name={name} />
                                </span>
                            );
                        }
                        return (
                            <span className="text-sm text-content-subtle font-mono">{entityId}</span>
                        );
                    },
                },
                {
                    id: 'relation',
                    header: t('detail.linkRelationHeader'),
                    cell: ({ row }) => (
                        <span className="text-xs text-content-muted">
                            {row.original.relation && t.has(`linkRelation.${row.original.relation}`)
                                ? t(`linkRelation.${row.original.relation}`)
                                : row.original.relation || '—'}
                        </span>
                    ),
                },
                {
                    id: 'createdAt',
                    header: t('detail.linkCreatedHeader'),
                    cell: ({ row }) => (
                        <span className="text-xs text-content-muted">
                            {formatDate(row.original.createdAt)}
                        </span>
                    ),
                },
                ...(canWrite
                    ? [
                          {
                              id: 'actions',
                              header: t('detail.linkActionsHeader'),
                              cell: ({ row }) => (
                                  // Platform Button rather than a bare
                                  // <button>: it carries the focus ring,
                                  // disabled semantics, and destructive
                                  // tone the raw element had to fake with
                                  // colour classes alone.
                                  <Button
                                      variant="ghost"
                                      size="sm"
                                      className="text-content-error"
                                      icon={<Xmark className="size-3.5" aria-hidden="true" />}
                                      id={`remove-link-${row.original.id}`}
                                      onClick={() => onRemove(row.original.id)}
                                  >
                                      {t('detail.removeLink')}
                                  </Button>
                              ),
                          } as Parameters<typeof createColumns<TaskLinkRow>>[0][number],
                      ]
                    : []),
            ]),
        [canWrite, onRemove, t, tenantHref],
    );
    return (
        <DataTable
            data={links}
            columns={columns}
            getRowId={(l) => l.id}
            loading={loading}
            emptyState={
                <InlineEmptyState
                    title={t('detail.linksEmptyTitle')}
                    description={t('detail.linksEmptyDesc')}
                />
            }
            resourceName={(p) => (p ? t('detail.linksResourcePlural') : t('detail.linksResourceSingular'))}
            data-testid="task-links-table"
        />
    );
}
