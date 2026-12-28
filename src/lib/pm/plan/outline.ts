/**
 * How a proposed plan reads (Islestone module 7.1a): its items as a numbered
 * tree under their milestones, what it adds up to, and the same in plain lines.
 * The review page, the assistant's card and the lines a screen without the tree
 * falls back to all read this, so they number an item alike. Pure.
 */
import { estimateColumnOf, formatDuration } from '@/lib/pm/work-items/estimate';

import type { PlanItem, PlanMilestone, PlanProposal, PlanShownTo } from './types';

export interface PlanNode {
    /** Its position in the plan's `items`. */
    readonly at: number;
    /** `2.1`: its place among its parent's sub-items, for a person to say. */
    readonly number: string;
    readonly item: PlanItem;
    readonly children: readonly PlanNode[];
}

export interface PlanSection {
    /** Null for the items that aim at no milestone. */
    readonly milestone: PlanMilestone | null;
    readonly roots: readonly PlanNode[];
}

/** Each item's number, by position: `1`, `1.1`, `1.1.1`, counted through the whole plan. */
export function planNumbers(items: readonly PlanItem[]): readonly string[] {
    const numbers: string[] = [];
    const counted = new Map<number | null, number>();
    items.forEach((item) => {
        const nth = (counted.get(item.parent) ?? 0) + 1;
        counted.set(item.parent, nth);
        numbers.push(item.parent === null ? `${nth}` : `${numbers[item.parent]}.${nth}`);
    });
    return numbers;
}

/** The plan as its reader sees it: by milestone in its order, the items of none last; a milestone's items as trees. */
export function planSections(plan: Pick<PlanProposal, 'milestones' | 'items'>): readonly PlanSection[] {
    const numbers = planNumbers(plan.items);
    const under = new Map<number | null, number[]>();
    plan.items.forEach((item, at) => under.set(item.parent, [...(under.get(item.parent) ?? []), at]));
    const node = (at: number): PlanNode => ({ at, number: numbers[at]!, item: plan.items[at]!, children: (under.get(at) ?? []).map(node) });
    const roots = (under.get(null) ?? []).map(node);
    return [...plan.milestones.map((milestone, m): PlanSection => ({ milestone, roots: roots.filter((r) => r.item.milestone === m) })), { milestone: null, roots: roots.filter((r) => r.item.milestone === null) }].filter(
        (section) => section.roots.length > 0,
    );
}

/** The estimates of these items added up as a project's own total adds them; null where none has one. */
export function planEstimate(items: readonly Pick<PlanItem, 'estimate'>[]): number | null {
    const given = items.flatMap((i) => i.estimate ?? []);
    return given.length > 0 ? given.reduce((a, b) => a + b, 0) : null;
}

/** An estimate without words, for the lines below: points as a number, hours as the audit trail writes them. */
const estimateText = (plan: Pick<PlanProposal, 'estimateUnit'>, value: number | null): string | null =>
    value === null || plan.estimateUnit === null ? null : plan.estimateUnit === 'HOURS' ? formatDuration(value) : String(value);

/**
 * Every text of the plan in plain lines, one item a line and its description
 * beneath it. What is approved can be read here whole, without the tree. No
 * word of ours is in it, because it is stored in no language: an item it relied on
 * that the reader may not see is a dash.
 */
export function planLines(plan: PlanShownTo): { milestones: string | null; items: string; reliedOn: string | null; warnings: string | null } {
    const numbers = planNumbers(plan.items);
    const list = (lines: readonly string[]) => (lines.length > 0 ? lines.join('\n') : null);
    return {
        milestones: list(plan.milestones.map((m) => (m.dueDate ? `${m.name} (${m.dueDate})` : m.name))),
        items: plan.items
            .map((item, at) => {
                const facts = [
                    item.type.name,
                    `${item.startDate} – ${item.dueDate}`,
                    estimateText(plan, item.estimate),
                    ...item.labels.map((l) => `#${l.name}`),
                    item.milestone === null ? null : plan.milestones[item.milestone]!.name,
                    item.waitsFor.length > 0 ? `< ${item.waitsFor.map((other) => numbers[other]).join(', ')}` : null,
                ].filter((fact) => fact !== null);
                return `${numbers[at]} ${item.title} (${facts.join('; ')})${item.description ? `\n${item.description}` : ''}`;
            })
            .join('\n'),
        reliedOn: list(plan.reliedOn.map((w) => (w ? `${w.key} ${w.title}` : '—'))),
        warnings: list(plan.warnings.map((w) => `${w.date}: ${w.items.map((i) => numbers[i]).join(', ')}`)),
    };
}

/** The columns of an item's estimate, as the module's create takes them. */
export function planEstimateColumns(plan: Pick<PlanProposal, 'estimateUnit'>, item: Pick<PlanItem, 'estimate'>): { estimatePoints?: number; estimateMinutes?: number } {
    return plan.estimateUnit !== null && item.estimate !== null ? { [estimateColumnOf(plan.estimateUnit)]: item.estimate } : {};
}
