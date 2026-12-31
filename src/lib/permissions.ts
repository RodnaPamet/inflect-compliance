import type { Role, OrgRole } from '@prisma/client';
import type { ProductEdition } from '@/lib/edition/edition';
import { GRANTED_MODULE_ROOTS, type GrantedModuleId } from '@/lib/modules/gate';
import { PM_PERMISSION_SCHEMA, type PmPermissionDomain, type PmPermissionSet } from '@/lib/modules/pm/contract/roles';
import {
    layerOfPermissionDomain,
    moduleRoleLayers,
    type ModuleRoleRow,
    type ModuleRoles,
} from '@/lib/modules/role-layers';

/**
 * The permission set: inflect's own domains, then each role-layered module's
 * domains (owner decision 802). No inflect role and no custom role carries a
 * layered module's keys; they come from the person's role in the module
 * (`withModuleRoles`).
 */
export type PermissionSet = InflectPermissionSet & PmPermissionSet;

/** inflect's own domains: every domain a built-in or custom role decides. */
type InflectPermissionSet = {
    controls: { view: boolean; create: boolean; edit: boolean };
    evidence: { view: boolean; upload: boolean; edit: boolean; download: boolean };
    policies: { view: boolean; create: boolean; edit: boolean; approve: boolean };
    tasks: { view: boolean; create: boolean; edit: boolean; assign: boolean };
    risks: { view: boolean; create: boolean; edit: boolean };
    assets: { view: boolean; create: boolean; edit: boolean };
    vendors: { view: boolean; create: boolean; edit: boolean };
    /**
     * The findings register (#4535, owner decision 2026-10-30). Findings were
     * the one register with no key of their own: the routes relied on the
     * usecase's coarse `assertCanRead` / `assertCanWrite`, so a custom role
     * could not be given or refused findings apart from its base role, and a
     * refusal wrote no `AUTHZ_DENIED` row.
     *
     * The defaults REPRODUCE those tiers, so no built-in role moves: `view` is
     * `canRead` (every role), `create` and `edit` are `canWrite` (OWNER, ADMIN,
     * EDITOR). A custom role stored before the domain existed takes its base
     * role's default, as `parsePermissionsJson` does for any missing domain.
     */
    findings: { view: boolean; create: boolean; edit: boolean };
    /**
     * Comments on controls, evidence, findings and audit checklist items
     * (auditor step 8, #6037; owner decisions 2026-11-30). `create` posts a
     * comment or a reply, and edits or removes one's own; `moderate` removes
     * anybody's. Reading a thread takes the ITEM's view key, never one of
     * these, and neither key grants editing the item commented on
     * (`src/app-layer/policies/comment.policies.ts`).
     *
     * OWNER and ADMIN hold both; EDITOR and AUDITOR `create`; READER and
     * AI_ADMIN neither. A custom role stored before the domain existed takes
     * its base role's defaults, as `parsePermissionsJson` does for any
     * missing domain.
     */
    comments: { create: boolean; moderate: boolean };
    tests: { view: boolean; create: boolean; execute: boolean };
    /**
     * NIS2 Article 23 incident response. `manage` (create incidents,
     * advance phases, mark reportable, file regulatory notifications) is
     * a privileged security-team action — ADMIN/OWNER only, NOT a general
     * editor action. `view` is available to every member for compliance
     * visibility.
     */
    incidents: { view: boolean; manage: boolean };
    /**
     * People layer (PR-4): the employee roster, devices, training assignments
     * and background checks. `manage` = edit the roster and its records.
     *
     * BOTH keys are OWNER/ADMIN only (owner decision, 2026-10-29). `view` was
     * granted to every role until then, so any member could read the whole
     * roster through `GET /personnel`, `/devices`, `/training` and
     * `/background-checks` although the pages that show it sit under the
     * admin console. EDITOR, AUDITOR, READER and AI_ADMIN hold neither. A
     * custom role may still grant `view`; a stored blob that carries the key
     * keeps what it says, and one that predates the domain takes its base
     * role's default, which is now `false` for every base but ADMIN.
     */
    personnel: { view: boolean; manage: boolean };
    /**
     * Access reviews (Epic G-4 + legacy recertification Step 5a).
     *
     * ─── THE GRANTS REPRODUCE THE PRE-KEY OUTCOMES EXACTLY ─────────────
     *
     * Before these keys existed the four verbs were gated by the coarse
     * `ctx.permissions` booleans from `computePermissions`, so the caller
     * set each key must reproduce is already fixed:
     *
     *   view    `assertCanRead`  — `canRead` is level >= 1, i.e. ALL five
     *                              roles. Granted to all five.
     *   create  `assertCanAdmin` — `canAdmin` is level >= 4, i.e. OWNER and
     *                              ADMIN. Granted to those two.
     *   close   `assertCanAdmin` — same two.
     *   decide  `assertCanRead` PLUS a reviewer rule inside the usecase.
     *
     * `decide` is therefore granted to ALL FIVE ROLES, which looks too wide
     * read on its own and is the only grant that reproduces today. The
     * narrowing is not a role question: `submitDecision`,
     * `revokeDecision` and `submitConnectedDecision` each refuse unless the
     * caller is the campaign's ASSIGNED REVIEWER or holds `canAdmin`, and a
     * reviewer is assigned per campaign, so any role can legitimately be one.
     * Granting `decide` to OWNER/ADMIN only would silently strip the verb
     * from an EDITOR, AUDITOR or READER who IS the assigned reviewer — a
     * live authorisation regression wearing the shape of a tightening.
     *
     * So the reviewer rule STAYS IN THE USECASE and these keys sit in front
     * of it. The key answers "may this role ever decide"; the usecase
     * answers "is this the person we asked".
     */
    access_reviews: { view: boolean; create: boolean; decide: boolean; close: boolean };
    /**
     * Reconciling legacy accounts to people (Step 4b).
     *
     * `confirm` is deliberately narrower than `access_reviews.decide`, which
     * EDITOR, AUDITOR and READER all hold. Deciding an access review is the
     * assigned reviewer's job and its effect is bounded by that review.
     * Confirming an alias writes a DURABLE row: from then on the account
     * resolves as LINKED on every future run, and a LINKED is acted on by later
     * steps without anybody looking. A wrong confirmation therefore keeps
     * somebody's access across every subsequent cycle, silently, which is the
     * failure recertification exists to catch rather than cause.
     *
     * So it follows `close` (OWNER/ADMIN) rather than `decide`. Owner ruling,
     * 2026-10-09.
     *
     * `view` is OWNER, ADMIN and AUDITOR (owner decision 2026-11-15, #5695):
     * holding it opens the queue, which names candidate employees by name and
     * work email, so it is not every member's. EDITOR, READER and AI_ADMIN
     * (READER's set) held it until then, though the edge never let them reach
     * the queue. A custom role may still grant it; one whose stored blob
     * predates this domain takes its base role's default.
     */
    identity_reconciliation: { view: boolean; confirm: boolean };
    /**
     * Business-continuity register — the Business Impact Analysis, its
     * dependency edges and its control links (ISO 22301 / NIS2 Art.21(2)(c)).
     *
     * ─── ONE ACTION, AND THE ABSENCE OF `view` IS THE DECISION ─────────
     *
     * `edit` mirrors `assertCanWrite` exactly: `computePermissions` sets
     * `canWrite` at role level >= 3, which is OWNER / ADMIN / EDITOR, and the
     * branches below grant `edit` to precisely those three. So the caller set
     * is unchanged for every built-in role, and for every stored custom role
     * too — `parsePermissionsJson` merges over the row's own `baseRole`
     * defaults, and a blob written before this domain existed simply inherits
     * them.
     *
     * There is deliberately NO `view`. Every peer domain has one, so this is
     * the first without, and the reason is that nothing would read it: the BIA
     * reads gate on `assertCanRead`, which is `true` for all five roles, and
     * shipping a checkbox in the custom-role editor that grants and revokes
     * nothing is the exact drift #2225 fixed — a permission the model claims
     * and no code consults. Making reads enforce a new `continuity.view` is a
     * separate, larger behaviour change (it would newly 403 every non-`*` API
     * key that reads the register), and belongs to whoever needs to delegate
     * read visibility, not to a diff about unrecorded refusals.
     */
    continuity: { edit: boolean };
    /**
     * Process maps — the canvas graph, its snapshots and its restore verb.
     *
     * `edit` mirrors `assertCanWrite`, same reasoning and same population as
     * `continuity.edit` above; and there is no `view` for the same reason.
     *
     * DELETING a process map stays on `admin.manage`, NOT this flag:
     * `deleteProcessMap` asserts `assertCanAdmin` because ProcessMap is in
     * neither `SOFT_DELETE_MODELS` nor the `SoftDeletableModel` union, so a
     * mistaken delete has no restore path for any role. Mirroring the assert
     * means the delete keeps the higher bar.
     */
    processes: { edit: boolean };
    frameworks: { view: boolean; install: boolean };
    audits: {
        view: boolean;
        manage: boolean;
        freeze: boolean;
        share: boolean;
        /**
         * READING THE AUDITOR AGENT'S WORKPAPERS (#3749), and nothing else.
         *
         * Reading workpapers takes `audits.manage` (step 0e): a workpaper lists
         * exceptions about named people's access. This key is the read half of
         * that, for a bearer token: the auditor agent's key reads a period's
         * workpapers (`list_audit_workpapers`) through it and can manage,
         * freeze and share nothing. The workpaper reads admit either key, so
         * nobody who could read workpapers before it lost the read.
         *
         * Held by OWNER and ADMIN, the roles that hold `audits.manage`, and by
         * AUDITOR, which reads workpapers for reliance review and manages
         * nothing (#6034, owner decision 2026-11-29). A custom
         * role may express it; a stored custom role saved before it existed
         * takes it from its own `audits.manage` (`DERIVED_FROM`), never from its
         * base role, so a role that switched `manage` off does not gain the read.
         *
         * Carried by a bearer token only through its own NAMED scope,
         * `audits:workpaper_view`. Neither `*` nor `audits:*` carries it
         * (`WILDCARD_EXCLUDED_ACTIONS` in `src/lib/auth/api-key-auth.ts`), so
         * every key already issued resolves to what it did before.
         */
        workpaper_view: boolean;
        /**
         * AUDIT FIELDWORK (#6035, owner decision 2026-11-29): recording an audit
         * checklist item's result and notes, and raising a finding.
         *
         * The Auditor role stays on rung 2 (`canWrite` false), so this key is
         * how it does fieldwork without being admitted to the product's other
         * writes. The floor is `canWrite || (canRead && audits.fieldwork)`
         * (`src/app-layer/policies/audit-fieldwork.policies.ts`), so OWNER,
         * ADMIN and EDITOR keep doing what they did through `canWrite`, and the
         * key is true for them only so a custom role built on them reads it.
         * READER and AI_ADMIN do not hold it. It never reaches a control,
         * evidence or policy write: a reach test pins every reader.
         *
         * A stored custom role saved before it existed takes it from its own
         * `audits.manage` (`DERIVED_FROM`), never from its base role, so a role
         * gains no write it did not have. No API-key scope carries it.
         */
        fieldwork: boolean;
    };
    reports: {
        view: boolean;
        export: boolean;
        /**
         * Point a RECURRING report delivery at an address outside this tenant's
         * own membership (allowlisted per `TenantSecuritySettings`).
         *
         * Separate from `export` on purpose. A one-off export hands data to the
         * person who asked for it and is already bounded by their session; a
         * schedule is a standing outbound feed that keeps sending after that
         * person loses access. Creating one to a colleague stays at write level;
         * aiming it off-tenant is the elevation.
         */
        schedule_external: boolean;
    };
    /**
     * AGENT MEMORY (agent memory, Step 4; `docs/agent-memory-design.md`, owner
     * decisions 2026-12-20). What a registered agent remembers between runs.
     *
     *   - `recall`: a run may read back its OWN agent's memories (Step 5). A run
     *     acts as the person who started it, so a role without it makes the
     *     agent run without its memory for that person. Every product role
     *     holds it; the confined roles hold nothing (`noPermissions`).
     *   - `view`: a person reads an agent's memories (the Step 9 page). OWNER,
     *     ADMIN and AI_ADMIN only: a memory can name a person, and whether an
     *     AUDITOR may read them is open with counsel, so AUDITOR does not, though
     *     it reads the rest of the agent inventory.
     *   - `manage`: give an agent starting facts (owner decision D-MEM-12,
     *     2026-12-24), delete one memory or wipe an agent's. OWNER, ADMIN and
     *     AI_ADMIN, and only in person (the usecase refuses a key, an agent and
     *     a job whatever they hold). One person adds facts: there is no second
     *     approver, so whoever holds this shapes that agent's later runs.
     *
     * A stored custom role saved before the domain existed takes `view` and
     * `manage` from its own `admin.agent_registry` (`DERIVED_FROM_KEY`), never
     * from its base role, so it reads and removes memories exactly when it could
     * before (through the register key), and an AUDITOR-based role gains nothing.
     *
     * API keys: `agent_memory:read` carries `recall` and nothing else, and so
     * does every wildcard (`*`, `agent_memory:*`; owner decision). No scope
     * carries `view` or `manage`.
     */
    agent_memory: { recall: boolean; view: boolean; manage: boolean };
    /**
     * ERP's RESTRICTED keys (Inflect Business P02.1c; U20, owner decision
     * 2026-12-13): salaries and personal identifiers, bank details,
     * treasury (cash, payment batches) and medical details of an absence
     * (P22). Every built-in role holds none of
     * them, OWNER and ADMIN included, and no custom role and no API key can
     * carry one (`RESTRICTED_PERMISSION_KEYS`). A person gets one only by an
     * OWNER's grant on their membership (`TenantMembership.restrictedAccess`,
     * one writer: `usecases/membership-restricted-access.ts`), which writes an
     * audit row; the request context lays the grant over the role's set
     * (`withRestrictedAccess`).
     */
    erp: { payroll_view: boolean; bank_view: boolean; treasury_view: boolean; medical_view: boolean };
    /**
     * ERP's books (Inflect Business P14; the accountant and approver keys
     * decided in P02). Switched off with the module where the workspace does
     * not hold ERP (`withHeldModules`). `view` reads ERP's master records,
     * books, periods, accounting policies, the issuer authority and the
     * filing register; `records_manage` creates and edits customers,
     * suppliers, items, units, tax registrations and CRM mappings, directly
     * or by import; `accounting_manage` is the accountant's: opens a book,
     * drafts an accounting policy or an issuer authority revision, routes a
     * source and previews its journal, and prepares a filing packet;
     * `accounting_approve` is the approver's: makes a drafted policy or
     * authority revision effective and approves a filing packet, never one
     * the approver drafted, and no API-key scope carries it; `filings_manage`
     * keeps the НАП authority register (representatives, services, vault
     * references, expiry, revocation), a person's act, so no API-key scope
     * carries it either. Payroll, bank and treasury stay the restricted
     * `erp.*` keys above.
     */
    erp_accounting: {
        view: boolean;
        records_manage: boolean;
        accounting_manage: boolean;
        accounting_approve: boolean;
        filings_manage: boolean;
    };
    /**
     * ERP's stockroom and purchasing (Inflect Business P25). Switched off with
     * the module, as the books are. `view` reads warehouses, stock and
     * purchasing; `warehouse` is stock work: receipts, transfers, counts,
     * dispatches; `purchasing` is purchase orders, supplier terms, matching
     * and reorder; `sales` writes, confirms, cancels and closes ERP's own
     * sales orders, always as a person, so no API-key scope carries it (P25.3e,
     * owner decision 2026-12-22: editors enter and confirm); `manage` keeps the master data and the settings, drafts
     * stock corrections and asks for a warehouse's stock to move to ERP;
     * `approve` approves what somebody else drafted, always as a person, so
     * no API-key scope carries it.
     */
    erp_inventory: {
        view: boolean;
        warehouse: boolean;
        purchasing: boolean;
        sales: boolean;
        manage: boolean;
        approve: boolean;
    };
    /**
     * ERP's employment records (Inflect Business P22), a person's alone: no
     * API-key scope carries any of them. `view` reads the HR register, the
     * contracts' terms, the register records' states and approved time;
     * `manage` keeps them (employments, contract versions, events, register
     * records, time and absences); `approve` approves a register record
     * somebody else prepared, approves time and leave, and approves or
     * reopens a month; `team_view` reads the absence dates of the people
     * reporting to the caller and the caller's own leave, never a reason;
     * `payroll_prepare` keeps payroll's rules, values and pay components, and
     * calculates, submits and posts a month's payroll; `payroll_approve`
     * decides values and runs somebody else prepared (P23).
     * Salary and personal identifiers need `erp.payroll_view` besides,
     * medical details `erp.medical_view`, the bank account `erp.bank_view`.
     */
    erp_hr: { view: boolean; manage: boolean; approve: boolean; team_view: boolean; payroll_prepare: boolean; payroll_approve: boolean };
    /**
     * CRM (Inflect Business P03). Switched off with the module where the
     * workspace does not hold CRM (`withHeldModules`). `view` reads the team's
     * records and one's own private ones; `leads_manage` works the leads one
     * owns (create, qualify, disqualify, convert); `accounts_manage` creates
     * and edits accounts and people; `team_manage` sees and assigns every lead,
     * the review queue included, and verifies company identifiers; `import`
     * stages and commits imports; `forms_manage` publishes intake forms;
     * `deals_manage` opens, edits and moves the deals one owns, at the accounts
     * one may see (`team_manage` moves anybody's and sets the pipeline's
     * stages); `quotes_approve` approves or returns a quote revision that
     * needs a commercial approval (P06.2), never one the approver wrote or
     * whose deal they own, and no API-key scope carries it; `finance_review`
     * reads the finance queue of accepted quotes handed to finance and
     * releases an entry held for review (P06.3b), and no API-key scope
     * carries it either; `mail_review` reads and decides the team inbox's
     * private review, the conversations whose sender matched more than one
     * person or a private record (P08.2), on the mailboxes that name the
     * member, and no API-key scope carries it; `campaigns_manage` prepares
     * marketing (P09): lists, subscriptions, segments, campaigns and their
     * audience, which it reads as counts and reasons, and no API-key scope
     * carries it; `campaigns_approve` approves or returns a campaign a
     * marketer submitted (P09.2), never one the approver prepared, and no
     * API-key scope carries it; `fulfilment` reads confirmed orders as a
     * warehouse sees them (lines without prices, deliveries and delivery
     * notes, never quotes, campaigns or private notes) and issues delivery
     * notes (P10.3), a person's act, so no API-key scope carries it.
     */
    crm: {
        view: boolean;
        leads_manage: boolean;
        accounts_manage: boolean;
        team_manage: boolean;
        import: boolean;
        forms_manage: boolean;
        deals_manage: boolean;
        quotes_approve: boolean;
        finance_review: boolean;
        mail_review: boolean;
        campaigns_manage: boolean;
        campaigns_approve: boolean;
        fulfilment: boolean;
    };
    admin: {
        view: boolean;
        manage: boolean;
        members: boolean;
        sso: boolean;
        scim: boolean;
        /**
         * Tenant lifecycle operations: delete tenant, rotate DEK,
         * transfer ownership. OWNER-only by policy; ADMIN gets false.
         */
        tenant_lifecycle: boolean;
        /**
         * Invite / remove OWNERs, assign OWNER role. OWNER-only by
         * policy; ADMIN gets false (ADMIN can still invite ADMIN).
         */
        owner_management: boolean;
        /**
         * READ the DSAR register (GDPR Art. 15/16 rights requests).
         * Granted to AUDITOR as well as OWNER/ADMIN — reading the
         * rights-request log IS the auditor's job, and a register an
         * auditor cannot see is not serving its purpose.
         */
        compliance_dsar_view: boolean;
        /**
         * RECORD and ADVANCE DSARs. Separate from _view because
         * fulfilment is a staff action with legal consequence; AUDITOR
         * observes the register but never moves a request through it.
         */
        compliance_dsar_manage: boolean;
        /**
         * The AGENT REGISTER: register an autonomous agent, change what
         * authority it holds, activate it, suspend it, retire it.
         *
         * Its own key rather than `admin.manage` because of what activation
         * MEANS. An ACTIVE row here is what lets a credential through the
         * `/api/mcp` registration gate, so this flag is the authority to decide
         * which autonomous agents may act inside the tenant at all. Folding it
         * into the general admin flag would have made that decision a side
         * effect of holding any admin authority.
         *
         * Split view/manage since #3710, the way the DSAR pair is: READING the
         * agent inventory is `agent_registry_view`, below. This key keeps every
         * write — register, amend, activate, suspend, retire, scanner keys,
         * peers, the registration intake, the service-principal link confirm —
         * and the reads that are not the inventory (the governance surfaces each
         * detail tab reads, receipts, quarantine, review quality). A read moved
         * to the view key admits a holder of THIS key too, so nobody who could
         * read the inventory before the split lost it.
         */
        agent_registry: boolean;
        /**
         * READING THE AGENT INVENTORY (#3710): the register list and one
         * agent's register row, the harness scans and the harness matrix, one
         * discovered agent's facts (`get_discovered_agent`), the governance pack
         * — and agent runs and agent proposals, which `admin.view` alone used to
         * gate.
         *
         * Read-only, and that is the whole of its definition: no usecase writes
         * under it, and `tests/unit/agent-registry-view-key.test.ts` enumerates
         * every `admin.agent_registry` write path and refuses a holder of this
         * key alone. Approving a proposal in particular still needs write on the
         * domain the proposal changes (`approveAgentProposal`'s `assertCanWrite`).
         *
         * Held by OWNER, ADMIN, AI_ADMIN and AUDITOR — the last because the
         * inventory is what an audit asks for, the case `agent_registry`'s own
         * docstring named and left undone. A custom role may express it.
         *
         * Carried by a bearer token only through its own NAMED scope,
         * `admin:agent_registry_view`. Neither `*` nor `admin:*` carries it (see
         * `scopesToPermissions`): every key already issued resolves to exactly
         * what it did before this key existed, and a model reads the inventory
         * — `DiscoveredAgent.ownerRef` among it — only through a key somebody
         * minted for that purpose, held by an agent granted the tool.
         */
        agent_registry_view: boolean;
        /**
         * TOOL EXPOSURE: grant or revoke an individual MCP tool for a
         * registered agent.
         *
         * Its own key, separate from `agent_registry`, because the two decide
         * different things and the blast radius of getting them wrong is not
         * the same. `agent_registry` says WHETHER an agent may act — a binary
         * an operator sets once and reviews at audit time. This says WHAT it
         * may reach, tool by tool, and it is the flag that moves whenever
         * somebody wires up a new automation. Folding them together would mean
         * every routine "let the reporting agent read tasks too" grant carried
         * the authority to activate an agent nobody had scored.
         *
         * The narrower key is also the one that can be delegated: a platform
         * team can be trusted to widen an already-approved agent's tool list
         * without also holding the switch that admits new agents.
         */
        agent_tool_exposure: boolean;
        /**
         * THE POLICY CARD: create an agent's machine-readable runtime policy,
         * and widen or narrow it.
         *
         * A THIRD key rather than a reuse of either neighbour, and the split is
         * the same argument `agent_tool_exposure` makes against
         * `agent_registry`, applied once more — because the card is the widest
         * of the three, not the narrowest.
         *
         * A card declares the permitted tools AND the data rung AND the autonomy
         * rung AND the per-run and per-day action budgets AND how many humans
         * must sign what the agent proposes. Folding it into
         * `agent_tool_exposure` would mean every routine "let the reporting
         * agent read tasks too" grant also carried the authority to raise that
         * agent's autonomy ceiling and its action budgets — which is precisely
         * the composition `agent_tool_exposure`'s own docstring rejects one
         * level down. Folding it into `agent_registry` would put the everyday
         * edit behind the switch that admits new agents, and an edit people
         * cannot make is an edit people route around.
         *
         * Granted to OWNER and ADMIN, like both neighbours. Never to a bearer
         * token, not even `*` — see `scopesToPermissions`: a `*` key CARRIED BY
         * an agent that could edit its own card could widen its own ceiling, and
         * a policy its own subject can rewrite is not a policy.
         */
        agent_policy_card: boolean;
        /**
         * THE KILL SWITCH: stop one agent, or every agent in the tenant, at the
         * tool boundary — including runs already in flight.
         *
         * ## Why it is not `admin.agent_registry`
         *
         * `agent_registry` already carries "suspend", and on a first read that
         * looks like the same authority. It is not, in the direction that
         * matters: `agent_registry` BUNDLES suspend with activate, so a tenant
         * cannot delegate the authority to STOP without also delegating the
         * authority to ADMIT an agent nobody has scored. Those two have opposite
         * risk profiles — a wrong stop is bounded, reversible and audited; a
         * wrong start is the thing every other key in this block exists to
         * prevent — and a permission model that cannot separate them forces the
         * dangerous half onto whoever needs the safe one.
         *
         * The separation is the point of the key, and it is the widening this
         * subsystem expects a tenant to make: an on-call rota that holds
         * `agent_kill_switch` through a custom role and holds none of the other
         * three is a sensible configuration, and it is unspellable without this
         * flag.
         *
         * Granted to OWNER and ADMIN by default, like its three neighbours. The
         * default is not the argument; the grantability is.
         *
         * ## What no tenant key can express
         *
         * The PLATFORM-wide kill has no tenant to scope a permission to, and
         * `requirePermission` resolves a tenant role. It is gated by
         * `PLATFORM_ADMIN_API_KEY` through `verifyPlatformApiKey` instead — the
         * same credential that creates tenants and transfers their ownership. A
         * tenant administrator can neither pull it nor lift it, which is correct:
         * stopping every deployment is not an authority a customer holds.
         */
        agent_kill_switch: boolean;
        /**
         * CALLING a tool that lives on an external MCP server.
         *
         * A FIFTH agent key, and the only one of the five that is not about
         * configuring an agent. `agent_registry` admits an agent,
         * `agent_tool_exposure` decides what it may reach, `agent_policy_card`
         * sets how far it may go and `agent_kill_switch` stops it. Each governs
         * a human changing a record. This one governs the AGENT ACTING, and
         * acting outside the platform boundary specifically.
         *
         * ## Why it is not folded into `agent_tool_exposure`
         *
         * That key answers "who may grant this tool", which is already asked
         * and already enforced — a grant requires a pin, and the pin requires a
         * human to have read the definition. The question left over is a
         * different one asked at a different time by a different principal:
         * whether the CREDENTIAL presenting itself at call time may leave the
         * tenant at all. Folding them would mean the authority to configure an
         * agent's tool list is the same authority the agent then exercises,
         * which is the composition every one of its neighbours exists to
         * refuse.
         *
         * ## Why not `admin.manage`, which owns the connection
         *
         * `admin.manage` gates `/admin/integrations` — CONFIGURING outbound
         * integrations, noted there as "mis-configuration leaks data outside
         * the tenant". Requiring it here would mean a credential that reads
         * alerts from one Grafana server also holds CRUD over every integration
         * the tenant has. The narrower key is the point: an operator can let an
         * agent call out without handing it the keys to rewire what it calls.
         *
         * Granted to OWNER and ADMIN by default, like its four neighbours. The
         * default is deliberately NOT where this feature's caution lives: a
         * call still needs a pinned definition a human accepted, a grant on the
         * agent, and an agent registered as reaching `EXTERNAL_EGRESS`. Making
         * this key alone default-off would add a fourth lock to a door with
         * three, while making the other three easy to mistake for the whole
         * protection.
         */
        agent_external_tools: boolean;
        /**
         * SUBMITTING a harness scan (#3665): a scanner in the client's
         * environment posting its signed report.
         *
         * A SIXTH agent key because it is held by a different principal from
         * the other five. They are held by the people who govern agents; this
         * is held by the scanner, through its API key, and nothing else that
         * key carries should let it do more. Folding it into `agent_registry`
         * would hand every scanner the switch that admits new agents.
         *
         * The key is necessary, not sufficient. A report is ingested only when
         * it is signed by a public key the tenant registered for that scanner,
         * which takes `agent_registry` — so the authority to report and the
         * authority to decide whose reports count stay apart.
         *
         * Granted to OWNER and ADMIN by default so a person can upload a report
         * by hand; the scanner's API key carries it through the
         * `admin:harness_ingest` scope.
         */
        agent_harness_ingest: boolean;
        /**
         * SUBMITTING a third-party application scan: a scanner in the client's
         * environment posting its signed `scanent-integrations/1` report — the
         * applications a directory (Entra, Okta, GitHub) has granted access to
         * (`…/admin/agents/integration-scans`).
         *
         * Its own key, apart from `agent_harness_ingest`, by owner decision:
         * the two reports describe different populations, and a key minted to
         * post one must not be able to post the other. It is held, granted and
         * classified exactly as `agent_harness_ingest` is: OWNER, ADMIN and
         * AI_ADMIN by default, the scanner's API key through the
         * `admin:integrations_ingest` scope, and a report counts only when a
         * scanner key the register trusts signed it.
         */
        integrations_ingest: boolean;
        /**
         * SUBMITTING an agent-surface rules scan: a scanner posting its signed
         * `scanent-agent-rules/1` report — what static rules found written into
         * the MCP tool definitions it read (`…/admin/agents/agent-rule-scans`).
         *
         * Its own key, by the owner's decision that each report has its own
         * contract, ingest and key scope: a key minted to post one report does
         * not post another. Held, granted and classified exactly as
         * `integrations_ingest`: OWNER, ADMIN and AI_ADMIN by default, the
         * scanner's API key through the `admin:agent_rules_ingest` scope, and a
         * report counts only when a scanner key the register trusts signed it.
         */
        agent_rules_ingest: boolean;
        /**
         * SUBMITTING a probe run: a prober (`scanent-probe`) posting its signed
         * `scanent-probes/1` or `/2` report — what a run of fixed attacker probes made
         * agents in an authorised engagement do (`…/admin/agents/probe-runs`).
         *
         * Its own key, by the owner's decision (2026-11-25): a probe report is
         * signed by a PROBER key, never a scanner key, and a key minted to post
         * it posts nothing else. Held, granted and classified exactly as
         * `agent_rules_ingest`: OWNER, ADMIN and AI_ADMIN by default, the
         * prober's API key through the `admin:agent_probes_ingest` scope, and a
         * report counts only when a prober key the register trusts signed it
         * and an approver key the tenant's owner registered signed its scope.
         */
        agent_probes_ingest: boolean;
        /**
         * OWNING AN AGENT BY TRANSFER (#3699): propose, read, cancel and
         * complete a two-step agent ownership transfer
         * (`…/admin/agents/[agentId]/ownership-transfer` and `…/complete`).
         * The person completing step two must hold it too, so it is also the
         * key that decides who can RECEIVE an agent.
         *
         * Until #3699 both steps took `admin.tenant_lifecycle`, whose docstring
         * lists "transfer ownership" — so an agent could pass only to an
         * OWNER, and the built-in `AI_ADMIN` role, which runs the agent
         * register without any tenant-wide admin key, could never hold the
         * accountability for one. This key separates the two: accountability
         * for an agent from authority over the tenant's existence.
         *
         * OWNER and AI_ADMIN hold it. ADMIN does NOT, deliberately (owner
         * default, 2026-10-18): ADMIN holds `agent_registry`, and an agent's
         * accountable owner must not be movable by the role that owner is
         * accountable to — the reason 0e put the transfer on tenant lifecycle
         * in the first place. An OWNER can still give an ADMIN a custom role
         * carrying it (`permissionsExceeding` lets a holder grant what they
         * hold).
         *
         * Never carried by a bearer token: `scopesToPermissions` builds `*`
         * from ADMIN's set, and no scope maps to it, so a transfer is a human
         * act at both ends.
         */
        agent_ownership: boolean;
        /**
         * APPROVING A TENANT SKILL (#3680, step 4c; narrowed by #3778): approve
         * or reject a version in review, and retire one, at
         * `…/admin/agents/skills/tenant/**` (`approve`, `reject`, `retire`).
         *
         * Authoring is its own key since #3778, `agent_skill_author`, below, by
         * the owner's decision: a provider that writes a tenant's skills must
         * be expressible as a holder of authoring who cannot approve. The
         * four-eyes rule is still a PERSON as well: the usecase refuses an
         * approval by the version's author, and a CHECK makes one
         * unrepresentable, whoever holds both keys. Reading a tenant skill
         * takes either key.
         *
         * OWNER, ADMIN and AI_ADMIN hold it. OWNER and ADMIN by step 0e's signed
         * permission table (`docs/agentic-iam-roadmap.md`), which names both:
         * deciding what an agent may be taught is operational administration of
         * agents, like the register and the card, and a tenant needs two holders
         * for the four-eyes rule to be satisfiable at all — refusing ADMIN would
         * make a one-OWNER tenant unable to approve anything. AI_ADMIN because it
         * is an agent key (`AGENT_ADMIN_KEYS`), and that role holds every one.
         *
         * Never carried by a bearer token: `*` subtracts it and no scope maps to
         * it. A skill is text mounted into an agent's context, and a key held by
         * an agent that could approve skill text could teach itself.
         */
        agent_skill_review: boolean;
        /**
         * AUTHORING A TENANT SKILL (#3778): create a skill, create a version
         * (an edit), attach its evaluation record and submit it for review, at
         * `…/admin/agents/skills/tenant/**`. Approval, rejection and retirement
         * are `agent_skill_review`'s.
         *
         * OWNER, ADMIN and AI_ADMIN hold both halves, so nobody who could act
         * before the split lost an act. A custom role may carry this half alone,
         * which is how a provider who writes the tenant's skills is kept from
         * approving them (`docs/agentic-iam-managed-service.md`). A custom role
         * stored before this key existed takes it from its own
         * `agent_skill_review` (`DERIVED_FROM`), never from its base role.
         *
         * Never carried by a bearer token, for the reason the review key is
         * not: an agent that could write skill text could teach itself.
         */
        agent_skill_author: boolean;
    };
};

