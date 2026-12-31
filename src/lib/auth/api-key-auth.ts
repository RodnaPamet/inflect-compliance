/**
 * API Key Authentication — Machine-to-Machine Auth
 *
 * Provides:
 *   - Key generation (cryptographically random, prefixed for identification)
 *   - Hash-only storage (SHA-256, plaintext shown once at creation)
 *   - Bearer token verification against stored hash
 *   - Expiry and revocation enforcement
 *   - Last-used tracking (async, non-blocking)
 *   - Scope-based authorization (maps to PermissionSet resource:action)
 *   - RequestContext construction for downstream authorization
 *
 * Key format: "iflk_" + 48 random hex chars (total 53 chars)
 * Storage: SHA-256(full key) — deterministic, fast, collision-resistant
 *
 * Scope format: "resource:action" (e.g. "controls:read", "evidence:write")
 * Special scopes:
 *   - "*" = full access (all resources, all actions)
 *   - "resource:*" = all actions on a resource
 *
 * SECURITY NOTES:
 *   - Plaintext key is returned ONLY at creation time, never stored.
 *   - SHA-256 is suitable for API key hashing (keys have high entropy,
 *     unlike passwords which need bcrypt/argon2).
 *   - Expired and revoked keys are rejected immediately.
 *   - lastUsedAt updates are fire-and-forget to avoid auth latency.
 *   - Scope enforcement is mandatory for API-key-authenticated requests.
 *
 * @module auth/api-key-auth
 */
import crypto from 'crypto';
import prisma from '@/lib/prisma';
import { getPermissionsForRole, withHeldModules, type PermissionSet } from '@/lib/permissions';
import { computePermissions, type Permissions } from '@/lib/tenant-context';
import { forbidden } from '@/lib/errors/types';
import { layerOfKeyScope, moduleKeyScopes } from '@/lib/modules/role-layers';
import { readModuleAccess, readableModulesOf, type WorkspaceModuleAccess } from '@/lib/server/module-grants.server';
import { resolveApiKeyModuleAuthority } from '@/lib/auth/api-key-modules';
import type { RequestContext } from '@/app-layer/types';
import {
    PrincipalUnresolvedError,
    resolveAgentAuthority,
    auditPrincipalUnresolved,
} from '@/lib/agentic/agent-authority';
import type { TenantApiKey, Tenant, Role } from '@prisma/client';

// ─── Constants ───

/** Prefix for all API keys — enables quick visual identification */
export const API_KEY_PREFIX = 'iflk_';

/** Length of random hex portion (48 hex = 24 bytes of entropy) */
const KEY_RANDOM_LENGTH = 48;

/** Number of prefix chars stored for key identification (e.g. "iflk_a1b2") */
const KEY_PREFIX_DISPLAY_LENGTH = 8;

// ─── Scope Definitions ───

/**
 * Mapping from scope action keywords to PermissionSet action names.
 *
 * Scopes use simplified verbs:
 *   - "read"  → maps to "view" (and "download", "export" where applicable)
 *   - "write" → maps to "create", "edit", "upload", "assign", etc.
 *   - "admin" → maps to "manage", "approve", "freeze", etc.
 *
 * This keeps the scope vocabulary small and M2M-friendly while mapping
 * to the full PermissionSet internally.
 *
 * ─── Domain coverage is a DECISION, not bookkeeping (#2225) ─────────
 *
 * Every domain in `PERMISSION_SCHEMA` must appear here. The grouping
 * of actions into read / write / admin is editorial and cannot be
 * derived, so it is not — but the COVERAGE is asserted, by
 * `tests/unit/api-key-management.test.ts`: adding a domain to
 * `PermissionSet` without deciding its scope shape fails that test.
 *
 * `assets` / `personnel` / `incidents` were absent until #2225, which
 * meant the only way to give an API key access to those domains was
 * `*` — a full-ADMIN grant. Adding them is purely additive: nothing
 * that was a valid scope stops being one, and `scopesToPermissions`
 * builds its skeleton from `getPermissionsForRole('READER')` rather
 * than from this map, so an existing key's resolved permissions are
 * byte-identical unless it names one of the new scopes.
 *
 * `personnel.manage` and `incidents.manage` sit under `admin`, not
 * `write`, because `PermissionSet` documents both as privileged
 * OWNER/ADMIN actions rather than ordinary editor writes (filing a
 * regulatory notification is not "editing an incident"). That mirrors
 * `policies.approve`. `audits` groups its `manage`/`freeze`/`share`
 * under `write` and is deliberately left alone — regrouping it would
 * silently change what an already-issued `audits:write` key resolves
 * to, which is a behaviour break, not a tidy-up.
 *
 * Some ACTIONS are deliberately unreachable by any NAMED scope:
 * `admin.tenant_lifecycle`, `admin.owner_management`,
 * `admin.agent_registry`, `admin.agent_tool_exposure`,
 * `admin.agent_policy_card`, `admin.agent_kill_switch`,
 * `admin.compliance_dsar_*` and `reports.schedule_external`. Deleting
 * the tenant, rotating the DEK, managing OWNERs, deciding which agents
 * may act and what they may reach, moving DSARs, and aiming a standing
 * report feed off-tenant are not things a bearer token should be able
 * to do.
 *
 * NOT EVEN `*`, for FOUR of those six. This paragraph used to end "a
 * `*` key still reaches them, and that is the one grant an operator
 * has to make consciously", which is false: `*` resolves below to
 * ADMIN, and ADMIN denies `tenant_lifecycle` and `owner_management`
 * explicitly (`permissions.ts` — OWNER is the only role that carries
 * them). The error was safe in direction — it overstated what a key
 * grants — but it described the security model wrongly, and automation
 * planned against it earns a 403.
 *
 * The two agent-governance flags are denied to `*` EXPLICITLY, at the
 * branch below, because ADMIN does hold them: a `*` key carried by an
 * agent could otherwise activate its own registration and grant itself
 * every MCP tool, and an allowlist its subject can widen is not an
 * allowlist. `compliance_dsar_*` and `reports.schedule_external` are
 * the remaining two, and `*` DOES reach them — they are privileged
 * operations on data, not authority over which principals may act.
 *
 * `admin.agent_registry_view` (#3710) is the opposite case: a NAMED scope
 * reaches it (`admin:agent_registry_view`) and NO wildcard does, `*` and
 * `admin:*` alike (`WILDCARD_EXCLUDED_ACTIONS`). See that constant for why.
 *
 * Pinned by the `*` cases in `tests/unit/api-key-management.test.ts`,
 * which assert the denials rather than only that `*` equals ADMIN — a
 * shape assertion that stayed green all the while this comment said
 * the opposite.
 */
