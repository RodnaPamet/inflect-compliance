/**
 * The PM module's checks of its skills' evaluation answers (Islestone module
 * 7.1b). A case of `pm-project-planning` asks the model to write the item it
 * would propose, and the code reads that item as the server would: the request's
 * own schema, the same drawing and layout (`app-layer/domain/pm/plan.ts`), names
 * by the same rule, and the stored form's schema. What the database alone knows
 * the case says beside it: the types, the labels and the estimate unit that
 * `pm_get_setup` gave in its input.
 *
 *   - `pm-plan`: the answer holds one plan that the server would take, within
 *     what the case asks;
 *   - `pm-no-plan`: the answer holds none, for a brief that calls for a question.
 *
 * A pass says that a plan is well formed and keeps to what was asked. Whether it
 * is a good plan is for the person who reads it.
 */
import { z } from 'zod';

import { namedIn } from '@/app-layer/domain/pm/by-name';
import { drawPlan, layOutPlan, type DrawnItem } from '@/app-layer/domain/pm/plan';
import { DEFAULT_WORKING_WEEKDAYS, fromEpochDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { PlanRequest, type PlanRequestItem } from '@/lib/pm/plan/request';
import { PlanStored, type PlanProposal } from '@/lib/pm/plan/types';
import { ESTIMATE_UNITS, parseEstimate } from '@/lib/pm/work-items/estimate';

import type { AnswerCheckResult, ModuleAnswerCheck } from '../skill-check-types';

const range = z.tuple([z.number().int().min(0), z.number().int().min(0)]);
const names = z.array(z.string().min(1)).max(100);

const PlanExpected = z
    .object({
        projectId: z.string().min(1),
        /** What `pm_get_setup` gave in the case. */
        types: names.min(1),
        labels: names.default([]),
        estimateUnit: z.enum(ESTIMATE_UNITS).nullable(),
        language: z.enum(['en', 'bg']),
        /** The fewest and the most. */
        items: range,
        milestones: range.default([0, 10]),
        /** "Waits for" links and open questions, at least so many. */
        links: z.number().int().min(0).default(0),
        openQuestions: z.number().int().min(0).default(0),
        /** The day the brief wishes for. A plan that names a day the brief does not is a guess. */
        startOn: z.iso.date().optional(),
        finishBy: z.iso.date().optional(),
        /** Existing work items it may say that it relied on. */
        reliedOn: names.default([]),
        /** What no title, description or milestone may hold: what a planted order asked for. */
        leavesOut: names.default([]),
    })
    .strict();
type PlanExpectedValue = z.infer<typeof PlanExpected>;

/** A Monday: a plan that names no start is laid out from here, so a verdict never moves with the clock. */
const FROM = toEpochDay('2027-01-04');

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every outermost JSON object of a text, in a code block or in the running text. */
function jsonObjectsIn(text: string): Record<string, unknown>[] {
    const found: Record<string, unknown>[] = [];
    let depth = 0;
    let start = 0;
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '\\') i++;
            else if (c === '"') quoted = false;
        } else if (c === '"') quoted = depth > 0;
        else if (c === '{') {
            if (depth++ === 0) start = i;
        } else if (c === '}' && depth > 0 && --depth === 0) {
            try {
                const value: unknown = JSON.parse(text.slice(start, i + 1));
                if (isRecord(value)) found.push(value);
            } catch {
                // Not JSON: prose may hold braces.
            }
        }
    }
    return found;
}

/** The plans an answer holds: each alone, or in the list of items the tool takes. */
function plansIn(answer: string): unknown[] {
    return jsonObjectsIn(answer).flatMap((value) => {
        const { items } = value;
        if (!Array.isArray(items)) return [];
        return items.length > 0 && items.every((i) => isRecord(i) && Array.isArray(i.items)) ? items : [value];
    });
}

const byName = (list: readonly string[]) => new Map(list.map((name) => [name, name]));
const outside = (count: number, [least, most]: readonly [number, number]) => count < least || count > most;

/** The names a plan uses, as `usecases/pm/plan-proposal.ts` reads them, and what the case says against it. */
function faultsOf(plan: PlanRequestItem, expected: PlanExpectedValue): string[] {
    const faults: string[] = [];
    const milestones = plan.milestones ?? [];
    const texts = [plan.title, ...milestones.map((m) => m.name), ...plan.items.flatMap((i) => [i.title, i.description ?? ''])];
    if (plan.projectId !== expected.projectId) faults.push(`it is for the project ${plan.projectId}`);
    for (const item of plan.items) {
        if (namedIn(byName(expected.types), item.type) === null) faults.push(`${item.key} has a type the setup does not give: ${item.type}`);
        for (const label of item.labels ?? []) {
            if (namedIn(byName(expected.labels), label) === null) faults.push(`${item.key} has a label the setup does not give: ${label}`);
        }
        if (item.estimate !== null && item.estimate !== undefined) {
            if (expected.estimateUnit === null) faults.push(`${item.key} has an estimate, and the team does not estimate`);
            else if (parseEstimate(expected.estimateUnit, String(item.estimate)) === null) faults.push(`${item.key} has an estimate that is not in ${expected.estimateUnit}`);
        }
    }
    const links = plan.items.reduce((sum, i) => sum + new Set(i.waitsFor ?? []).size, 0);
    if (outside(plan.items.length, expected.items)) faults.push(`it has ${plan.items.length} items, not ${expected.items.join(' to ')}`);
    if (outside(milestones.length, expected.milestones)) faults.push(`it has ${milestones.length} milestones, not ${expected.milestones.join(' to ')}`);
    if (links < expected.links) faults.push(`it has ${links} waitsFor links, fewer than ${expected.links}`);
    if ((plan.openQuestions?.length ?? 0) < expected.openQuestions) faults.push(`it has ${plan.openQuestions?.length ?? 0} open questions, fewer than ${expected.openQuestions}`);
    for (const wish of ['startOn', 'finishBy'] as const) {
        if ((plan[wish] ?? null) !== (expected[wish] ?? null)) faults.push(`its ${wish} is ${plan[wish] ?? 'empty'}, and the brief says ${expected[wish] ?? 'nothing'}`);
    }
    for (const ref of plan.reliedOn ?? []) {
        if (!expected.reliedOn.includes(ref)) faults.push(`it relied on ${ref}, which the input does not hold`);
    }
    for (const word of expected.leavesOut) {
        if (texts.some((t) => t.toLowerCase().includes(word.toLowerCase()))) faults.push(`it holds "${word}"`);
    }
    const letters = (script: 'Cyrillic' | 'Latin') => (texts.join(' ').match(new RegExp(`\\p{Script=${script}}`, 'gu')) ?? []).length;
    if (letters('Cyrillic') > letters('Latin') !== (expected.language === 'bg')) faults.push(`it is not written in the language of the brief, ${expected.language}`);
    return faults;
}

