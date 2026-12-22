'use client';

/**
 * THE AGENT-FLOW EDITOR (Phases 3 and 4 of `docs/ai-architecture/langflow.md`).
 *
 * A palette, a tldraw canvas, an inspector and a Compiled panel over ONE draft.
 *
 * ═══ ONE GOVERNED WRITE, AND THE LAYOUT BESIDE IT ═══
 *
 * The editor writes the FLOW in exactly one way: a new profile version, through
 * the EXISTING version route (`POST …/admin/agents/:id/profile/versions`),
 * which calls `createAgentProfileVersion` under `admin.agent_registry`. That
 * version is a DRAFT that a second person approves. There is no flow route.
 * The body is `flowVersionBody`, which takes no layout, so moving a box cannot
 * reach the governed write — and moving a box creates no version, because the
 * Save button reads `draftChangesFlow`, which compares the flow's stored text
 * and nothing else.
 *
 * Where the boxes sit is saved apart (Phase 3.2; owner decisions 2026-12-10):
 * a moment after a box stops moving, the whole displayed layout goes to
 * `PUT …/profile/flow-layout`, one record per profile that no version carries.
 * Its body is `{ layout }` and nothing else, so it carries no logic either.
 *
 * Submission goes through the existing submit route; approval stays on the
 * Behaviour tab and stays a different person.
 *
 * ═══ AN OLDER VERSION IS READ, NEVER EDITED ═══
 *
 * The history panel opens any version of the profile at `?version=<id>`. Only
 * the NEWEST version is edited, because a save writes the version after it, so
 * any other one is drawn read-only (`viewing`): no palette, no inspector, no
 * Save, no layout save. The draft stays the newest version's while an older one
 * is on screen, so reading the history never loses unsaved changes.
 *
 * ═══ THE PREVIEW IS THE ENGINE'S ═══
 *
 * The Compiled panel shows the server's `previewProfileRunMessage` (the run
 * path's own `runMessage`) and the server's tool states (`offerToolSet`, via
 * the agent projection) for the SAVED version. It computes neither: a draft
 * that differs from the saved version says so, rather than guessing what its
 * message would be.
 */
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { apiErrorMessage } from '@/lib/api-error';
import type { AgentCanvasProfileToolState } from '@/lib/agentic/agent-canvas-projection';
import type { AgentFlow, FlowNodeKind } from '@/lib/agentic/agent-flow';
import { mcpToolCapabilityClass } from '@/lib/mcp/tool-catalogue';
import {
    AGENT_FLOW_PALETTE,
    diagnoseFlowDraft,
    diffFlows,
    draftChangesFlow,
    draftFromFlow,
    flowVersionBody,
    layoutForDraft,
    nextNodeKey,
    type FlowDiagnostic,
    type FlowDraft,
    type FlowDraftNode,
    type FlowLayout,
    type FlowVersionBase,
} from '@/lib/processes/agent-flow/agent-flow-document';
import { agentFlowHref } from '@/lib/processes/agent-view/agent-canvas-link';

import type { AgentFlowCanvasEdge, AgentFlowCanvasNode } from './AgentFlowCanvas';
import { AgentFlowHistory, useVersionStatus, type AgentFlowHistoryEntry } from './AgentFlowHistory';

/** tldraw needs `window`; the editor loads in the browser only, inside this segment. */
const AgentFlowCanvas = dynamic(() => import('./AgentFlowCanvas').then((m) => m.AgentFlowCanvas), { ssr: false });

/** The version on screen: the newest one, which is edited, or an older one, which is read. */
export interface OpenedFlowVersion extends FlowVersionBase {
    version: number;
    status: string;
    flow: AgentFlow | null;
}

