'use client';

/**
 * The flow view of the workspace's rules (Islestone module A36d; Islestone's
 * `AutomationFlowBuilder.tsx`, sub-phase 5.1c, same licensor; its owner decisions
 * 612 and 613): each rule a card, its Next rule a solid arrow and its Otherwise rule
 * a dashed one, laid out by dagre (`lib/pm/automation/rule-graph.ts`). A view over
 * the rules, never a second model: nothing here is stored.
 *
 * `AutomationFlowBuilder` draws and listens; the default export, `RuleFlow`, holds
 * the data (each card's words, the keys the person lacks, the arrow being saved or
 * refused) and the write. Both are in the chunk loaded on demand.
 *
 * - A card's name opens the rule's sheet, where Edit opens the builder.
 * - For a viewer the server says may make rules, dragging from a card's Next or
 *   Otherwise handle onto another card, or an arrow's head onto another card, asks
 *   for that rule after the checks the save makes (`checkArrow`). The arrow is drawn
 *   as "Saving…" until the server answers, so none is shown that it has not taken. A
 *   refusal is a red arrow named "Not set", with its reason. Nothing is removed here:
 *   clearing a Next or Otherwise rule is the builder's, and an arrow's head dropped on
 *   empty space goes back.
 * - Cards are not dragged: their places are the layout's.
 * - React Flow's attribution stays visible.
 *
 * The module's only importer of `@xyflow/react`, loaded through `next/dynamic` by
 * `RuleFlowView.tsx` alone (`tests/guards/pm-react-flow-single-seam.test.ts`).
 */
import '@xyflow/react/dist/style.css';
import './automation-flow.css';

import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Connection, type Edge, type Node, type NodeProps, type OnNodesChange } from '@xyflow/react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { parseActionConfig } from '@/lib/pm/automation/action-config';
import { AUTOMATION_READ_KEYS, conditionKeysFor, saveKeysFor } from '@/lib/pm/automation/action-keys';
import { keyName } from '@/lib/pm/automation/rule-draft';
import {
    GONE_CARD,
    RULE_CARD,
    buildRuleGraph,
    checkArrow,
    layoutRuleGraph,
    type ArrowRefusal,
    type RuleBranch,
    type RuleGraphCard,
    type RuleGraphRule,
} from '@/lib/pm/automation/rule-graph';
import type { AutomationRuleData } from '@/lib/pm/automation/types';

import { RuleStatusBadge } from './automation-parts';
import { actionWords, conditionCount, keyWords, scheduleWords, statusKey, triggerWords, type RuleNames } from './rule-words';
import { automationRefusal, useAutomationWrites } from './use-automations';

/** One arrow a person asked for: `target` becomes `source`'s `branch` rule. */
export interface FlowArrow {
    source: string;
    branch: RuleBranch;
    target: string;
}

/** What a card says of its rule, in words the page already holds. */
export interface FlowCardWords {
    name: string;
    trigger: string;
    conditions: string;
    action: string;
    scope: string;
    statusBadge: ReactNode;
}

export interface AutomationFlowBuilderProps {
    /** The rules the Rules tab's filters show. */
    shown: readonly RuleGraphRule[];
    /** Every live rule the read holds (an arrow's end may be filtered out). */
    rules: readonly RuleGraphRule[];
    /** Each rule's card, by id. */
    words: ReadonlyMap<string, FlowCardWords>;
    /** Whether the viewer may change rules (the server's affordance). */
    manage: boolean;
    /** The source rule's action keys the viewer does not hold (decision 617). */
    missingKeysOf: (rule: RuleGraphRule) => readonly string[];
    /** The arrow being saved, drawn as "Saving…". */
    pending: FlowArrow | null;
    /** The arrow last refused, drawn red. */
    refusal: FlowArrow | null;
    onOpenRule: (id: string) => void;
    /** A checked arrow to send. */
    onSetArrow: (arrow: FlowArrow) => void;
    /** An arrow the pre-check refused, with its reason. */
    onRefuse: (arrow: FlowArrow, reason: Exclude<ArrowRefusal, 'UNCHANGED'>, keys: readonly string[]) => void;
}

type CardData = { card: RuleGraphCard; words: FlowCardWords | null; manage: boolean; onOpen: (id: string) => void };
type FlowNode = Node<CardData, 'rule'>;

