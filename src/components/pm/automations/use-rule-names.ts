'use client';

/**
 * Names by id for whatever a rule names (Islestone module A35e; Islestone's
 * `use-rule-names.ts`, sub-phase 5.1b, same licensor): projects, teams, states,
 * labels, types, cycles, milestones and goals from the page's view
 * configuration, people from the roster, recipient lists from their route, and
 * rules from the rules read. An id none of them holds reads "something no longer
 * there" (`rule-words.ts`), never an id.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useAllUsableRecipientLists } from '@/components/pm/recipient-lists/use-recipient-lists';
import { memberLabel, useMembers, useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import type { AutomationRuleData } from '@/lib/pm/automation/types';

import type { RuleNames } from './rule-words';

export function useRuleNames(rules: readonly AutomationRuleData[]): RuleNames {
    const tCycle = useTranslations('modules.pm.workItems.cycle');
    const config = useWorkConfig();
    const { byId: members } = useMembers();
    const { data: lists } = useAllUsableRecipientLists(rules.some((r) => r.actionType === 'NOTIFY'));
    return useMemo(() => {
        const listById = new Map((lists ?? []).map((l) => [l.id, l.name]));
        const ruleById = new Map(rules.map((r) => [r.id, r.name]));
        const goalById = new Map((config.goals ?? []).map((g) => [g.id, g.title]));
        const teamById = new Map(config.teams.map((team) => [team.id, team.name]));
        return {
            project: (id) => config.projectById.get(id)?.name,
            team: (id) => teamById.get(id),
            state: (id) => {
                const state = config.stateById.get(id);
                const team = state && teamById.get(state.teamId);
                return state && (team ? `${state.name} (${team})` : state.name);
            },
            label: (id) => config.labelById.get(id)?.name,
            type: (id) => config.typeById.get(id)?.name,
            cycle: (id) => {
                const cycle = config.cycleById.get(id);
                return cycle && (cycle.name?.trim() || tCycle('numbered', { number: cycle.number }));
            },
            milestone: (id) => config.milestoneById.get(id)?.name,
            goal: (id) => goalById.get(id),
            person: (id) => memberLabel(members.get(id)) ?? undefined,
            list: (id) => listById.get(id),
            rule: (id) => ruleById.get(id),
        };
    }, [config, members, lists, rules, tCycle]);
}