const SCOPE_ACTION_MAP: Record<string, Record<string, string[]>> = {
    controls:   { read: ['view'], write: ['create', 'edit'] },
    evidence:   { read: ['view', 'download'], write: ['upload', 'edit'] },
    policies:   { read: ['view'], write: ['create', 'edit'], admin: ['approve'] },
    tasks:      { read: ['view'], write: ['create', 'edit', 'assign'] },
    risks:      { read: ['view'], write: ['create', 'edit'] },
    assets:     { read: ['view'], write: ['create', 'edit'] },
    vendors:    { read: ['view'], write: ['create', 'edit'] },
    // #4535 — the same two groups as the neighbouring registers. Keys that
    // existed before the domain were migrated to the scopes reproducing what
    // the coarse tier gave them (`findings:read` for every live non-`*` key,
    // `findings:write` for one with a write scope).
    findings:   { read: ['view'], write: ['create', 'edit'] },
    // Comments (#6037). Only `write`: posting a comment, or editing or
    // removing the key's own. Reading a thread takes the ITEM's view key, so
    // there is no `comments:read`, and no named scope carries `moderate`
    // (removing anybody's comment), which only `*` reaches, as ADMIN does.
    comments:   { write: ['create'] },
    tests:      { read: ['view'], write: ['create', 'execute'] },
    incidents:  { read: ['view'], admin: ['manage'] },
    personnel:  { read: ['view'], admin: ['manage'] },
    // Access reviews (Step 5a). The groups MIRROR the role grants rather than
    // guessing at them: `decide` is the reviewer's own action and
    // `PermissionSet` gives it to every role, so it belongs with `write`;
    // `create` and `close` reproduce `assertCanAdmin` (OWNER + ADMIN), and
    // `close` is the verb that executes REVOKE against live memberships and
    // seals the evidence PDF — the most privileged thing on this surface.
    //
    // Folding `close` into `write` would hand every key that can record a
    // verdict the power to execute the revocations, which is the
    // authority-arriving-by-accident shape the `admin.external_tools` note
    // below is also about.
    access_reviews: { read: ['view'], write: ['decide'], admin: ['create', 'close'] },
    // Legacy reconciliation (Step 4b). Same principle as the entry above —
    // the groups MIRROR the role grants. `confirm` is OWNER+ADMIN only, so it
    // is `admin` and there is deliberately NO `write` group: there is no
    // middle action here to put in one.
    //
    // A machine may READ the queue — export it, feed a dashboard, count what is
    // outstanding. Whether a machine should CONFIRM is a different question and
    // the answer is behind the same gate as a human admin, not a weaker one: a
    // confirmation attaches an account to a named person and the result is
    // acted on automatically from then on. An unattended key doing that is the
    // shape recertification exists to detect.
    identity_reconciliation: { read: ['view'], admin: ['confirm'] },
    // No `read` group on `continuity`: `PermissionSet` gives it a single
    // `edit` action and no `view`, so there is no flag a read scope could
    // set, and `continuity:read` is deliberately not a valid scope rather
    // than a valid scope that resolves to nothing.
    continuity: { write: ['edit'] },
    // `processes` has the same single `edit` action, but it DOES carry a
    // `read` group, and that group is empty, like the `mcp` capability scopes
    // below (#5053, owner decision 2026-11-11). It is the resource scope the
    // propose-not-commit tool for process maps requires, and a propose tool's
    // resource scope is a `read` (`McpProposeTool.resourceScope.action`): a
    // propose key must never carry `processes:write`, which would let it
    // overwrite maps directly over REST. So `processes:read` sets no
    // `PermissionSet` flag and reaches no REST route; it only lets a key name
    // the domain to the MCP boundary. Every key minted before it resolves to
    // exactly the permissions it resolved to before.
    processes:  { read: [], write: ['edit'] },
    frameworks: { read: ['view'], write: ['install'] },
    // `workpaper_view` (#3749) is its own action, named-only like
    // `admin:agent_registry_view` (`WILDCARD_EXCLUDED_ACTIONS` below): it is how
    // the auditor agent's key reads a period's workpapers, and a key reads those
    // only when somebody minted it for that purpose. It maps to the view key
    // alone, never to `manage`, so the key can manage, freeze and share nothing.
    audits:     { read: ['view'], write: ['manage', 'freeze', 'share'], workpaper_view: ['workpaper_view'] },
    reports:    { read: ['view'], write: ['export'] },
    // Agent memory (Step 4). `read` is `recall` alone: a key run by an agent
    // reads back its own agent's memories in a run. No group carries `view` or
    // `manage`: reading and removing memories is a person's act on the
    // register. Wildcards carry `recall` too (owner decision, 2026-12-20).
    agent_memory: { read: ['recall'] },
    // CRM (Inflect Business P03). The groups mirror the role grants: `write`
    // is a seller's work (EDITOR), `admin` the manager's (OWNER, ADMIN):
    // assigning leads and owners, importing, intake forms. Every key here is
    // switched off where the workspace does not hold CRM (`withHeldModules`).
    // `quotes_approve` (P06.2) is in no group: a commercial approval is a
    // person's act, and the quote decision usecase refuses a key whatever it
    // holds, so no named scope carries it. `finance_review` (P06.3b) is in
    // no group either: reading the finance queue and releasing a held entry
    // is finance's own review, and those usecases refuse a key. Nor is
    // `mail_review` (P08.2): private mail is read by a named person only.
    // Nor is `campaigns_manage` (P09): a marketer prepares and reviews an
    // audience in person, and the marketing usecases refuse a key. Nor is
    // `campaigns_approve` (P09.2): approving a campaign is a person's act.
    // Nor is `fulfilment` (P10.3): issuing a delivery note is a person's act.
    crm:        { read: ['view'], write: ['leads_manage', 'accounts_manage', 'deals_manage'], admin: ['team_manage', 'import', 'forms_manage'] },
    // ERP's books (Inflect Business P14). `read` reads the master records,
    // books and the filing register; `write` keeps the master records (an
    // import client). Keeping the books, approving and the НАП authority
    // register are a person's acts: `accounting_manage`,
    // `accounting_approve` and `filings_manage` are in no group, and their
    // usecases refuse a key whatever it holds.
    erp_accounting: { read: ['view'], write: ['records_manage'] },
    // ERP's stockroom (P25). `write` is stock work and buying, `admin`
    // the master data and settings. `approve` is in no group: approving a correction, an
    // order over its limits or a warehouse's activation is a person's act.
    // `sales` is in none either: a sales order is a price agreed with a
    // customer, and a person writes and confirms it (P25.3e).
    erp_inventory: { read: ['view'], write: ['warehouse', 'purchasing'], admin: ['manage'] },
    // ERP's employment records (`erp_hr`, Inflect Business P22) are in no
    // group at all: every one of their usecases is a person's act.
    // `external_tools` is its OWN action, not part of `write`. The permission
    // it carries decides whether this credential may leave the tenant at all —
    // folding it into `admin:write` would hand every key that can edit tenant
    // settings, SSO or SCIM the ability to egress data to a third party, which
    // is a different kind of authority arriving by accident.
    //
    // It is deliberately NOT subtracted from the `*` branch below, unlike the
    // four agent-governance flags. Their subtraction is about SELF-MODIFICATION
    // — a credential that could grant itself tools or rewrite its own card. This
    // one is the agent ACTING, which is precisely what a bearer token is for,
    // and holding it confers no power to widen it.
    //
    // `harness_ingest` is its own action for the same kind of reason: it is
    // what a harness SCANNER's key carries (#3665), and a scanner that could
    // also edit tenant settings would be a scanner nobody should run. It only
    // lets a key submit a report; a report counts only when signed by a key the
    // tenant registered for that scanner, which takes `agent_registry`.
    //
    // `integrations_ingest` is its twin for the second report the scanner
    // signs, `scanent-integrations/1` (the third-party applications a
    // directory has granted access to), and its own action by owner decision:
    // a key minted to post agent reports does not post application reports,
    // nor the other way round. Same verification, same registered signing key.
    // `agent_rules_ingest` is the third report's, `scanent-agent-rules/1` (what
    // static rules found in the MCP tool definitions the scanner read), and its
    // own action for the same reason. `agent_probes_ingest` is a prober's,
    // `scanent-probes/1` or `/2` (what a run of attacker probes made agents do), and
    // its own action for that reason too: a prober's key posts nothing else.
    //
    // `agent_registry_view` (#3710) is its own action too, and the only one
    // here a WILDCARD does not reach (`WILDCARD_EXCLUDED_ACTIONS` below): it is
    // how an agent's key reads the agent inventory — the register and the
    // harness scans, `DiscoveredAgent.ownerRef` among them — and a key reads
    // that only when somebody minted it for that purpose. It maps to the view
    // key alone, never to `agent_registry`.
    admin:      { read: ['view'], write: ['manage', 'members', 'sso', 'scim'], external_tools: ['agent_external_tools'], harness_ingest: ['agent_harness_ingest'], integrations_ingest: ['integrations_ingest'], agent_rules_ingest: ['agent_rules_ingest'], agent_probes_ingest: ['agent_probes_ingest'], agent_registry_view: ['agent_registry_view'] },
    // MCP capability gate (Epic MCP). These are CAPABILITY scopes, not
    // resource permissions — they deliberately map to NO PermissionSet flags
    // (empty action arrays). `mcp:read` gates access to the read-only MCP tool
    // surface (Phase 1); `mcp:propose` gates the strictly-more-privileged
    // propose-not-commit write tools (Phase 3). There is intentionally NO
    // `mcp:write` / write-direct scope — every MCP write is a human-approved
    // proposal, never a direct mutation. A key still needs the underlying
    // RESOURCE scope (e.g. `risks:read`) for a given tool: `mcp:read` is the
    // "may talk to MCP at all" gate, resource scopes gate individual tools.
    mcp:        { read: [], propose: [], orchestrate: [] },
};

