/**
 * What the held modules' read tools returned in one turn (Islestone module
 * 6.4b), kept beside the results the model reads: the records an answer may
 * link, and the page of the last list read.
 *
 * `note` is told of a result only once the funnel has returned it, so a call
 * that was refused, failed or was held back by the content guard leaves
 * nothing here. A result that cannot be read as data leaves nothing either.
 */
import { provenanceContentBlock } from '@/lib/agentic/content-provenance';
import { moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { MODULE_ASSISTANTS } from '@/lib/modules/assistant';
import type { ModuleSeenRecord } from '@/lib/modules/assistant-types';
import type { GrantedModuleId } from '@/lib/modules/gate';

import type { ModuleReads } from './records';

/** A read tool's result as data: the funnel's text without the provenance label it ends with (`runReadTool`). */
function dataOf(tool: string, raw: string): unknown {
    const label = `\n${provenanceContentBlock(tool).text}`;
    try {
        return JSON.parse(raw.endsWith(label) ? raw.slice(0, -label.length) : raw);
    } catch {
        return null;
    }
}

export interface ModuleReadLog {
    note(tool: string, args: unknown, raw: string): void;
    reads(): readonly ModuleReads[];
}

export function moduleReadLog(): ModuleReadLog {
    const seen = new Map<GrantedModuleId, Map<string, ModuleSeenRecord>>();
    const lists = new Map<GrantedModuleId, Readonly<Record<string, unknown>>>();
    return {
        note(tool, args, raw) {
            const from = moduleOfMcpTool(tool);
            const assistant = from === null ? null : MODULE_ASSISTANTS[from];
            if (from === null || assistant === null) return;
            const records = seen.get(from) ?? new Map<string, ModuleSeenRecord>();
            for (const record of assistant.recordsIn(tool, dataOf(tool, raw))) records.set(`${record.kind} ${record.id}`, record);
            seen.set(from, records);
            if (tool === assistant.list.tool) lists.set(from, (args ?? {}) as Readonly<Record<string, unknown>>);
        },
        // The list's page is asked for at the end: a project it opens on may have been read after it.
        reads: () =>
            [...seen].map(([module, records]) => {
                const all = [...records.values()];
                const args = lists.get(module);
                return { module, seen: all, list: args === undefined ? null : MODULE_ASSISTANTS[module]!.list.page(args, all) };
            }),
    };
}
