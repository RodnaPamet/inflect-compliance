/**
 * Roadmap-26 PR-B — Process Canvas node taxonomy.
 *
 * R25 shipped exactly one node type — `processStep`. That's
 * adequate for a proof-of-concept canvas but not for a real
 * business/IT process-mapping surface: you can't tell decision
 * points apart from steps, can't anchor governance context on
 * the map, can't drop annotations.
 *
 * This file is the single source of truth for the canonical node
 * kinds (8 document kinds + 5 automation kinds — R30 added `group`
 * and VR-1 added the automation set), the rationale for each, and
 * the visual + interaction metadata that the palette + the
 * typed-node renderer consume.
 *
 * The document kinds + their justifications:
 *
 *   1. `processStep` — an operational activity in the flow.
 *      The atom. Every other kind exists to give a step
 *      context.
 *   2. `decision` — a branch point. R31 retired the diamond
 *      shape; a decision now renders as a rect with a "?" corner
 *      sticker (the fork signal moved into the sticker slot so
 *      the canvas keeps a two-shape vocabulary).
 *   3. `control` — a governance/control element ATTACHED to
 *      a step. PR-D makes controls primarily edge-mounted
 *      (control sits on the connection between two steps),
 *      but a control NODE remains useful for controls that
 *      gate a step in place (e.g. dual-approval at a single
 *      action) or for documenting orphan controls during
 *      authoring before the edge is drawn.
 *   4. `risk` — a risk associated with a step. Warning-tone
 *      border + triangle icon read as "watch out here"
 *      without competing with the flow itself for visual
 *      weight.
 *   5. `asset` — the system / datastore / document a step
 *      acts upon. One node type covers all three because
 *      IC's data model already groups them under a single
 *      Asset entity with a typed `assetType` field; the
 *      canvas inherits that grouping.
 *   6. `external` — an external party (vendor, customer,
 *      regulator) involved in the flow. Dashed border is the
 *      universal "outside the org" signal. Distinguishes
 *      "step we do" from "step they do" without forcing the
 *      reader to read every label.
 *   7. `annotation` — a free-text note. No flow semantics
 *      (no handles), borderless, italic. Lets authors leave
 *      reviewer prompts / open questions on the canvas
 *      without polluting the actual graph.
 *
 * Kinds DELIBERATELY omitted (and why):
 *
 *   • `system` / `datastore` / `document` as separate kinds
 *     — these are subtypes of Asset. The Asset domain model
 *     already encodes them via `assetType`; reintroducing
 *     them at the canvas layer would create two taxonomies
 *     that drift. Future per-asset-type visual variants can
 *     ride on the node's `dataJson.assetType` slot without
 *     a new top-level kind.
 *
 *   • `start` / `end` markers — adds two more nodes for a
 *     concept (graph endpoints) the reader infers naturally
 *     from "the leftmost node" / "the rightmost node". The
 *     industry consensus (BPMN excluded) has moved away from
 *     dedicated start/end shapes for lightweight authoring
 *     surfaces.
 *
 *   • `event` / `signal` / `timer` — BPMN-style event
 *     primitives. Adds twelve concepts for one or two
 *     genuine use cases; out of scope for the IC product.
 */

import type { LucideIcon } from 'lucide-react';
import type { AgentViewNodeKind } from '@/lib/processes/agent-view/agent-canvas-graph';
import {
    Box,
    FileText,
    GitBranch,
    Globe,
    ShieldCheck,
    AlertTriangle,
    UserCheck,
    StickyNote,
    Group as GroupIcon,
    // VR-1 — automation node kinds.
    Zap,
    Filter,
    Play,
    Timer,
    // #3471 — the INVOKE_AGENT leaf.
    Bot,
    // langflow.md Phase 3 — the agent-flow kinds.
    Search,
    Send,
    Sparkles,
    GitFork,
} from 'lucide-react';
import type { FlowNodeKind } from '@/lib/agentic/agent-flow';