/**
 * Canonical list of all permission domain keys and their actions.
 *
 * This is the SINGLE SOURCE OF TRUTH for the shape of `PermissionSet`.
 * Used for validation (`validatePermissionsJson`), for merging stored
 * blobs over role defaults (`parsePermissionsJson`), for the
 * escalation guard (`permissionsExceeding`), and — since it is
 * exported — for every surface that needs to enumerate the domains.
 *
 * DO NOT re-declare this list anywhere else. It is exported precisely
 * so that no caller has to. Five hand-written copies existed when #2225
 * measured them and three had drifted: the custom-role editor's grid,
 * its separate `RESOURCE_KEYS` label list, and the API-key scope map.
 * None of the drift was type-checked, because a literal in a different
 * shape from the type it mirrors is not a mirror to the compiler.
 *
 * ADDING A DOMAIN? Two surfaces still enumerate by hand, because what
 * they hold is editorial and cannot be derived — but their COVERAGE is
 * asserted, so a missing entry fails a test rather than shipping:
 *   • `SCOPE_ACTION_MAP` (`src/lib/auth/api-key-auth.ts`) — the
 *     read/write/admin grouping for API-key scopes.
 *   • `SCOPE_GROUPS` (the admin api-keys page) — the operator-facing
 *     labels. A domain missing here is a scope the auth layer accepts
 *     and no operator can grant.
 * Both assertions live in `tests/unit/api-key-management.test.ts`. Only
 * the first of them existed until #2197 followed this instruction and
 * found the second mirror unguarded — the sentence above was true of one
 * surface and stated of two.
 * Everything else — the editor grid, its labels, the MCP guardrail's
 * `KNOWN_RESOURCES` — now derives from this object.
 *
 * Client-safe: this module's only Prisma dependency is an
 * `import type`, which is erased at compile time, so a `'use client'`
 * component can import this constant.
 */
