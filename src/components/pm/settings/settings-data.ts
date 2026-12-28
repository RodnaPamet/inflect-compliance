'use client';

/**
 * The PM settings pages' reads and writes (Islestone module A4; Islestone's
 * `settings-data.ts`, same licensor, cut to A2's configuration). Reads go
 * through the tenant SWR cache at the module's routes' own paths, so a write
 * revalidates exactly the lists that show it; writes go through `pmSend`.
 * Nothing here decides who may write: the pages receive the affordances,
 * asked on the server.
 */
import { useCallback } from 'react';
import { useSWRConfig } from 'swr';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { DeletedProjects } from '@/lib/pm/work-items/deleted-projects';
import type { EstimateUnitValue } from '@/lib/pm/work-items/estimate';
import type { BuiltInField, FieldRequirementValue } from '@/lib/pm/work-items/field-sets';
import type { TeamWorkingCalendarData, WorkingCalendarsOverview } from '@/lib/pm/scheduling/working-calendar';
import type { ProjectTemplateSummary } from '@/lib/pm/work-items/templates';
import type { WorkflowStateCategory } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface SettingsTeam {
    id: string;
    name: string;
    /** How the team estimates (A19b, Islestone's decision 257): `null` when it does not. */
    estimateUnit?: EstimateUnitValue | null;
}

export interface SettingsState {
    id: string;
    teamId: string;
    name: string;
    category: WorkflowStateCategory;
    sortKey: string;
    isDefault: boolean;
    archivedAt: string | null;
}

export interface SettingsTeamDetail extends SettingsTeam {
    workflowStates: SettingsState[];
}

export interface SettingsType {
    id: string;
    name: string;
    archivedAt: string | null;
    /** Review must finish before an item of this type moves to Done (A13b). */
    reviewRequiredForDone?: boolean;
}

export interface SettingsLabel {
    id: string;
    teamId: string | null;
    name: string;
}

export interface SettingsProject {
    id: string;
    teamId: string;
    name: string;
    keyPrefix: string;
    /** The project's deadline, `YYYY-MM-DD` (A14b); absent on an answer that carries none. */
    dueDate?: string | null;
    /** The initiative the project serves (A16d). */
    initiativeId?: string | null;
    /** Only its people and the Owners see it (8.4d); absent on an answer that does not say. */
    isPrivate?: boolean;
    version: number;
    archivedAt: string | null;
}

/** A type's built-in fields, each with its requirement and those it may take (A10b). */
export interface SettingsTypeFields {
    typeId: string;
    fields: Array<{ field: BuiltInField; requirement: FieldRequirementValue; allowed: FieldRequirementValue[] }>;
}

/** What the settings pages offer, asked on the server (`workConfigAffordances`). */
export interface PmSettingsAffordances {
    manageWorkConfig: boolean;
    createProject: boolean;
    editProject: boolean;
    archiveProject: boolean;
    /** Define a project's custom fields (A5a). */
    manageCustomFields: boolean;
}

/** The tenant-relative paths each list is read from (and revalidated by). */
export const SETTINGS_PATHS = {
    teams: '/pm/teams',
    team: (teamId: string) => `/pm/teams/${encodeURIComponent(teamId)}`,
    types: '/pm/work-item-types?includeArchived=true',
    labels: '/pm/labels',
    label: (labelId: string) => `/pm/labels/${encodeURIComponent(labelId)}`,
    type: (typeId: string) => `/pm/work-item-types/${encodeURIComponent(typeId)}`,
    /** "Add the Question type" (A10c). */
    questionType: '/pm/work-item-types/question-preset',
    /** A type's built-in field rules (A10b). */
    typeFields: (typeId: string) => `/pm/work-item-types/${encodeURIComponent(typeId)}/fields`,
    /** A type's default review steps and its Done check (A13d4). */
    typeReviewSteps: (typeId: string) => `/pm/work-item-types/${encodeURIComponent(typeId)}/review-steps`,
    projects: '/pm/projects?includeArchived=true',
    project: (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}`,
    /** The deleted projects the reader may restore (f5; `pm_projects.archive`). */
    deletedProjects: '/pm/projects/deleted',
    /** What agents may use on the project's items in a month, with what they used (6.3f). */
    projectTokenBudget: (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}/token-budget`,
    state: (teamId: string, stateId: string) => `/pm/teams/${encodeURIComponent(teamId)}/workflow-states/${encodeURIComponent(stateId)}`,
    /** The workspace's live project templates (the project create's picker, A7c3b). */
    projectTemplates: '/pm/project-templates',
    /** Every project template, archived included, with counts (Settings → Project templates). */
    projectTemplatesAll: '/pm/project-templates?includeArchived=true',
    /** The live, unarchived initiatives (A16d; `pm_goals.view`): the project dialog's and Settings → Projects' initiative. */
    initiatives: '/pm/initiatives',
    projectTemplate: (id: string) => `/pm/project-templates/${encodeURIComponent(id)}`,
    /** The workspace's working calendar and which teams have their own (A14); its writes go to the same path. */
    workingCalendars: '/pm/working-calendar',
    teamWorkingCalendar: (teamId: string) => `/pm/teams/${encodeURIComponent(teamId)}/working-calendar`,
} as const;