export type ProcessNodeKind =
    | 'processStep'
    | 'decision'
    | 'control'
    | 'risk'
    | 'asset'
    | 'external'
    | 'annotation'
    | 'group'
    // VR-1 — automation node kinds (visible only in AUTOMATION canvas mode).
    | 'trigger'
    | 'condition'
    | 'action'
    // #3471 — a node that invokes a registered agent. Its own kind rather than
    // a variant of `action` because the canvas is where an agent is INVOKED and
    // nowhere else: where it is registered, scored, scoped, stopped and
    // reviewed is `/agents`. A reader scanning a process map should be able to
    // see that a model runs here without opening the node.
    | 'agent'
    | 'slaGate';

/**
 * Visual-language accents. Each maps to an IC semantic colour
 * token at render time so a future theme swap (Roadmap-19/24-style
 * carbon → glass) flips every node kind in lockstep without per-
 * node edits.
 */
export type NodeAccent =
    | 'brand'           // process step (default — quiet, primary surface)
    | 'brand-secondary' // control (navy/blue family)
    | 'warning'         // risk (amber — caution without alarm)
    | 'success'         // asset (calm green — "here is data")
    | 'neutral'         // decision (graphite — structural)
    | 'subtle';         // external + annotation (lowest visual weight)

/**
 * Shape vocabulary — TWO SHAPES, mapping to eight KINDS (R31
 * retired the diamond). Limiting the shape language keeps the
 * canvas from looking like a sticker sheet. The accent + icon +
 * a per-kind corner sticker do the per-kind work.
 *
 * Pre-R31 the vocabulary was three (rect / diamond / note);
 * the diamond was a BPMN-text-2004 vocabulary lift that
 * disambiguated decision nodes via 45°-rotated geometry. Modern
 * design tools converge on icon + label as the discriminator
 * for branch points; the diamond's only signal was "we are
 * formal", which is the WRONG signal for a process design tool.
 */
export type NodeShape = 'rect' | 'note';

/**
 * R26-PR-D — semantic category. The three categories communicate
 * the node's RELATIONSHIP to the flow, not its shape:
 *
 *   flow     — the node IS part of the operational flow
 *              (processStep, decision). Solid surface.
 *   context  — the node DECORATES the flow with governance /
 *              risk / asset / external context. Slightly muted
 *              surface so the eye reads "this is here to
 *              annotate the flow, not be part of it."
 *   note     — pure-text annotation (no flow semantics at all).
 *              Sticker tone.
 *
 * The category drives a subtle render-time variation (surface
 * opacity, drop-shadow strength) in the typed-node renderer.
 * The accent / icon / shape still do the per-kind work — the
 * category is the SECOND-order distinction the eye picks up
 * without needing to read every label.
 */
export type NodeCategory = 'flow' | 'context' | 'note' | 'group';

export interface NodeTypeMeta {
    /** Canonical kind id (persisted in `ProcessNode.nodeType`). */
    id: ProcessNodeKind;
    /** Palette label. */
    label: string;
    /** Palette tooltip / inspector description. */
    description: string;
    /** Decorative icon. Pure visual signal; not the accessible name. */
    icon: LucideIcon;
    accent: NodeAccent;
    shape: NodeShape;
    /**
     * R26-PR-D — semantic category. Drives a second-order visual
     * variation (surface opacity) so the eye distinguishes
     * flow-line-bearing nodes from contextual decorators without
     * having to read every label.
     */
    category: NodeCategory;
    /**
     * Whether the kind participates in the graph as a source /
     * target of edges. Annotation is the only kind without
     * handles — it floats free of the flow.
     */
    hasHandles: boolean;
    /**
     * Default placeholder label rendered when the user drops a
     * new node without typing one. Per-kind so a fresh control
     * doesn't say "Untitled step".
     */
    defaultLabel: string;
}

/**
 * The kind a node falls back to when none is known.
 *
 * Lives here, with the rest of the kind vocabulary, because it is a fact about
 * the TAXONOMY and not about either renderer. It was declared in
 * `ProcessTypedNode.tsx` — the xyflow node renderer — which gave it two
 * problems that this module does not have:
 *
 *   • `src/lib/processes/serialize-graph.ts` had to import a constant from a
 *     COMPONENT to do its job. `route-import-boundaries` cannot see that
 *     inversion, since it only inspects `src/components/**`.
 *   • the tldraw node shape could not import it at all without depending on the
 *     component it replaces, so it duplicated the literal instead and said so
 *     in a comment. A duplicated constant drifts silently.
 *
 * `satisfies` rather than a bare literal: it keeps the narrow `'processStep'`
 * type that the `Record` keys and the equality checks rely on, while making the
 * compiler prove the value is a real `ProcessNodeKind`. The previous
 * declaration asserted nothing of the sort.
 */
