'use client';

/**
 * The agents that items the reader sees are handed to (Islestone module 6.3b;
 * `GET /pm/delegates/in-use`): the options of the lists' "Delegate" filter.
 * `live-work-items.ts` reads them again when an item is handed to another one.
 */
import { useMemo } from 'react';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { DelegateInUse } from '@/lib/pm/delegate/types';

export const DELEGATES_IN_USE_PATH = '/pm/delegates/in-use';

export interface DelegatesInUse {
    items: DelegateInUse[];
}

export function useDelegatesInUse(): readonly DelegateInUse[] {
    const { data } = useTenantSWR<DelegatesInUse>(DELEGATES_IN_USE_PATH);
    return useMemo(() => data?.items ?? [], [data]);
}