export const PERMISSION_SCHEMA: Record<keyof PermissionSet, string[]> = {
    controls: ['view', 'create', 'edit'],
    evidence: ['view', 'upload', 'edit', 'download'],
    policies: ['view', 'create', 'edit', 'approve'],
    tasks: ['view', 'create', 'edit', 'assign'],
    risks: ['view', 'create', 'edit'],
    assets: ['view', 'create', 'edit'],
    vendors: ['view', 'create', 'edit'],
    findings: ['view', 'create', 'edit'],
    comments: ['create', 'moderate'],
    tests: ['view', 'create', 'execute'],
    incidents: ['view', 'manage'],
    personnel: ['view', 'manage'],
    access_reviews: ['view', 'create', 'decide', 'close'],
    identity_reconciliation: ['view', 'confirm'],
    continuity: ['edit'],
    processes: ['edit'],
    frameworks: ['view', 'install'],
    audits: ['view', 'manage', 'freeze', 'share', 'workpaper_view', 'fieldwork'],
    reports: ['view', 'export', 'schedule_external'],
    agent_memory: ['recall', 'view', 'manage'],
    erp: ['payroll_view', 'bank_view', 'treasury_view', 'medical_view'],
    erp_accounting: ['view', 'records_manage', 'accounting_manage', 'accounting_approve', 'filings_manage'],
    erp_inventory: ['view', 'warehouse', 'purchasing', 'sales', 'manage', 'approve'],
    erp_hr: ['view', 'manage', 'approve', 'team_view', 'payroll_prepare', 'payroll_approve'],
    crm: ['view', 'leads_manage', 'accounts_manage', 'team_manage', 'import', 'forms_manage', 'deals_manage', 'quotes_approve', 'finance_review', 'mail_review', 'campaigns_manage', 'campaigns_approve', 'fulfilment'],
    admin: [
        'view', 'manage', 'members', 'sso', 'scim',
        'tenant_lifecycle', 'owner_management',
        'compliance_dsar_view', 'compliance_dsar_manage',
        'agent_registry', 'agent_registry_view', 'agent_tool_exposure', 'agent_policy_card',
        'agent_kill_switch', 'agent_external_tools', 'agent_harness_ingest',
        'integrations_ingest',
        'agent_rules_ingest',
        'agent_probes_ingest',
        'agent_ownership', 'agent_skill_review', 'agent_skill_author',
    ],
    // The role-layered modules' domains (owner decision 802). In the schema so
    // every enumeration, the escalation guard and the key type see them; no
    // inflect role or custom role carries one (`getPermissionsForRole`,
    // `validatePermissionsJson`, `parsePermissionsJson`).
    ...(PM_PERMISSION_SCHEMA as unknown as Record<PmPermissionDomain, string[]>),
};

