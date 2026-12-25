/**
 * What the one access function (`src/lib/modules/assistant-access.ts`) is asked
 * with, from a request's context (Islestone module 6.4d). A leaf beside its two
 * askers on the server, the feature gate and
 * `src/lib/server/assistant-access.server.ts`, so neither imports the other for it.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { env } from '@/env';
import type { AssistantCaller } from '@/lib/modules/assistant-access';

/** What a person without the assistant is told, wherever they are refused it. No product is named: there may be only a module. */
export const ASSISTANT_ROLE_REASON = 'The assistant is for people whose role may make changes in this workspace';

export function assistantCallerOf(ctx: RequestContext): AssistantCaller {
    return { permissions: ctx.permissions, appPermissions: ctx.appPermissions, heldModules: ctx.heldModules, person: isPersonContext(ctx) };
}

/**
 * Whether the deployment lets a held module open the assistant
 * (`AI_ASSISTANT_MODULE_ACCESS`). Closed unless set to '1': it brings more
 * people to a paid model.
 */
export function isAssistantOpenToModules(): boolean {
    return env.AI_ASSISTANT_MODULE_ACCESS === '1';
}
