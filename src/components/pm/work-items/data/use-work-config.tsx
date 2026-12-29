'use client';

/**
 * The PM view configuration (projects, teams, workflow states, types, labels)
 * the server page read once, and the member roster the pickers read
 * (Islestone module A3; Islestone's `use-work-config.tsx`, same licensor, cut
 * to A1's model). Small sets, so filter options and lane headers never depend
 * on which rows a cursor page loaded. On the live pages (`live`, A28b) a
 * project, cycle or milestone somebody changes refreshes it, at most once a
 * second.
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';

import { useChangeNotices } from '@/components/pm/live/live-updates';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { withFirm } from '@/lib/pm/firms/firm';
import { PEOPLE_OF_MANY_MAX } from '@/lib/pm/projects/access';
import type { EstimateUnitValue } from '@/lib/pm/work-items/estimate';
import { statesByTeam } from '@/lib/pm/work-items/list-choices';
import { type Member, type MemberAway, type ViewCycle, type ViewMilestone, type ViewState, type WorkItemAffordances, type WorkItemViewConfig, type WorkflowStateCategory } from '@/lib/pm/work-items/types';

export interface WorkConfigIndex extends WorkItemViewConfig {
    projectById: Map<string, WorkItemViewConfig['projects'][number]>;
    stateById: Map<string, ViewState>;
    typeById: Map<string, WorkItemViewConfig['types'][number]>;
    labelById: Map<string, WorkItemViewConfig['labels'][number]>;
    /** Every team's cycles by id (A6c). */
    cycleById: Map<string, ViewCycle>;
    /** A team's cycles that take items (not completed), oldest first (A6c). */
    openCyclesOfTeam: (teamId: string) => ViewCycle[];
    /** Every visible project's milestones by id (A7b). */
    milestoneById: Map<string, ViewMilestone>;
    /** A project's milestones, in the project's order (A7b). */
    milestonesOfProject: (projectId: string) => ViewMilestone[];
    /** A team's estimate unit (A19b): `null` when it does not estimate, `undefined` when the team is unknown. */
    estimateUnitOfTeam: (teamId: string | null | undefined) => EstimateUnitValue | null | undefined;
    /** The estimate unit of a project's team (A19b), as `estimateUnitOfTeam`. */
    estimateUnitOfProject: (projectId: string | null | undefined) => EstimateUnitValue | null | undefined;
    statesOfTeam: (teamId: string) => ViewState[];
    /** A team's default state of a category (the first of it when none is marked). */
    defaultStateOf: (teamId: string, category: WorkflowStateCategory) => ViewState | undefined;
    /** What the page offers the reader, asked on the server. */
    affordances: WorkItemAffordances;
}

const EMPTY: WorkItemViewConfig = { projects: [], teams: [], states: [], types: [], labels: [], customFields: [], cycles: [], milestones: [], fieldSetEntries: [] };
const NOTHING: WorkItemAffordances = { create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false };

export function indexConfig(config: WorkItemViewConfig, affordances: WorkItemAffordances = NOTHING): WorkConfigIndex {
    const byTeam = statesByTeam(config.states);
    const teamUnit = new Map(config.teams.map((t) => [t.id, t.estimateUnit ?? null]));
    const projectTeam = new Map(config.projects.map((p) => [p.id, p.teamId]));
    const estimateUnitOfTeam = (teamId: string | null | undefined) => (teamId ? teamUnit.get(teamId) : undefined);
    return {
        ...config,
        affordances,
        estimateUnitOfTeam,
        estimateUnitOfProject: (projectId) => estimateUnitOfTeam(projectId ? projectTeam.get(projectId) : undefined),
        projectById: new Map(config.projects.map((p) => [p.id, p])),
        stateById: new Map(config.states.map((s) => [s.id, s])),
        typeById: new Map(config.types.map((t) => [t.id, t])),
        labelById: new Map(config.labels.map((l) => [l.id, l])),
        cycleById: new Map(config.cycles.map((c) => [c.id, c])),
        openCyclesOfTeam: (teamId) =>
            config.cycles
                .filter((c) => c.teamId === teamId && c.status !== 'completed')
                .sort((a, b) => (a.startsOn < b.startsOn ? -1 : a.startsOn > b.startsOn ? 1 : 0)),
        milestoneById: new Map(config.milestones.map((m) => [m.id, m])),
        // The server answers each project's milestones in its order.
        milestonesOfProject: (projectId) => config.milestones.filter((m) => m.projectId === projectId),
        statesOfTeam: (teamId) => byTeam.get(teamId) ?? [],
        defaultStateOf: (teamId, category) => {
            const ofCategory = (byTeam.get(teamId) ?? []).filter((s) => s.category === category);
            return ofCategory.find((s) => s.isDefault) ?? ofCategory[0];
        },
    };
}