/**
 * The `admin` keys that are about AGENTS — the ones the built-in `AI_ADMIN`
 * role holds (#3699). Every other `admin` key is tenant-wide (members, SSO,
 * SCIM, billing and security settings behind `manage`, the tenant's lifecycle,
 * its owners, the DSAR register, the admin console's `view`) and `AI_ADMIN`
 * holds none of them.
 *
 * `agent_skill_review` (step 4c, #3680) is classified here: what an agent may
 * be taught is about agents, not the tenant. The Skills tab's READ of the
 * corpus stays under `agent_registry`. `tests/unit/ai-admin-permissions.test.ts`
 * enumerates `PERMISSION_SCHEMA` and fails on a key nobody classified.
 */
export const AGENT_ADMIN_KEYS = [
    'agent_registry',
    'agent_registry_view',
    'agent_tool_exposure',
    'agent_policy_card',
    'agent_kill_switch',
    'agent_external_tools',
    'agent_harness_ingest',
    'integrations_ingest',
    'agent_rules_ingest',
    'agent_probes_ingest',
    'agent_ownership',
    'agent_skill_review',
    'agent_skill_author',
] as const satisfies readonly (keyof PermissionSet['admin'])[];

/**
 * The RESTRICTED keys (Inflect Business P02.1c; U20, owner decision
 * 2026-12-13): payroll, bank and treasury data, which no role carries.
 *
 * Every built-in role states them `false`, OWNER and ADMIN included
 * (`getPermissionsForRole`). A custom role cannot carry one either way round:
 * `validatePermissionsJson` refuses a blob stating one `true`, and
 * `parsePermissionsJson` never reads a stored value for one, so a role saved
 * before the keys existed, a role built on ADMIN, and a hand-written row all
 * resolve them `false`. That replaces the migration a new key usually needs
 * (`integrations_ingest`'s): a migration fixes the rows present on the day it
 * runs, and the parser fixes every row on every read. No API-key scope names
 * them and `*` is ADMIN's set, so no key reaches them.
 *
 * A person holds one only while an OWNER has granted it to their membership
 * (`TenantMembership.restrictedAccess`), laid over the role's set by
 * `withRestrictedAccess` wherever a membership is resolved.
 */
export const RESTRICTED_PERMISSION_KEYS = ['erp.payroll_view', 'erp.bank_view', 'erp.treasury_view', 'erp.medical_view'] as const;

export type RestrictedPermissionKey = (typeof RESTRICTED_PERMISSION_KEYS)[number];

/** Whether `domain.action` is one of the restricted keys. */
export function isRestrictedPermission(domain: string, action: string): boolean {
    return (RESTRICTED_PERMISSION_KEYS as readonly string[]).includes(`${domain}.${action}`);
}

/**
 * `set` with each restricted key named in `granted` switched on. Anything
 * else in `granted` is ignored: the column's CHECK admits only the known keys,
 * and an older build reading a key it does not know grants nothing for it.
 * Never widens a key that is not restricted.
 */
export function withRestrictedAccess(set: PermissionSet, granted: readonly string[] | null | undefined): PermissionSet {
    if (!granted || granted.length === 0) return set;
    const out = { ...set } as Record<string, Record<string, boolean>>;
    for (const key of granted) {
        if (!(RESTRICTED_PERMISSION_KEYS as readonly string[]).includes(key)) continue;
        const dot = key.indexOf('.');
        const domain = key.slice(0, dot);
        out[domain] = { ...out[domain], [key.slice(dot + 1)]: true };
    }
    return out as unknown as PermissionSet;
}

/**
 * Whether a permission domain belongs to a granted module (Inflect Business
 * P02.2b): its name is the module's root (`erp`) or starts with it and an
 * underscore (`erp_ledger`). Every key a module's manifest declares is in such
 * a domain (`tests/unit/module-permission-keys.test.ts`), so it is switched off
 * with the module.
 */
export function moduleOfPermissionDomain(domain: string): GrantedModuleId | null {
    // Asked of every domain at every request, so the root is cut off and looked up; no
    // root holds an underscore (`tests/unit/module-permission-keys.test.ts`).
    const cut = domain.indexOf('_');
    return moduleOfRoot.get(cut < 0 ? domain : domain.slice(0, cut)) ?? null;
}

const moduleOfRoot: ReadonlyMap<string, GrantedModuleId> = new Map(Object.entries(GRANTED_MODULE_ROOTS));

