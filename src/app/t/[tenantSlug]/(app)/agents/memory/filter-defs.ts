/**
 * Filter configuration for the Memory page (agent memory, Step 9). One status
 * enum, applied client-side to the server's rows: `listAgentsWithMemories`
 * returns every agent that holds memories (bounded at 500).
 *
 * Takes its LABELS, not a translator, so every key is a literal call the i18n
 * guard can check.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// filter-defs files take their icons from lucide-react directly.
import { Activity } from 'lucide-react';

import type { MemoryAgentStatus } from './memory-ui';

export interface MemoryFilterLabels {
    readonly status: string;
    readonly statusDesc: string;
    readonly group: string;
    readonly statusValues: Readonly<Record<MemoryAgentStatus, string>>;
}

function memoryFilterDefsInput(labels: MemoryFilterLabels) {
    return {
        status: {
            label: labels.status,
            description: labels.statusDesc,
            group: labels.group,
            icon: Activity,
            options: optionsFromEnum({ ...labels.statusValues }),
            multiple: true,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const MEMORY_FILTER_KEYS = ['status'] as const;

export function buildMemoryFilters(labels: MemoryFilterLabels) {
    return createTypedFilterDefs()(memoryFilterDefsInput(labels)).filters;
}