const ConfigContext = createContext<WorkConfigIndex | null>(null);

/** The notices that change what the view configuration holds. */
export const CONFIG_NOTICE_KINDS = ['project', 'cycle', 'milestone'] as const;
/** A burst of configuration notices is one refresh. */
export const CONFIG_REFRESH_MS = 1_000;

/** The configuration is a server read, so it is refreshed as one: the page's client state stays. */
function LiveConfigRefresh() {
    const router = useRouter();
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(
        () => () => {
            if (timer.current) clearTimeout(timer.current);
        },
        [],
    );
    useChangeNotices(CONFIG_NOTICE_KINDS, () => {
        if (timer.current) return;
        timer.current = setTimeout(() => {
            timer.current = null;
            router.refresh();
        }, CONFIG_REFRESH_MS);
    });
    return null;
}

export function WorkConfigProvider({
    config,
    affordances,
    live = false,
    children,
}: {
    config: WorkItemViewConfig;
    affordances: WorkItemAffordances;
    /** The page follows what others change (A28b). */
    live?: boolean;
    children: ReactNode;
}) {
    const value = useMemo(() => indexConfig(config, affordances), [config, affordances]);
    return (
        <ConfigContext.Provider value={value}>
            {live && <LiveConfigRefresh />}
            {children}
        </ConfigContext.Provider>
    );
}

/**
 * What is offered on something of one project. For everybody but a guest that is what the
 * page offers; a guest's differs from project to project (`ViewProject.offers`, 8.4g), and
 * a list, or an item opened from one, may stand among several.
 */
export function OffersInProject({ projectId, children }: { projectId: string | undefined; children: ReactNode }) {
    const config = useWorkConfig();
    const offers = projectId === undefined ? undefined : config.projectById.get(projectId)?.offers;
    const value = useMemo(() => (offers ? { ...config, affordances: offers } : config), [config, offers]);
    return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}

export function useWorkConfig(): WorkConfigIndex {
    const ctx = useContext(ConfigContext);
    return useMemo(() => ctx ?? indexConfig(EMPTY), [ctx]);
}

/** Whose people a picker offers: a project's, those of every one of several, or the workspace's, for what belongs to no project. */
export type PeopleOf = string | readonly string[] | null;

/**
 * The members somebody is chosen from (8.4d): those who see the project, which for a
 * project everybody sees is the list the page holds already. A project this page's
 * configuration does not name is asked about by its id.
 */
export function useMembersOf(of: PeopleOf, enabled = true) {
    const { projectById } = useWorkConfig();
    const named = typeof of === 'string' ? [of] : (of ?? []);
    const asked = [...new Set(named)].filter((id) => id !== '' && (projectById.get(id)?.isPrivate ?? !projectById.has(id))).sort();
    return usePeople(enabled ? (asked.length === 0 ? '/pm/members' : `/pm/members?projectId=${asked.slice(0, PEOPLE_OF_MANY_MAX).map(encodeURIComponent).join(',')}`) : null);
}

/** The workspace's members in the module (`GET /pm/members`), for a name or a filter; whoever is chosen for a project comes from {@link useMembersOf}. `enabled` false reads nothing. */
export function useMembers(enabled = true) {
    return usePeople(enabled ? '/pm/members' : null);
}