function RuleCardNode({ data }: NodeProps<FlowNode>) {
    const tCard = useTranslations('modules.pm.automations.flow');
    const { card, words, manage } = data;
    if (card.kind === 'gone' || !words) {
        return (
            <div
                className="flex items-center rounded-lg border border-dashed border-border-subtle bg-bg-subtle px-3 text-sm text-content-muted"
                style={{ width: GONE_CARD.width, height: GONE_CARD.height }}
                data-testid="pm-automation-flow-gone"
            >
                <Handle type="target" position={Position.Left} id="in" isConnectable={false} />
                {tCard('gone')}
            </div>
        );
    }
    return (
        <div
            className={`flex flex-col gap-1 rounded-lg border bg-bg-default px-3 py-2 text-xs ${card.outsideFilter ? 'border-dashed border-border-subtle opacity-70' : 'border-border-subtle'}`}
            style={{ width: RULE_CARD.width, height: RULE_CARD.height }}
            data-testid="pm-automation-flow-card"
            data-rule-id={card.id}
        >
            <Handle type="target" position={Position.Left} id="in" isConnectable={manage} />
            <div className="flex items-start justify-between gap-tight">
                <button
                    type="button"
                    className="nodrag truncate text-left text-sm font-medium text-content-emphasis hover:underline"
                    onClick={() => data.onOpen(card.id)}
                    aria-label={tCard('open', { name: words.name })}
                >
                    {words.name}
                </button>
                {words.statusBadge}
            </div>
            <p className="truncate text-content-default">{words.trigger}</p>
            <p className="truncate text-content-muted">{words.conditions}</p>
            <p className="truncate text-content-default">{words.action}</p>
            <p className="truncate text-content-muted">{card.outsideFilter ? `${words.scope} · ${tCard('outsideFilter')}` : words.scope}</p>
            <Handle type="source" position={Position.Right} id="next" isConnectable={manage} className="pm-flow-handle--next" />
            <Handle type="source" position={Position.Bottom} id="otherwise" isConnectable={manage} className="pm-flow-handle--otherwise" />
        </div>
    );
}

const NODE_TYPES = { rule: RuleCardNode };

function arrowEdge(arrow: FlowArrow, id: string, label: string, className: string): Edge {
    return {
        id,
        source: arrow.source,
        target: arrow.target,
        sourceHandle: arrow.branch,
        targetHandle: 'in',
        label,
        className: `pm-flow-edge ${className}`,
        markerEnd: { type: MarkerType.ArrowClosed },
        reconnectable: false,
    };
}

