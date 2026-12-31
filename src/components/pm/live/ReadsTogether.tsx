'use client';

/**
 * Puts the module's way of reading above its screens: the reads one of them asks for at the
 * same moment travel in one request (`src/lib/pm/reads-together.ts`; load, H8). A component
 * outside it, and every test that renders one alone, reads address by address.
 */
import { useMemo, type ReactNode } from 'react';

import { ApiReadsProvider, apiGetThrough } from '@/lib/hooks/api-reads';
import { gatherReads } from '@/lib/pm/reads-together';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function ReadsTogether({ children }: { children: ReactNode }) {
    const root = useTenantApiUrl()('/pm');
    const get = useMemo(() => apiGetThrough(gatherReads(root)), [root]);
    return <ApiReadsProvider get={get}>{children}</ApiReadsProvider>;
}