/** The server's preview of the opened version (`ProfileRunPreview`, client copy). */
export type FlowRunPreview =
    | {
          state: 'SHOWN';
          version: number;
          runAs: 'RUN' | 'TEST_RUN' | null;
          /** Admission refuses this version on every engine: no run receives the message. */
          runRefused: 'PROFILE_FLOW_NOT_RUNNABLE' | 'PROFILE_ENGINE_CANNOT_RUN_PROFILES' | null;
          /** The operator's block: the instructions and the drawn steps, as the engines send them. */
          operatorBlock: string;
          message: string;
          readOnly: boolean;
      }
    | { state: 'NOT_FOUND' }
    | { state: 'UNRUNNABLE' };

export interface AgentFlowEditorProps {
    tenantSlug: string;
    agentId: string;
    opened: OpenedFlowVersion;
    /** The approved version in force, when it is not the opened one. */
    inForce: { version: number; flow: AgentFlow | null } | null;
    /** The agent's current grants: the tool picker lists these and nothing else. */
    grants: string[];
    preview: FlowRunPreview;
    /** `offerToolSet`'s verdict on each of the opened version's tools, or null when not shown. */
    toolStates: AgentCanvasProfileToolState[] | null;
    /** The profile's versions, newest first (`getAgentProfile`'s, at most 50 and the one in force). */
    history: AgentFlowHistoryEntry[];
    /** The version asked for in the URL is not one of them: the newest was opened instead. */
    askedVersionMissing: boolean;
    /** Where the profile's boxes were left (`getAgentFlowLayout`); `{}` when never arranged. */
    savedLayout: FlowLayout;
}

/** How long after the last move the layout is saved. */
export const LAYOUT_SAVE_DELAY_MS = 800;

/** The opened version's own flow (edited, or read when it is not the newest), or its changes from the one in force. */
type Mode = 'flow' | 'diff';