/**
 * Per-instance footprint. Three discrete steps — not free resize.
 *
 * Moved here from the xyflow node renderer when that was deleted (#3079). The
 * size is a property of a NODE, not of whichever component draws it, and the
 * inspector reads it on both hosts — on tldraw it is deliberately not applied,
 * for the reason `use-tldraw-selection.ts` sets out at length.
 */
export type ProcessNodeSize = 'sm' | 'md' | 'lg';
export const PROCESS_NODE_SIZES: ProcessNodeSize[] = ['sm', 'md', 'lg'];
export const DEFAULT_NODE_SIZE: ProcessNodeSize = 'md';

export function isProcessNodeSize(value: unknown): value is ProcessNodeSize {
    return value === 'sm' || value === 'md' || value === 'lg';
}

export const PROCESS_STEP_NODE_TYPE = 'processStep' satisfies ProcessNodeKind;

export const NODE_TAXONOMY: Record<ProcessNodeKind, NodeTypeMeta> = {
    processStep: {
        id: 'processStep',
        label: 'Process step',
        description: 'An operational activity in the flow.',
        icon: Box,
        accent: 'brand',
        shape: 'rect',
        category: 'flow',
        hasHandles: true,
        defaultLabel: 'Untitled step',
    },
    decision: {
        id: 'decision',
        label: 'Decision',
        description: 'A branch point where the flow forks.',
        icon: GitBranch,
        accent: 'neutral',
        // R31 — retired the diamond. The 45°-rotated square was a
        // BPMN vocabulary lift; modern design tools (Linear,
        // Notion, Figma, Excalidraw) read flow branches via icon +
        // category, not divergent geometry. The branch-icon
        // GitBranch + the decision-corner sticker (rendered by
        // ProcessTypedNode) carry the per-kind difference now.
        shape: 'rect',
        category: 'flow',
        hasHandles: true,
        defaultLabel: 'Decision?',
    },
    control: {
        id: 'control',
        label: 'Control',
        description:
            'A control that gates one step in place, linked to its Control record. Controls on a connection between two steps stay edge-mounted (R26-PR-D).',
        icon: ShieldCheck,
        accent: 'brand-secondary',
        shape: 'rect',
        category: 'context',
        hasHandles: true,
        defaultLabel: 'Control',
    },
    risk: {
        id: 'risk',
        label: 'Risk',
        description: 'A risk associated with a step. Context, not flow.',
        icon: AlertTriangle,
        accent: 'warning',
        shape: 'rect',
        category: 'context',
        hasHandles: true,
        defaultLabel: 'Risk',
    },
    asset: {
        id: 'asset',
        label: 'Asset',
        description:
            'A system, datastore, or document a step acts upon. Context, not flow.',
        icon: FileText,
        accent: 'success',
        shape: 'rect',
        category: 'context',
        hasHandles: true,
        defaultLabel: 'Asset',
    },
    external: {
        id: 'external',
        label: 'External party',
        description: 'A vendor, customer, or regulator involved in the flow.',
        icon: Globe,
        accent: 'subtle',
        shape: 'rect',
        category: 'context',
        hasHandles: true,
        defaultLabel: 'External party',
    },
    annotation: {
        id: 'annotation',
        label: 'Annotation',
        description: 'A free-text note. No flow semantics.',
        icon: StickyNote,
        accent: 'subtle',
        shape: 'note',
        category: 'note',
        hasHandles: false,
        defaultLabel: 'Note',
    },
    group: {
        id: 'group',
        label: 'Group',
        description:
            'A labelled container that bundles steps under one heading.',
        icon: GroupIcon,
        accent: 'subtle',
        shape: 'rect',
        // R30 — `group` is a new category that the typed-node
        // renderer uses to opt into the translucent container
        // treatment (larger default size, lower opacity, dashed
        // border, brand-coloured label strip). xyflow honours
        // parent/child layout when child nodes carry `parentId`
        // pointing at the group; the persistence layer carries
        // `parentNodeKey` for the round-trip.
        category: 'group',
        // Groups don't carry edges. Connections flow into / out of
        // children inside the group, not the group itself.
        hasHandles: false,
        defaultLabel: 'Group',
    },
    // ─── VR-1 — Automation kinds (AUTOMATION canvas mode only) ───
    trigger: {
        id: 'trigger',
        label: 'Trigger',
        description: 'Entry point — the domain event that fires the rule.',
        icon: Zap,
        accent: 'brand',
        shape: 'rect',
        category: 'flow',
        hasHandles: true,
        defaultLabel: 'When…',
    },
    condition: {
        id: 'condition',
        label: 'Condition',
        description: 'Filter gate — passes or blocks based on a DSL expression.',
        icon: Filter,
        accent: 'neutral',
        shape: 'rect',
        category: 'flow',
        hasHandles: true,
        defaultLabel: 'If…',
    },
    action: {
        id: 'action',
        label: 'Action',
        description: 'Leaf — runs Notify / Create task / Update status / Webhook.',
        icon: Play,
        accent: 'brand-secondary',
        shape: 'rect',
        category: 'flow',
        hasHandles: true,
        defaultLabel: 'Then…',
    },
    agent: {
        id: 'agent',
        label: 'Agent',
        description: 'Leaf — invokes a registered agent. Governance lives on /agents.',
        icon: Bot,
        accent: 'brand-secondary',
        shape: 'rect',
        category: 'flow',
        hasHandles: true,
        defaultLabel: 'Invoke agent…',
    },
    slaGate: {
        id: 'slaGate',
        label: 'SLA gate',
        description: 'SLA timer — blocks the chain until a deadline or breaches.',
        icon: Timer,
        accent: 'warning',
        shape: 'rect',
        category: 'flow',
        hasHandles: true,
        defaultLabel: 'SLA',
    },
};