export function AutomationFlowBuilder({ shown, rules, words, manage, missingKeysOf, pending, refusal, onOpenRule, onSetArrow, onRefuse }: AutomationFlowBuilderProps) {
    const t = useTranslations('modules.pm.automations.flow');

    const graph = useMemo(() => buildRuleGraph(shown, rules), [shown, rules]);
    const positions = useMemo(() => layoutRuleGraph(graph), [graph]);

    const computedNodes = useMemo<FlowNode[]>(
        () =>
            graph.cards.map((card) => ({
                id: card.id,
                type: 'rule',
                position: positions.get(card.id) ?? { x: 0, y: 0 },
                draggable: false,
                selectable: false,
                // A card that is neither dragged nor selected gets `pointer-events: none` from
                // React Flow, and the pane would take the click meant for its name: the card keeps them.
                style: { pointerEvents: 'all' },
                data: { card, manage, onOpen: onOpenRule, words: card.kind === 'rule' ? (words.get(card.id) ?? null) : null },
            })),
        [graph, positions, manage, onOpenRule, words],
    );
    // React Flow measures each card; the size is kept beside the cards, which come from the rules alone.
    const [measured, setMeasured] = useState<ReadonlyMap<string, { width: number; height: number }>>(() => new Map());
    const onNodesChange = useCallback<OnNodesChange<FlowNode>>((changes) => {
        const sizes = changes.getByType('dimensions');
        if (sizes.length === 0) return;
        setMeasured((prev) => {
            let next: Map<string, { width: number; height: number }> | null = null;
            for (const c of sizes) {
                if (!c.dimensions) continue;
                const was = prev.get(c.id);
                if (was && was.width === c.dimensions.width && was.height === c.dimensions.height) continue;
                next ??= new Map(prev);
                next.set(c.id, { width: c.dimensions.width, height: c.dimensions.height });
            }
            return next ?? prev;
        });
    }, []);
    const nodes = useMemo(() => computedNodes.map((n) => (measured.has(n.id) ? { ...n, measured: measured.get(n.id) } : n)), [computedNodes, measured]);

    const edges = useMemo<Edge[]>(() => {
        const out: Edge[] = [];
        const drawn = (id: string) => graph.cards.some((c) => c.id === id);
        for (const a of graph.arrows) {
            if (pending && pending.source === a.source && pending.branch === a.branch) continue;
            out.push({
                ...arrowEdge(a, a.id, a.branch === 'next' ? (a.delayMinutes > 0 ? t('nextAfter', { minutes: a.delayMinutes }) : t('next')) : t('otherwise'), `pm-flow-edge--${a.branch}`),
                reconnectable: manage && !a.target.startsWith('gone:') ? 'target' : false,
                data: { branch: a.branch },
            });
        }
        if (pending && drawn(pending.source) && drawn(pending.target)) {
            out.push(arrowEdge(pending, `pending:${pending.branch}:${pending.source}`, t('saving'), `pm-flow-edge--${pending.branch} pm-flow-edge--pending`));
        }
        if (refusal && drawn(refusal.source) && drawn(refusal.target)) {
            out.push(arrowEdge(refusal, `refused:${refusal.branch}:${refusal.source}`, t('unset'), 'pm-flow-edge--refused'));
        }
        return out;
    }, [graph, pending, refusal, manage, t]);

    const ask = useCallback(
        (arrow: FlowArrow) => {
            const check = checkArrow(rules, { sourceId: arrow.source, branch: arrow.branch, targetId: arrow.target }, missingKeysOf);
            if (check.ok) onSetArrow(arrow);
            else if (check.reason !== 'UNCHANGED') onRefuse(arrow, check.reason, check.keys ?? []);
        },
        [rules, missingKeysOf, onSetArrow, onRefuse],
    );

    const onConnect = useCallback(
        (c: Connection) => {
            if (!manage || !c.source || !c.target) return;
            ask({ source: c.source, branch: c.sourceHandle === 'otherwise' ? 'otherwise' : 'next', target: c.target });
        },
        [manage, ask],
    );

    const onReconnect = useCallback(
        (old: Edge, c: Connection) => {
            if (!manage || !c.target || c.target === old.target) return;
            const branch = (old.data as { branch?: RuleBranch } | undefined)?.branch ?? 'next';
            ask({ source: old.source, branch, target: c.target });
        },
        [manage, ask],
    );

    // Only a rule's handle may end on a rule's own "in" handle (the drop's shape; `checkArrow` decides the rest).
    const isValidConnection = useCallback(
        (c: Edge | Connection) =>
            (c.sourceHandle === 'next' || c.sourceHandle === 'otherwise') && c.targetHandle === 'in' && c.source !== c.target && !String(c.target).startsWith('gone:'),
        [],
    );

    if (graph.cards.length === 0) {
        return <p className="p-4 text-sm text-content-muted">{t('empty')}</p>;
    }

    return (
        <div data-pm-automation-flow="" className="h-full min-h-112 flex-1 rounded-lg border border-border-subtle">
            <ReactFlow<FlowNode, Edge>
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_TYPES}
                onNodesChange={onNodesChange}
                onConnect={onConnect}
                onReconnect={onReconnect}
                isValidConnection={isValidConnection}
                nodesDraggable={false}
                nodesConnectable={manage}
                nodesFocusable={false}
                edgesFocusable={false}
                edgesReconnectable={manage}
                elementsSelectable={false}
                deleteKeyCode={null}
                fitView
                fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
                minZoom={0.2}
                maxZoom={1.5}
            >
                <Background />
                <Controls showInteractive={false} />
            </ReactFlow>
        </div>
    );
}

/** What the Rules tab hands the flow view (`RuleFlowView`). */
export interface RuleFlowProps {
    /** The rules the Rules tab's filters show. */
    shown: readonly AutomationRuleData[];
    /** Every live rule the read holds. */
    rules: readonly AutomationRuleData[];
    /** Whether the viewer may change rules (the server's affordance). */
    manage: boolean;
    /** The action keys the viewer holds (the server's affordance). */
    heldKeys: readonly string[];
    names: RuleNames;
    onOpenRule: (id: string) => void;
}