/**
 * `set` with every key of a granted module the workspace does not hold
 * switched off (Inflect Business P02.2b). A module's keys say nothing in a
 * workspace without the module: a payroll grant an OWNER made while ERP was
 * held reads false once the organization's grant is revoked or the workspace
 * opts out, and comes back as it was with the module. So a route's
 * `requirePermission`, a usecase's assert and an agent tool's `authorize.keys`
 * refuse a module key the request does not hold, and a module's agent tools,
 * each gated by a key of its own module, are neither offered nor run. Never
 * widens anything.
 *
 * A module the workspace holds READ-ONLY (`readOnly`, P12.1b: its
 * organization's commercial term lapsed or is suspended) keeps only its read
 * keys (`isModuleReadKey`: `view` and `*_view`), so every write of it is
 * refused while its data stays readable. A module named in `readOnly` but not
 * in `held` holds nothing.
 */
export function withHeldModules(
    set: PermissionSet,
    held: readonly string[] | null | undefined,
    readOnly: readonly string[] | null | undefined = [],
): PermissionSet {
    const holds = held ?? [];
    const reads = readOnly ?? [];
    const out = { ...set } as unknown as Record<string, Record<string, boolean>>;
    let changed = false;
    for (const domain of Object.keys(out)) {
        const owner = moduleOfPermissionDomain(domain);
        if (!owner) continue;
        const readOnlyHeld = holds.includes(owner) && reads.includes(owner);
        if (holds.includes(owner) && !readOnlyHeld) continue;
        const actions = out[domain];
        if (!actions || typeof actions !== 'object') continue;
        const kept = (action: string, granted: boolean) => readOnlyHeld && granted === true && isModuleReadKey(action);
        // Nothing to switch off: keep the caller's object (a role-layered
        // module's domains are all false in every inflect role's set).
        if (!Object.entries(actions).some(([a, granted]) => granted === true && !kept(a, granted))) continue;
        out[domain] = Object.fromEntries(Object.entries(actions).map(([a, granted]) => [a, kept(a, granted)]));
        changed = true;
    }
    return changed ? (out as unknown as PermissionSet) : set;
}

/** A module key that only reads (`view`, `*_view`): what a read-only module keeps (P12.1b). */
export function isModuleReadKey(action: string): boolean {
    return action === 'view' || action.endsWith('_view');
}

// The two agent read predicates (#3710) live in `agent-inventory-read.ts` so a
// client component can hold them without pulling in this module; re-exported
// here so every server caller imports them from one place.
export { mayReadAgentInventory, mayReadAgentActivity } from '@/lib/agent-inventory-read';

/**
 * Returns a static, granular UI PermissionSet for a given Role.
 * This ensures that client UI elements can rely on a consistent set of booleans
 * instead of manually checking `role === 'ADMIN' || role === 'EDITOR'`
 * which can lead to UI bugs and inconsistencies.
 * 
 * Note: Backend/API authorization must still independently verify permissions.
 */
export function getPermissionsForRole(role: Role): PermissionSet {
    return { ...inflectPermissionsForRole(role), ...layeredModuleDomainsOff() } as PermissionSet;
}

/**
 * Every role-layered module's domain with every key false: what each inflect
 * role, built-in or custom, holds of them. Their keys come from the person's
 * role in the module (`withModuleRoles`), never from the inflect role.
 */
function layeredModuleDomainsOff(): Record<string, Record<string, boolean>> {
    const out: Record<string, Record<string, boolean>> = {};
    for (const layer of moduleRoleLayers()) {
        for (const [domain, actions] of Object.entries(layer.schema)) {
            out[domain] = Object.fromEntries(actions.map((action) => [action, false]));
        }
    }
    return out;
}

/** inflect's own domains for a built-in role. */
function inflectPermissionsForRole(role: Role): InflectPermissionSet {
    switch (role) {
        case 'OWNER':
            // OWNER = ADMIN + tenant_lifecycle + owner_management +
            // agent_ownership. Only role that can delete the tenant, rotate
            // DEK, transfer ownership, invite/remove other OWNERs, or assign
            // OWNER role; and, with AI_ADMIN, the only built-in role that can
            // own an agent by transfer (#3699).
            return {
                controls: { view: true, create: true, edit: true },
                evidence: { view: true, upload: true, edit: true, download: true },
                policies: { view: true, create: true, edit: true, approve: true },
                tasks: { view: true, create: true, edit: true, assign: true },
                risks: { view: true, create: true, edit: true },
                assets: { view: true, create: true, edit: true },
                vendors: { view: true, create: true, edit: true },
                findings: { view: true, create: true, edit: true },
                comments: { create: true, moderate: true },
                tests: { view: true, create: true, execute: true },
                incidents: { view: true, manage: true },
                personnel: { view: true, manage: true },
                access_reviews: { view: true, create: true, decide: true, close: true },
                identity_reconciliation: { view: true, confirm: true },
                continuity: { edit: true },
                processes: { edit: true },
                frameworks: { view: true, install: true },
                audits: { view: true, manage: true, freeze: true, share: true, workpaper_view: true, fieldwork: true },
                reports: { view: true, export: true, schedule_external: true },
                agent_memory: { recall: true, view: true, manage: true },
                // Explicit false (U20): an OWNER or ADMIN sees no payroll, bank or
                // treasury data until an OWNER grants the key to their membership.
                erp: { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false },
                erp_accounting: { view: true, records_manage: true, accounting_manage: true, accounting_approve: true, filings_manage: true },
                erp_inventory: { view: true, warehouse: true, purchasing: true, sales: true, manage: true, approve: true },
                erp_hr: { view: true, manage: true, approve: true, team_view: true, payroll_prepare: true, payroll_approve: true },
                crm: { view: true, leads_manage: true, accounts_manage: true, team_manage: true, import: true, forms_manage: true, deals_manage: true, quotes_approve: true, finance_review: true, mail_review: true, campaigns_manage: true, campaigns_approve: true, fulfilment: true },
                admin: {
                    view: true, manage: true, members: true, sso: true, scim: true,
                    tenant_lifecycle: true, owner_management: true,
                    compliance_dsar_view: true, compliance_dsar_manage: true,
                    agent_registry: true, agent_registry_view: true, agent_tool_exposure: true,
                    agent_policy_card: true,
                    agent_kill_switch: true, agent_external_tools: true,
                    agent_harness_ingest: true,
                    integrations_ingest: true,
                    agent_rules_ingest: true,
                    agent_probes_ingest: true,
                    agent_ownership: true,
                    agent_skill_review: true,
                    agent_skill_author: true,
                },
            };
        case 'ADMIN':
            return {
                controls: { view: true, create: true, edit: true },
                evidence: { view: true, upload: true, edit: true, download: true },
                policies: { view: true, create: true, edit: true, approve: true },
                tasks: { view: true, create: true, edit: true, assign: true },
                risks: { view: true, create: true, edit: true },
                assets: { view: true, create: true, edit: true },
                vendors: { view: true, create: true, edit: true },
                findings: { view: true, create: true, edit: true },
                comments: { create: true, moderate: true },
                tests: { view: true, create: true, execute: true },
                incidents: { view: true, manage: true },
                personnel: { view: true, manage: true },
                access_reviews: { view: true, create: true, decide: true, close: true },
                identity_reconciliation: { view: true, confirm: true },
                continuity: { edit: true },
                processes: { edit: true },
                frameworks: { view: true, install: true },
                audits: { view: true, manage: true, freeze: true, share: true, workpaper_view: true, fieldwork: true },
                reports: { view: true, export: true, schedule_external: true },
                agent_memory: { recall: true, view: true, manage: true },
                // Explicit false (U20): an OWNER or ADMIN sees no payroll, bank or
                // treasury data until an OWNER grants the key to their membership.
                erp: { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false },
                erp_accounting: { view: true, records_manage: true, accounting_manage: true, accounting_approve: true, filings_manage: true },
                erp_inventory: { view: true, warehouse: true, purchasing: true, sales: true, manage: true, approve: true },
                erp_hr: { view: true, manage: true, approve: true, team_view: true, payroll_prepare: true, payroll_approve: true },
                crm: { view: true, leads_manage: true, accounts_manage: true, team_manage: true, import: true, forms_manage: true, deals_manage: true, quotes_approve: true, finance_review: true, mail_review: true, campaigns_manage: true, campaigns_approve: true, fulfilment: true },
                admin: {
                    view: true, manage: true, members: true, sso: true, scim: true,
                    // Explicit false: ADMIN is NOT the tenant owner.
                    // Delete / DEK rotation / OWNER management require OWNER role.
                    tenant_lifecycle: false, owner_management: false,
                    compliance_dsar_view: true, compliance_dsar_manage: true,
                    // ADMIN holds this. Deciding which agents may act is
                    // operational administration, not tenant ownership — the
                    // two OWNER-only flags above are about the tenant's own
                    // existence and its owners, and an agent register is
                    // neither.
                    agent_registry: true,
                    // Reading the inventory (#3710): the register key's holders
                    // always could, and the view key is that read on its own.
                    agent_registry_view: true,
                    // Same reasoning, one notch narrower: deciding which tools
                    // an approved agent may reach is operational administration.
                    agent_tool_exposure: true,
                    // Same reasoning one axis further: editing a card is
                    // operational administration of an already-approved agent,
                    // not the authority to admit new ones.
                    agent_policy_card: true,
                    agent_kill_switch: true, agent_external_tools: true,
                    agent_harness_ingest: true,
                    integrations_ingest: true,
                    agent_rules_ingest: true,
                    agent_probes_ingest: true,
                    // Explicit false (#3699, owner default): ADMIN holds the
                    // register key, and an agent's accountable owner must not
                    // be movable by the role that owner is accountable to. An
                    // OWNER can grant it through a custom role.
                    agent_ownership: false,
                    // ADMIN holds it (#3680), by step 0e's permission table:
                    // what an agent is taught is operational administration of
                    // agents. The four-eyes rule is the author/approver split,
                    // which the usecase and a CHECK hold whoever holds the key.
                    agent_skill_review: true,
                    agent_skill_author: true,
                },
            };
        case 'EDITOR':
            return {
                controls: { view: true, create: true, edit: true },
                evidence: { view: true, upload: true, edit: true, download: true },
                // Editors cannot approve policies usually, or maybe they can?
                // Aligning with standard EDITOR: can't approve or admin.
                policies: { view: true, create: true, edit: true, approve: false },
                tasks: { view: true, create: true, edit: true, assign: true },
                risks: { view: true, create: true, edit: true },
                assets: { view: true, create: true, edit: true },
                vendors: { view: true, create: true, edit: true },
                findings: { view: true, create: true, edit: true },
                comments: { create: true, moderate: false },
                tests: { view: true, create: true, execute: true },
                incidents: { view: true, manage: false },
                // OWNER/ADMIN only — see the `personnel` docblock above.
                personnel: { view: false, manage: false },
                access_reviews: { view: true, create: false, decide: true, close: false },
                // Not a reader of the reconciliation queue: AUDITOR, OWNER and ADMIN only
                // (owner decision 2026-11-15, #5695). A custom role may still grant it.
                identity_reconciliation: { view: false, confirm: false },
                continuity: { edit: true },
                processes: { edit: true },
                frameworks: { view: true, install: false },
                audits: { view: true, manage: false, freeze: false, share: false, workpaper_view: false, fieldwork: true },
                reports: { view: true, export: true, schedule_external: false },
                // Recall only: a run this person starts keeps its agent's
                // memory; reading memories is the register's (owner decision).
                agent_memory: { recall: true, view: false, manage: false },
                erp: { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false },
                erp_accounting: { view: true, records_manage: true, accounting_manage: true, accounting_approve: false, filings_manage: false },
                erp_inventory: { view: true, warehouse: true, purchasing: true, sales: true, manage: false, approve: false },
                erp_hr: { view: false, manage: false, approve: false, team_view: true, payroll_prepare: false, payroll_approve: false },
                crm: { view: true, leads_manage: true, accounts_manage: true, team_manage: false, import: false, forms_manage: false, deals_manage: true, quotes_approve: false, finance_review: false, mail_review: false, campaigns_manage: false, campaigns_approve: false, fulfilment: false },
                admin: { view: false, manage: false, members: false, sso: false, scim: false, tenant_lifecycle: false, owner_management: false, compliance_dsar_view: false, compliance_dsar_manage: false, agent_registry: false, agent_registry_view: false, agent_tool_exposure: false, agent_policy_card: false, agent_kill_switch: false, agent_external_tools: false, agent_harness_ingest: false, integrations_ingest: false, agent_rules_ingest: false, agent_probes_ingest: false, agent_ownership: false, agent_skill_review: false, agent_skill_author: false },
            };
        case 'AUDITOR':
            return {
                controls: { view: true, create: false, edit: false },
                // Auditors can often download evidence but not upload/edit
                evidence: { view: true, upload: false, edit: false, download: true },
                policies: { view: true, create: false, edit: false, approve: false },
                // Auditors might be able to assign or comment on tasks, but typically read-only. We'll set read-only here.
                tasks: { view: true, create: false, edit: false, assign: false },
                risks: { view: true, create: false, edit: false },
                assets: { view: true, create: false, edit: false },
                vendors: { view: true, create: false, edit: false },
                findings: { view: true, create: true, edit: false },
                comments: { create: true, moderate: false },
                tests: { view: true, create: false, execute: false },
                incidents: { view: true, manage: false },
                // OWNER/ADMIN only — see the `personnel` docblock above.
                personnel: { view: false, manage: false },
                access_reviews: { view: true, create: false, decide: true, close: false },
                identity_reconciliation: { view: true, confirm: false },
                continuity: { edit: false },
                processes: { edit: false },
                frameworks: { view: true, install: false },
                // #6033 — no `share`: a pack is shared by built-in role, OWNER or
                // ADMIN (`lib/audit-readiness/access.ts`), so the key granted nothing.
                // #6034 — `workpaper_view`: an auditor reads the auditor agent's
                // workpapers for reliance review (owner decision 2026-11-29).
                audits: { view: true, manage: false, freeze: false, share: false, workpaper_view: true, fieldwork: true },
                reports: { view: true, export: true, schedule_external: false },
                // Recall only: a run this person starts keeps its agent's
                // memory; reading memories is the register's (owner decision).
                agent_memory: { recall: true, view: false, manage: false },
                erp: { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false },
                // Reads the accounting books, read only (owner decision, 2026-12-22).
                erp_accounting: { view: true, records_manage: false, accounting_manage: false, accounting_approve: false, filings_manage: false },
                erp_inventory: { view: true, warehouse: false, purchasing: false, sales: false, manage: false, approve: false },
                erp_hr: { view: false, manage: false, approve: false, team_view: false, payroll_prepare: false, payroll_approve: false },
                crm: { view: false, leads_manage: false, accounts_manage: false, team_manage: false, import: false, forms_manage: false, deals_manage: false, quotes_approve: false, finance_review: false, mail_review: false, campaigns_manage: false, campaigns_approve: false, fulfilment: false },
                admin: { view: false, manage: false, members: false, sso: false, scim: false, tenant_lifecycle: false, owner_management: false, compliance_dsar_view: true, compliance_dsar_manage: false, agent_registry: false, agent_registry_view: true, agent_tool_exposure: false, agent_policy_card: false, agent_kill_switch: false, agent_external_tools: false, agent_harness_ingest: false, integrations_ingest: false, agent_rules_ingest: false, agent_probes_ingest: false, agent_ownership: false, agent_skill_review: false, agent_skill_author: false },
            };
        case 'READER':
            return readerPermissions();
        case 'AI_ADMIN': {
            // #3699 — runs the agent register and can own and receive agents,
            // and is a READER everywhere else. READER's set exactly, with the
            // agent keys (`AGENT_ADMIN_KEYS`) switched on and nothing else:
            // no members, SSO, SCIM, billing or security settings
            // (`admin.manage`), no tenant lifecycle, no owner management, no
            // DSAR register and no admin console (`admin.view`). Reads, because
            // an administrator of agents has to see what the agents touch —
            // except the people layer, which it inherits from READER as
            // `personnel.view: false` (OWNER/ADMIN only, 2026-10-29).
            //
            // The coarse tier matches: `ROLE_ORDER.AI_ADMIN` is READER's level,
            // so `canWrite` / `canAdmin` are false and no usecase that gates on
            // the coarse tier alone admits this role. The agent usecases' own
            // floor admits a holder of the agent key the route requires
            // (`assertAgentGovernanceFloor`).
            const reader = readerPermissions();
            return {
                ...reader,
                // Agent memory is about agents (owner decision, 2026-12-20).
                agent_memory: { recall: true, view: true, manage: true },
                admin: {
                    ...reader.admin,
                    agent_registry: true,
                    agent_registry_view: true,
                    agent_tool_exposure: true,
                    agent_policy_card: true,
                    agent_kill_switch: true,
                    agent_external_tools: true,
                    agent_harness_ingest: true,
                    integrations_ingest: true,
                    agent_rules_ingest: true,
                    agent_probes_ingest: true,
                    agent_ownership: true,
                    agent_skill_review: true,
                    agent_skill_author: true,
                },
            };
        }
        case 'EXTERNAL_AUDITOR':
            // #6041 — an outside auditor holds NO permission key. What it may
            // read is its own grant on the request context
            // (`ctx.externalAudit`, Step 14), scoped to what the client
            // granted; were it a `<domain>.view` key here, every route reading
            // that key would admit it without the grant's cycle scope. The edge,
            // `getTenantCtx` and the `(app)` layout keep it out of everything
            // but `/t/:slug/external-audit/**` besides.
            return noPermissions();
        case 'CLIENT':
            // Infleqt Audit 2a (#6231) — a person at the audited company holds
            // NO permission key. What a Client may read and do is its own
            // scope (the evidence requests asked of it, Phase 2b), never a
            // `<domain>.view` key: one would admit it to every route reading
            // that key. The edge, `getTenantCtx` and the `(app)` layout keep it
            // out of everything but `/t/:slug/client/**` besides.
            return noPermissions();
        case 'PROJECT_GUEST':
            // Module map, 8.4f — a person of another company holds NO permission
            // key, the Islestone module's among them. What they may do is a list
            // of that module's requests, each with the keys it holds
            // (`src/lib/modules/pm/contract/guest-routes.ts`), which
            // `getTenantCtx` gives to a listed request and nothing else does.
            return noPermissions();
        default: {
            // Exhaustive: a new `Role` is a type error here rather than a
            // silent READER. At runtime an unrecognised value (a stale claim,
            // a hand-written row) still fails CLOSED to READER.
            const unhandled: never = role;
            void unhandled;
            return readerPermissions();
        }
    }
}

