/**
 * The PM work-item list's filter definitions, for the shared filter system
 * (`FilterProvider`, `FilterToolbar`) (Islestone module A3; Islestone's
 * `filter-defs.ts`, same licensor, cut to A2's filters and A5c's custom
 * fields). EVERY option comes
 * from the server page's configuration, the member roster or the agents in use,
 * never from the loaded rows: with cursor pages the loaded rows are a subset, and an option
 * list built from them would shrink as pages load.
 */
import { Bot, CalendarDays, CircleDot, ClipboardCheck, Flag, Folder, Goal, Hourglass, Layers, ListChecks, Milestone, Repeat, Shapes, Tag, UserCheck } from 'lucide-react';

import { createFilterDefs, type FilterDefInput } from '@/components/ui/filter';
import type { DelegateInUse } from '@/lib/pm/delegate/types';
import { customFieldFilterKey, NO_VALUE } from '@/lib/pm/work-items/custom-fields';
import { WORKFLOW_STATE_CATEGORIES, type Member } from '@/lib/pm/work-items/types';

import type { WorkConfigIndex } from './data/use-work-config';
import { PRIORITY_ORDER } from './presentation';

/** Every key the list reads from the URL. */
export const WORK_ITEM_FILTER_KEYS = ['stateCategory', 'stateId', 'priority', 'typeId', 'labelId', 'assigneeId', 'projectId', 'cycleId', 'milestoneId', 'waitingOnId', 'reviewerId', 'delegate', 'goalId', 'initiativeId', 'due'] as const;
export type WorkItemFilterKey = (typeof WORK_ITEM_FILTER_KEYS)[number];

type Translate = (key: string, values?: Record<string, string | number>) => string;

export interface FilterScope {
    /** The view's own project, when it shows one (no project facet then). */
    projectId?: string;
    /** The one team the view's states belong to (a project's), else none. */
    teamId?: string;
    /** The view fixes the assignee (My Work): no assignee facet. */
    fixedAssignee?: boolean;
    /** The view is one cycle's (A6c): no cycle facet. */
    fixedCycle?: boolean;
    /** The view is one milestone's (A7b): no milestone facet. */
    fixedMilestone?: boolean;
}

