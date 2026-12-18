/**
 * The shapes the PM module's work-item views read from its API (Islestone
 * module A3; Islestone's `src/lib/work-items/types.ts`, same licensor, cut to
 * what A1 and A2 built: no cycles, milestones, custom fields, reviews,
 * estimates or goals yet). Client-safe on purpose: the list, the board and the
 * detail import these, and so does the server usecase that builds the view
 * configuration, so the two cannot drift. The row mirrors `toWorkItemDto`
 * (`src/app-layer/usecases/pm/work-item-shared.ts`) after JSON: dates are
 * strings, due and start dates `YYYY-MM-DD` (date-only, never shifted by a
 * time zone).
 */
import type { WorkflowStateCategory, WorkItemPriority } from '@prisma/client';

import type { ItemTextDocument } from '@/lib/pm/item-text';

export type { WorkflowStateCategory, WorkItemPriority };

/** The categories in their life-cycle order (ADR 0002 §3 of Islestone). */
export const WORKFLOW_STATE_CATEGORIES: readonly WorkflowStateCategory[] = ['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED'];

/** One work item as the list, the board and the sub-items table read it. */
export interface WorkItemRow {
    id: string;
    key: string;
    number: number;
    title: string;
    projectId: string;
    teamId: string;
    typeId: string;
    stateId: string;
    stateCategory: WorkflowStateCategory;
    priority: WorkItemPriority;
    assigneeId: string | null;
    createdByUserId: string;
    parentId: string | null;
    sortKey: string;
    startDate: string | null;
    dueDate: string | null;
    version: number;
    labelIds: string[];
    createdAt: string;
    updatedAt: string;
}

/** A page of the cursor list. */
export interface WorkItemPage {
    items: WorkItemRow[];
    pageInfo: { nextCursor?: string; hasNextPage: boolean };
}

/** The detail read (`GET /pm/work-items/:id`). */
export interface WorkItemDetailData extends WorkItemRow {
    /** The description as an item-text document, or `null` for none. */
    description: ItemTextDocument | null;
    project?: { id?: string; keyPrefix: string; name?: string; archivedAt?: string | null };
    state?: { id: string; name: string; category: WorkflowStateCategory; archivedAt?: string | null };
    type?: { id: string; name: string } | null;
    parent?: { id: string; key: string; title: string } | null;
    labels?: Array<{ id: string; name: string; color: string | null }>;
    counts?: { subItems: number; comments: number; watchers: number };
}

export interface ViewProject {
    id: string;
    teamId: string;
    name: string;
    keyPrefix: string;
    archived: boolean;
}

export interface ViewState {
    id: string;
    teamId: string;
    name: string;
    category: WorkflowStateCategory;
    isDefault: boolean;
}

export interface ViewType {
    id: string;
    name: string;
    icon: string | null;
    color: string | null;
}

export interface ViewLabel {
    id: string;
    teamId: string | null;
    name: string;
    color: string | null;
}

/** What every work-item view renders with: small sets, read once on the server. */
export interface WorkItemViewConfig {
    projects: ViewProject[];
    teams: Array<{ id: string; name: string }>;
    /** Every team's live states, in each team's workflow order. */
    states: ViewState[];
    types: ViewType[];
    labels: ViewLabel[];
}

/** A member a picker offers (`GET /pm/members`). */
export interface Member {
    id: string;
    name: string | null;
    email: string;
    image: string | null;
}

/** What the page offers, asked on the server (`workItemAffordances`); never a role in a component. */
export interface WorkItemAffordances {
    create: boolean;
    edit: boolean;
    assign: boolean;
    comment: boolean;
    delete: boolean;
}
