/**
 * The PM work-item list's filter definitions, for the shared filter system
 * (`FilterProvider`, `FilterToolbar`) (Islestone module A3; Islestone's
 * `filter-defs.ts`, same licensor, cut to A2's filters). EVERY option comes
 * from the server page's configuration or the member roster, never from the
 * loaded rows: with cursor pages the loaded rows are a subset, and an option
 * list built from them would shrink as pages load.
 */
import { CalendarDays, CircleDot, Flag, Folder, Shapes, Tag, UserCheck } from 'lucide-react';

import { createFilterDefs, type FilterDefInput } from '@/components/ui/filter';
import { WORKFLOW_STATE_CATEGORIES, type Member } from '@/lib/pm/work-items/types';

import type { WorkConfigIndex } from './data/use-work-config';
import { PRIORITY_ORDER } from './presentation';

/** Every key the list reads from the URL. */
export const WORK_ITEM_FILTER_KEYS = ['stateCategory', 'stateId', 'priority', 'typeId', 'labelId', 'assigneeId', 'projectId', 'due'] as const;
export type WorkItemFilterKey = (typeof WORK_ITEM_FILTER_KEYS)[number];

type Translate = (key: string, values?: Record<string, string | number>) => string;

export interface FilterScope {
    /** The view's own project, when it shows one (no project facet then). */
    projectId?: string;
    /** The one team the view's states belong to (a project's), else none. */
    teamId?: string;
    /** The view fixes the assignee (My Work): no assignee facet. */
    fixedAssignee?: boolean;
}

export function workItemFilterDefsInput(config: WorkConfigIndex, members: readonly Member[], scope: FilterScope, t: Translate): Record<string, FilterDefInput> {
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
    if (!scope.projectId) {
        defs.projectId = { label: t('filters.project'), icon: Folder, multiple: true, options: config.projects.map((p) => ({ value: p.id, label: p.name })) };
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
    return defs;
}

export function buildWorkItemFilterDefs(config: WorkConfigIndex, members: readonly Member[], scope: FilterScope, t: Translate) {
    return createFilterDefs(workItemFilterDefsInput(config, members, scope, t));
}
