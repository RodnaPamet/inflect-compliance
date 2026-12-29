'use client';

/**
 * Names by id for whatever a rule names (Islestone modules A35e and A36b; Islestone's
 * `use-rule-names.ts`, sub-phases 5.1b and 5.1d, same licensor): projects, teams, states,
 * labels, types, cycles, milestones and goals from the page's view
 * configuration, people from the roster, recipient lists from their route,
 * rules, and the agents they hand work to (6.3d), from the rules read, and
 * webhooks from theirs for a viewer who manages them (`webhooks`; nobody else
 * may read them), as Slack channels are (`channels`, A38e). An id none of them
 * holds reads "something no longer there" (`rule-words.ts`), never an id.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useChatChannels } from '@/components/pm/chat/use-chat';
import { useAllUsableRecipientLists } from '@/components/pm/recipient-lists/use-recipient-lists';
import { useWebhooks } from '@/components/pm/webhooks/use-webhooks';
import { memberLabel, useAwayWords, useMembers, useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import type { AutomationRuleData } from '@/lib/pm/automation/types';

import type { RuleNames } from './rule-words';

/** The key, among the page's `heldKeys`, that lets its viewer read webhooks and point a rule at one. */
export const MANAGES_WEBHOOKS = 'pm_integrations.manage';
/** The key a rule that hands its item to an agent asks of whoever saves it, and the list of agents of whoever reads it (6.3d). */
export const HANDS_TO_AGENTS = 'pm_work_items.delegate';

/** Whether a rule posts to a Slack channel, so channels' names are worth reading. */
const namesChannels = ({ actionType, actionConfig }: AutomationRuleData): boolean => {
    const ids = actionType === 'NOTIFY' ? (actionConfig as { chatChannelIds?: unknown } | null)?.chatChannelIds : null;
    return Array.isArray(ids) && ids.length > 0;
};

export function useRuleNames(rules: readonly AutomationRuleData[], { webhooks, channels }: { webhooks: boolean; channels: boolean }): RuleNames {
    const tCycle = useTranslations('modules.pm.workItems.cycle');
    const config = useWorkConfig();
    const { byId: members } = useMembers();
    const words = useAwayWords();
    const { data: lists } = useAllUsableRecipientLists(rules.some((r) => r.actionType === 'NOTIFY'));
    const { data: hooks } = useWebhooks(webhooks && rules.some((r) => r.actionType === 'WEBHOOK'));
    const { data: chat } = useChatChannels(channels && rules.some(namesChannels));
    return useMemo(() => {
        const channelById = new Map((chat?.channels ?? []).map((c) => [c.id, `#${c.name}`]));
        const hookById = new Map((hooks?.webhooks ?? []).map((w) => [w.id, w.name]));
        const listById = new Map((lists ?? []).map((l) => [l.id, l.name]));
        const ruleById = new Map(rules.map((r) => [r.id, r.name]));
        const agentById = new Map(rules.flatMap(({ agent }) => (agent?.name ? [[agent.id, agent.name] as const] : [])));
        const goalById = new Map((config.goals ?? []).map((g) => [g.id, g.title]));
        const firmById = new Map((config.firms ?? []).map((f) => [f.id, f.name]));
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
            person: (id) => {
                const name = memberLabel(members.get(id));
                return name === null ? undefined : words(name, members.get(id)?.away);
            },
            firm: (id) => firmById.get(id),
            list: (id) => listById.get(id),
            rule: (id) => ruleById.get(id),
            webhook: (id) => hookById.get(id),
            chatChannel: (id) => channelById.get(id),
            agent: (id) => agentById.get(id),
        };
    }, [config, members, words, lists, rules, hooks, chat, tCycle]);
}
