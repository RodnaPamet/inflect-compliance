/**
 * What a granted module feeds into the command palette's search (Inflect
 * Business P01.2; first used by Islestone module A11c).
 *
 * A module that searches its own records names its providers in its manifest's
 * `search` (`pm.search`, `pm.search.pages`), and its API answers each, as
 * `GET /api/t/<slug>/pm/search?q=`, with a `ModuleSearchAnswer`: ranked hits,
 * already gated and filtered to what the person may see. The palette asks each
 * provider of each module the workspace holds. This map repeats the manifests' providers because the palette sits above every
 * page and the manifests are too heavy for its bundle;
 * `tests/unit/module-search-providers.test.ts` holds the two equal.
 */
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import type { GrantedModuleId } from '@/lib/modules/gate';

/** Each module's providers, as its manifest names them. */
export const MODULE_SEARCH_PROVIDERS: Partial<Record<GrantedModuleId, readonly string[]>> = {
    CRM: ['crm.search.palette'],
    PM: ['pm.search', 'pm.search.pages', 'pm.search.files', 'pm.search.page-files'],
};

/**
 * The key without which none of a module's providers answers. The palette asks
 * on every pause in the typing, and a refusal is written to the audit trail, so
 * it never asks for somebody who is sure to be refused (an auditor without CRM).
 */
const MODULE_SEARCH_KEY: Partial<Record<GrantedModuleId, string>> = { CRM: 'crm.view', PM: 'pm.view' };

/** Of the modules a person holds, those whose search answers them. */
export function modulesSearchedBy(held: readonly GrantedModuleId[], permissions: unknown): GrantedModuleId[] {
    return held.filter((module) => {
        const key = MODULE_SEARCH_KEY[module];
        return key !== undefined && holdsDottedKey(permissions, key);
    });
}

/** The API path under `/api/t/<slug>/` a provider answers on. */
export const moduleSearchPath = (provider: string): string => provider.replaceAll('.', '/');

export interface ModuleSearchHit {
    /** The module's own kind (`workItem`); `commandPalette.moduleKinds.<module>.<type>` names it. */
    type: string;
    id: string;
    title: string;
    subtitle: string | null;
    href: string;
    /** Where it matched; `commandPalette.matchedIn.<source>` says so for a text's hit. */
    matchedIn: string;
    /** A short window of the matched text; rendered as text. */
    snippet: string | null;
}

export interface ModuleSearchAnswer {
    hits: ModuleSearchHit[];
    meta: {
        /** More texts matched than the module ranks: the most recent ones were searched. */
        contentMatchesBounded?: boolean;
    };
}