/**
 * Every key of every domain false, built from `PERMISSION_SCHEMA` so a key
 * added to the schema is false here without anybody remembering this function
 * (#6041, the External auditor's set).
 */
export function noPermissions(): PermissionSet {
    const set: Record<string, Record<string, boolean>> = {};
    for (const [domain, actions] of Object.entries(PERMISSION_SCHEMA)) {
        set[domain] = Object.fromEntries(actions.map((action) => [action, false]));
    }
    return set as unknown as PermissionSet;
}

/**
 * READER's set — every domain readable except the people layer
 * (`personnel.view` is OWNER/ADMIN only), nothing writable, no admin key.
 */
function readerPermissions(): InflectPermissionSet {
    return {
        controls: { view: true, create: false, edit: false },
        evidence: { view: true, upload: false, edit: false, download: true },
        policies: { view: true, create: false, edit: false, approve: false },
        tasks: { view: true, create: false, edit: false, assign: false },
        risks: { view: true, create: false, edit: false },
        assets: { view: true, create: false, edit: false },
        vendors: { view: true, create: false, edit: false },
        findings: { view: true, create: false, edit: false },
        comments: { create: false, moderate: false },
        tests: { view: true, create: false, execute: false },
        incidents: { view: true, manage: false },
        // OWNER/ADMIN only — see the `personnel` docblock on `PermissionSet`.
        personnel: { view: false, manage: false },
        access_reviews: { view: true, create: false, decide: true, close: false },
        // Not a reader of the reconciliation queue: AUDITOR, OWNER and ADMIN only
        // (owner decision 2026-11-15, #5695). A custom role may still grant it.
        identity_reconciliation: { view: false, confirm: false },
        continuity: { edit: false },
        processes: { edit: false },
        frameworks: { view: true, install: false },
        audits: { view: true, manage: false, freeze: false, share: false, workpaper_view: false, fieldwork: false },
        reports: { view: true, export: false, schedule_external: false },
        agent_memory: { recall: true, view: false, manage: false },
        erp: { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false },
        erp_accounting: { view: true, records_manage: false, accounting_manage: false, accounting_approve: false, filings_manage: false },
        erp_inventory: { view: true, warehouse: false, purchasing: false, sales: false, manage: false, approve: false },
        erp_hr: { view: false, manage: false, approve: false, team_view: true, payroll_prepare: false, payroll_approve: false },
        crm: { view: true, leads_manage: false, accounts_manage: false, team_manage: false, import: false, forms_manage: false, deals_manage: false, quotes_approve: false, finance_review: false, mail_review: false, campaigns_manage: false, campaigns_approve: false, fulfilment: false },
        admin: { view: false, manage: false, members: false, sso: false, scim: false, tenant_lifecycle: false, owner_management: false, compliance_dsar_view: false, compliance_dsar_manage: false, agent_registry: false, agent_registry_view: false, agent_tool_exposure: false, agent_policy_card: false, agent_kill_switch: false, agent_external_tools: false, agent_harness_ingest: false, integrations_ingest: false, agent_rules_ingest: false, agent_probes_ingest: false, agent_ownership: false, agent_skill_review: false, agent_skill_author: false },
    };
}

