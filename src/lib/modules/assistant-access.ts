/**
 * Who has the in-product assistant, and what it may be about for them
 * (Islestone module 6.4d). One function, asked by both routes, by an open
 * stream again while it runs, by the turn itself, and by the shell that offers
 * the button, the shortcut and the palette's row: a person whom one of them
 * refuses is offered it by none.
 *
 * There are two grounds, and only the first knows anything of compliance:
 *
 *   COMPLIANCE  as before modules had a say: a workspace that has the
 *               compliance product, inflect's write and the key to the
 *               controls. It covers the held modules this caller may open too.
 *   A MODULE    a held module that declares itself to the assistant, for a
 *               person who may open it and may write, in inflect or in the
 *               module. It covers those modules and nothing else.
 *
 * The second is closed until the deployment opens it (`modulesOpen`, from
 * `AI_ASSISTANT_MODULE_ACCESS`): it brings more people to a paid model and to
 * the one daily number a workspace has for all its AI features.
 *
 * Pure. The server asks through `src/lib/server/assistant-access.server.ts`,
 * which reads the mode and the switch; the browser is sent the answer.
 */
import { MODULE_ASSISTANTS, moduleAssistantsFor } from './assistant';
import { holdsDottedKey } from './dotted-key';
import type { GrantedModuleId } from './gate';
import type { ModulePolicyMode } from './policy';

/**
 * QUESTION 1 to the owner (plan 6.4): does a workspace that holds modules and
 * not the compliance product get the assistant? `false` is the other answer,
 * whatever the deployment's switch says.
 */
const MODULE_ONLY_WORKSPACES_HAVE_IT: boolean = true;

/**
 * QUESTION 2 to the owner (plan 6.4): does a role that may write in the module
 * count, or inflect's write alone? With `false`, a module opens the assistant
 * to Editors and above, as compliance does.
 */
const MODULE_WRITERS_HAVE_IT: boolean = true;

export interface AssistantAccess {
    /** Whether it may read, name and propose anything of the compliance product. */
    readonly compliance: boolean;
    /** The held modules it may read and name. */
    readonly modules: readonly GrantedModuleId[];
    /**
     * Whether it is offered proposing tools at all. Inflect's write, because
     * the queue asks it of whoever approves: a person without it would be
     * shown a suggestion they can never accept, and can make the change by hand.
     */
    readonly proposes: boolean;
}

/** A caller as every context has them: a request's, a job's and the shell's. */
export interface AssistantCaller {
    readonly permissions: { readonly canWrite: boolean };
    readonly appPermissions: unknown;
    readonly heldModules?: readonly GrantedModuleId[] | null;
    /** Whether this is a person. An API key keeps what it had, and gains nothing by a module. */
    readonly person: boolean;
}

export interface AssistantSetting {
    readonly policy: ModulePolicyMode;
    /** The deployment's switch for the module ground. */
    readonly modulesOpen: boolean;
}

/** Whether modules open the assistant at all in a workspace of this kind. */
function modulesOpenIt({ policy, modulesOpen }: AssistantSetting): boolean {
    return modulesOpen && (policy === 'LEGACY' || MODULE_ONLY_WORKSPACES_HAVE_IT);
}

/** What the assistant is for this caller, or `null` where they do not have it. */
export function assistantAccess(caller: AssistantCaller, setting: AssistantSetting): AssistantAccess | null {
    const holds = (key: string): boolean => holdsDottedKey(caller.appPermissions, key);
    const { canWrite } = caller.permissions;
    const open = moduleAssistantsFor(caller.heldModules, holds);
    if (setting.policy === 'LEGACY' && canWrite && holds('controls.view')) {
        return { compliance: true, modules: open.map((m) => m.module), proposes: true };
    }
    if (!caller.person || !modulesOpenIt(setting)) return null;
    const modules = open
        .filter(({ assistant }) => canWrite || (MODULE_WRITERS_HAVE_IT && assistant.writes.some(holds)))
        .map((m) => m.module);
    return modules.length === 0 ? null : { compliance: false, modules, proposes: canWrite };
}

/**
 * Whether `now` still gives everything a turn was opened with. A turn that
 * began as an Editor's has read, or may yet propose, what a Viewer's may not,
 * so having some assistant is not enough to keep it running.
 */
export function coversAccess(now: AssistantAccess | null, opened: AssistantAccess): boolean {
    return (
        now !== null &&
        (now.compliance || !opened.compliance) &&
        (now.proposes || !opened.proposes) &&
        opened.modules.every((module) => now.modules.includes(module))
    );
}

/** What the assistant is in a workspace, whoever asks: for the settings page, which describes it to an administrator. */
export interface AssistantReach {
    /** Whether anybody can have it here. */
    readonly any: boolean;
    /** The held modules that open it to more people than inflect's own roles do. */
    readonly modules: readonly GrantedModuleId[];
}

export function assistantReach(held: readonly GrantedModuleId[] | null | undefined, setting: AssistantSetting): AssistantReach {
    const modules = modulesOpenIt(setting) ? (held ?? []).filter((module) => MODULE_ASSISTANTS[module] !== null) : [];
    return { any: setting.policy === 'LEGACY' || modules.length > 0, modules: MODULE_WRITERS_HAVE_IT ? modules : [] };
}