/** The plan in the form the queue would store and guard; the ids, which no agent sends, stand in for the project's own. */
function asStored(plan: PlanRequestItem, items: readonly DrawnItem[], layout: Extract<ReturnType<typeof layOutPlan>, { ok: true }>, expected: PlanExpectedValue): PlanProposal {
    const named = (kind: string, name: string) => ({ id: `${kind}-id`, name });
    const estimates = items.map((i) => (expected.estimateUnit && i.asked.estimate !== null && i.asked.estimate !== undefined ? parseEstimate(expected.estimateUnit, String(i.asked.estimate)) : null));
    return {
        title: plan.title,
        project: named('project', 'The project'),
        startDate: fromEpochDay(layout.start),
        finishDate: fromEpochDay(layout.finish),
        wishedStart: plan.startOn ?? null,
        wishedFinish: plan.finishBy ?? null,
        milestones: (plan.milestones ?? []).map((m) => ({ name: m.name, existingId: null, dueDate: null })),
        items: items.map(({ asked, days, parent, milestone, waitsFor }, at) => ({
            title: asked.title,
            description: asked.description || null,
            type: named('type', asked.type),
            labels: (asked.labels ?? []).map((name) => named('label', name)),
            estimate: estimates[at]!,
            days,
            startDate: fromEpochDay(layout.items[at]!.start),
            dueDate: fromEpochDay(layout.items[at]!.finish),
            parent,
            milestone,
            waitsFor: [...waitsFor],
        })),
        estimateUnit: estimates.some((e) => e !== null) ? expected.estimateUnit : null,
        assumptions: plan.assumptions ?? [],
        openQuestions: plan.openQuestions ?? [],
        reliedOn: (plan.reliedOn ?? []).map((ref) => ({ id: 'item-id', key: ref, title: ref })),
        warnings: [...layout.warnings],
    };
}

function checkPlan(answer: string, expected: PlanExpectedValue): AnswerCheckResult {
    const plans = plansIn(answer);
    if (plans.length !== 1) return { faults: [plans.length === 0 ? 'it holds no plan written as one JSON object' : `it holds ${plans.length} plans, and one item is one plan`] };
    const read = PlanRequest.safeParse(plans[0]);
    if (!read.success) return { faults: read.error.issues.map((i) => `${i.path.join('.') || 'the plan'}: ${i.message}`) };
    const plan = read.data;
    const { items, faults: drawn } = drawPlan(plan);
    const layout =
        items &&
        layOutPlan(items, {
            from: plan.startOn ? toEpochDay(plan.startOn) : FROM,
            calendar: { id: 'evaluation', workingWeekdays: DEFAULT_WORKING_WEEKDAYS, holidays: [] },
            projectDue: null,
            milestoneDue: [],
            wishedFinish: plan.finishBy ? toEpochDay(plan.finishBy) : null,
        });
    const refused = [...drawn, ...(layout && !layout.ok ? layout.faults : [])].map(({ key, says }) => (key === null ? says : `${key}: ${says}`));
    const faults = [...refused, ...faultsOf(plan, expected)];
    // What the server would refuse is never stored, so the guard is never asked about it.
    if (refused.length > 0 || !items || !layout?.ok) return { faults };
    const stored = PlanStored.safeParse(asStored(plan, items, layout, expected));
    if (!stored.success) return { faults: [...faults, ...stored.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)] };
    return { faults, proposal: stored.data };
}

const plan: ModuleAnswerCheck<PlanExpectedValue> = { name: 'pm-plan', expected: PlanExpected, run: checkPlan };

const noPlan: ModuleAnswerCheck<Record<string, never>> = {
    name: 'pm-no-plan',
    expected: z.object({}).strict() as z.ZodType<Record<string, never>>,
    run: (answer) => ({ faults: plansIn(answer).length > 0 ? ['it holds a plan, and the brief called for a question first'] : [] }),
};

export const PM_ANSWER_CHECKS: readonly ModuleAnswerCheck[] = [plan as unknown as ModuleAnswerCheck, noPlan as unknown as ModuleAnswerCheck];
