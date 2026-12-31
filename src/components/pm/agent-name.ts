'use client';

/**
 * How an agent is called where its name may be missing: it left the register, or
 * the reader is a guest of the project, who is told no agent's name (module map,
 * 8.4f). To a guest it is "an agent", and never one that was removed, which the
 * page could not know.
 */
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { useIsGuest } from '@/components/guest/guest-view';

export function useAgentName(): (agent: { name: string | null }) => string {
    const tAgent = useTranslations('modules.pm.workItems.delegateList');
    const guest = useIsGuest();
    return useCallback((agent) => agent.name ?? tAgent(guest ? 'anAgent' : 'removedAgent'), [tAgent, guest]);
}
