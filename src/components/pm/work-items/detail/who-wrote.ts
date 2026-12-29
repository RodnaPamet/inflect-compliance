'use client';

/**
 * Who wrote a comment or made a change, as a work item's page names them: the
 * person, or, where an agent did it by itself (Islestone module 6.3e), the agent
 * and the person whose rights it had, in one breath. The row's author is that
 * person, so a place that named only them would say they wrote it. A guest is told
 * of the agent without its name (8.4f).
 */
import { useTranslations } from 'next-intl';

import type { WritingAgent } from '@/lib/pm/delegate/types';

import { useAgentName } from '../../agent-name';
import { memberLabel, useMembers } from '../data/use-work-config';

export function useWhoWrote(): (userId: string | null, agent?: WritingAgent | null) => string {
    const tName = useTranslations('modules.pm.workItems');
    const agentName = useAgentName();
    const { byId } = useMembers();
    return (userId, agent) => {
        const person = userId ? (memberLabel(byId.get(userId)) ?? tName('detail.formerMember')) : tName('detail.system');
        return agent ? tName('activity.byAgent', { agent: agentName(agent), person }) : person;
    };
}