export function workItemFilterDefsInput(config: WorkConfigIndex, members: readonly Member[], delegates: readonly DelegateInUse[], scope: FilterScope, t: Translate): Record<string, FilterDefInput> {
    const defs: Record<string, FilterDefInput> = {
        stateCategory: {
            label: t('filters.category'),
            icon: CircleDot,
            multiple: true,
            options: WORKFLOW_STATE_CATEGORIES.map((c) => ({ value: c, label: t(`category.${c}`) })),
        },
    };
    if (scope.teamId) {
        defs.stateId = {
            label: t('filters.state'),
            icon: CircleDot,
            multiple: true,
            options: config.statesOfTeam(scope.teamId).map((s) => ({ value: s.id, label: s.name })),
        };
    }
    defs.priority = {
        label: t('filters.priority'),
        icon: Flag,
        multiple: true,
        options: PRIORITY_ORDER.map((p) => ({ value: p, label: t(`priority.${p}`) })),
    };
    defs.typeId = { label: t('filters.type'), icon: Shapes, multiple: true, options: config.types.map((ty) => ({ value: ty.id, label: ty.name })) };
    defs.labelId = {
        label: t('filters.label'),
        icon: Tag,
        multiple: true,
        options: config.labels.filter((l) => !scope.teamId || l.teamId === null || l.teamId === scope.teamId).map((l) => ({ value: l.id, label: l.name })),
    };
    if (!scope.fixedAssignee) {
        defs.assigneeId = {
            label: t('filters.assignee'),
            icon: UserCheck,
            multiple: true,
            options: [{ value: 'none', label: t('filters.unassigned') }, ...members.map((m) => ({ value: m.id, label: m.name?.trim() || m.email }))],
        };
    }
    // A10a: whom an item waits on, or nobody, from the member roster.
    defs.waitingOnId = {
        label: t('filters.waitingOn'),
        icon: Hourglass,
        multiple: true,
        options: [{ value: 'none', label: t('filters.waitingOnNobody') }, ...members.map((m) => ({ value: m.id, label: m.name?.trim() || m.email }))],
    };
    // A13d: items whose open review step still asks a person.
    defs.reviewerId = {
        label: t('filters.reviewer'),
        icon: ClipboardCheck,
        multiple: true,
        options: members.map((m) => ({ value: m.id, label: m.name?.trim() || m.email })),
    };
    // 6.3b: the agent an item is handed to, from the agents items name now.
    defs.delegate = {
        label: t('filters.delegate'),
        icon: Bot,
        multiple: true,
        options: [
            { value: 'any', label: t('filters.anyDelegate') },
            { value: 'none', label: t('filters.noDelegate') },
            ...delegates.map((a) => ({ value: a.id, label: a.name ?? t('delegateList.removedAgent') })),
        ],
    };
    if (!scope.projectId) {
        defs.projectId = { label: t('filters.project'), icon: Folder, multiple: true, options: config.projects.map((p) => ({ value: p.id, label: p.name })) };
    }
    // A6c: the current cycle, no cycle, or the scope's cycles that take items
    // (every team's on a workspace-wide page), from the configuration.
    if (!scope.fixedCycle && config.cycles.length > 0) {
        const teamName = new Map(config.teams.map((x) => [x.id, x.name]));
        const cycles = config.cycles.filter((c) => c.status !== 'completed' && (!scope.teamId || c.teamId === scope.teamId));
        defs.cycleId = {
            label: t('filters.cycle'),
            icon: Repeat,
            multiple: true,
            options: [
                { value: 'current', label: t('filters.currentCycle') },
                { value: 'none', label: t('filters.noCycle') },
                ...cycles.map((c) => {
                    const name = c.name?.trim() || t('cycle.numbered', { number: c.number });
                    return { value: c.id, label: scope.teamId ? name : `${name} · ${teamName.get(c.teamId) ?? ''}` };
                }),
            ],
        };
    }
    // A7b: no milestone, or the scope's milestones (every visible project's on a
    // page across projects, named with the project's key), from the configuration.
    const milestones = config.milestones.filter((m) => !scope.projectId || m.projectId === scope.projectId);
    if (!scope.fixedMilestone && milestones.length > 0) {
        defs.milestoneId = {
            label: t('filters.milestone'),
            icon: Milestone,
            multiple: true,
            options: [
                { value: 'none', label: t('filters.noMilestone') },
                ...milestones.map((m) => ({ value: m.id, label: scope.projectId ? m.name : `${m.name} · ${config.projectById.get(m.projectId)?.keyPrefix ?? ''}` })),
            ],
        };
    }
    // A16c: a goal (its live subtree, through a project's initiative or the
    // item's own goal) and an initiative (its projects), from the
    // configuration (none without `pm_goals.view`).
    if (config.goals?.length) {
        defs.goalId = { label: t('filters.goal'), icon: Goal, multiple: true, options: config.goals.map((g) => ({ value: g.id, label: g.title })) };
    }
    if (config.initiatives?.length) {
        defs.initiativeId = { label: t('filters.initiative'), icon: Layers, multiple: true, options: config.initiatives.map((i) => ({ value: i.id, label: i.name })) };
    }
    defs.due = {
        label: t('filters.due'),
        icon: CalendarDays,
        singleSelect: true,
        options: [
            { value: 'overdue', label: t('filters.overdue') },
            { value: 'next7d', label: t('filters.next7d') },
        ],
    };
    // A5c: one filter per live custom field of the page's project (the
    // configuration carries fields only on a project's page). Keys `cf.<id>`;
    // `customFieldFilterParam` turns the values into the list query.
    for (const field of config.customFields) {
        if (field.archived) continue;
        const key = customFieldFilterKey(field.id);
        const noValue = { value: NO_VALUE, label: t('customFields.noValue') };
        if (field.type === 'SELECT' || field.type === 'MULTI_SELECT') {
            defs[key] = { label: field.name, icon: ListChecks, multiple: true, options: [...field.options.map((o) => ({ value: o.id, label: o.name })), noValue] };
        } else if (field.type === 'PERSON') {
            defs[key] = { label: field.name, icon: UserCheck, multiple: true, options: [...members.map((m) => ({ value: m.id, label: m.name?.trim() || m.email })), noValue] };
        } else if (field.type === 'CHECKBOX') {
            defs[key] = {
                label: field.name,
                icon: ListChecks,
                singleSelect: true,
                options: [
                    { value: 'checked', label: t('customFields.checked') },
                    { value: 'unchecked', label: t('customFields.unchecked') },
                ],
            };
        } else {
            defs[key] = {
                label: field.name,
                icon: ListChecks,
                singleSelect: true,
                options: [
                    { value: 'set', label: t('customFields.hasValue') },
                    { value: 'empty', label: t('customFields.noValue') },
                ],
            };
        }
    }
    return defs;
}

export function buildWorkItemFilterDefs(config: WorkConfigIndex, members: readonly Member[], delegates: readonly DelegateInUse[], scope: FilterScope, t: Translate) {
    return createFilterDefs(workItemFilterDefsInput(config, members, delegates, scope, t));
}