// ─── Hub-and-spoke organization permissions (Epic O-2) ────────────────────
//
// Org-level permissions are deliberately KEPT SEPARATE from the tenant-
// level `PermissionSet` rather than nested inside it. The two govern
// different domains: tenant `PermissionSet` controls per-tenant
// resource access (controls, evidence, risks, etc.); `OrgPermissionSet`
// controls portfolio-level access (the org dashboard, tenant lifecycle
// under the org, org member management).
//
// They never mix: a request resolves EITHER `RequestContext` (tenant
// scope, via `getTenantCtx`) OR `OrgContext` (org scope, via
// `getOrgCtx`) — never both at the same time. The drill-down from
// portfolio → tenant detail re-resolves as `RequestContext` against
// the ADMIN membership provisioned in every child tenant for an org
// administrator (`usecases/org-provisioning.ts`), where the existing
// per-tenant permissions take over.

/**
 * Portfolio-level permissions for a hub-and-spoke organization.
 *
 *   - canViewPortfolio  — see the org dashboard summary cards
 *                         (snapshot aggregates across child tenants).
 *   - canDrillDown      — open per-tenant detail rows from the
 *                         portfolio. ORG_ADMIN and ORG_OWNER — relies on
 *                         the ADMIN `TenantMembership` provisioned in
 *                         every child tenant; ORG_READER doesn't
 *                         get that provisioning, so even if the
 *                         UI hint were `true` they'd 403 at the
 *                         tenant RLS layer.
 *   - canExportReports  — CSV/PDF export of portfolio summary +
 *                         non-performing items. Available to both
 *                         org roles; the export only contains data
 *                         the role can see (snapshot data for both;
 *                         drill-down content for ORG_ADMIN only).
 *   - canManageTenants  — create new tenants under the org, link
 *                         existing tenants, delete them. ORG_OWNER only
 *                         since #4576 deploy 2 (it was ORG_ADMIN).
 *   - canManageMembers  — add / remove / role-change org members.
 *                         ORG_ADMIN only.
 *   - canConfigureDashboard — add / update / delete the widgets that
 *                         compose the org-level dashboard. ORG_ADMIN
 *                         only. Read access to the rendered dashboard
 *                         is gated by `canViewPortfolio`; this flag
 *                         only controls the configuration layer
 *                         (Epic 41 — Configurable Dashboard Widget Engine).
 */
export type OrgPermissionSet = {
    canViewPortfolio: boolean;
    canDrillDown: boolean;
    canExportReports: boolean;
    canManageTenants: boolean;
    /**
     * Create a workspace under the organization. An owner always may; an
     * admin may in an audit firm (Infleqt Audit 1a, owner decision
     * 2026-12-10), where a new workspace is a new client. Removing one stays
     * `canManageTenants`.
     */
    canCreateTenants: boolean;
    canManageMembers: boolean;
    canConfigureDashboard: boolean;
    /**
     * Set the org-wide threat posture (the ORG_THREAT_LEVEL widget).
     * Narrower-intent than `canConfigureDashboard` — broadcasting a
     * curated security signal is more privileged than moving a widget,
     * so it gets its own flag (ORG_ADMIN only) even though both map to
     * ORG_ADMIN in v1. The set action audits via ORG_THREAT_LEVEL_SET.
     */
    canSetThreatLevel: boolean;
    /**
     * Set the org security-maturity rating (the ORG_MATURITY widget).
     * Like canSetThreatLevel, a privileged curated-judgment action
     * (ORG_ADMIN only); audits via ORG_MATURITY_RATING_SET.
     */
    canSetMaturity: boolean;
    /**
     * Turn the agent profile surface and the Tool Runner engine on or off for
     * the organization's workspaces, where the deployment leaves them open
     * (#4557). ORG_ADMIN and ORG_OWNER.
     * Reading the switches takes only `canViewPortfolio`.
     */
    canManageAgentSwitches: boolean;
    /**
     * Switch a granted module (CRM, ERP) off, or back on, for one of the
     * organization's workspaces (Inflect Business P02.1, U26). ORG_ADMIN and
     * ORG_OWNER. It only narrows: granting a module to the organization is the
     * platform operator's. Reading the grants takes only `canViewPortfolio`.
     */
    canManageModules: boolean;
    /**
     * Promote a member to ORG_OWNER, and demote or remove an ORG_OWNER
     * (#4576). ORG_OWNER only. The last owner is kept by the usecase and by
     * the `org_membership_last_owner_guard` trigger.
     */
    canManageOwners: boolean;
    /**
     * Turn an LLM evaluation nightly (garak, Ragas, Inspect) on or off
     * (owner decision 2026-11-27). ORG_OWNER only, and only in an operator
     * organization named in `EVALS_SWITCH_ORG_SLUGS`: that second condition is
     * environmental, so the usecase asks it (`evalSwitchRefusal`). Reading the
     * state takes only the card's visibility.
     */
    canSwitchEvalNightlies: boolean;
};

/**
 * Maps an OrgRole to its concrete permission booleans.
 *
 * The role-to-permission mapping is intentionally hard-coded (no
 * custom-role overrides at the org layer in v1) — org membership
 * roles are simple by design, and any future complexity is better
 * addressed by adding new roles than by per-org policy blobs.
 */
export function getOrgPermissions(role: OrgRole, edition: ProductEdition = 'COMPLIANCE'): OrgPermissionSet {
    switch (role) {
        // #4576 (owner decision, 2026-10-30): an owner holds everything an
        // admin holds, plus the owner-only powers — managing owners and the
        // tenants under the organization. Deleting or renaming the organization
        // is owner-only too; no such feature exists yet, and when it is built
        // it takes `canManageOwners`' tier.
        case 'ORG_OWNER':
            return {
                canViewPortfolio: true,
                canDrillDown: true,
                canExportReports: true,
                canManageTenants: true,
                canCreateTenants: true,
                canManageMembers: true,
                canConfigureDashboard: true,
                canSetThreatLevel: true,
                canSetMaturity: true,
                canManageAgentSwitches: true,
                canManageModules: true,
                canManageOwners: true,
                canSwitchEvalNightlies: true,
            };
        case 'ORG_ADMIN':
            return {
                canViewPortfolio: true,
                canDrillDown: true,
                canExportReports: true,
                // Owner-only since #4576 deploy 2.
                canManageTenants: false,
                // An audit firm's admins open clients (1a); removing one is
                // still the owner's.
                canCreateTenants: edition === 'AUDIT',
                canManageMembers: true,
                canConfigureDashboard: true,
                canSetThreatLevel: true,
                canSetMaturity: true,
                canManageAgentSwitches: true,
                canManageModules: true,
                canManageOwners: false,
                canSwitchEvalNightlies: false,
            };
        case 'ORG_READER':
            return {
                // Portfolio summary only — no per-tenant drill-down,
                // no management. Future portfolio-only personas (e.g.
                // a board member who needs read-only attestation
                // visibility) slot in here.
                canViewPortfolio: true,
                canDrillDown: false,
                canExportReports: true,
                canManageTenants: false,
                canCreateTenants: false,
                canManageMembers: false,
                canConfigureDashboard: false,
                canSetThreatLevel: false,
                canSetMaturity: false,
                canManageAgentSwitches: false,
                canManageModules: false,
                canManageOwners: false,
                canSwitchEvalNightlies: false,
            };
        default: {
            // Defensive — Prisma's enum is closed, so the runtime
            // should never reach here. Returning the zero-permission
            // bag matches the fail-closed posture of every other
            // permission helper in this file.
            const _exhaustive: never = role;
            void _exhaustive;
            return {
                canViewPortfolio: false,
                canDrillDown: false,
                canExportReports: false,
                canManageTenants: false,
                canCreateTenants: false,
                canManageMembers: false,
                canConfigureDashboard: false,
                canSetThreatLevel: false,
                canSetMaturity: false,
                canManageAgentSwitches: false,
                canManageModules: false,
                canManageOwners: false,
                canSwitchEvalNightlies: false,
            };
        }
    }
}

// ─── Custom Role Helpers ───────────────────────────────────────────────────

/**
 * Validates that a JSON value conforms to the PermissionSet shape.
 * Returns a list of error strings; empty list = valid.
 *
 * Used at write-time (creating/updating custom roles) to prevent
 * saving malformed permission blobs.
 */
export function validatePermissionsJson(json: unknown): string[] {
    const errors: string[] = [];

    if (typeof json !== 'object' || json === null || Array.isArray(json)) {
        return ['permissionsJson must be a non-null object'];
    }

    const obj = json as Record<string, unknown>;
    const expectedDomains = Object.keys(PERMISSION_SCHEMA) as (keyof PermissionSet)[];
    const actualDomains = Object.keys(obj);

    // Check for missing domains
    for (const domain of expectedDomains) {
        // A role-layered module's domain (owner decision 819): a custom role
        // never carries one. It may be left out, and stated only with every
        // key false; its keys come from the person's role in the module.
        if (layerOfPermissionDomain(domain)) {
            const value = obj[domain];
            if (value === undefined) continue;
            if (typeof value !== 'object' || value === null) {
                errors.push(`Permission domain "${domain}" must be an object`);
                continue;
            }
            for (const [action, granted] of Object.entries(value as Record<string, unknown>)) {
                if (!PERMISSION_SCHEMA[domain].includes(action)) {
                    errors.push(`Unexpected action "${domain}.${action}"`);
                } else if (granted !== false) {
                    errors.push(`"${domain}.${action}" is granted by the person's role in the module, never by a custom role`);
                }
            }
            continue;
        }
        if (!(domain in obj)) {
            errors.push(`Missing permission domain: "${domain}"`);
            continue;
        }

        const domainValue = obj[domain];
        if (typeof domainValue !== 'object' || domainValue === null) {
            errors.push(`Permission domain "${domain}" must be an object`);
            continue;
        }

        const domainObj = domainValue as Record<string, unknown>;
        const expectedActions = PERMISSION_SCHEMA[domain];

        for (const action of expectedActions) {
            if (!(action in domainObj)) {
                errors.push(`Missing action "${domain}.${action}"`);
            } else if (typeof domainObj[action] !== 'boolean') {
                errors.push(`"${domain}.${action}" must be boolean, got ${typeof domainObj[action]}`);
            } else if (domainObj[action] === true && isRestrictedPermission(domain, action)) {
                errors.push(`"${domain}.${action}" is granted to a person by an owner, never by a role`);
            }
        }

        // Check for unexpected actions
        for (const action of Object.keys(domainObj)) {
            if (!expectedActions.includes(action)) {
                errors.push(`Unexpected action "${domain}.${action}"`);
            }
        }
    }

    // Check for unexpected domains
    for (const domain of actualDomains) {
        if (!expectedDomains.includes(domain as keyof PermissionSet)) {
            errors.push(`Unexpected permission domain: "${domain}"`);
        }
    }

    return errors;
}

/**
 * Keys a stored custom-role blob that predates them takes from ANOTHER key of
 * the same blob rather than from its base role (#3749).
 *
 * A key that splits a read off an existing key would otherwise widen any custom
 * role that had switched the existing key off: the base role's default is
 * `true` wherever the base holds the existing key. `audits.workpaper_view` is
 * the read half of `audits.manage`, so a blob saved before it existed reads
 * workpapers exactly when it could before: when it held `audits.manage`.
 */
