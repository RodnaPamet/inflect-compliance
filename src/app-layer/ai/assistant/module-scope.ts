/**
 * What the held modules add to one person's assistant (Islestone module 6.4a):
 * lines of the prompt, pages the answer may name, and where the person stands.
 *
 * The words come from each module's declaration (`src/lib/modules/assistant.ts`)
 * and the pages from its manifest, so a page added to a module is described
 * here with no change, and one removed from its rail can no longer be named.
 *
 * With no module held, or none this person may open, the scope is empty and
 * every reader of it behaves as it did before modules existed:
 * `tests/unit/ai/assistant-module-scope.test.ts` compares the prompt byte for
 * byte.
 *
 * For a person who has the assistant through a module alone (6.4d) it is the
 * other half that is empty: `compliance` is false, and each reader leaves out
 * the compliance product, its pages included.
 */
import type { RequestContext } from '@/app-layer/types';
import { moduleAssistantsFor, type HeldModuleAssistant } from '@/lib/modules/assistant';
import type { AssistantAccess } from '@/lib/modules/assistant-access';
import type { ModuleAssistant } from '@/lib/modules/assistant-types';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import { moduleRail } from '@/lib/modules/navigation';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';

import { normaliseRoute } from './nav-routes';

export interface AssistantModuleScope {
    /** Whether the compliance product is this assistant's business (`AssistantAccess`). */
    readonly compliance: boolean;
    readonly modules: readonly HeldModuleAssistant[];
    /** The modules' rail entries this person may open, as paths: nameable beside the product's own. */
    readonly routes: readonly string[];
    /** What the person may do: a module's rules leave out what stands behind a key they lack. */
    readonly holds: (permission: string) => boolean;
    /** Which tools this turn offers: a module's rule about one that is closed is left out too. */
    readonly offers: (tool: string) => boolean;
    readonly tenantSlug: string | undefined;
    /** The person's day, `YYYY-MM-DD`, where a module needs it (`needsToday`). */
    readonly today?: string;
}

export const NO_MODULE_SCOPE: AssistantModuleScope = { compliance: true, modules: [], routes: [], holds: () => false, offers: () => false, tenantSlug: undefined };

export function assistantModuleScope(
    ctx: Pick<RequestContext, 'appPermissions' | 'tenantSlug'>,
    { compliance, modules: open }: Pick<AssistantAccess, 'compliance' | 'modules'>,
    tools: readonly { readonly name: string }[] = [],
): AssistantModuleScope {
    const holds = (key: string): boolean => holdsDottedKey(ctx.appPermissions, key);
    const modules = moduleAssistantsFor(open, holds);
    // Never `NO_MODULE_SCOPE` for a person without the compliance half: that one is about nothing else.
    if (modules.length === 0 && compliance) return NO_MODULE_SCOPE;
    const routes = modules
        .flatMap(({ module }) => moduleRail(module))
        .filter((entry) => entry.permission === undefined || holds(entry.permission))
        .map((entry) => `/${entry.href}`);
    return { compliance, modules, routes, holds, offers: (tool) => tools.some((t) => t.name === tool), tenantSlug: ctx.tenantSlug };
}

/** Where in a module a person stands, in references alone. */
export interface ModulePlace {
    readonly assistant: ModuleAssistant;
    /** The page's fixed path, up to the first record it names. */
    readonly route: string;
    /** The records its address names, outermost first. */
    readonly records: readonly { readonly kind: string; readonly ref: string }[];
    /** What of the last record it shows, when the address goes on: `checklists`. */
    readonly part: string | null;
}

/** One path segment, decoded, or `null` for one no page of the product has. */
function decoded(segment: string): string | null {
    try {
        return decodeURIComponent(segment);
    } catch {
        return null;
    }
}

/** `path` read against one page template of a manifest, or `null` where they differ. */
function placeOnPage(template: string, segments: readonly string[], assistant: ModuleAssistant): ModulePlace | null {
    const parts = template.split('/');
    if (parts.length !== segments.length) return null;
    const records: { kind: string; ref: string }[] = [];
    const fixed: string[] = [];
    let after: string[] = [];
    for (const [i, part] of parts.entries()) {
        const param = /^\[(\w+)\]$/.exec(part)?.[1];
        if (param === undefined) {
            if (segments[i] !== part) return null;
            (records.length === 0 ? fixed : after).push(part);
            continue;
        }
        const record = assistant.records[param];
        const segment = decoded(segments[i]!);
        const ref = record && segment !== null ? record.ref(segment) : null;
        if (!record || ref === null) return null;
        records.push({ kind: record.kind, ref });
        after = [];
    }
    return { assistant, route: `/${fixed.join('/')}`, records, part: after.length > 0 ? after.join(' ') : null };
}

/**
 * The module page `route` is, or `null`. Closed on both sides: the page must be
 * one the module has, and each record in its address a key or an id in the form
 * the module writes. The address comes from the browser, so one that names
 * another workspace, or carries anything else, says nothing at all.
 */
export function modulePlaceOf(route: string, scope: AssistantModuleScope): ModulePlace | null {
    if (scope.modules.length === 0) return null;
    const slug = /^\/t\/([^/?#]+)/.exec(route.trim())?.[1];
    if (slug !== undefined && scope.tenantSlug !== undefined && slug !== scope.tenantSlug) return null;
    const segments = normaliseRoute(route)?.split('/').slice(1) ?? [];
    for (const { module, assistant } of scope.modules) {
        for (const page of GRANTED_MODULE_MANIFESTS[module].pages) {
            const place = placeOnPage(page, segments, assistant);
            if (place) return place;
        }
    }
    return null;
}
