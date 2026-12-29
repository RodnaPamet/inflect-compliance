/**
 * What a saved chat is held to (docs/assistant.md, "Saved chats"): it repeats what
 * was read for its person, and opens only while they may still read all of that.
 *
 * A tool's own key does not say it. Many a read returns more to somebody who holds
 * more: the newest audit rows, invoices of deals that are not theirs, prices, the
 * steps of somebody's hire. So a chat is held to EVERY permission its person had in
 * the product it read from: the compliance product, or one module. That closes a
 * chat to somebody whose permissions there have shrunk at all, and to nobody else,
 * and there is no list of exceptions to keep.
 *
 * @module ai/assistant/tool-keys
 */
import type { RequestContext } from '@/app-layer/types';
import { MCP_TOOL_NAMES, moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { MODULE_ROW_READ_KEYS, modulesReadableBy, type GrantedModuleId } from '@/lib/modules/gate';
import { taskAudiencesOf } from '@/lib/modules/task-audiences';
import { moduleOfPermissionDomain } from '@/lib/permissions';

/** Returns the tasks of every module the person may read, beside the workspace's own. */
const READS_MODULE_TASKS = 'list_tasks';

/** Every permission somebody holds in one product. `null` is the compliance product, whose usecases also ask the coarse role. */
function heldIn(ctx: RequestContext, product: GrantedModuleId | null): string[] {
    const keys = Object.entries(ctx.appPermissions)
        .filter(([domain]) => moduleOfPermissionDomain(domain) === product)
        .flatMap(([domain, actions]) => Object.entries(actions as Record<string, boolean>).flatMap(([action, held]) => (held ? [`${domain}.${action}`] : [])));
    return product === null ? [...keys, ...Object.entries(ctx.permissions).flatMap(([may, held]) => (held ? [`role:${may}`] : []))] : keys;
}

/** Whose tasks they see of the modules: a module's by any one of its keys, a group's by being in it. */
const moduleTasksFor = (ctx: RequestContext): string[] => [
    ...modulesReadableBy(ctx.heldModules, ctx.appPermissions).filter((m) => MODULE_ROW_READ_KEYS[m].length > 0).map((m) => `tasks:${m}`),
    ...taskAudiencesOf(ctx).map((audience) => `tasks:${audience}`),
];

/** What the chat of a turn that called `names` is held to. A tool of the assistant's own reads nothing. */
export function keysBehind(ctx: RequestContext, names: readonly string[]): string[] {
    const read = names.filter((name) => moduleOfMcpTool(name) !== null || MCP_TOOL_NAMES.includes(name));
    return [...new Set(read.map(moduleOfMcpTool))].flatMap((product) => heldIn(ctx, product)).concat(read.includes(READS_MODULE_TASKS) ? moduleTasksFor(ctx) : []);
}

/** All of it, of every product: for an answer that may repeat what is no longer known. */
export const everyKeyHeldBy = (ctx: RequestContext): string[] => [
    ...[null, ...(ctx.heldModules ?? [])].flatMap((product) => heldIn(ctx, product as GrantedModuleId | null)),
    ...moduleTasksFor(ctx),
];

/** Whether this person holds a key of a cover now. */
export function holdsNow(ctx: RequestContext): (key: string) => boolean {
    const held = new Set(everyKeyHeldBy(ctx));
    return (key) => held.has(key);
}