/**
 * Action groups that only their OWN NAME grants — neither `*` nor
 * `<resource>:*` reaches them (#3710).
 *
 * `admin:agent_registry_view` was the first member, and `audits:workpaper_view`
 * (#3749) the second, for the same reason: it lets a credential read the
 * auditor agent's workpapers, which list exceptions about named people's
 * access. A wildcard grants every action
 * on a resource "including ones added later", and that is acceptable for an
 * ordinary action because the operator who minted the wildcard chose breadth.
 * This one is not ordinary breadth: it lets a credential read the agent
 * inventory, owner references included, and the data protection impact
 * assessment names its reader as a model holding a key minted for that read.
 * Letting every `*` and `admin:*` key already issued pick it up on deploy would
 * widen credentials nobody re-examined, so the change is additive for every key
 * that exists: each resolves to exactly the permissions it resolved to before.
 *
 * Read-only by construction: `tests/unit/agent-registry-view-key.test.ts`
 * asserts every action this list names maps only to a `_view` flag.
 */
export const WILDCARD_EXCLUDED_ACTIONS: Readonly<Record<string, readonly string[]>> = {
    admin: ['agent_registry_view'],
    audits: ['workpaper_view'],
};

/**
 * The resource-scope ACTIONS a credential check may name. The three verbs, plus
 * the named groups an MCP read tool may require instead of `read`:
 * `agent_registry_view`, whose resource's `read` group is `admin.view`, the
 * admin console, which `get_discovered_agent` has no business demanding;
 * `harness_ingest` (#3686, owner decision 3), the scope a harness scanner's key
 * carries, which `get_harness_register` requires so the scanner reads the
 * register with the key it already holds and nothing wider; and
 * `workpaper_view` (#3749), because `audits:read` does not reach a workpaper and
 * `audits:write` would let the key manage, freeze and share audits; and
 * `external_tools` (#4485), the action an external tool on `/api/mcp` requires,
 * so the scope the funnel checks is the one that carries the permission.
 */
