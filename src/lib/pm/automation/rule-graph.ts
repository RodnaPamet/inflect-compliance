/**
 * The rule graph behind the flow view (Islestone module A36d; Islestone's
 * `lib/automation/rule-graph.ts`, sub-phase 5.1c, same licensor; its owner
 * decisions 612 and 613): the workspace's rules as cards and their Next and
 * Otherwise rules as arrows, laid out by dagre, and the check a person's new
 * arrow must pass before it is sent.
 *
 * Pure and React-free. Only the flow view (`AutomationFlowBuilder.tsx`, loaded
 * with `next/dynamic`) imports it, so dagre reaches the browser only when the
 * flow view opens.
 *
 * - **One card per rule**: a rule is one trigger, its conditions and one action,
 *   so its card names all three. The card's id is the rule's.
 * - **Arrows are the rule's own fields**, `nextRuleId` and `elseRuleId`. A rule has
 *   at most one of each, so an arrow's id is its branch and its source, and a new
 *   arrow from the same handle replaces the old.
 * - **What is shown**: the rules given (the Rules tab's filters), and those their
 *   arrows lead to that the filters left out (`outsideFilter`). An arrow to a rule
 *   the read does not hold (an archived one) leads to one placeholder (`gone`).
 * - **Safe over a loop**: a save refuses one, but nothing here walks the graph
 *   recursively, and dagre lays out a loop without trouble.
 * - **Stable**: cards and arrows are sorted by id before dagre sees them.
 *
 * `checkArrow` is the browser's own check first: the scope rule and the loop walk
 * the save asks (`usecases/pm/automation-rule.ts`; a unit test holds the two walks
 * equal), and the keys the saver must hold, which the caller answers, so this file
 * carries no schema. The server still decides.
 */
import dagre from '@dagrejs/dagre';

import type { AutomationRuleData } from './types';

export type RuleBranch = 'next' | 'otherwise';

/** What the graph reads of a rule. */
export type RuleGraphRule = Pick<
    AutomationRuleData,
    'id' | 'name' | 'projectId' | 'status' | 'held' | 'triggerEvent' | 'conditions' | 'actionType' | 'actionConfig' | 'nextRuleId' | 'elseRuleId' | 'nextRuleDelayMinutes'
>;

export interface RuleCard {
    id: string;
    kind: 'rule';
    rule: RuleGraphRule;
    /** Shown only because an arrow from a shown rule leads to it. */
    outsideFilter: boolean;
}

/** An arrow's end the read does not hold (an archived rule, or one no longer there). */
export interface GoneCard {
    id: string;
    kind: 'gone';
    ruleId: string;
}

export type RuleGraphCard = RuleCard | GoneCard;

export interface RuleArrow {
    id: string;
    source: string;
    target: string;
    branch: RuleBranch;
    /** A Next rule's delay; 0 for an Otherwise rule. */
    delayMinutes: number;
}

export interface RuleGraph {
    cards: RuleGraphCard[];
    arrows: RuleArrow[];
}

export const goneCardId = (ruleId: string) => `gone:${ruleId}`;
export const arrowId = (branch: RuleBranch, sourceId: string) => `${branch}:${sourceId}`;