const DERIVED_FROM: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    // #6035: a stored role that predates fieldwork records results only when
    // it could manage audits before; it gains no write it did not have.
    audits: { workpaper_view: 'manage', fieldwork: 'manage' },
    // #3778: a role that could author through the review key before the split
    // keeps authoring, and one that could not does not gain it.
    admin: { agent_skill_author: 'agent_skill_review' },
};

/**
 * Keys a stored blob that predates them takes from a key in ANOTHER domain of
 * the same blob (agent memory, Step 4). `DERIVED_FROM` reads a sibling key, so
 * it cannot help a domain the blob does not have at all.
 *
 * Reading and removing an agent's memories needed `admin.agent_registry` (or,
 * for reading, the inventory view key) before the domain existed. A role takes
 * both from its own register key: a role that held it keeps reading and
 * removing, one that did not gains neither, whatever its base. The view key is
 * not a source: AUDITOR holds it and does not read memories (owner decision).
 */
const DERIVED_FROM_KEY: Readonly<Record<string, Readonly<Record<string, readonly [string, string]>>>> = {
    agent_memory: { view: ['admin', 'agent_registry'], manage: ['admin', 'agent_registry'] },
};

/** The source a stored blob states for `domain.action`, if any. */
function derivedFromOtherDomain(
    obj: Record<string, Record<string, unknown>>,
    domain: string,
    action: string,
): boolean | undefined {
    const source = DERIVED_FROM_KEY[domain]?.[action];
    if (source === undefined) return undefined;
    const [sourceDomain, sourceAction] = source;
    const holder = obj[sourceDomain];
    if (typeof holder !== 'object' || holder === null) return undefined;
    const value = holder[sourceAction];
    return typeof value === 'boolean' ? value : undefined;
}

/**
 * Safely parses a permissionsJson blob from the database into a typed PermissionSet.
 * Falls back to the baseRole's defaults for any missing or invalid fields.
 *
 * Used at read-time to ensure the runtime always has a complete, valid PermissionSet
 * even if the stored JSON is partially malformed (defensive programming). A key
 * named in `DERIVED_FROM` falls back to its source key in the blob first.
 */
export function parsePermissionsJson(json: unknown, baseRole: Role): PermissionSet {
    const defaults = getPermissionsForRole(baseRole);

    if (typeof json !== 'object' || json === null || Array.isArray(json)) {
        return defaults;
    }

    const obj = json as Record<string, Record<string, unknown>>;
    const result = { ...defaults };

    for (const domain of Object.keys(PERMISSION_SCHEMA) as (keyof PermissionSet)[]) {
        // A role-layered module's domain is never read from a role (owner
        // decision 819): it keeps the base role's all-false whatever the blob says.
        if (layerOfPermissionDomain(domain)) continue;
        const stated = domain in obj && typeof obj[domain] === 'object' && obj[domain] !== null;
        if (!stated && DERIVED_FROM_KEY[domain]) {
            // A domain the blob predates: each derived key from its source.
            const domainResult: Record<string, boolean> = { ...defaults[domain] };
            for (const action of PERMISSION_SCHEMA[domain]) {
                const derived = derivedFromOtherDomain(obj, domain, action);
                if (derived !== undefined) domainResult[action] = derived;
            }
            (result as Record<keyof PermissionSet, Record<string, boolean>>)[domain] = domainResult;
            continue;
        }
        if (stated) {
            const actions = PERMISSION_SCHEMA[domain];
            const domainResult: Record<string, boolean> = { ...defaults[domain] };

            for (const action of actions) {
                // A restricted key is never read from a role (U20): it keeps
                // the base role's `false` whatever the blob says.
                if (isRestrictedPermission(domain, action)) continue;
                if (action in obj[domain] && typeof obj[domain][action] === 'boolean') {
                    domainResult[action] = obj[domain][action] as boolean;
                    continue;
                }
                const source = DERIVED_FROM[domain]?.[action];
                if (source !== undefined && typeof obj[domain][source] === 'boolean') {
                    domainResult[action] = obj[domain][source] as boolean;
                    continue;
                }
                const derived = derivedFromOtherDomain(obj, domain, action);
                if (derived !== undefined) domainResult[action] = derived;
            }

            (result as Record<keyof PermissionSet, Record<string, boolean>>)[domain] = domainResult;
        }
    }

    return result;
}

/**
 * The permission set a MEMBERSHIP resolves to: the custom role's, parsed over
 * its base role, when it has one, the built-in role's otherwise; then each
 * role-layered module's domains from the person's role in that module
 * (`withModuleRoles`, owner decision 802); then the restricted keys an OWNER
 * granted the membership (U20). Switching off the modules the workspace does
 * not hold (`withHeldModules`) is the caller's, which knows the workspace.
 *
 * The ONE path from a membership to its keys: `resolveTenantContext` (every
 * request), the job and initiator contexts (`context-system.ts`) and every
 * usecase predicting what ANOTHER member may do (the agent ownership transfer
 * #3698, reviewer and requestee eligibility) call it.
 *
 * `moduleRoles` are the membership's `TenantModuleRole` rows. A caller that
 * did not read them leaves it out, and every layered module's keys are then
 * false: a caller that reads only inflect's keys pays no query, and one that
 * forgot to read the rows fails closed rather than handing out the default.
 */
export function permissionsForMembership(membership: {
    role: Role;
    customRole: { permissionsJson: unknown; baseRole: Role } | null;
    /** The restricted keys an OWNER granted the membership (U20); absent is none. */
    restrictedAccess?: readonly string[] | null;
    /** The membership's module role rows; absent is no module role at all. */
    moduleRoles?: readonly ModuleRoleRow[] | null;
}): PermissionSet {
    const set = membership.customRole
        ? parsePermissionsJson(membership.customRole.permissionsJson, membership.customRole.baseRole)
        : getPermissionsForRole(membership.role);
    const roles = membership.moduleRoles
        ? resolveModuleRoles(membership.moduleRoles, membershipInflectRole(membership))
        : {};
    return withRestrictedAccess(withModuleRoles(set, roles), membership.restrictedAccess);
}

/**
 * The inflect role a membership's keys resolve from: its custom role's base
 * when it carries one, else its built-in role. A confined role and an OWNER
 * never carry a custom role (`BUILT_IN_SCOPE_ROLES`), so their own role is
 * what is read for them.
 */
export function membershipInflectRole(membership: {
    role: Role;
    customRole: { baseRole: Role } | null;
}): Role {
    return membership.customRole?.baseRole ?? membership.role;
}

/**
 * Each role-layered module's resolved role for one membership (owner
 * decisions 802 and 817), from its `TenantModuleRole` rows: the layer's
 * `resolve` (inflect's OWNER is always the module's OWNER, a confined role is
 * nobody, a member with no row takes the default from the inflect role). With
 * `held`, only the modules the workspace holds have an entry, which is what a
 * request context carries (`ctx.moduleRoles`).
 */
export function resolveModuleRoles(
    rows: readonly ModuleRoleRow[],
    inflectRole: Role,
    held?: readonly string[] | null,
): ModuleRoles {
    const out: ModuleRoles = {};
    for (const layer of moduleRoleLayers()) {
        if (held && !held.includes(layer.module)) continue;
        const row = rows.find((r) => r.module === layer.module);
        out[layer.module] = layer.resolve(row?.role ?? null, inflectRole);
    }
    return out;
}

/**
 * `set` with each role-layered module's domains replaced by what the person's
 * module role holds (`moduleRoles`); a module with no entry, or `null`, gives
 * every key of its domains false. A module without a layer keeps its keys from
 * the inflect role. Never touches inflect's own domains.
 */
export function withModuleRoles(set: PermissionSet, moduleRoles: ModuleRoles): PermissionSet {
    const out = { ...set } as unknown as Record<string, Record<string, boolean>>;
    for (const layer of moduleRoleLayers()) {
        const slice = layer.permissionsForRole(moduleRoles[layer.module] ?? null);
        for (const domain of Object.keys(layer.schema)) {
            out[domain] = { ...slice[domain] };
        }
    }
    return out as unknown as PermissionSet;
}

/**
 * What a job's system context holds in each held, role-layered module: the
 * layer's `systemRole` (PM's is ADMIN), as the context holds ADMIN's inflect
 * keys. A module the job does not hold has no entry.
 */
export function systemModuleRoles(held: readonly string[] | null | undefined): ModuleRoles {
    const out: ModuleRoles = {};
    for (const layer of moduleRoleLayers()) {
        if (held?.includes(layer.module)) out[layer.module] = layer.systemRole;
    }
    return out;
}

/**
 * A context's role in a layered module, read from `ctx.moduleRoles`. Module
 * code asks keys, never roles; the few places that read a role (Islestone's
 * project visibility: every live project for OWNER to VIEWER, none for GUEST)
 * go through this one helper.
 */
export function moduleRoleOf(
    ctx: { moduleRoles?: ModuleRoles },
    module: GrantedModuleId,
): string | null {
    return ctx.moduleRoles?.[module] ?? null;
}

// ─── Privilege-escalation guard ──────────────────────────────────────

/**
 * A single permission the grantor does not itself hold.
 * Shaped `domain.action` (e.g. `admin.tenant_lifecycle`).
 */
export type PermissionKey = string;

/**
 * Which permissions in `granted` exceed `held` — i.e. are `true` in the
 * set being handed out while `false` for the person handing it out.
 *
 * ─── Why this exists ────────────────────────────────────────────────
 *
 * Custom roles resolve through `parsePermissionsJson`, which merges the
 * role's JSON over its base-role defaults. `PERMISSION_SCHEMA.admin`
 * includes `tenant_lifecycle` and `owner_management` — the two flags that
 * separate OWNER from ADMIN and gate deleting the tenant, rotating the
 * tenant DEK, and managing OWNERs.
 *
 * Every custom-role entrypoint is gated on `assertCanAdmin`, so an ADMIN
 * could previously mint a role setting those two true, assign it to
 * themselves, and hold OWNER-only powers on the next request. The enum
 * path makes that impossible at compile time
 * (`getPermissionsForRole('ADMIN').admin.tenant_lifecycle` is `false` by
 * type); the custom-role path bypassed it entirely.
 *
 * The invariant is the ordinary one for delegated authority: you cannot
 * grant what you do not hold. Revoking is always allowed — handing out
 * LESS than you hold is not escalation.
 */
export function permissionsExceeding(
    granted: PermissionSet,
    held: PermissionSet,
): PermissionKey[] {
    const exceeded: PermissionKey[] = [];
    for (const domain of Object.keys(PERMISSION_SCHEMA) as (keyof PermissionSet)[]) {
        for (const action of PERMISSION_SCHEMA[domain]) {
            const wants = (granted[domain] as Record<string, boolean> | undefined)?.[action];
            const has = (held[domain] as Record<string, boolean> | undefined)?.[action];
            if (wants === true && has !== true) exceeded.push(`${domain}.${action}`);
        }
    }
    return exceeded;
}
