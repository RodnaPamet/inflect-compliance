/**
 * What an API key may hold in the PM module (Islestone module A37; Islestone's
 * `src/lib/api-keys/scopes.ts`, same licensor; its owner decisions 645, 647 and
 * 648; the module map's decisions 823 and 824).
 *
 * The keys are the Platform's (`TenantApiKey`, `iflk_`). A key reaches the
 * module's paths at ONE place, the public API under `pm/v1`, and an agent's key
 * not even there: it reads through the agent tools at `/api/mcp`
 * (`../agent-tools.ts`), with the two scopes that read
 * (`agentMayHoldModuleScope`). Either way it needs a scope of
 * the module's own closed list: there is no `pm:*`, and `*` (every Platform
 * domain) carries none of them, so no key issued before this module existed
 * gained anything the day it arrived.
 *
 * A module scope never says what a key may do on its own. It names a set of
 * module keys, and the key holds those of them its CREATOR's role in the module
 * holds at that moment (`src/lib/auth/api-key-modules.ts`): a narrowed role
 * narrows every key the person made, and a member who left holds none.
 *
 * What a scope may never reach: the module's configuration (`pm_admin`), its
 * integrations and automations (a key never configures egress), and what is a
 * person's own (their time, time off, Inbox, review answers).
 * `tests/unit/pm/api-key-scopes.test.ts` holds that.
 *
 * Part of the module's CONTRACT: pure data, client-safe (the Platform's API keys
 * page reads it), and it imports nothing of the module's internals.
 */
import { PM_PERMISSION_SCHEMA, type PmPermissionDomain } from './roles';

/** The module's public API, under `/api/t/<slug>/` (decision 823): the only module path a key reaches. */
export const PM_KEY_API_ROOT = 'pm/v1';

/** The scopes, in the order the form lists them. */
export const PM_API_KEY_SCOPES = ['pm:read', 'pm_work_items:read', 'pm_work_items:write', 'pm_comments:write', 'pm_work_items:delete'] as const;

export type PmApiKeyScope = (typeof PM_API_KEY_SCOPES)[number];

/** A set of the module's keys: a domain and its actions. */
export type PmKeySet = { readonly [D in PmPermissionDomain]?: readonly (typeof PM_PERMISSION_SCHEMA)[D][number][] };

/**
 * Each scope's module keys (Islestone's decision 647). `pm:read` reads the
 * module's configuration: projects with their milestones and custom fields,
 * teams and their statuses, types, labels, cycles and members (Islestone's
 * `workspace:read`). `pm_work_items:read` reads work items with their
 * relations, links and comments. Every scope also carries `pm.view`, which the
 * route that names the calling key asks.
 */
export const PM_API_KEY_SCOPE_KEYS: Readonly<Record<PmApiKeyScope, PmKeySet>> = {
    'pm:read': { pm: ['view'], pm_projects: ['view'], pm_cycles: ['view'] },
    'pm_work_items:read': { pm: ['view'], pm_work_items: ['view'] },
    'pm_work_items:write': { pm: ['view'], pm_work_items: ['view', 'create', 'edit', 'assign'] },
    'pm_comments:write': { pm: ['view'], pm_work_items: ['view', 'comment'] },
    'pm_work_items:delete': { pm: ['view'], pm_work_items: ['view', 'delete'] },
};

/** Projects a key may be limited to, at most (Islestone's decision 648). */
export const PM_API_KEY_PROJECTS_MAX = 50;

export function isPmApiKeyScope(value: string): value is PmApiKeyScope {
    return (PM_API_KEY_SCOPES as readonly string[]).includes(value);
}