/**
 * One answer read two ways (8.1d). `members` are those who may be chosen, which every
 * picker offers. `byId` and `named` also hold whoever has no seat or is deactivated, so
 * that what names them already says who they are.
 */
function usePeople(path: string | null) {
    const { data, error, isLoading } = useTenantSWR<Member[]>(path);
    const named = useMemo(() => data ?? [], [data]);
    const members = useMemo(() => named.filter((m) => !m.away), [named]);
    const byId = useMemo(() => new Map(named.map((m) => [m.id, m])), [named]);
    return { members, named, byId, error, isLoading };
}

/** A person as a picker shows them. */
export interface PersonOption {
    value: string;
    label: string;
}

/**
 * What a person picker shows: whoever may be chosen there, then those of `chosen` who may
 * not be any more, each with why (8.1d). A form that shows only the first half would drop
 * the others from what it saves, without a word; so they stay, and somebody can take them
 * off. Until both are read there are no options, and nothing reads as chosen.
 */
export function usePersonOptions(of: PeopleOf, chosen: readonly (string | null | undefined)[], enabled = true): { options: PersonOption[]; isLoading: boolean } {
    const tPerson = useTranslations('modules.pm.workItems');
    const offered = useMembersOf(of, enabled);
    const everybody = useMembers(enabled);
    const words = useAwayWords();
    const isLoading = offered.isLoading || everybody.isLoading;
    const key = [...new Set(chosen)].filter(Boolean).join(',');
    const options = useMemo<PersonOption[]>(() => {
        const labelOf = (m: Member | undefined) => memberChoice(m) ?? tPerson('detail.unknownMember');
        const kept = isLoading || key === '' ? [] : key.split(',').filter((id) => !offered.members.some((m) => m.id === id));
        return [
            ...offered.members.map((m) => ({ value: m.id, label: labelOf(m) })),
            ...kept.map((id) => {
                const person = everybody.byId.get(id) ?? offered.byId.get(id);
                return { value: id, label: person ? words(labelOf(person), person.away ?? 'NOT_SAID') : tPerson('detail.formerMember') };
            }),
        ];
    }, [offered.members, offered.byId, everybody.byId, isLoading, key, words, tPerson]);
    return { options, isLoading };
}

/** Everybody a filter may find the work of: whoever may be chosen, then, marked, whoever may not be any more (8.1d). A filter gives nobody anything. */
export function usePersonFilterOptions(enabled = true): PersonOption[] {
    const { named } = useMembers(enabled);
    const words = useAwayWords();
    const tPerson = useTranslations('modules.pm.workItems');
    return useMemo(() => named.map((m) => ({ value: m.id, label: words(memberLabel(m) ?? tPerson('detail.unknownMember'), m.away) })), [named, words, tPerson]);
}

/** A name with what is so beside it, "No seat" or "Deactivated", where there is room for it. Of somebody who may not be chosen for another reason, the name alone. */
export function useAwayWords(): (name: string, away: MemberAway | undefined) => string {
    const tAway = useTranslations('modules.pm.workItems.people');
    return useCallback((name, away) => (away === undefined || away === 'NOT_SAID' ? name : tAway(away, { name })), [tAway]);
}

/** A member where one is chosen: their name with their firm beside it (8.4h), so that two people of one name are told apart. */
export function memberChoice(member: Pick<Member, 'name' | 'email' | 'firm'> | undefined): string | null {
    const name = memberLabel(member);
    return name === null ? null : withFirm(name, member?.firm);
}

/** A member's display name: the name, else the email, never a ciphertext envelope. A guest is answered no email (8.4f), so whoever has no name has none here. */
export function memberLabel(member: Pick<Member, 'name' | 'email'> | undefined): string | null {
    if (!member) return null;
    const name = member.name?.trim();
    if (name && !/^v[12]:/.test(name)) return name;
    return member.email === '' || /^v[12]:/.test(member.email) ? null : member.email;
}