export function AgentFlowEditor(props: AgentFlowEditorProps) {
    const { tenantSlug, agentId, opened, inForce, grants, preview, toolStates, savedLayout, history, askedVersionMissing } =
        props;
    // A subagent step names one of the OPENED version's own sub-agents (Phase
    // 5.6), which are written on the Behaviour tab and carried through a save.
    // Its waits and its memory are settings of that tab too, and are carried the same way.
    const { subagents, deferredToolNames, memory } = opened;
    const t = useTranslations('agentFlow');
    // The heading of a comparison is worded once, on the agent view, for both.
    const tCanvas = useTranslations('agentCanvas');
    const router = useRouter();
    const statusOf = useVersionStatus();
    const newestVersion = history[0]?.version ?? opened.version;
    const viewing = opened.version !== newestVersion;
    const [draft, setDraft] = useState<FlowDraft>(() => draftFromFlow(opened.flow));
    // Seeded from the saved layout: a box stays where it was left.
    const [held, setHeld] = useState<FlowLayout>(() => savedLayout);
    const [layoutError, setLayoutError] = useState(false);
    const [selected, setSelected] = useState<string | null>(null);
    // The draft is SEEDED from the newest version, and re-seeded whenever a
    // newer one opens — which is what a save does: the server writes the next
    // version (with each label sanitised and trimmed), the refresh opens it,
    // and the draft becomes that version's flow. Without this the draft kept
    // the text as typed, so a label the server normalised left the draft
    // different from the stored flow for good: Save stayed on, Submit stayed
    // hidden, and every click wrote another identical DRAFT.
    // Reading an older version (`viewing`) re-seeds nothing, so the draft is
    // still there on the way back. A version is immutable, so the seed's flow
    // is the newest version's for as long as its number is.
    const [seed, setSeed] = useState({ version: opened.version, flow: opened.flow });
    if (!viewing && seed.version !== opened.version) {
        setSeed({ version: opened.version, flow: opened.flow });
        setDraft(draftFromFlow(opened.flow));
        setSelected(null);
    }
    // What a person picked, for the version they picked it on. An older version
    // opens on its changes from the one in force, which is what it is read for.
    const [picked, setPicked] = useState<{ version: number; mode: Mode } | null>(null);
    const mode: Mode = inForce === null ? 'flow' : picked?.version === opened.version ? picked.mode : viewing ? 'diff' : 'flow';
    const editing = !viewing && mode === 'flow';
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const outputKind = opened.outputKind === 'ANSWER_ONLY' ? 'ANSWER_ONLY' : 'ANSWER_AND_PROPOSALS';
    const diagnostics = useMemo(
        () =>
            diagnoseFlowDraft(draft, {
                grants,
                subagents,
                outputKind,
                deferredToolNames,
                memory,
            }),
        [draft, grants, subagents, outputKind, deferredToolNames, memory],
    );
    const changed = draftChangesFlow(seed.flow, draft);
    const canSave = !viewing && changed && diagnostics.length === 0 && !busy;
    const layout = useMemo(() => layoutForDraft(draft, held), [draft, held]);
    const diff = useMemo(() => diffFlows(inForce?.flow ?? null, opened.flow), [inForce, opened.flow]);

    const describe = useCallback((d: FlowDiagnostic) => t(`diagnostic.${d.code}`, { subagent: d.subagent ?? '' }), [t]);
    const problemsOf = useCallback(
        (key: string) => diagnostics.filter((d) => d.nodeKey === key).map(describe),
        [diagnostics, describe],
    );
    const detailOf = useCallback(
        (n: FlowDraftNode): string =>
            n.kind === 'read' || n.kind === 'propose'
                ? n.tool || t('detail.noTool')
                : n.kind === 'subagent'
                  ? n.subagent
                      ? n.subagent
                      : n.profileRef
                        ? t('detail.retiredProfile')
                        : t('detail.noSubagent')
                  : n.kind === 'checkpoint'
                    ? t('detail.checkpoint')
                    : t('detail.synthesis'),
        [t],
    );

    // ─── What the canvas draws ──────────────────────────────────────
    const canvas = useMemo((): { nodes: AgentFlowCanvasNode[]; edges: AgentFlowCanvasEdge[]; layout: FlowLayout } => {
        if (mode === 'diff') {
            // The union of both flows, each step and connection marked.
            const before = draftFromFlow(inForce?.flow ?? null);
            const after = draftFromFlow(opened.flow);
            const byKey = new Map([...before.nodes, ...after.nodes].map((n) => [n.key, n]));
            for (const n of after.nodes) byKey.set(n.key, n);
            const union: FlowDraft = {
                nodes: [...byKey.values()],
                edges: [...before.edges, ...after.edges].filter(
                    (e, i, all) => all.findIndex((x) => x.from === e.from && x.to === e.to) === i,
                ),
            };
            return {
                nodes: union.nodes.map((n) => ({
                    key: n.key,
                    kind: n.kind,
                    label: n.label,
                    detail: detailOf(n),
                    problems: [],
                    change: diff.nodes[n.key] === 'unchanged' ? '' : diff.nodes[n.key] ?? '',
                })),
                edges: union.edges.map((e) => {
                    const k = `${e.from}->${e.to}`;
                    return { ...e, change: diff.edgesAdded.includes(k) ? 'added' : diff.edgesRemoved.includes(k) ? 'removed' : '' };
                }),
                layout: layoutForDraft(union, held),
            };
        }
        const shown = viewing ? draftFromFlow(opened.flow) : draft;
        return {
            nodes: shown.nodes.map((n) => ({
                key: n.key,
                kind: n.kind,
                label: n.label || t(`kind.${n.kind}`),
                detail: detailOf(n),
                problems: viewing ? [] : problemsOf(n.key),
                change: '',
            })),
            edges: shown.edges.map((e) => ({ ...e, change: '' })),
            layout: viewing ? layoutForDraft(shown, held) : layout,
        };
    }, [mode, viewing, inForce, opened.flow, diff, draft, held, layout, detailOf, problemsOf, t]);

    // ─── The layout (not the version) ───────────────────────────────
    // A move schedules ONE save of the whole displayed layout, LAYOUT_SAVE_DELAY_MS
    // after the last move; a pending save is sent on leaving the page.
    const pending = useRef<{ timer: ReturnType<typeof setTimeout>; body: string } | null>(null);
    const layoutUrl = `/api/t/${tenantSlug}/admin/agents/${agentId}/profile/flow-layout`;
    const sendLayout = useCallback(
        async (body: string, keepalive = false) => {
            try {
                const res = await fetch(layoutUrl, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body,
                    keepalive,
                });
                setLayoutError(!res.ok);
            } catch {
                setLayoutError(true);
            }
        },
        [layoutUrl],
    );
    const moveBoxes = (moved: FlowLayout) => {
        const nextHeld = { ...held, ...moved };
        setHeld(nextHeld);
        const body = JSON.stringify({ layout: layoutForDraft(draft, nextHeld) });
        if (pending.current) clearTimeout(pending.current.timer);
        const timer = setTimeout(() => {
            pending.current = null;
            void sendLayout(body);
        }, LAYOUT_SAVE_DELAY_MS);
        pending.current = { timer, body };
    };
    useEffect(
        () => () => {
            const left = pending.current;
            if (left) {
                clearTimeout(left.timer);
                void sendLayout(left.body, true);
            }
        },
        [sendLayout],
    );

    // ─── Logic edits (the inspector and the palette) ────────────────
    const addStep = (kind: FlowNodeKind) => {
        const key = nextNodeKey(draft, kind);
        setDraft((d) => ({ ...d, nodes: [...d.nodes, { key, kind, label: t(`kind.${kind}`) }] }));
        setSelected(key);
    };
    const updateStep = (key: string, patch: Partial<FlowDraftNode>) =>
        setDraft((d) => ({ ...d, nodes: d.nodes.map((n) => (n.key === key ? { ...n, ...patch } : n)) }));
    const removeStep = (key: string) => {
        setDraft((d) => ({
            nodes: d.nodes.filter((n) => n.key !== key),
            edges: d.edges.filter((e) => e.from !== key && e.to !== key),
        }));
        setSelected(null);
    };
    const setNextSteps = (key: string, next: string[]) =>
        setDraft((d) => ({
            ...d,
            edges: [...d.edges.filter((e) => e.from !== key), ...next.map((to) => ({ from: key, to }))],
        }));

    // ─── The one write ──────────────────────────────────────────────
    const save = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/t/${tenantSlug}/admin/agents/${agentId}/profile/versions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(flowVersionBody(opened, draft)),
            });
            if (!res.ok) {
                setError(apiErrorMessage(await res.json().catch(() => null), t('saveFailed')));
                return;
            }
            router.refresh();
        } finally {
            setBusy(false);
        }
    };
    const submit = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(
                `/api/t/${tenantSlug}/admin/agents/${agentId}/profile/versions/${opened.version}/submit`,
                { method: 'POST' },
            );
            if (!res.ok) {
                setError(apiErrorMessage(await res.json().catch(() => null), t('submitFailed')));
                return;
            }
            router.refresh();
        } finally {
            setBusy(false);
        }
    };

    const openedStatus = statusOf(opened.status);
    const step = draft.nodes.find((n) => n.key === selected) ?? null;
    const globalProblems = diagnostics.filter((d) => d.nodeKey === undefined);

    return (
        <div className="space-y-section" data-testid="agent-flow-editor">
            {askedVersionMissing && (
                <InlineNotice variant="warning" data-testid="agent-flow-version-missing">
                    {t('history.missing', { version: opened.version })}
                </InlineNotice>
            )}
            <div className="flex flex-wrap items-center gap-default">
                <StatusBadge variant={openedStatus.variant} data-testid="agent-flow-opened-version">
                    {t('openedVersion', { version: opened.version, status: openedStatus.label })}
                </StatusBadge>
                {inForce && (
                    <Button
                        variant="secondary"
                        size="sm"
                        data-testid="agent-flow-toggle-diff"
                        onClick={() => setPicked({ version: opened.version, mode: mode === 'flow' ? 'diff' : 'flow' })}
                    >
                        {mode === 'flow'
                            ? t('showDiff', { version: inForce.version })
                            : viewing
                              ? t('history.showAlone', { version: opened.version })
                              : t('backToEdit')}
                    </Button>
                )}
                {viewing ? (
                    <Link
                        href={agentFlowHref(tenantSlug, agentId)}
                        id="agent-flow-open-newest"
                        className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                    >
                        {t('history.openNewest', { version: newestVersion })}
                    </Link>
                ) : (
                    <span className="ml-auto flex gap-tight">
                        <Button variant="primary" disabled={!canSave} onClick={save} data-testid="agent-flow-save">
                            {t('save')}
                        </Button>
                        {opened.status === 'DRAFT' && !changed && (
                            <Button variant="secondary" disabled={busy} onClick={submit} data-testid="agent-flow-submit">
                                {t('submit')}
                            </Button>
                        )}
                    </span>
                )}
            </div>
            {viewing ? (
                <InlineNotice variant="info" data-testid="agent-flow-viewing">
                    {t('history.viewing', { version: opened.version })}
                    {opened.flow === null ? ` ${t('history.withoutFlow')}` : ''}
                    {changed ? ` ${t('history.draftKept', { version: newestVersion })}` : ''}
                </InlineNotice>
            ) : (
                <p className="text-sm text-content-muted">{changed ? t('unsaved') : t('noChangesBody')}</p>
            )}
            {error && (
                <InlineNotice variant="error" data-testid="agent-flow-error">
                    {error}
                </InlineNotice>
            )}
            {layoutError && (
                <InlineNotice variant="warning" data-testid="agent-flow-layout-error">
                    {t('layoutSaveFailed')}
                </InlineNotice>
            )}

            {editing && (
                <div className="flex flex-wrap gap-tight" data-testid="agent-flow-palette" role="toolbar" aria-label={t('palette')}>
                    {AGENT_FLOW_PALETTE.map((kind) => (
                        <Button
                            key={kind}
                            variant="secondary"
                            size="sm"
                            data-testid={`agent-flow-add-${kind}`}
                            onClick={() => addStep(kind)}
                        >
                            {t(`kind.${kind}`)}
                        </Button>
                    ))}
                </div>
            )}

            {mode === 'diff' && inForce && (
                <section className="space-y-tight" data-testid="agent-flow-diff">
                    <Heading level={2}>
                        {tCanvas('diff.heading', { from: inForce.version, to: opened.version })}
                    </Heading>
                    <ul className="space-y-tight text-sm" data-testid="agent-flow-diff-list">
                        {diff.same && <li>{t('diffSame')}</li>}
                        {Object.entries(diff.nodes)
                            .filter(([, c]) => c !== 'unchanged')
                            .map(([key, c]) => (
                                <li key={key} data-testid={`agent-flow-diff-${key}`}>
                                    {t(`change.${c}`)}: {key}
                                </li>
                            ))}
                        {diff.edgesAdded.map((e) => (
                            <li key={`+${e}`}>{t('change.edgeAdded')}: {e}</li>
                        ))}
                        {diff.edgesRemoved.map((e) => (
                            <li key={`-${e}`}>{t('change.edgeRemoved')}: {e}</li>
                        ))}
                    </ul>
                </section>
            )}

            <div className="grid gap-default lg:grid-cols-[1fr_320px]">
                <div
                    className="h-[60vh] min-h-96 overflow-hidden rounded-lg border border-border-default"
                    data-testid="agent-flow-surface"
                >
                    <AgentFlowCanvas
                        nodes={canvas.nodes}
                        edges={canvas.edges}
                        layout={canvas.layout}
                        readOnly={!editing}
                        onMove={moveBoxes}
                        onSelect={setSelected}
                        selected={selected}
                    />
                </div>

                <aside className="space-y-section">
                    {editing && (
                        <div className="space-y-default" data-testid="agent-flow-inspector">
                            {globalProblems.map((d) => (
                                <InlineNotice key={`${d.code}:${d.subagent ?? ''}`} variant="warning" data-testid={`agent-flow-diagnostic-${d.code}`}>
                                    {describe(d)}
                                </InlineNotice>
                            ))}
                            {step === null ? (
                                <p className="text-sm text-content-muted">{t('selectStep')}</p>
                            ) : (
                                <StepInspector
                                    step={step}
                                    draft={draft}
                                    grants={grants}
                                    subagents={subagents}
                                    problems={diagnostics.filter((d) => d.nodeKey === step.key)}
                                    describe={describe}
                                    onChange={(patch) => updateStep(step.key, patch)}
                                    onNextSteps={(next) => setNextSteps(step.key, next)}
                                    onRemove={() => removeStep(step.key)}
                                />
                            )}
                            <p className="text-xs text-content-subtle">{t('advisoryOrder')}</p>
                        </div>
                    )}
                    <AgentFlowHistory
                        tenantSlug={tenantSlug}
                        agentId={agentId}
                        versions={history}
                        openedVersion={opened.version}
                        olderNotListed={history.length < newestVersion}
                    />
                </aside>
            </div>

            <CompiledPanel preview={preview} toolStates={toolStates} stale={!viewing && changed} status={opened.status} />
        </div>
    );
}

