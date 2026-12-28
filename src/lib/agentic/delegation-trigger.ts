/**
 * The `DELEGATION` trigger in the two forms a version is written in, the
 * agent's Behaviour tab and the agent builder (Islestone module 6.3c2): a work
 * item handed to the agent starts a run of it.
 *
 * It is offered only where the workspace holds the module whose work items can
 * be handed over, except to a version that names it already: a module switched
 * off must not take the trigger out of the next version without a word.
 *
 * Pure and client-safe.
 */
import type { ProfileTrigger } from './agent-profile';

/**
 * The tool the agent reads the item it was handed with. The item's own text is
 * not in what a run is told, so an agent whose version does not name this tool
 * is not offered work (`listModuleAgentsHere`).
 */
export const DELEGATION_ITEM_TOOL = 'pm_get_work_item';

/** The triggers a form offers, in their order. `starting` are those of the version it starts from. */
export function offeredTriggers<T extends ProfileTrigger>(triggers: readonly T[], of: { holdsWorkItems: boolean; starting: readonly string[] }): T[] {
    return triggers.filter((t) => t !== 'DELEGATION' || of.holdsWorkItems || of.starting.includes(t));
}

/** Whether the version would be started by a work item it cannot read. The form says so; the save takes it. */
export function lacksItemTool(triggers: readonly string[], toolNames: readonly string[]): boolean {
    return triggers.includes('DELEGATION') && !toolNames.includes(DELEGATION_ITEM_TOOL);
}