/** The rule's field for a branch. */
export function targetOf(rule: Pick<RuleGraphRule, 'nextRuleId' | 'elseRuleId'>, branch: RuleBranch): string | null {
    return branch === 'next' ? rule.nextRuleId : rule.elseRuleId;
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The cards and arrows for `shown` (the filtered rules), with `all` (every
 * live rule the read holds) to resolve the arrows' ends. One pass; no walk.
 */
export function buildRuleGraph(shown: readonly RuleGraphRule[], all: readonly RuleGraphRule[] = shown): RuleGraph {
    const everyRule = new Map<string, RuleGraphRule>();
    for (const r of all) everyRule.set(r.id, r);
    for (const r of shown) everyRule.set(r.id, r);
    const shownIds = new Set(shown.map((r) => r.id));
    const cards = new Map<string, RuleGraphCard>();
    const arrows: RuleArrow[] = [];
    for (const rule of shown) {
        if (!cards.has(rule.id)) cards.set(rule.id, { id: rule.id, kind: 'rule', rule, outsideFilter: false });
    }
    for (const rule of shown) {
        for (const branch of ['next', 'otherwise'] as const) {
            const to = targetOf(rule, branch);
            if (!to) continue;
            const target = everyRule.get(to);
            let cardId: string;
            if (target) {
                cardId = target.id;
                if (!cards.has(cardId)) cards.set(cardId, { id: cardId, kind: 'rule', rule: target, outsideFilter: !shownIds.has(cardId) });
            } else {
                cardId = goneCardId(to);
                if (!cards.has(cardId)) cards.set(cardId, { id: cardId, kind: 'gone', ruleId: to });
            }
            arrows.push({ id: arrowId(branch, rule.id), source: rule.id, target: cardId, branch, delayMinutes: branch === 'next' ? rule.nextRuleDelayMinutes : 0 });
        }
    }
    return { cards: [...cards.values()].sort(byId), arrows: arrows.sort(byId) };
}

// ─── Layout ──────────────────────────────────────────────────────────

/** A card's size on the flow view, in its own units: a rule's name with its status, and four lines. */
export const RULE_CARD = { width: 280, height: 128 } as const;
export const GONE_CARD = { width: 220, height: 64 } as const;
/** Between layers and between cards in a layer. */
export const FLOW_RANKSEP = 96;
export const FLOW_NODESEP = 40;
/** Rules with no arrow are laid out in rows of this many beside the connected ones. */
export const LONE_COLUMNS = 3;
const LONE_GAP = 32;

export const cardSize = (card: RuleGraphCard) => (card.kind === 'rule' ? RULE_CARD : GONE_CARD);

/**
 * Each card's top-left (React Flow's `position`). The cards that an arrow
 * touches are laid out left to right by dagre; the rest (a rule with no Next
 * or Otherwise rule and none leading to it) sit in a grid below them, in id
 * order, so a workspace of many single rules is not one tall column.
 */
export function layoutRuleGraph(graph: RuleGraph): Map<string, { x: number; y: number }> {
    const out = new Map<string, { x: number; y: number }>();
    const touched = new Set<string>();
    for (const a of graph.arrows) {
        touched.add(a.source);
        touched.add(a.target);
    }
    const connected = graph.cards.filter((c) => touched.has(c.id));
    const lone = graph.cards.filter((c) => !touched.has(c.id));

    let bottom = 0;
    if (connected.length > 0) {
        const g = new dagre.graphlib.Graph({ multigraph: true });
        g.setGraph({ rankdir: 'LR', ranksep: FLOW_RANKSEP, nodesep: FLOW_NODESEP, marginx: 0, marginy: 0 });
        g.setDefaultEdgeLabel(() => ({}));
        for (const card of connected) {
            const size = cardSize(card);
            g.setNode(card.id, { width: size.width, height: size.height });
        }
        for (const a of graph.arrows) g.setEdge(a.source, a.target, {}, a.id);
        // While no two arrows meet at a card, dagre's first order (the arrows' own, Next before
        // Otherwise) crosses nothing. Its search for a better one would turn a pair of equals
        // round, and the Otherwise arrow, which leaves a card at its foot, would pass behind it.
        const alone = new Set(graph.arrows.map((a) => a.target)).size === graph.arrows.length;
        dagre.layout(g, { disableOptimalOrderHeuristic: alone });
        let minX = Infinity;
        let minY = Infinity;
        const centres = connected.map((card) => {
            const n = g.node(card.id) as { x: number; y: number };
            const size = cardSize(card);
            const x = n.x - size.width / 2;
            const y = n.y - size.height / 2;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            return { id: card.id, x, y, h: size.height };
        });
        for (const c of centres) {
            const pos = { x: Math.round(c.x - minX), y: Math.round(c.y - minY) };
            out.set(c.id, pos);
            bottom = Math.max(bottom, pos.y + c.h);
        }
        bottom += FLOW_RANKSEP;
    }
    lone.forEach((card, i) => {
        const col = i % LONE_COLUMNS;
        const row = Math.floor(i / LONE_COLUMNS);
        out.set(card.id, { x: col * (RULE_CARD.width + LONE_GAP), y: bottom + row * (RULE_CARD.height + LONE_GAP) });
    });
    return out;
}

// ─── A new arrow ─────────────────────────────────────────────────────

export type ArrowRefusal = 'SELF' | 'UNKNOWN_RULE' | 'OUT_OF_SCOPE' | 'RULE_WOULD_CYCLE' | 'ACTION_KEY_MISSING' | 'UNCHANGED';

export type ArrowCheck = { ok: true } | { ok: false; reason: ArrowRefusal; keys?: string[] };

/**
 * Whether `from`'s new edges to `targets` lead back to `from` over every other
 * rule's edges: the same walk as the save's `chainWouldCycle`, iterative.
 */
export function arrowWouldCycle(rules: readonly Pick<RuleGraphRule, 'id' | 'nextRuleId' | 'elseRuleId'>[], from: string, targets: readonly string[]): boolean {
    const out = new Map<string, string[]>();
    for (const r of rules) {
        if (r.id === from) continue;
        out.set(r.id, [r.nextRuleId, r.elseRuleId].filter((x): x is string => !!x));
    }
    const seen = new Set<string>();
    const stack = [...targets];
    while (stack.length > 0) {
        const id = stack.pop()!;
        if (id === from) return true;
        if (seen.has(id)) continue;
        seen.add(id);
        stack.push(...(out.get(id) ?? []));
    }
    return false;
}

/**
 * The pre-check of "make `targetId` the `branch` rule of `sourceId`", in the
 * save's order: the rule itself, the scope, the loop, then the keys the
 * person saving must hold for the source rule and does not (`missingKeysOf`,
 * Islestone's decision 617).
 */
export function checkArrow(
    rules: readonly RuleGraphRule[],
    change: { sourceId: string; branch: RuleBranch; targetId: string },
    missingKeysOf: (rule: RuleGraphRule) => readonly string[],
): ArrowCheck {
    const source = rules.find((r) => r.id === change.sourceId);
    const target = rules.find((r) => r.id === change.targetId);
    if (!source || !target) return { ok: false, reason: 'UNKNOWN_RULE' };
    if (source.id === target.id) return { ok: false, reason: 'SELF' };
    if (targetOf(source, change.branch) === target.id) return { ok: false, reason: 'UNCHANGED' };
    if (target.projectId && (!source.projectId || source.projectId !== target.projectId)) return { ok: false, reason: 'OUT_OF_SCOPE' };
    const next = change.branch === 'next' ? target.id : source.nextRuleId;
    const otherwise = change.branch === 'otherwise' ? target.id : source.elseRuleId;
    const targets = [next, otherwise].filter((x): x is string => !!x);
    if (targets.includes(source.id) || arrowWouldCycle(rules, source.id, targets)) return { ok: false, reason: 'RULE_WOULD_CYCLE' };
    const missing = missingKeysOf(source);
    if (missing.length > 0) return { ok: false, reason: 'ACTION_KEY_MISSING', keys: [...missing] };
    return { ok: true };
}
