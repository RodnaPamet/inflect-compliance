'use client';

/**
 * Who wrote a comment or made a change, as a work item's page names them: the
 * person, or, where an agent did it by itself (Islestone module 6.3e), the agent
 * and the person whose rights it had, in one breath. The row's author is that
 * person, so a place that named only them would say they wrote it.
 */
import { useTranslations } from 'next-intl';

import type { WritingAgent } from '@/lib/pm/delegate/types';

import { memberLabel, useMembers } from '../data/use-work-config';

export function useWhoWrote(): (userId: string | null, agent?: WritingAgent | null) => string {
    const tName = useTranslations('modules.pm.workItems');
    const { byId } = useMembers();
    return (userId, agent) => {
        const person = userId ? (memberLabel(byId.get(userId)) ?? tName('detail.formerMember')) : tName('detail.system');
        return agent ? tName('activity.byAgent', { agent: agent.name ?? tName('delegateList.removedAgent'), person }) : person;
    };
}