/**
 * Ordered taxonomy — drives the palette's left-to-right layout.
 *
 * `control` is back in the palette (owner decision, 2026-11-19), after
 * R26-PR-D had dropped it. The two placements answer different questions and
 * both stay:
 *
 *   - a control ON A CONNECTION gates the hand-off between two steps
 *     (`ProcessEdgeControl`, attached through the edge inspector's picker);
 *   - a control NODE gates one step in place ("this step is gated by X"),
 *     linked to exactly one Control record (`ProcessNodeControl`) through the
 *     node inspector's picker, and shows that control's live status.
 *
 * What PR-D objected to was a control-shaped label with no link behind it. A
 * control node now has a real foreign key, and an unlinked one is drawn dashed
 * as an unfinished draft.
 *
 * Order otherwise: flow primitives (step + decision) first; then the control
 * and the three context kinds (risk + asset + external); then the annotation
 * last. Reading left to right, the palette communicates "build the flow →
 * gate and layer the context → leave a note".
 */
export const NODE_TAXONOMY_ORDER: ProcessNodeKind[] = [
    'processStep',
    'decision',
    'control',
    'risk',
    'asset',
    'external',
    'group',
    'annotation',
];

/**
 * VR-1 — automation palette order. Kept separate from
 * `NODE_TAXONOMY_ORDER` so automation kinds never leak into the
 * DOCUMENT-mode palette; `ProcessPalette` renders this as its own
 * "Automation" section ONLY when `canvasMode === 'AUTOMATION'` (VR-2).
 */
export const AUTOMATION_NODE_ORDER: ProcessNodeKind[] = [
    'trigger',
    'condition',
    'action',
    // #3471. A SEPARATE kind rather than a variant of `action`, because what an
    // operator needs to see on the canvas is different: an action runs a
    // bounded, hand-written step, and this one hands a trigger's fields to a
    // model whose governance — risk tier, kill switch, breaker — lives on
    // `/agents` and is what decides whether the fire is refused.
    'agent',
    'slaGate',
];

/** The five automation kinds, for mode-gating + guards. */
export const AUTOMATION_NODE_KINDS: ReadonlyArray<ProcessNodeKind> =
    AUTOMATION_NODE_ORDER;

export function isAutomationNodeKind(value: unknown): value is ProcessNodeKind {
    return (
        typeof value === 'string' &&
        (AUTOMATION_NODE_KINDS as readonly string[]).includes(value)
    );
}