export type ScopeCheckAction =
    | 'read'
    | 'write'
    | 'admin'
    | 'agent_registry_view'
    | 'harness_ingest'
    | 'workpaper_view'
    | 'external_tools';

/**
 * All valid scope strings that can be assigned to an API key.
 *
 * A role-layered module's scopes (PM's, Islestone module A37) are its own
 * closed list, with no wildcard: `*` and `<resource>:*` are the Platform's and
 * carry none of a layered module's keys. What one gives is decided when the key
 * is verified, narrowed by its creator's role in the module
 * (`src/lib/auth/api-key-modules.ts`); `scopesToPermissions` leaves every
 * layered domain false.
 */
export const VALID_SCOPES: string[] = [
    '*', // full access
    ...Object.entries(SCOPE_ACTION_MAP).flatMap(([resource, actions]) => [
        `${resource}:*`,
        ...Object.keys(actions).map(action => `${resource}:${action}`),
    ]),
    ...moduleKeyScopes(),
];

/**
 * Validates an array of scope strings.
 * Returns error messages for invalid scopes.
 */
export function validateScopes(scopes: unknown): string[] {
    if (!Array.isArray(scopes)) return ['Scopes must be an array'];
    if (scopes.length === 0) return ['At least one scope is required'];

    const errors: string[] = [];
    for (const scope of scopes) {
        if (typeof scope !== 'string') {
            errors.push(`Invalid scope type: ${typeof scope}`);
            continue;
        }
        if (!VALID_SCOPES.includes(scope)) {
            errors.push(`Invalid scope: "${scope}". Valid scopes: ${VALID_SCOPES.join(', ')}`);
        }
    }
    return errors;
}

/**
 * A READ-CLASS action group: `read`, or a named `*_view` group
 * (`admin:agent_registry_view`, `audits:workpaper_view`). What such a group
 * grants is a permission to look, and a coarse tier raised from it would let a
 * look-only key pass the `assertCanWrite` / `assertCanAdmin` behind a route
 * gated on a view key (#5306; see `raiseApiKeyCoarseTier`).
 */
export function isReadClassScopeGroup(group: string): boolean {
    return group === 'read' || group.endsWith('_view');
}

/**
 * Convert an array of scope strings into a PermissionSet.
 * Used to build appPermissions for API-key-authenticated contexts.
 *
 * `readClassGroups: 'exclude'` answers a narrower question: which of these
 * permissions do the scopes grant through a group that is NOT read-class
 * (`isReadClassScopeGroup`)? Only the per-request coarse raise asks it. It
 * also skips the `*` shortcut, whose holder already sits at ADMIN, the top of
 * what any scope can reach, so it has nothing to raise.
 */
