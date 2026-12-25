"use client";

/**
 * Task side-panel — EDITABLE (replaces the old read-only TaskQuickView).
 *
 * Opened by a single click on a task row beneath a control. Two tabs:
 *   - Details: edit the task (title / description / type / severity / priority
 *     / due date / assignee) inline.
 *   - Activity: the task's audit feed.
 *
 * Renders inside the docked <AsidePanel> (no overlay → the table stays
 * visible). Seeds the form from a fresh GET /tasks/{id} on mount.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAutosaveFields } from "@/components/ui/hooks";
import { useTranslations } from "next-intl";
import { Heading } from "@/components/ui/typography";
import { StatusBadge } from "@/components/ui/status-badge";
import { taskStatusVariant, taskStatusLabel } from "@/lib/task-status-badge";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { UserCombobox } from "@/components/ui/user-combobox";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PanelTabs } from "./PanelTabs";
import { DatePicker } from "@/components/ui/date-picker/date-picker";
import { parseYMD, startOfUtcDay, toYMD } from "@/components/ui/date-picker/date-utils";
import { PanelActivityFeed } from "./PanelActivityFeed";
import { EvidenceUploadSection } from "@/components/evidence/EvidenceUploadSection";
import { TERMINAL_TASK_STATUSES } from "@/app-layer/domain/task-status";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-error";
import { LEGACY_RECORD_PAGE, LEGACY_TASK_TYPE_PAGE, offeredValues } from "@/lib/modules/legacy-surfaces";
import { useOffersPage } from "@/lib/modules/use-offered-pages";
import type { ControlTask } from "./ControlTaskRows";
import { useContentText } from "@/lib/content-i18n/use-content-text";

type OptT = (key: string) => string;
const buildSeverityOptions = (t: OptT): ComboboxOption[] => [
    { value: "INFO", label: t("severityLabels.INFO") },
    { value: "LOW", label: t("severityLabels.LOW") },
    { value: "MEDIUM", label: t("severityLabels.MEDIUM") },
    { value: "HIGH", label: t("severityLabels.HIGH") },
    { value: "CRITICAL", label: t("severityLabels.CRITICAL") },
];
const buildPriorityOptions = (t: OptT): ComboboxOption[] => [
    { value: "P0", label: t("priorityLabels.P0") },
    { value: "P1", label: t("priorityLabels.P1") },
    { value: "P2", label: t("priorityLabels.P2") },
    { value: "P3", label: t("priorityLabels.P3") },
];
const buildTypeOptions = (t: OptT): ComboboxOption[] => [
    { value: "TASK", label: t("typeLabels.TASK") },
    { value: "AUDIT_FINDING", label: t("typeLabels.AUDIT_FINDING") },
    { value: "CONTROL_GAP", label: t("typeLabels.CONTROL_GAP") },
    { value: "INCIDENT", label: t("typeLabels.INCIDENT") },
    { value: "IMPROVEMENT", label: t("typeLabels.IMPROVEMENT") },
];
// TP-4 — the panel now carries the FULL field set, incl. status.
// RESOLVED is retired from the picker (redundant with CLOSED). Status
// commits through the setTaskStatus endpoint (state machine + TP-3
// source reconciliation), NOT a raw field PATCH. Labels come from the
// shared task-status map — no local status→variant redeclaration.
//
// OPEN is not a choice: it is the initial state only and no transition
// leads back to it (`TASK_TRANSITIONS`), so picking it could only be
// refused. A task that IS Open (or a legacy Resolved one) still shows
// its current status — `buildStatusOptions` prepends it — and selecting
// the current status is already a no-op in `handleStatusChange`.
const SELECTABLE_STATUSES = ["TRIAGED", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "CLOSED", "CANCELED"];
const buildStatusOptions = (t: OptT, current: string): ComboboxOption[] =>
    (SELECTABLE_STATUSES.includes(current) ? SELECTABLE_STATUSES : [current, ...SELECTABLE_STATUSES])
        .map((value) => ({ value, label: taskStatusLabel(value, t) }));
type Tab = "details" | "activity";

interface TaskDetail {
    id: string;
    key: string | null;
    title: string;
    description: string | null;
    type: string;
    severity: string;
    priority: string;
    status: string;
    dueAt: string | null;
    assigneeUserId: string | null;
    assignee: { id: string; name: string | null; email: string | null } | null;
}

export function TaskEditPanel({
    tenantSlug,
    task,
    canWrite,
    canUploadEvidence = canWrite,
    canWriteTier = canWrite,
    canAssign = canWrite,
    onSaved,
    variant = "panel",
}: {
    tenantSlug: string;
    task: ControlTask;
    /** The task's own edit rights: its fields and status (`tasks.edit`). */
    canWrite: boolean;
    /**
     * The viewer's `evidence.upload`. A file upload POSTs to
     * `/evidence/uploads`, which asks that key rather than `tasks.edit`. The
     * URL link stays on `canWrite`, because it posts to the task's own
     * evidence route, and the attached list shows either way.
     *
     * Defaults to `canWrite`; ANDed with `canWriteTier`, never offered
     * without it.
     */
    canUploadEvidence?: boolean;
    /**
     * The viewer's COARSE write tier, which is not the same thing as
     * `canWrite` here: callers pass `canWrite` as their task-edit gate
     * (`write tier && tasks.edit`). The dropzone used to be ANDed with that,
     * so it silently required `tasks.edit` — a key `/evidence/uploads` never
     * asks for (#4389, owner decision 2026-10-26).
     *
     * Defaults to `canWrite`, so a caller that omits it is unchanged and a
     * read-only panel still offers no dropzone.
     */
    canWriteTier?: boolean;
    /**
     * Whether the assignee picker is enabled. It POSTs to
     * `/tasks/:id/assign`, which asks `tasks.assign` (and the write tier)
     * rather than `tasks.edit`. Defaults to `canWrite`; never enabled
     * without it.
     */
    canAssign?: boolean;
    /** Retained for API compatibility (AsidePanel owns the close affordance). */
    onClose?: () => void;
    onSaved: () => void;
    /**
     * TP-4 — `panel` (default): the docked quick-view with its own
     * heading + Details/Activity tabs + evidence upload. `form`: just
     * the autosave field set, for embedding in the task-detail edit
     * modal (retires the old EditTaskModal). Same fields either way —
     * ONE edit surface, no divergent field sets.
     */
    variant?: "panel" | "form";
}) {
    const tx = useTranslations("sharedPanels");
    const tTask = useTranslations("tasks");
    const tc = useContentText();
    // Each sits inside the task's edit rights: a read-only panel offers neither.
    const mayAssign = canWrite && canAssign;
    // The write TIER, not this panel's task-edit gate: `/evidence/uploads`
    // asks `evidence.upload` and the tier, and nothing about `tasks.edit`.
    const mayUploadEvidence = canWriteTier && canUploadEvidence;
    const SEVERITY_OPTIONS = useMemo(() => buildSeverityOptions(tTask), [tTask]);
    const PRIORITY_OPTIONS = useMemo(() => buildPriorityOptions(tTask), [tTask]);
    // An EXPLICIT module workspace has no GRC task type and no evidence.
    const offersPage = useOffersPage();
    const TYPE_OPTIONS = useMemo(() => {
        const options = buildTypeOptions(tTask);
        const offered = offeredValues(options.map((o) => o.value), LEGACY_TASK_TYPE_PAGE, offersPage);
        return options.filter((o) => offered.includes(o.value));
    }, [tTask, offersPage]);
    const [tab, setTab] = useState<Tab>("details");
    const base = `/api/t/${tenantSlug}/tasks/${task.id}`;

    // ── Edit form (seeded async from GET /tasks/{id}) — AUTO-SAVED ──
    // Text fields debounce (~800ms) + flush on blur; the type/severity/
    // priority dropdowns, the due-date picker, and the assignee picker commit
    // on change. A live status line replaces the old Cancel/Save buttons.
    const [assigneeId, setAssigneeId] = useState("");
    // TP-4 — status is part of the field set now. It commits through
    // the setTaskStatus endpoint (never a raw PATCH). Terminal moves
    // (CLOSED / CANCELED) collect a required resolution note first.
    const [status, setStatus] = useState(task.status ?? "OPEN");
    const STATUS_OPTIONS = useMemo(() => buildStatusOptions(tTask, status), [tTask, status]);
    const [pendingTerminalStatus, setPendingTerminalStatus] = useState<string | null>(null);
    const [resolutionDraft, setResolutionDraft] = useState("");
    // The initial GET can fail. Until it succeeds, `loadedRef` stays false and
    // every commit is skipped — so edits would silently NOT persist. Track the
    // failure explicitly, block the form, and offer a retry (bumping
    // `reloadKey` re-runs the load effect).
    const [loadError, setLoadError] = useState(false);
    const [reloadKey, setReloadKey] = useState(0);
    const loadedRef = useRef(false);
    // `loadedRef` gates commits; `loaded` gates the FORM. Typing before the
    // GET lands would otherwise be skipped by every commit and then replaced
    // by the stored values when the seed arrives, with nothing saved (#5309).
    const [loaded, setLoaded] = useState(false);
    const blocked = loadError || !loaded;

    // The autosave machine (debounce, status, latest-value ref, unmount
    // cleanup) lives in useAutosaveFields — shared with ControlEditPanel,
    // which carried a byte-identical copy of it. The seed comes from the GET
    // below; setting it re-seeds the fields.
    const [seed, setSeed] = useState({
        title: task.title ?? "",
        description: "",
        type: "TASK",
        severity: task.severity ?? "MEDIUM",
        priority: "P2",
        dueAt: "",
    });

    const {
        fields,
        state: saveState,
        error,
        update,
        commitNow,
        run,
    } = useAutosaveFields({
        seed,
        // `loadedRef` is a ref precisely so the async GET landing does not
        // re-render — hence a callback, read fresh at commit time.
        canCommit: () => canWrite && loadedRef.current,
        validate: (f) => (f.title.trim().length < 1 ? tx("detail.errors.titleRequired") : null),
        // Both the server-not-ok and network-throw paths surface the same
        // translated fallback (never a raw "Failed to fetch").
        networkErrorMessage: tx("detail.errors.saveFailed"),
        save: async (f) => {
            const res = await fetch(base, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    title: f.title.trim(),
                    description: f.description.trim() || null,
                    type: f.type,
                    severity: f.severity,
                    priority: f.priority,
                    dueAt: f.dueAt || null,
                }),
            });
            if (!res.ok) {
                // The refusal's reason is at `error.message` in the API
                // envelope; show it rather than the generic fallback.
                const body = await res.json().catch(() => null);
                return apiErrorMessage(body, tx("detail.errors.saveFailed"));
            }
            onSaved();
        },
    });

    const { title, description, type, severity, priority, dueAt } = fields;
    const titleInvalid = title.trim().length < 1;

    useEffect(() => {
        let active = true;
        loadedRef.current = false;
        setLoaded(false);
        setLoadError(false);
        fetch(base)
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
            .then((t: TaskDetail) => {
                if (!active) return;
                setAssigneeId(t.assigneeUserId ?? "");
                setStatus(t.status ?? "OPEN");
                setSeed({
                    title: t.title ?? "",
                    description: t.description ?? "",
                    type: t.type ?? "TASK",
                    severity: t.severity ?? "MEDIUM",
                    priority: t.priority ?? "P2",
                    dueAt: t.dueAt ? String(t.dueAt).slice(0, 10) : "",
                });
                loadedRef.current = true;
                setLoaded(true);
            })
            .catch(() => {
                if (!active) return;
                setLoadError(true);
            });
        return () => {
            active = false;
        };
    }, [base, reloadKey]);

    /** Assignee persists via its own POST endpoint, through the same status line. */
    const commitAssignee = useCallback(
        (userId: string) => {
            if (!mayAssign) return;
            void run(async () => {
                try {
                    const res = await fetch(`${base}/assign`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ assigneeUserId: userId || null }),
                    });
                    if (!res.ok) {
                        const body = await res.json().catch(() => null);
                        return apiErrorMessage(body, tx("detail.errors.assigneeUpdateFailed"));
                    }
                } catch {
                    // Server-rejected and network-thrown are the same message
                    // here — the user only needs to know the assignee did not
                    // change.
                    return tx("detail.errors.assigneeUpdateFailed");
                }
                onSaved();
            });
        },
        [mayAssign, base, onSaved, tx, run],
    );

    /**
     * Status persists via the dedicated /status endpoint (setTaskStatus)
     * so the work-item state machine + TP-3 source reconciliation apply.
     * Terminal moves need a resolution note; non-terminal commit at once.
     */
    const commitStatus = useCallback(
        (nextStatus: string, resolution?: string) => {
            if (!canWrite) return;
            // Network / unexpected throw falls through to the hook's
            // networkErrorMessage — no server message to show there.
            return run(async () => {
                const res = await fetch(`${base}/status`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(resolution ? { status: nextStatus, resolution } : { status: nextStatus }),
                });
                if (!res.ok) {
                    // A rejected transition carries a meaningful server message
                    // (state-machine / reviewer gate / reconciliation error) —
                    // surface it as-is. It sits at `error.message` in the API
                    // envelope, which reading only a string `error` dropped.
                    // Fall back to the translated string when the body is empty.
                    const data = await res.json().catch(() => null);
                    return apiErrorMessage(data, tx("detail.errors.saveFailed"));
                }
                setStatus(nextStatus);
                setPendingTerminalStatus(null);
                setResolutionDraft("");
                onSaved();
            });
        },
        [canWrite, base, onSaved, tx, run],
    );

    const handleStatusChange = useCallback(
        (next: string) => {
            if (!next || next === status) return;
            if ((TERMINAL_TASK_STATUSES as readonly string[]).includes(next)) {
                setResolutionDraft("");
                setPendingTerminalStatus(next);
                return;
            }
            void commitStatus(next);
        },
        [status, commitStatus],
    );

    const details = (
        <div className="space-y-default">
            {loadError && (
                <div
                    className="flex flex-wrap items-center justify-between gap-tight rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error"
                    role="alert"
                    data-testid="task-edit-load-error"
                >
                    <span>{tx("detail.errors.loadFailed")}</span>
                    <Button variant="secondary" size="sm" onClick={() => setReloadKey((k) => k + 1)}>
                        {tx("detail.status.retry")}
                    </Button>
                </div>
            )}
            {error && (
                <div className="rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error" role="alert">
                    {error}
                </div>
            )}
            {/* Auto-saved edit form (PATCH on change/blur) — no Save button.
                Disabled while the initial load has failed: `canCommit` skips
                every save until `loadedRef` is set, so editing must be
                visibly blocked (never let edits look saved when they can't be). */}
            <div className="space-y-default" data-testid="task-edit-form">
                <fieldset className="space-y-default" disabled={!canWrite || blocked}>
                    <FormField label={tx("detail.fields.title")} required>
                        <Input
                            id="task-panel-title"
                            type="text"
                            value={title}
                            onChange={(e) => update({ title: e.target.value }, false)}
                            onBlur={commitNow}
                            required
                            invalid={titleInvalid}
                        />
                    </FormField>
                    <FormField label={tx("detail.fields.description")}>
                        <Textarea
                            id="task-panel-description"
                            rows={3}
                            value={description}
                            onChange={(e) => update({ description: e.target.value }, false)}
                            onBlur={commitNow}
                        />
                    </FormField>
                    {/* Status — commits via setTaskStatus (state machine + reconciliation). */}
                    <div>
                        <label className="mb-1 block text-sm text-content-default" htmlFor="task-panel-status">{tx("detail.fields.status")}</label>
                        <Combobox
                            id="task-panel-status"
                            name="status"
                            options={STATUS_OPTIONS}
                            selected={STATUS_OPTIONS.find((o) => o.value === (pendingTerminalStatus ?? status)) ?? null}
                            setSelected={(o) => handleStatusChange(o?.value ?? status)}
                            disabled={!canWrite || blocked}
                            hideSearch
                            matchTriggerWidth
                            forceDropdown
                            buttonProps={{ className: "w-full", size: "sm" }}
                            caret
                        />
                        {pendingTerminalStatus && (
                            <div className="mt-2 space-y-tight" data-testid="task-panel-terminal-prompt">
                                <FormField label={tx("detail.fields.resolution")} required>
                                    <Textarea
                                        id="task-panel-resolution"
                                        rows={2}
                                        placeholder={tx("detail.fields.resolutionPlaceholder")}
                                        value={resolutionDraft}
                                        onChange={(e) => setResolutionDraft(e.target.value)}
                                    />
                                </FormField>
                                <div className="flex gap-tight">
                                    <Button
                                        variant="primary"
                                        size="sm"
                                        disabled={!resolutionDraft.trim() || saveState === "saving"}
                                        onClick={() => void commitStatus(pendingTerminalStatus, resolutionDraft.trim())}
                                        data-testid="task-panel-terminal-apply"
                                    >
                                        {tx("detail.status.apply")}
                                    </Button>
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={saveState === "saving"}
                                        onClick={() => {
                                            setPendingTerminalStatus(null);
                                            setResolutionDraft("");
                                        }}
                                    >
                                        {tx("detail.status.cancel")}
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                    <div>
                        <label className="mb-1 block text-sm text-content-default" htmlFor="task-panel-type">{tx("detail.fields.type")}</label>
                        <Combobox
                            id="task-panel-type"
                            name="type"
                            options={TYPE_OPTIONS}
                            selected={TYPE_OPTIONS.find((o) => o.value === type) ?? null}
                            setSelected={(o) => update({ type: o?.value ?? "TASK" }, true)}
                            disabled={!canWrite}
                            hideSearch
                            matchTriggerWidth
                            forceDropdown
                            buttonProps={{ className: "w-full", size: "sm" }}
                            caret
                        />
                    </div>
                    <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                        <div>
                            <label className="mb-1 block text-sm text-content-default" htmlFor="task-panel-severity">{tx("detail.fields.severity")}</label>
                            <Combobox
                                id="task-panel-severity"
                                name="severity"
                                options={SEVERITY_OPTIONS}
                                selected={SEVERITY_OPTIONS.find((o) => o.value === severity) ?? null}
                                setSelected={(o) => update({ severity: o?.value ?? "MEDIUM" }, true)}
                                disabled={!canWrite}
                                hideSearch
                                matchTriggerWidth
                                forceDropdown
                                buttonProps={{ className: "w-full", size: "sm" }}
                                caret
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-sm text-content-default" htmlFor="task-panel-priority">{tx("detail.fields.priority")}</label>
                            <Combobox
                                id="task-panel-priority"
                                name="priority"
                                options={PRIORITY_OPTIONS}
                                selected={PRIORITY_OPTIONS.find((o) => o.value === priority) ?? null}
                                setSelected={(o) => update({ priority: o?.value ?? "P2" }, true)}
                                disabled={!canWrite}
                                hideSearch
                                matchTriggerWidth
                                forceDropdown
                                buttonProps={{ className: "w-full", size: "sm" }}
                                caret
                            />
                        </div>
                    </div>
                    <FormField label={tx("detail.fields.dueDate")}>
                        <DatePicker
                            id="task-panel-due"
                            className="w-full"
                            placeholder={tx("detail.fields.selectDate")}
                            clearable
                            align="start"
                            value={parseYMD(dueAt)}
                            onChange={(next) => update({ dueAt: toYMD(next) ?? "" }, true)}
                            disabledDays={{ before: startOfUtcDay(new Date()) }}
                            aria-label={tx("detail.fields.dueDateAria")}
                        />
                    </FormField>
                    <FormField label={tx("detail.fields.assignee")} description={tx("detail.fields.ownerHint")}>
                        <UserCombobox
                            id="task-panel-assignee"
                            name="assigneeUserId"
                            tenantSlug={tenantSlug}
                            disabled={!mayAssign || blocked}
                            size="sm"
                            selectedId={assigneeId || null}
                            onChange={(userId) => {
                                setAssigneeId(userId ?? "");
                                void commitAssignee(userId ?? "");
                            }}
                            placeholder={task.assignee?.name || tx("detail.fields.unassigned")}
                        />
                    </FormField>
                </fieldset>
                {canWrite && !blocked && (
                    <p
                        className="text-xs text-content-muted"
                        data-testid="task-edit-autosave-status"
                        aria-live="polite"
                    >
                        {saveState === "saving"
                            ? tx("detail.autosave.saving")
                            : saveState === "saved"
                              ? tx("detail.autosave.saved")
                              : saveState === "error"
                                ? tx("detail.autosave.notSaved")
                                : tx("detail.autosave.auto")}
                    </p>
                )}
            </div>
        </div>
    );

    // `form` variant — just the autosave field set, for the task-detail
    // edit modal. No heading / tabs / activity / evidence chrome.
    if (variant === "form") {
        return (
            <div className="space-y-default" role="region" aria-label={tx("detail.editorAria.task")} data-testid="task-edit-panel">
                {details}
            </div>
        );
    }

    return (
        <div className="space-y-default" role="region" aria-label={tx("detail.editorAria.task")} data-testid="task-edit-panel">
            <div className="flex items-center gap-tight">
                {task.key && <span className="font-mono text-xs text-content-muted">{task.key}</span>}
                <StatusBadge variant={taskStatusVariant(status)} size="sm">
                    {taskStatusLabel(status, tTask)}
                </StatusBadge>
            </div>
            <Heading level={3} className="break-words">{tc(task.title)}</Heading>

            <PanelTabs<Tab>
                tabs={[{ id: "details", label: tx("detail.tabs.details") }, { id: "activity", label: tx("detail.tabs.activity") }]}
                active={tab}
                onSelect={setTab}
            />

            {tab === "details" ? (
                <div className="space-y-default">
                    {details}
                    {/* Drag-and-drop evidence upload (canonical FileDropzone, compact in the rail).
                        The dropzone also needs `evidence.upload`; the URL link
                        follows the task's edit rights, and the attached list
                        shows to every reader. */}
                    {offersPage(LEGACY_RECORD_PAGE.EVIDENCE) && <EvidenceUploadSection
                        tenantSlug={tenantSlug}
                        linkField="taskId"
                        linkId={task.id}
                        canWrite={canWrite}
                        canUpload={mayUploadEvidence}
                        compactDropzone
                        listEndpoint={`/tasks/${task.id}/evidence`}
                        urlLinkEndpoint={`/tasks/${task.id}/evidence`}
                    />}
                </div>
            ) : (
                <PanelActivityFeed tenantSlug={tenantSlug} endpoint={`/tasks/${task.id}/activity`} />
            )}
        </div>
    );
}