/**
 * The flow view with its data: each card's words, which of a rule's action
 * keys the person lacks, the arrow being saved or refused, and the write
 * itself, the rule's versioned change (`useAutomationWrites().update`,
 * `If-Match`), whose refusal is the save's own.
 */
export default function RuleFlow({ shown, rules, manage, heldKeys, names, onOpenRule }: RuleFlowProps) {
    const tFlow = useTranslations('modules.pm.automations.flow');
    const tRules = useTranslations('modules.pm.automations');
    const writes = useAutomationWrites();
    const toast = useToast();
    const [pending, setPending] = useState<FlowArrow | null>(null);
    const [refusal, setRefusal] = useState<{ arrow: FlowArrow; message: string } | null>(null);

    const words = useMemo(() => {
        const out = new Map<string, FlowCardWords>();
        for (const r of rules) {
            const count = conditionCount(r.conditions);
            const schedule = scheduleWords(tRules, r);
            out.set(r.id, {
                name: r.name,
                trigger: schedule ? tFlow('triggerAt', { trigger: triggerWords(tRules, r.triggerEvent), schedule }) : triggerWords(tRules, r.triggerEvent),
                conditions: count > 0 ? tFlow('conditions', { count }) : tFlow('unconditional'),
                action: actionWords(tRules, r, names),
                scope: r.projectId ? (names.project(r.projectId) ?? tRules('words.unknown')) : tRules('scopeWorkspace'),
                statusBadge: <RuleStatusBadge status={statusKey(r)} />,
            });
        }
        return out;
    }, [rules, names, tRules, tFlow]);

    const missingKeysOf = useCallback(
        (rule: RuleGraphRule): readonly string[] => {
            const action = parseActionConfig(rule.actionType, rule.actionConfig);
            const asked = [...(action ? saveKeysFor(action) : []), ...AUTOMATION_READ_KEYS, ...conditionKeysFor(rule.conditions ?? {})].map(keyName);
            return [...new Set(asked)].filter((k) => !heldKeys.includes(k));
        },
        [heldKeys],
    );

    const nameOf = useCallback((id: string) => rules.find((r) => r.id === id)?.name ?? tRules('words.unknown'), [rules, tRules]);

    const onRefuse = useCallback(
        (arrow: FlowArrow, reason: Exclude<ArrowRefusal, 'UNCHANGED'>, keys: readonly string[]) => {
            setRefusal({ arrow, message: tFlow(`refusals.${reason}`, { source: nameOf(arrow.source), keys: keyWords(tRules, keys) }) });
        },
        [nameOf, tFlow, tRules],
    );

    const onSetArrow = useCallback(
        async (arrow: FlowArrow) => {
            const source = rules.find((r) => r.id === arrow.source);
            if (!source || pending) return;
            setRefusal(null);
            setPending(arrow);
            try {
                await writes.update(source, arrow.branch === 'next' ? { nextRuleId: arrow.target } : { elseRuleId: arrow.target });
                const values = { source: source.name, target: nameOf(arrow.target) };
                const set = arrow.branch === 'next' ? tFlow('setNext', values) : tFlow('setOtherwise', values);
                // An arrow is a save of its rule, and whoever saves lends its agent their rights (6.3d).
                toast.success(source.actionType === 'HAND_TO_AGENT' ? `${set} ${tFlow('agentYours', values)}` : set);
            } catch (err) {
                const message = automationRefusal(err, tFlow('saveFailed'));
                setRefusal({ arrow, message });
                writes.reread();
            } finally {
                setPending(null);
            }
        },
        [rules, pending, writes, nameOf, toast, tFlow],
    );

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-tight">
            {refusal ? (
                <div role="alert" className="flex items-center justify-between gap-tight rounded-lg border border-border-subtle px-3 py-2 text-sm text-content-error" data-testid="pm-automation-flow-refusal">
                    <span>{tFlow('refused', { reason: refusal.message })}</span>
                    <Button variant="secondary" text={tFlow('dismiss')} onClick={() => setRefusal(null)} />
                </div>
            ) : null}
            <AutomationFlowBuilder
                shown={shown}
                rules={rules}
                words={words}
                manage={manage}
                missingKeysOf={missingKeysOf}
                pending={pending}
                refusal={refusal?.arrow ?? null}
                onOpenRule={onOpenRule}
                onSetArrow={(arrow) => void onSetArrow(arrow)}
                onRefuse={onRefuse}
            />
        </div>
    );
}