export function scopesToPermissions(
    scopes: string[],
    opts: { readClassGroups?: 'include' | 'exclude' } = {},
): PermissionSet {
    const excludeReadClass = opts.readClassGroups === 'exclude';
    // Start with all-false
    const base = getPermissionsForRole('READER');
    const result: Record<string, Record<string, boolean>> = {};
    for (const [resource, actions] of Object.entries(base)) {
        result[resource] = {};
        for (const action of Object.keys(actions as Record<string, boolean>)) {
            result[resource][action] = false;
        }
    }

    // Full access shortcut — ADMIN, MINUS the agent-governance flags.
    //
    // The two subtractions are the point of the branch, not a detail of it.
    // `admin.agent_registry` decides which autonomous agents may act at all;
    // `admin.agent_tool_exposure` decides what each of them may reach, and it is
    // the list `/api/mcp` refuses a tool against; `admin.agent_policy_card`
    // decides the versioned runtime policy that narrows all of it further. A `*`
    // key held BY an agent that could set any of the three would make all three
    // self-modifiable: the credential could activate its own registration, grant
    // itself every tool, and then widen its own card's autonomy rung and action
    // budgets to match. A deny-by-default allowlist a caller can widen is not an
    // allowlist, and a policy its own subject can rewrite is not a policy. So
    // they join `tenant_lifecycle` and `owner_management` — actions that need a
    // real session and that no bearer token, however scoped, performs.
    //
    // Asymmetric with `compliance_dsar_manage` and `reports.schedule_external`,
    // which `*` DOES grant, and deliberately: those are ordinary privileged
    // operations on data. These two are authority over the principals
    // themselves, which is a different kind of thing to hand a token.
    if (!excludeReadClass && scopes.includes('*')) {
        // Resolved ONCE, rather than calling the role resolver a second time
        // for the nested spread. Two calls built two identical objects for no
        // reason, and the duplicated call site also made
        // `enterprise-identity-epic.test.ts`'s whole-file assertion about this
        // branch satisfiable by either of them — a Class D ambiguity that a
        // source diff touching no test had introduced.
        const adminPermissions = getPermissionsForRole('ADMIN');
        return {
            ...adminPermissions,
            // Named-only, as `agent_registry_view` below: a `*` key keeps the
            // workpaper read it already had through `audits.manage`, and gains
            // no new key on the deploy that added this one (#3749).
            audits: { ...adminPermissions.audits, workpaper_view: false },
            // `recall` only (owner decision, 2026-12-20): reading and removing
            // an agent's memories is a person's act, and no `*` key issued
            // before the domain existed could read them.
            agent_memory: { recall: true, view: false, manage: false },
            admin: {
                ...adminPermissions.admin,
                agent_registry: false,
                // NOT self-modification, unlike its neighbours: the view key
                // writes nothing. It is subtracted because every `*` key already
                // issued would otherwise start reading the agent inventory —
                // owner references included — on the deploy that added it, and
                // nobody minting those keys decided that. A key reads the
                // inventory through `admin:agent_registry_view`, by name
                // (`WILDCARD_EXCLUDED_ACTIONS`).
                agent_registry_view: false,
                agent_tool_exposure: false,
                agent_policy_card: false,
                // And the STOP switch, for the sharpest version of the same
                // argument. A `*` key carried by an agent that could lift its
                // own kill switch is an agent that cannot be stopped — the one
                // authority in this block whose failure has no other backstop.
                // Subtracting it costs nothing: an operator pulling a kill is at
                // a keyboard, not holding a bearer token.
                agent_kill_switch: false,
                // And what an agent may be TAUGHT (#3680). A `*` key carried by
                // an agent that could author and approve skill text could write
                // its own instructions; ADMIN holds the key, so it is
                // subtracted here rather than merely absent.
                agent_skill_review: false,
                // And its authoring half (#3778), for the same reason: an agent
                // that could write skill text could teach itself.
                agent_skill_author: false,
            },
        };
    }

    for (const scope of scopes) {
        const [resource, action] = scope.split(':');

        if (!(resource in SCOPE_ACTION_MAP)) continue;

        if (action === '*') {
            // All actions on this resource — except the ones only their own
            // name grants (`WILDCARD_EXCLUDED_ACTIONS`).
            const excluded = WILDCARD_EXCLUDED_ACTIONS[resource] ?? [];
            for (const [group, permActions] of Object.entries(SCOPE_ACTION_MAP[resource])) {
                if (excluded.includes(group)) continue;
                if (excludeReadClass && isReadClassScopeGroup(group)) continue;
                for (const permAction of permActions) {
                    if (permAction in result[resource]) {
                        result[resource][permAction] = true;
                    }
                }
            }
        } else if (action in SCOPE_ACTION_MAP[resource] && !(excludeReadClass && isReadClassScopeGroup(action))) {
            // Specific action group
            const permActions = SCOPE_ACTION_MAP[resource][action];
            for (const permAction of permActions) {
                if (permAction in result[resource]) {
                    result[resource][permAction] = true;
                }
            }
        }
    }

    return result as PermissionSet;
}

/**
 * The authority a key's SCOPES alone confer: the coarse role they imply, the
 * flags that follow from it, and the granular set they map to.
 *
 * Extracted from `finaliseApiKeyAuth` so a second reader cannot drift from it
 * (#4386). The workflow-run worker rebuilds a queued run's context and has to
 * narrow it by the key the run was started with; deriving the role there from a
 * copy of these three lines is how two answers to "what may this key do" come
 * to exist.
 *
 * Scopes ALONE. An agent-bound key is narrowed further by its principal, and a
 * job is narrowed by the initiator's membership — both at their own call sites,
 * because neither term is knowable from a scope list.
 *
 * The role is the key's BASELINE coarse tier, kept as it is (#5306, owner
 * decision 2026-11-14): `admin:*` still reads EDITOR here. Behind a route's
 * `requirePermission(<key>)` the tier is raised for that request alone to the
 * lowest built-in role holding the key (`raiseApiKeyCoarseTier` in
 * `src/lib/security/api-key-coarse-raise.ts`); do not raise it here, where it
 * would reach every coarse-only route.
 */