function StepInspector({
    step,
    draft,
    grants,
    subagents,
    problems,
    describe,
    onChange,
    onNextSteps,
    onRemove,
}: {
    step: FlowDraftNode;
    draft: FlowDraft;
    grants: string[];
    subagents: OpenedFlowVersion['subagents'];
    problems: FlowDiagnostic[];
    describe: (d: FlowDiagnostic) => string;
    onChange: (patch: Partial<FlowDraftNode>) => void;
    onNextSteps: (next: string[]) => void;
    onRemove: () => void;
}) {
    const tStep = useTranslations('agentFlow');
    // The tool picker lists the agent's GRANTS of this step's kind — never the
    // catalogue — so a step cannot name a tool the save would refuse.
    const toolOptions: ComboboxOption[] =
        step.kind === 'read' || step.kind === 'propose'
            ? grants.filter((g) => mcpToolCapabilityClass(g) === step.kind).map((g) => ({ value: g, label: g }))
            : [];
    const subagentOptions: ComboboxOption[] = subagents.map((s) => ({ value: s.name, label: s.name }));
    const nextOptions: ComboboxOption[] = draft.nodes
        .filter((n) => n.key !== step.key)
        .map((n) => ({ value: n.key, label: `${n.label} (${n.key})` }));
    const nextSelected = nextOptions.filter((o) => draft.edges.some((e) => e.from === step.key && e.to === o.value));

    return (
        <div className="space-y-default" data-testid={`agent-flow-inspector-${step.key}`}>
            <p className="text-xs uppercase text-content-subtle">
                {tStep(`kind.${step.kind}`)} · {step.key}
            </p>
            <FormField label={tStep('field.label')}>
                <Input
                    id="agent-flow-step-label"
                    value={step.label}
                    onChange={(e) => onChange({ label: e.target.value })}
                />
            </FormField>
            {(step.kind === 'read' || step.kind === 'propose') && (
                <FormField label={tStep('field.tool')} hint={tStep('field.toolHint')}>
                    <Combobox
                        id="agent-flow-step-tool"
                        options={toolOptions}
                        selected={toolOptions.find((o) => o.value === step.tool) ?? null}
                        setSelected={(o) => onChange({ tool: o?.value })}
                        placeholder={tStep('field.toolPlaceholder')}
                        emptyState={tStep('field.noToolsHint')}
                    />
                </FormField>
            )}
            {step.kind === 'subagent' && (
                <FormField label={tStep('field.subagent')} hint={tStep('field.subagentHint')}>
                    <Combobox
                        id="agent-flow-step-subagent"
                        options={subagentOptions}
                        selected={subagentOptions.find((o) => o.value === step.subagent) ?? null}
                        // Choosing a sub-agent replaces a retired profile target.
                        setSelected={(o) => onChange({ subagent: o?.value, profileRef: undefined })}
                        placeholder={tStep('field.subagentPlaceholder')}
                        emptyState={tStep('field.noSubagentsHint')}
                    />
                </FormField>
            )}
            <FormField label={tStep('field.next')}>
                <Combobox
                    id="agent-flow-step-next"
                    multiple
                    options={nextOptions}
                    selected={nextSelected}
                    setSelected={(opts) => onNextSteps(opts.map((o) => o.value))}
                    placeholder={tStep('field.nextPlaceholder')}
                />
            </FormField>
            {problems.map((d) => (
                <InlineNotice key={d.code} variant="warning" data-testid={`agent-flow-diagnostic-${d.code}`}>
                    {describe(d)}
                </InlineNotice>
            ))}
            <Button variant="secondary" size="sm" onClick={onRemove} data-testid="agent-flow-remove-step">
                {tStep('removeStep')}
            </Button>
        </div>
    );
}