/** The settings pages, under the admin console's PM section (decision 822). */
export const PM_SETTINGS_PAGES = {
    home: '/admin/pm',
    teams: '/admin/pm/teams',
    team: (teamId: string) => `/admin/pm/teams/${encodeURIComponent(teamId)}`,
    types: '/admin/pm/work-item-types',
    type: (typeId: string) => `/admin/pm/work-item-types/${encodeURIComponent(typeId)}`,
    typeReviewSteps: (typeId: string) => `/admin/pm/work-item-types/${encodeURIComponent(typeId)}/review-steps`,
    labels: '/admin/pm/labels',
    projects: '/admin/pm/projects',
    projectTemplates: '/admin/pm/project-templates',
    intake: '/admin/pm/intake',
    recipientLists: '/admin/pm/recipient-lists',
    calendarSync: '/admin/pm/calendar-sync',
    chat: '/admin/pm/chat',
    timeTracking: '/admin/pm/time-tracking',
    files: '/admin/pm/files',
    aiUse: '/admin/pm/ai-use',
    publicLinks: '/admin/pm/public-links',
    guests: '/admin/pm/guests',
    firms: '/admin/pm/firms',
    webhooks: '/admin/pm/webhooks',
    webhook: (webhookId: string) => `/admin/pm/webhooks/${encodeURIComponent(webhookId)}`,
    import: '/admin/pm/import',
    export: '/admin/pm/export',
    electricalDesign: '/admin/pm/electrical-design',
    electricalEquipment: '/admin/pm/electrical-equipment',
    workload: '/admin/pm/workload',
    workingCalendars: '/admin/pm/working-calendars',
    teamWorkingCalendar: (teamId: string) => `/admin/pm/working-calendars/${encodeURIComponent(teamId)}`,
} as const;

export const useTeams = () => useTenantSWR<SettingsTeam[]>(SETTINGS_PATHS.teams);
/** One team with its states; nothing is read while `teamId` is empty. */
export const useTeam = (teamId: string) => useTenantSWR<SettingsTeamDetail>(teamId ? SETTINGS_PATHS.team(teamId) : null);
/** Every work item type; read only while `enabled` (a part that is open). */
export const useWorkItemTypes = (enabled = true) => useTenantSWR<SettingsType[]>(enabled ? SETTINGS_PATHS.types : null);
export const useTypeFields = (typeId: string) => useTenantSWR<SettingsTypeFields>(SETTINGS_PATHS.typeFields(typeId));
export const useProjects = () => useTenantSWR<SettingsProject[]>(SETTINGS_PATHS.projects);
export const useDeletedProjects = () => useTenantSWR<DeletedProjects>(SETTINGS_PATHS.deletedProjects);
export const useLabels = () => useTenantSWR<SettingsLabel[]>(SETTINGS_PATHS.labels);
/** The live project templates, read only while `enabled` (a dialog that is open). */
export const useProjectTemplates = (enabled = true) => useTenantSWR<ProjectTemplateSummary[]>(enabled ? SETTINGS_PATHS.projectTemplates : null);
/** The live, unarchived initiatives, read only where the page offers them (`pm_goals.view`, A16d). */
export const useInitiatives = (enabled: boolean) => useTenantSWR<{ initiatives: Array<{ id: string; name: string }> }>(enabled ? SETTINGS_PATHS.initiatives : null);
/** Read under `pm_projects.create`: asked only for a person who has it. */
export const useAllProjectTemplates = (enabled: boolean) => useTenantSWR<ProjectTemplateSummary[]>(enabled ? SETTINGS_PATHS.projectTemplatesAll : null);
export const useWorkingCalendars = () => useTenantSWR<WorkingCalendarsOverview>(SETTINGS_PATHS.workingCalendars);
export const useTeamWorkingCalendar = (teamId: string) => useTenantSWR<TeamWorkingCalendarData>(SETTINGS_PATHS.teamWorkingCalendar(teamId));

/** The refusal a person reads: the server's sentence (`reason`), or `fallback`. */
export function refusalText(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

/**
 * `send(method, path, body)` against the tenant's API, and `revalidate(...paths)`
 * for the lists a write changed. A refusal throws `ApiClientError`.
 */
export function useSettingsApi() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const send = useCallback(
        <T = unknown>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => pmSend<T>(method, apiUrl(path), body),
        [apiUrl],
    );
    const revalidate = useCallback((...paths: string[]) => Promise.all(paths.map((p) => mutate(apiUrl(p)))), [apiUrl, mutate]);
    /** Rewrite a cache entry without a request (an optimistic step). */
    const setPath = useCallback(
        <T,>(path: string, update: (current: T | undefined) => T | undefined) => mutate<T>(apiUrl(path), (current) => update(current), { revalidate: false }),
        [apiUrl, mutate],
    );
    return { send, revalidate, setPath };
}