export function keyAuthorityFromScopes(scopes: string[]): {
    role: Role;
    permissions: Permissions;
    appPermissions: PermissionSet;
} {
    const hasAdminScope = scopes.includes('*') || scopes.includes('admin:write');
    // A layered module's scope says nothing about the Platform's coarse tier:
    // its write scope writes the module's records, by the module's own keys.
    const hasWriteScope = scopes.some((s) => layerOfKeyScope(s) === null && (s.endsWith(':write') || s.endsWith(':*') || s === '*'));
    const role: Role = hasAdminScope ? 'ADMIN' : hasWriteScope ? 'EDITOR' : 'READER';
    return { role, permissions: computePermissions(role), appPermissions: scopesToPermissions(scopes) };
}

/**
 * Enforce API key scopes on a request context.
 *
 * Call this in any endpoint that may receive API-key-authenticated requests.
 * Checks whether the API key's scopes grant access to the requested
 * resource and action. Throws 403 if not.
 *
 * For session-authenticated requests (no apiKeyId), this is a no-op.
 *
 * @param ctx - Request context (may or may not be API-key-authenticated)
 * @param resource - The resource being accessed (e.g. "controls")
 * @param action - The action being performed ("read" | "write" | "admin")
 */
export function enforceApiKeyScope(
    ctx: RequestContext,
    resource: string,
    action: ScopeCheckAction,
): void {
    // Not an API key request — skip scope enforcement (user auth handles permissions)
    if (!ctx.apiKeyId || !ctx.apiKeyScopes) return;

    const scopes = ctx.apiKeyScopes;

    // An action only its own name grants: no wildcard satisfies it, so the
    // credential check agrees with `scopesToPermissions` about the same key.
    const namedOnly = (WILDCARD_EXCLUDED_ACTIONS[resource] ?? []).includes(action);

    // Full access
    if (!namedOnly && scopes.includes('*')) return;

    // Resource wildcard
    if (!namedOnly && scopes.includes(`${resource}:*`)) return;

    // Specific scope
    if (scopes.includes(`${resource}:${action}`)) return;

    throw forbidden(
        `API key does not have scope "${resource}:${action}". ` +
        `Granted scopes: ${scopes.join(', ')}`
    );
}

// ─── Key Generation ───

/**
 * Generate a new API key.
 *
 * @returns Object with `plaintext` (show once), `keyHash`, and `keyPrefix`
 */
export function generateApiKey(): {
    plaintext: string;
    keyHash: string;
    keyPrefix: string;
} {
    const randomPart = crypto.randomBytes(KEY_RANDOM_LENGTH / 2).toString('hex');
    const plaintext = `${API_KEY_PREFIX}${randomPart}`;
    const keyHash = hashApiKey(plaintext);
    const keyPrefix = plaintext.slice(0, API_KEY_PREFIX.length + KEY_PREFIX_DISPLAY_LENGTH);

    return { plaintext, keyHash, keyPrefix };
}

/**
 * Hash an API key for storage/lookup using SHA-256.
 *
 * SHA-256 is appropriate here because API keys have high entropy
 * (24 bytes = 192 bits), unlike user passwords.
 */