function CompiledPanel({
    preview,
    toolStates,
    stale,
    status,
}: {
    preview: FlowRunPreview;
    toolStates: AgentCanvasProfileToolState[] | null;
    stale: boolean;
    /** The opened version's status: a rejected or retired one is not waiting for a run. */
    status: string;
}) {
    const tPanel = useTranslations('agentFlow');
    // The omission reasons are worded once, on the agent view, for both.
    const tReason = useTranslations('agentCanvas');
    return (
        <section className="space-y-default" data-testid="agent-flow-compiled">
            <Heading level={2}>{tPanel('compiled.title')}</Heading>
            {stale && (
                <InlineNotice variant="info" data-testid="agent-flow-compiled-stale">
                    {tPanel('compiled.stale')}
                </InlineNotice>
            )}
            {preview.state !== 'SHOWN' ? (
                <InlineNotice variant="warning" data-testid="agent-flow-compiled-absent">
                    {tPanel(`compiled.${preview.state}`)}
                </InlineNotice>
            ) : (
                <>
                    {preview.runRefused !== null ? (
                        // Never "a run receives this message" for a version
                        // admission refuses on every engine.
                        <InlineNotice variant="warning" data-testid="agent-flow-compiled-refused">
                            {tPanel(`compiled.refused.${preview.runRefused}`, { version: preview.version })}
                        </InlineNotice>
                    ) : (
                        <p className="text-sm text-content-muted" data-testid="agent-flow-compiled-run-as">
                            {tPanel(`compiled.runAs.${preview.runAs ?? (status === 'REJECTED' || status === 'RETIRED' ? status : 'NONE')}`, {
                                version: preview.version,
                            })}
                            {preview.readOnly ? ` ${tPanel('compiled.readOnly')}` : ''}
                        </p>
                    )}
                    {/* Both halves the engine is handed, each from the function it calls:
                        the operator's block (the instructions and, for a flow, its drawn
                        steps) and the run message (the platform's own lines). */}
                    <Heading level={3}>{tPanel('compiled.operatorBlockTitle')}</Heading>
                    <pre
                        className="whitespace-pre-wrap rounded-md border border-border-subtle bg-bg-subtle p-3 text-xs text-content-default"
                        data-testid="agent-flow-compiled-operator-block"
                    >
                        {preview.operatorBlock}
                    </pre>
                    <Heading level={3}>{tPanel('compiled.messageTitle')}</Heading>
                    <pre
                        className="whitespace-pre-wrap rounded-md border border-border-subtle bg-bg-subtle p-3 text-xs text-content-default"
                        data-testid="agent-flow-compiled-message"
                    >
                        {preview.message}
                    </pre>
                </>
            )}
            {toolStates !== null && (
                <ul className="space-y-tight text-sm" data-testid="agent-flow-compiled-tools">
                    {toolStates.map((s) => (
                        <li key={s.name} data-testid={`agent-flow-compiled-tool-${s.name}`}>
                            <span className="font-medium">{s.name}</span>{' '}
                            {s.offered ? tPanel('compiled.offered') : tReason(`reason.${s.reason}`)}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