/**
 * Type-guard for runtime payloads. `nodeType` on persisted rows
 * is `String` (not the enum) because the column is forward-
 * compatible with kinds we haven't designed yet. This guard
 * catches unknown kinds at the render boundary so we can fall
 * back to `processStep` instead of crashing the canvas.
 */
export function isProcessNodeKind(value: unknown): value is ProcessNodeKind {
    return (
        typeof value === 'string' &&
        Object.prototype.hasOwnProperty.call(NODE_TAXONOMY, value)
    );
}

/**
 * Accent → Tailwind class fragments. One small lookup so the
 * typed-node renderer doesn't carry a per-accent switch.
 *
 * Each value is composed at render time with the chassis classes;
 * keep it as fragments (not full strings) so future PRs can swap
 * the chassis without rewriting the accent table.
 */
export const NODE_ACCENT_BORDER: Record<NodeAccent, string> = {
    brand: 'border-border-subtle',
    'brand-secondary':
        'border-[color:var(--brand-secondary-muted,var(--brand-secondary-default))]',
    warning: 'border-[color:var(--content-warning)]',
    success: 'border-[color:var(--content-success)]',
    neutral: 'border-border-default',
    // R31 — retired the dashed treatment. The dashed border on
    // `external` + `annotation` competed with the proximity-bind
    // preview edge (R26-PR-C — animated dashed brand stroke for
    // in-flight connections), creating two unrelated visual
    // languages that both said "tentative". `external` now uses
    // the same quiet solid border as every other rect; the
    // per-kind signal moves into the corner sticker rendered by
    // ProcessTypedNode. `annotation` already uses the `note`
    // shape with its own sticker tone.
    subtle: 'border-border-subtle',
};

export const NODE_ACCENT_ICON_TONE: Record<NodeAccent, string> = {
    brand: 'text-content-emphasis',
    'brand-secondary': 'text-[color:var(--brand-secondary-default)]',
    warning: 'text-[color:var(--content-warning)]',
    success: 'text-[color:var(--content-success)]',
    neutral: 'text-content-muted',
    subtle: 'text-content-subtle',
};

/**
 * THE AGENT VIEW'S NODE KINDS (Phase 2 of `docs/ai-architecture/langflow.md`).
 *
 * A separate record, not new members of `ProcessNodeKind`. An agent view is a
 * read-only projection that stores nothing, so its kinds are never persisted in
 * `ProcessNode.nodeType`, never offered by a palette and never taken by the
 * process-map serializer. Joining the process union would have put seven kinds
 * a map must never hold into every `Record<ProcessNodeKind, …>` the palette,
 * inspector and serializer key on.
 *
 * Same visual language as the process kinds (an accent and an icon from the
 * tables above), so an agent opened from a map's `agent` node reads as the same
 * canvas.
 */
export const AGENT_VIEW_NODE_TAXONOMY: Record<AgentViewNodeKind, { icon: LucideIcon; accent: NodeAccent }> = {
    hub: { icon: Bot, accent: 'brand-secondary' },
    trigger: { icon: Zap, accent: 'neutral' },
    tool: { icon: Play, accent: 'brand' },
    skill: { icon: FileText, accent: 'success' },
    output: { icon: StickyNote, accent: 'neutral' },
    step: { icon: Box, accent: 'brand' },
    map: { icon: GroupIcon, accent: 'subtle' },
};

/**
 * THE AGENT-FLOW EDITOR'S NODE KINDS (Phase 3 of
 * `docs/ai-architecture/langflow.md`): the five kinds a flow may hold and the
 * palette offers, the checkpoint since Phase 5.1, beside its enforcement
 * (D-L2-2). A record of their own for the
 * reason the agent-view kinds have one: a flow step is stored in a profile
 * version's `flowJson`, never in `ProcessNode.nodeType`.
 */
export const AGENT_FLOW_NODE_TAXONOMY: Record<FlowNodeKind, { icon: LucideIcon; accent: NodeAccent }> = {
    read: { icon: Search, accent: 'brand' },
    propose: { icon: Send, accent: 'warning' },
    synthesis: { icon: Sparkles, accent: 'success' },
    subagent: { icon: GitFork, accent: 'brand-secondary' },
    checkpoint: { icon: UserCheck, accent: 'neutral' },
};