export function hashApiKey(plaintext: string): string {
    return crypto.createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

// ─── Key Verification ───

export interface ApiKeyAuthResult {
    valid: true;
    apiKey: TenantApiKey & { tenant: Tenant };
    ctx: RequestContext;
    /** What `ctx`'s modules were made from, for the API gate of the same request. */
    moduleAccess?: WorkspaceModuleAccess;
}

export interface ApiKeyAuthError {
    valid: false;
    reason:
        | 'not_found'
        | 'expired'
        | 'revoked'
        | 'invalid_format'
        | 'tenant_deleted'
        /**
         * An agent-bound key whose human principal no longer resolves — removed
         * from the tenant, deactivated, or their role withdrawn. Distinct from
         * `revoked`, which is about the credential; this is about the person it
         * speaks for. Fails closed rather than falling back to the key's own
         * scopes, which is exactly the authority the narrowing exists to remove.
         */
        | 'principal_unresolved';
}

export type ApiKeyVerifyResult = ApiKeyAuthResult | ApiKeyAuthError;

/**
 * Verify a bearer token as an API key and build a RequestContext.
 *
 * @param bearerToken - The raw token from the Authorization header (without "Bearer " prefix)
 * @param clientIp - Optional IP for last-used tracking
 * @returns Verification result with RequestContext if valid
 */
export async function verifyApiKey(
    bearerToken: string,
    clientIp?: string | null,
): Promise<ApiKeyVerifyResult> {
    // Quick format check
    if (!bearerToken.startsWith(API_KEY_PREFIX)) {
        return { valid: false, reason: 'invalid_format' };
    }

    const keyHash = hashApiKey(bearerToken);

    // Look up by hash (unique index — fast)
    const apiKey = await prisma.tenantApiKey.findUnique({
        where: { keyHash },
        include: { tenant: true },
    });

    return finaliseApiKeyAuth(apiKey, clientIp);
}

/**
 * Resolve a key by its ID and run the IDENTICAL liveness checks + context build
 * `verifyApiKey` runs.
 *
 * Exists for the RFC 8693 exchanged token, which names its issuing key by id
 * rather than carrying it: the token is proof that the key was presented ONCE,
 * at exchange time, and this re-establishes what that key is authorised for now
 * — revocation, expiry, tenant liveness and scopes all re-read.
 *
 * Deliberately the same `finaliseApiKeyAuth` body rather than a second copy.
 * A parallel resolver here would be a second authentication path over the same
 * credential, free to drift from the first, which is the shape this whole epic
 * exists to remove.
 */
export async function resolveApiKeyById(
    apiKeyId: string,
    clientIp?: string | null,
): Promise<ApiKeyVerifyResult> {
    const apiKey = await prisma.tenantApiKey.findUnique({
        where: { id: apiKeyId },
        include: { tenant: true },
    });
    return finaliseApiKeyAuth(apiKey, clientIp);
}

/**
 * Why a queued job may not act on the key that started it: any reason a
 * request carrying the key would be refused, or the key belonging to another
 * tenant than the job.
 */
export type ApiKeyJobRefusal = ApiKeyAuthError['reason'] | 'other_tenant';

/**
 * Re-resolve, when a background job runs, the key the request that queued it
 * was made with (#4369).
 *
 * A request's key is checked when the request arrives; the job it queues runs
 * later, in the worker, with no token to present. This reads the key by id and
 * runs the SAME tail a request runs — revocation, expiry, a deleted tenant,
 * the scope-derived context and an agent-bound key's narrowing to its
 * principal — so a key revoked or expired while the job sat in the queue stops
 * the job, and the job holds no more than the key would on a request now.
 *
 * Two differences from a request, both because no client is calling:
 *   - the tenant binding is checked FIRST, before the shared tail, so a key of
 *     another tenant never has its agent principal resolved, nor a denial
 *     written, in that tenant on this job's behalf;
 *   - the key is not stamped as used. Its use was the request, which stamped
 *     it; there is no client IP to record, and this re-read is not a use.
 */
export async function resolveApiKeyForJob(input: {
    apiKeyId: string;
    tenantId: string;
}): Promise<ApiKeyAuthResult | { valid: false; reason: ApiKeyJobRefusal }> {
    const apiKey = await prisma.tenantApiKey.findUnique({
        where: { id: input.apiKeyId },
        include: { tenant: true },
    });
    if (apiKey && apiKey.tenantId !== input.tenantId) {
        return { valid: false, reason: 'other_tenant' };
    }
    return finaliseApiKeyAuth(apiKey, null, { recordUse: false });
}

/** The shared tail of every resolver: liveness, tracking, context. */
async function finaliseApiKeyAuth(
    apiKey: (TenantApiKey & { tenant: Tenant }) | null,
    clientIp?: string | null,
    options: { recordUse: boolean } = { recordUse: true },
): Promise<ApiKeyVerifyResult> {
    if (!apiKey) {
        return { valid: false, reason: 'not_found' };
    }

    // Check revocation
    if (apiKey.revokedAt) {
        return { valid: false, reason: 'revoked' };
    }

    // Check expiry
    if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
        return { valid: false, reason: 'expired' };
    }

    // Check the TENANT is still live.
    //
    // This path deliberately skips `resolveTenantContext`, which is where
    // `deletedAt` is otherwise enforced and which its own docstring calls
    // "the single authoritative gate". For a key caller it is not, so the
    // check has to be repeated here.
    //
    // `deleteTenantUnderOrg` soft-deletes a tenant and does NOT revoke its
    // `TenantApiKey` rows, so without this an offboarded customer's
    // integration key keeps reading and writing all 305 tenant routes
    // indefinitely — while that usecase's docstring says the tenant becomes
    // "inaccessible immediately, everywhere".
    if (apiKey.tenant?.deletedAt) {
        return { valid: false, reason: 'tenant_deleted' };
    }

    // Update lastUsedAt (fire-and-forget — don't block auth). Not for a job's
    // re-read of the key (`resolveApiKeyForJob`), which is not a use.
    if (options.recordUse) {
        updateLastUsed(apiKey.id, clientIp).catch(() => {
            // Swallow errors — tracking failure must not break auth
        });
    }

    // Parse scopes from stored JSON
    const scopes = Array.isArray(apiKey.scopes) ? (apiKey.scopes as string[]) : [];

    const { role, appPermissions: scopedPermissions } = keyAuthorityFromScopes(scopes);
    // The modules the key's workspace holds (Inflect Business P02.2a), and
    // every key of a module it does not hold switched off (P02.2b), as for a
    // session. No query unless the release flag names the workspace.
    // A module held read-only (P12.1b) keeps only its read keys. A module
    // bought by the seat is the key creator's only while they hold a seat
    // (P12.1c): a key never carries a module its principal could not use.
    const moduleAccess = await readModuleAccess(apiKey.tenant, { userId: apiKey.createdById });
    const heldModules = readableModulesOf(moduleAccess);

    const scopeCtx: RequestContext = {
        requestId: crypto.randomUUID(),
        userId: apiKey.createdById,
        tenantId: apiKey.tenantId,
        tenantSlug: apiKey.tenant.slug,
        role,
        permissions: computePermissions(role),
        appPermissions: withHeldModules(scopedPermissions, heldModules, moduleAccess.readOnly),
        apiKeyId: apiKey.id,
        apiKeyScopes: scopes,
        // A credential acted, not the person who created it. Without this,
        // `logEvent` writes the default 'USER' and the hash-chained trail claims
        // the key's creator did, by hand, every write the key makes (#5786).
        actorType: 'API_KEY',
        // The agent principal this credential speaks for, when it speaks for
        // one. Left UNSET rather than null when the key names no agent, so a
        // consumer that forgets to handle it gets `undefined` and not a value
        // that looks deliberate.
        ...(apiKey.agentId ? { agentId: apiKey.agentId } : {}),
        // The key's own autonomy narrowing. Carried as `null` when the column is
        // null — unlike `agentId` above, because here the null has a MEANING
        // ("no key-level narrowing") that a consumer should see rather than have
        // to infer from an absent property.
        apiKeyMaxAutonomy: apiKey.maxAutonomyLevel ?? null,
        // Set only when true, so a context built before the column existed and a
        // key that does not require the exchange read the same (#5004).
        ...(apiKey.requiresTokenExchange ? { apiKeyRequiresTokenExchange: true } : {}),
        // As a session's context carries them, so a key at REST, at `/api/mcp`
        // or in a job it started sees a module's tasks only while the
        // workspace holds the module.
        heldModules,
        ...(moduleAccess.readOnly.length > 0 ? { readOnlyModules: moduleAccess.readOnly } : {}),
    };

    // A role-layered module's keys (Islestone module A37): the module keys the
    // scopes name, as far as the creator's role in the module holds them now,
    // and the module's own limit on this key. No query for a key naming none.
    const inModules = await resolveApiKeyModuleAuthority(scopeCtx, scopes);
    const ctx: RequestContext =
        Object.keys(inModules.domains).length === 0
            ? scopeCtx
            : {
                  ...scopeCtx,
                  appPermissions: withHeldModules(
                      { ...scopedPermissions, ...inModules.domains } as PermissionSet,
                      heldModules,
                      moduleAccess.readOnly,
                  ),
                  moduleRoles: inModules.moduleRoles,
                  apiKeyModuleLimits: inModules.limits,
              };

    // ── Narrow an AGENT-BOUND credential to its principal, HERE ──────────
    //
    // Everything above derives authority from the KEY'S SCOPES alone. For an
    // agent-bound key that is the confused deputy in its textbook form: the
    // credential carries ambient authority the human who created it does not
    // have, so the agent acts beyond its principal.
    //
    // This was closed at the MCP door only. `resolveAgentAuthority` had exactly
    // one caller — `buildMcpInvocation` — while `iflk_` bearers are admitted at
    // `/api/t/**` too (#2224). Measured on this branch before the fix: one key,
    // created by a READER and bound to an ACTIVE agent, was refused
    // `propose_risks` at `/api/mcp` and simultaneously accepted at
    // `POST /api/t/<slug>/risks`, creating a real Risk row — strictly WORSE
    // than the path that was blocked, because it commits outright instead of
    // entering the propose-not-commit queue. A `*`-scoped key from the same
    // principal issued an ADMIN invite.
    //
    // So the narrowing belongs where the credential's context is MINTED, not at
    // each consumer. Every caller of `verifyApiKey` — REST and MCP alike —
    // inherits it, and the PR's own rule ("no parallel agent-authz path that
    // can drift") is satisfied by there being one path.
    //
    // Scoped to agent-bound keys deliberately. A key with no `agentId` keeps
    // today's scope-derived authority: that broader question — should ANY key
    // exceed its creator? — is a real one, but it is pre-existing, affects every
    // existing integration, and is not this change's to decide silently.
    if (apiKey.agentId) {
        try {
            const { ctx: narrowed } = await resolveAgentAuthority(ctx);
            return { valid: true, apiKey, ctx: narrowed, moduleAccess };
        } catch (err) {
            // The principal no longer resolves — the member was removed,
            // deactivated, or their role was withdrawn. A credential whose
            // human is gone must not keep acting on their behalf, so this
            // fails CLOSED rather than falling back to the key's own scopes.
            if (err instanceof PrincipalUnresolvedError) {
                // Write the denial before returning. An agent refusal that
                // leaves no audit row is invisible, and this refusal moved here
                // from the MCP funnel — which no longer sees it, because the
                // credential now fails verification before reaching that gate.
                await auditPrincipalUnresolved(ctx, err.reason);
                return { valid: false, reason: 'principal_unresolved' };
            }
            throw err;
        }
    }

    return { valid: true, apiKey, ctx, moduleAccess };
}

/**
 * Extract a bearer token from an Authorization header value.
 *
 * @param authHeader - Full "Authorization" header value
 * @returns The token portion, or null if not a Bearer token
 */
export function extractBearerToken(authHeader: string | null | undefined): string | null {
    if (!authHeader) return null;
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
    return parts[1];
}

/**
 * Check if a bearer token looks like an API key (starts with prefix).
 * Used to decide whether to route to API key auth vs JWT auth.
 */
export function isApiKeyToken(token: string): boolean {
    return token.startsWith(API_KEY_PREFIX);
}

// ─── Internal Helpers ───

async function updateLastUsed(apiKeyId: string, clientIp?: string | null): Promise<void> {
    await prisma.tenantApiKey.update({
        where: { id: apiKeyId },
        data: {
            lastUsedAt: new Date(),
            ...(clientIp ? { lastUsedIp: clientIp } : {}),
        },
    });
}
