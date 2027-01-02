'use strict';

/**
 * THE MODULE BOUNDARIES — one definition, three consumers.
 *
 * Inflect is being split into four modules a workspace can hold separately:
 * GRC, Audit, CRM and ERP (Inflect Business is the CRM + ERP bundle), on top
 * of a fifth owner, Platform. `docs/inflect-business/ownership-map.json` gives
 * every route root, job, role and Prisma model one owner. This file says which
 * SOURCE FILES belong to which module, and what may cross between them. It is
 * read by:
 *
 *   - `local/module-boundaries` (eslint-rules/rules/module-boundaries.js), the
 *     import rule, turned on for `src/` in `eslint.config.mjs`;
 *   - `tests/guardrails/module-data-access.test.ts`, which holds each file to
 *     the Prisma models its module may touch;
 *   - `tests/guardrails/module-route-placement.test.ts`, which holds the map's
 *     CRM and ERP routes to the same path rule.
 *
 * ── Which module a file belongs to ───────────────────────────────────
 *
 * CRM and ERP are new code, so they are born isolated and found BY PATH: a file
 * is CRM's when a segment of its path (a directory, or the file's own name
 * without extension) is `crm` or starts with `crm-`, and ERP's likewise. So:
 *
 *   src/app/t/[tenantSlug]/(app)/crm/accounts/page.tsx   CRM
 *   src/app/api/t/[tenantSlug]/erp/books/route.ts   ERP
 *   src/app-layer/usecases/crm/leads.ts                  CRM
 *   src/lib/modules/erp/manifest.ts                      ERP
 *   src/app/t/[tenantSlug]/(app)/reports/crm-pipeline/   CRM (a route under a shared root)
 *
 * Everything else is LEGACY: GRC, Audit and Platform, which already live
 * together and stay where they are. The system is closed on purpose. A CRM
 * file put somewhere the path rule does not see is legacy code, and legacy code
 * may neither import CRM internals nor touch a CRM model, so a misplaced file
 * cannot do CRM's work without being moved under a `crm` segment.
 *
 * ── What may cross ───────────────────────────────────────────────────
 *
 *   1. Nobody outside a module imports its internals. The one way in is the
 *      module's CONTRACT, `src/lib/modules/<m>/contract.ts` or
 *      `src/lib/modules/<m>/contract/**`: types, versioned schemas and
 *      constants another module may depend on. CRM and ERP reach each other
 *      only through it, and so does legacy code.
 *   2. A contract does not import its own module's internals, so it cannot
 *      launder them: it is a self-contained, versioned surface.
 *   3. The SEAMS below may import a module's declared entry point: the
 *      module registry importing each manifest (P01.1), the tool registry each
 *      module's agent tools (U25) and the job runner each module's jobs (P04.1).
 *   4. CRM and ERP may import `src/lib/**`, `src/components/**`, `src/env*`,
 *      `@inflect/ui/*` and packages freely: that is shared infrastructure and
 *      UI. `src/app-layer/**` is where domain logic and data access live, and
 *      outside the module's own tree it is GRC, Audit and Platform domain code,
 *      so a module imports from it only what PLATFORM_APP_LAYER lists, plus
 *      what FOREIGN_APP_LAYER grants that module by name, with a reason.
 *      Reusing a GRC usecase is such a grant: a reviewed line here, never a
 *      silent import. The task engine is Platform, not GRC, so it is listed
 *      in PLATFORM_APP_LAYER for every module.
 *
 *   5. The agentic engine is Platform (U25). Module code loads no model or
 *      agent SDK (AGENT_PACKAGES), and imports nothing from the engine's trees
 *      (AGENT_ENGINE_TREES) but what AGENT_ENGINE_SEAMS lists: today, types
 *      from `src/lib/mcp/tools/types` into `src/lib/modules/<m>/agent-tools`,
 *      where the module declares its agent tools as data. The registry
 *      imports that file (a SEAM) and the shared engine runs the tools.
 *
 * `src/app/**` route-local code is already route-private for everybody
 * (`tests/guards/route-import-boundaries.test.ts`), so it is not repeated here.
 *
 * ── What it cannot see ───────────────────────────────────────────────
 *
 * `src/lib/**` mixes infrastructure with some GRC domain libraries, and the
 * rule lets a module import all of it. Data access is the stronger line, and
 * it is held separately: a module touches only its own, Platform's and
 * explicitly shared models, whatever it imports.
 */

const path = require('node:path');

/** The modules whose code is isolated by path. GRC, Audit and Platform are legacy. */
const PATH_MODULES = ['CRM', 'ERP', 'PM'];

/**
 * Modules that run a work engine of their own instead of the Platform task
 * engine, so are refused the task engine's entries in PLATFORM_APP_LAYER.
 * Owner decision 799 (2026-12-17) reversed D11 for the Islestone module, whose
 * root is `pm`; `tests/guardrails/module-task-engine.test.ts` holds the same
 * list (`SEPARATE_WORK_ENGINES`) with its reason. A module joins only by a
 * recorded decision of its own, never as "any module".
 */
const SEPARATE_WORK_ENGINE_MODULES = ['PM'];

const SOURCE_EXTENSIONS = /\.(?:d\.ts|tsx|ts|jsx|js|mjs|cjs|json|prisma)$/;

/**
 * Seams: a legacy file that may import a module's declared entry point.
 * `{m}` is the module's lower-case name. Each one is a reviewed decision.
 */
const SEAMS = [
    {
        importer: 'src/app-layer/usecases/person-export-hooks',
        target: 'src/lib/modules/{m}/person-export',
        reason: "F4: a one-person export reads what each module holds about the person through the module's declared exporter, in a read-only transaction that holds the module. The dependency points from Platform to the module, never back.",
    },
    {
        importer: 'src/app-layer/usecases/data-subject-hooks',
        target: 'src/lib/modules/{m}/data-subjects',
        reason: "F4: a data subject request may name a person a module holds (a CRM contact). Platform's register asks the module's declared step whether the handler may record it and what the register may show of it. The dependency points from Platform to the module, never back.",
    },
    {
        importer: 'src/app-layer/jobs/dsar-erasure',
        target: 'src/lib/modules/{m}/erasure',
        reason: "P22: a data subject's erasure restricts the records a module must keep by law, inside the erasure's own transaction, through the module's declared step. The dependency points from the erasure to the module, never back.",
    },
    {
        importer: 'src/lib/modules/registry',
        target: 'src/lib/modules/{m}/manifest',
        reason: 'P01.1: the registry imports one manifest per module; navigation, the gate and the switcher read modules only through it.',
    },
    {
        importer: 'src/data/error-i18n/bg/index',
        target: 'src/data/error-i18n/bg/{m}',
        reason: "#6712: the one error translator reads the Bulgarian of each module's refusals from the module's own file, so that two modules' pull requests do not write in one. The files are data: an English sentence and its translation.",
    },
    {
        importer: 'src/lib/mcp/tools/registry',
        target: 'src/lib/modules/{m}/agent-tools',
        reason: "U25: the one tool registry imports each module's declared agent tools and offers them only while the module's grant holds. The dependency points from the engine to the module, never back.",
    },
    {
        importer: 'src/app-layer/jobs/executor-registry',
        target: 'src/lib/modules/{m}/jobs',
        reason: "P04.1 (D16): the one job runner imports each module's declared jobs and runs a `crm-…` / `erp-…` / `pm-…` job only while the workspace holds the module (readModuleJobAdmission). The dependency points from the runner to the module, never back.",
    },
    {
        importer: 'src/app-layer/usecases/member-removal-hooks',
        target: 'src/lib/modules/{m}/member-removal',
        reason: "P8: Platform's member removal runs each module's declared hook in its own transaction, so a key from a module table to the membership does not refuse the delete. The dependency points from the removal to the module, never back.",
    },
    {
        importer: 'src/app-layer/usecases/leaver-access-hooks',
        target: 'src/lib/modules/{m}/leaver-access',
        reason: "Owner decision 2026-12-29: keys and links end with the membership of whoever made them. Platform's one function asks each module's declared hook which of its own do, and to stop them, by ids alone and in its own transaction. The dependency points from Platform to the module, never back.",
    },
    {
        importer: 'src/app-layer/usecases/tenant-purge-hooks',
        target: 'src/lib/modules/{m}/tenant-purge',
        reason: "Islestone module A31a: Platform's tenant purge runs each module's declared hook, so bytes a module's rows name in the object store go with the rows. The dependency points from the purge to the module, never back.",
    },
    {
        importer: 'src/lib/modules/access-changes',
        target: 'src/lib/modules/{m}/access-changes',
        reason: "Islestone module A25: Platform tells each module's declared hook that a member's access or a person's sessions changed, after the commit, so a connection the module holds open is re-checked at once and not at its next minute. Ids only; the dependency points from Platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/api-key-limits',
        target: 'src/lib/modules/{m}/api-key-limits',
        reason: "Islestone module A37: an API key is Platform's; a module may narrow one further on records only it knows (PM's projects). Platform's key create, verification and list ask each module's declared hook. The dependency points from Platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/event-contracts',
        target: 'src/lib/modules/{m}/events',
        reason: "Microservice enabler E1 (D16): the one event contract registry imports each module's published event contracts, read by the outbox writer, its dispatcher and the AsyncAPI document. Data only, kept out of the manifests the browser reads; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/email-templates',
        target: 'src/lib/modules/{m}/emails',
        reason: "Islestone module A9: Platform's email builder asks the one module email registry for a module's type (its prefix, `PM_`), which imports that module's declared templates, and its last word on an email as it leaves (A33e). A Platform or GRC file never names a module's type; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/notification-sentences',
        target: 'src/lib/modules/{m}/notification-sentences',
        reason: "Islestone module A12b: a bell stores English and the reader's side words it back; for a module's type (its prefix, `PM_`) the platform's reader and its mute list ask the one registry, which imports that module's declared sentences. A Platform or GRC file never names a module's type; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/app-layer/automation/module-actions',
        target: 'src/lib/modules/{m}/automation-actions',
        reason: "P11.3a: a module's rule is an AutomationRule tagged with its module, fired by the one event dispatcher and executor; the executor imports each module's declared rule actions and runs one only while the workspace holds the module (readModuleJobAdmission). The dependency points from the platform's executor to the module, never back.",
    },
    {
        importer: 'src/lib/modules/agent-templates',
        target: 'src/lib/modules/{m}/agent-templates',
        reason: "P11.3c (U25): the one agent template registry imports each module's declared agent templates, read only by the platform's lightweight agent builder, which offers a module's templates only where the workspace holds the module. Data only, kept out of the manifests the browser reads; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/agent-proposals',
        target: 'src/lib/modules/{m}/agent-proposals',
        reason: "P11.3c3 (U25): the one proposal queue reaches a module's records only through the module's declared proposal actions. The registry imports each module's actions; the propose tools offer one only while the workspace holds the module, and approving one runs the module's own usecase as the approver. The dependency points from the platform's queue to the module, never back.",
    },
    {
        importer: 'src/lib/modules/agent-runs',
        target: 'src/lib/modules/{m}/agent-runs',
        reason: "Islestone 6.3c (U25): a run a module asked for ends in the platform's engine, and the job that notices it hands the result to the module's declared handler. The registry imports each module's handler; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/assistant',
        target: 'src/lib/modules/{m}/assistant',
        reason: "Islestone 6.4a (U25): the one in-product assistant is told by each module's declaration what its subject is, which record a page of it shows and how its tools are named to a person. Data and pure functions; the registry imports each module's declaration, and the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/components/assistant/module-records',
        target: 'src/components/{m}/assistant/AnswerRecords',
        reason: "Islestone 6.4b (U25): below an answer the one assistant shows the records it names, and only the module knows how one is drawn and read. The registry loads each module's component as a chunk of its own, by `import()`, when there is a record to draw; it is handed ids, keys and addresses. The dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/components/assistant/module-records',
        target: 'src/components/{m}/assistant/AnswerSuggestions',
        reason: "Islestone 6.4c (U25): what the one assistant proposed about a module's records is read and decided below the answer, by the person who asked. Only the module knows which of its items it is about and who may decide; the registry loads its component as a chunk of its own, by `import()`, and hands it ids. The dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/components/assistant/module-records',
        target: 'src/components/{m}/assistant/AnswerList',
        reason: "Islestone 7.3 (U25): a list a person asked the one assistant for is told below the answer in the module's own words: what it is filtered by, what was left out, and the way to open and to save it. Only the module can read its list's address; the registry loads its component as a chunk of its own, by `import()`, and hands it the address. The dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/components/agentic/module-proposal-previews',
        target: 'src/components/{m}/proposals/ProposalPreview',
        reason: "Islestone 7.1a (U25): a proposal that a flat list of fields reads poorly, such as a plan of sixty items, is drawn by its module inside the platform's one review panel, above the platform's own Approve. The registry loads each module's component as a chunk of its own, by `import()`, and hands it the payload the action's schema read. The dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/knowledge-sources',
        target: 'src/lib/modules/{m}/knowledge-sources',
        reason: "Islestone 6.5b1: the platform's knowledge store files a module's passages beside GRC's, and learns from the module's declaration what a record says now and whether this caller may see it. The registry imports each module's declaration; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/knowledge-tools',
        target: 'src/lib/modules/{m}/knowledge-tool',
        reason: "Islestone 6.5d: the platform's mount gate offers a module's search by meaning as a tool only while an evaluation record vouches for it, and learns from the module's declaration what the tool is called, whom it is for and with what similarity it searches. Data only, no use case: the gate is asked on every run. The dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/skill-checks',
        target: 'src/lib/modules/{m}/skill-checks',
        reason: "Islestone 7.1b: where a skill's evaluation answer is something a module's own code can read, such as a proposed plan, the evaluation record's check runs that code instead of only looking for phrases. The registry imports each module's checks, pure functions; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/questions',
        target: 'src/lib/modules/{m}/questions',
        reason: "Islestone 7.9: a module asks a model a question only through the Platform's one door, which asks nothing that is not on this registry's list. The registry imports each module's declared questions; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/record-scopes',
        target: 'src/lib/modules/{m}/record-scopes',
        reason: "Islestone 8.4c: what an agent proposed about a module's record, and the run a module asked for, are read on the Platform's own pages. Whether a reader may see the record is the module's to say (PM: a project can be private), so those readers ask its declared hook, by ids alone, and never its tables. The dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/guest-invites',
        target: 'src/lib/modules/{m}/guest-invites',
        reason: "Islestone 8.4g: a guest's invitation is Platform's, and what it opens is the module's: a project, at a level, offered by somebody who may still let people in. Platform's redemption asks the module's declared hook in its own transaction. The dependency points from the redemption to the module, never back.",
    },
    {
        importer: 'src/lib/modules/calendar-feeds',
        target: 'src/lib/modules/{m}/calendar-feeds',
        reason: "Owner decisions 825 and 856: a person's calendar connection is Platform's, one for the whole product, and what a module puts into the calendar is the module's feed on it. Coming back from the provider, and ending the connection, Platform asks the module's declared hook. The dependency points from the connection to the module's feed, never back.",
    },
    {
        importer: 'src/lib/modules/exports',
        target: 'src/lib/modules/{m}/exports',
        reason: "P12.2a: a workspace owner exports a module's records after the organization's right lapses or ends, through the Platform owner export, which reads them only through the module's declared exporter (its own usecase, loaded per page). The registry imports each module's exporter; the dependency points from the platform to the module, never back.",
    },
    {
        importer: 'src/lib/modules/stock-read',
        target: 'src/lib/modules/{m}/stock-read',
        reason: "P25.3c: CRM reads ERP's stock (availability, and the deliveries and returns it mirrors) without either module importing the other. The registry imports the declared reader of the module that keeps the stock, checks on every read that the workspace holds both modules, and opens the keeper's rows in a READ ONLY transaction. The dependency points from the registry to the module, never back.",
    },
];

/**
 * What CRM and ERP code may import from `src/app-layer/` outside its own tree.
 * A path ending in `/` is a directory prefix; any other is one module, with or
 * without its extension.
 */
const PLATFORM_APP_LAYER = [
    { path: 'src/app-layer/types', reason: 'RequestContext and the shared app-layer types.' },
    { path: 'src/app-layer/context', reason: 'getTenantCtx / getLegacyCtx: every route builds its context here, and the module gate sits in it.' },
    { path: 'src/app-layer/context-system', reason: 'The tenant system context for jobs (#4400).' },
    { path: 'src/app-layer/request-context-kind', reason: 'Which kind of principal a context carries.' },
    { path: 'src/app-layer/policies/common', reason: 'assertCanRead / assertCanWrite / assertCanAdmin, the shared policy floor.' },
    { path: 'src/app-layer/policies/person-only.policies', reason: "Platform's refusal of an API key or an agent where only the signed-in person may act (`NOT_A_PERSON`); a module's inbox is a person's, as Platform's bell is." },
    { path: 'src/app-layer/usecases/member-removal-hooks', reason: "The member-removal hook's interface a module implements (P8). Its registry imports the module's declared hook through a SEAM." },
    { path: 'src/app-layer/usecases/person-export-types', reason: "What a module answers for a one-person export: the exporter's interface a module implements, types only. Platform's registry imports the module's declared exporter through a SEAM." },
    { path: 'src/app-layer/usecases/data-subject-types', reason: "What a module answers about a person a data subject request names: the hook's interface a module implements, types only. Platform's registry imports the module's declared step through a SEAM." },
    { path: 'src/app-layer/usecases/leaver-access-types', reason: "What ends with its maker's membership: the hook's interface a module implements, types only. Platform's registry imports the module's declared hook through a SEAM." },
    { path: 'src/app-layer/usecases/active-maker', reason: "The question a module asks before it writes a key or a link that ends with its maker's membership: are they an active member, held for the transaction." },
    { path: 'src/app-layer/usecases/tenant-purge-hooks', reason: "The tenant-purge hook's interface a module implements (A31a). Its registry imports the module's declared hook through a SEAM." },
    { path: 'src/app-layer/events/audit', reason: 'logEvent, the one writer of the hash-chained audit trail.' },
    { path: 'src/app-layer/events/webhook-headers', reason: 'The canonical outbound webhook headers (Epic E.2).' },
    { path: 'src/app-layer/automation/', reason: 'The automation event backbone, owned by Platform.' },
    { path: 'src/app-layer/notifications/', reason: 'Notifications and the outbox, owned by Platform.' },
    { path: 'src/app-layer/jobs/types', reason: 'Job payload and executor types.' },
    { path: 'src/app-layer/jobs/queue', reason: 'Enqueueing a BullMQ job.' },
    { path: 'src/app-layer/usecases/module-answers', reason: 'The one door through which any module asks a model a declared question (Islestone 7.9, owner decision 852). Consent, limits, guards, the call and the log are behind it; a module gets checked claims or a refusal.' },
    { path: 'src/app-layer/services/written-file', reason: 'The transaction that records an upload, dropping the stored bytes when it refuses them.' },
    { path: 'src/app-layer/utils/', reason: 'Shared app-layer utilities.' },
    // The task engine is Platform (owner decision 2026-12-13): CRM's and ERP's
    // work items are Tasks, attached through TaskLink. A module calls these;
    // it never touches a task table itself (module-task-engine guardrail).
    // `exceptFor` names a module with a separate work engine of its own (owner
    // decision 799, reversing D11 for the Islestone module): it is refused the
    // task engine, as the task engine is refused its tables.
    { path: 'src/app-layer/usecases/task', reason: 'The task engine: create, assign, link (TaskLink), status, comments, watchers.', exceptFor: SEPARATE_WORK_ENGINE_MODULES },
    { path: 'src/app-layer/usecases/task-checklist', reason: "A task's checklist items, re-exported by the task usecases.", exceptFor: SEPARATE_WORK_ENGINE_MODULES },
    { path: 'src/app-layer/usecases/task-module', reason: "A module's own tasks (P05.1b): the one writer of a task with a sourceModule, called inside the module's transaction.", exceptFor: SEPARATE_WORK_ENGINE_MODULES },
    { path: 'src/app-layer/usecases/task-reminders', reason: "Task reminders (P05.3): a person's own reminder time zone, which a module's day view reads.", exceptFor: SEPARATE_WORK_ENGINE_MODULES },
    { path: 'src/app-layer/repositories/TaskRepository', reason: "Task writes inside a module's own transaction; key minting lives here. A caller asserts policies/task.policies and writes the task's audit row, as the usecase does.", exceptFor: SEPARATE_WORK_ENGINE_MODULES },
    { path: 'src/app-layer/policies/task.policies', reason: 'Who may read, write, create, assign and comment on tasks.', exceptFor: SEPARATE_WORK_ENGINE_MODULES },
    { path: 'src/app-layer/domain/task-status', reason: 'Task status values and the transition check.', exceptFor: SEPARATE_WORK_ENGINE_MODULES },
    { path: 'src/app-layer/schemas/task-checklist.schemas', reason: 'The checklist item shape.', exceptFor: SEPARATE_WORK_ENGINE_MODULES },
];

/**
 * Per-module grants into GRC, Audit or Platform domain code in `src/app-layer/`,
 * beyond PLATFORM_APP_LAYER. Same path dialect. Empty until a phase decides one.
 */
const FOREIGN_APP_LAYER = {
    CRM: [
        {
            path: 'src/app-layer/ai/guard/egress-scanner',
            reason: "P11.3b: a CRM rule template travels from the organization to every workspace in it, so its text is refused with the egress scanner's own secret rules (pure pattern scan, no model call). One scanner for every outbound text, never a second list.",
        },
    ],
    ERP: [],
    // Islestone module A18: the module's calendar sync is a feed on Platform's
    // one calendar connection (owner decisions 825 and 856), never a second
    // OAuth client, token, egress guard or Microsoft consent.
    PM: [
        {
            path: 'src/app-layer/usecases/module-agents',
            reason: "6.3a: a work item's delegate is the Platform's agent, kept by id. This answers its name, its owner and whether it may work now, never its risk, its card or its credentials.",
        },
        {
            path: 'src/app-layer/usecases/module-agent-proposals',
            reason: "6.3e: what an agent proposed about a work item is shown and decided on the item's page, and what the assistant proposed is shown and decided where the person asked (6.4c). This answers how each proposal stands and what it would change, and hands a person's decision to the one queue, which asks what it always asks.",
        },
        {
            path: 'src/app-layer/usecases/module-agent-runs',
            reason: "6.3c: a work item handed to an agent that runs here starts that agent's run, through the engine's own admission (grants, budget, caps, guard). The module keeps the request's id and touches no table of the engine.",
        },
        {
            path: 'src/app-layer/usecases/module-ai-use',
            reason: "8.1c: the page of the AI the module used, and the news that a month's amount is nearly used up. This answers how many tokens the module's runs and questions took, by month and by the group they were started for, and how that stands against what the plan includes; numbers alone, of rows the Platform keeps anyway.",
        },
        {
            path: 'src/app-layer/usecases/module-guests',
            reason: "8.4g: a guest of a project is invited by Platform's invitation and leaves by Platform's removal of a member. This hands the module the writer of that one kind of invitation, its withdrawal, the end of a guest's membership with their last project, and how many guests there are; no other invitation and no other member.",
        },
        {
            path: 'src/app-layer/usecases/module-knowledge',
            reason: "6.5b2: the module's own jobs and purges index, move and delete its passages in the Platform's knowledge store. The module names a source and an id; how a text is cut, embedded and kept is the Platform's, and the module touches no table of the store.",
        },
        {
            path: 'src/app-layer/usecases/module-knowledge-search',
            reason: "6.5c: the module's search by meaning over those passages. The module says which of its projects the caller sees; the Platform embeds the query, searches, and shows only what the module's own declaration cites for the caller now.",
        },
        {
            path: 'src/app-layer/ai/guard/egress-scanner',
            reason: "6.3a: what an agent writes on a work item is read by everybody who sees the item, so a secret in it is refused with the egress scanner's own rules (pure pattern scan, no model call), as CRM's rule templates are.",
        },
        {
            path: 'src/app-layer/integrations/http-resilience',
            reason: "A18a: the typed failures (a refused token, a throttle) Platform's calendar transport throws, which the module's run tells apart.",
        },
        {
            path: 'src/app-layer/integrations/bounded-fetch',
            reason: "A18b: the one deadline of every outbound integration call, given to `safeFetch` when the read-back follows Graph's page links.",
        },
        {
            path: 'src/app-layer/integrations/providers/calendar/calendar-http',
            reason: "A18a: Platform's one calendar transport: SSRF-checked, bounded, retried, a 401 refreshed once.",
        },
        {
            path: 'src/app-layer/integrations/providers/calendar/google-writer',
            reason: "A18a: Google's quota refusals read as a throttle, one reading for both syncs.",
        },
        {
            path: 'src/app-layer/usecases/module-calendar',
            reason: "A18, owner decisions 825 and 856: a person's calendar connection is Platform's and one for the whole product. This hands the module what a feed on it needs: the sign-in, whether a provider may be connected, the connection opened for the module's own events, and the feed put on or taken off. The token is refreshed and kept by the Platform.",
        },
    ],
};

/**
 * The agentic engine is Platform, and one (U25, owner decision 2026-12-13): a
 * module plugs its agent tools in from its manifest, and the shared engine
 * runs them through the one tool funnel, grants and kill switch. So module
 * code loads no model or agent SDK of its own (a second runtime, a second key,
 * a second sub-processor path), and takes from the engine's trees only the
 * tool types it declares its tools with: enough to declare a tool, never
 * enough to drive a run around the funnel.
 */
const AGENT_PACKAGES = [
    /^@anthropic-ai\//,
    /^openai$/,
    /^@openai\//,
    /^@google\/(?:genai|generative-ai)$/,
    /^@google-cloud\/vertexai$/,
    /^ai$/,
    /^@ai-sdk\//,
    /^langchain$/,
    /^@langchain\//,
    /^llamaindex$/,
    /^@mistralai\//,
    /^cohere-ai$/,
    /^ollama$/,
    /^@flue\//,
    /^@earendil-works\//,
    /^@modelcontextprotocol\//,
];

/** The engine's trees: a module imports from them only what AGENT_ENGINE_SEAMS lists. */
const AGENT_ENGINE_TREES = ['src/lib/agentic/', 'src/lib/mcp/', 'src/lib/ai/'];

/**
 * What a module file may import from the engine's trees, each a reviewed
 * decision with its reason. `importer` is a module path with `{m}` for the
 * module's lower-case name; `path` is in PLATFORM_APP_LAYER's dialect;
 * `typeOnly` admits `import type` and nothing that carries runtime code.
 */
const AGENT_ENGINE_SEAMS = [
    {
        importer: 'src/lib/modules/{m}/agent-tools',
        path: 'src/lib/mcp/tools/types',
        typeOnly: true,
        reason: "U25: a module declares its agent tools as data, typed by the shared tool types. The registry imports the file and offers the tools while the module's grant holds; handlers call the module's own usecases.",
    },
];

/** True when a bare package specifier is a model or agent SDK. */
function isAgentPackage(specifier) {
    if (typeof specifier !== 'string' || specifier.startsWith('.') || specifier.startsWith('@/')) return false;
    return AGENT_PACKAGES.some((re) => re.test(specifier));
}

/** The engine tree a repository path lies in, or null. */
function agentEngineTreeOf(targetRel) {
    const p = stripExtension(targetRel);
    return AGENT_ENGINE_TREES.find((tree) => p.startsWith(tree) || p === tree.slice(0, -1)) ?? null;
}

/**
 * The AGENT_ENGINE_SEAMS entry that admits this import into the engine's
 * trees from a file of `module`, or null. `isTypeOnly` says the load brings
 * in types and no runtime code.
 */
function agentEngineSeamFor(module, importerRel, targetRel, isTypeOnly) {
    const importer = stripExtension(importerRel);
    const m = String(module).toLowerCase();
    return (
        AGENT_ENGINE_SEAMS.find(
            (e) => importer === e.importer.replace('{m}', m) && matchesEntry(targetRel, e) && (isTypeOnly || !e.typeOnly),
        ) ?? null
    );
}

function toPosix(p) {
    return String(p).split(path.sep).join('/');
}

/** A repository-relative path with its source extension removed. */
function stripExtension(rel) {
    return toPosix(rel).replace(SOURCE_EXTENSIONS, '');
}

/** Every module the path's segments name, in PATH_MODULES order. */
function modulesOfPath(rel) {
    const segments = stripExtension(rel).split('/').map((s) => s.toLowerCase());
    return PATH_MODULES.filter((m) => {
        const id = m.toLowerCase();
        return segments.some((s) => s === id || s.startsWith(`${id}-`));
    });
}

/** The one module a path belongs to, or null for legacy code (GRC, Audit, Platform). */
function moduleOfPath(rel) {
    const found = modulesOfPath(rel);
    return found.length === 1 ? found[0] : null;
}

function isContractOf(rel, module) {
    const p = stripExtension(rel);
    const base = `src/lib/modules/${module.toLowerCase()}/contract`;
    return p === base || p.startsWith(`${base}/`);
}

function matchesEntry(rel, entry) {
    const p = stripExtension(rel);
    if (entry.path.endsWith('/')) return p === entry.path.slice(0, -1) || p.startsWith(entry.path);
    return p === entry.path || p === `${entry.path}/index`;
}

function seamAllows(importerRel, targetRel, targetModule) {
    const importer = stripExtension(importerRel);
    const target = stripExtension(targetRel);
    const m = targetModule.toLowerCase();
    return SEAMS.some((s) => s.importer === importer && s.target.replace('{m}', m) === target);
}

/** May code of `module` import this legacy path under `src/app-layer/`? */
function appLayerGrantFor(module, targetRel) {
    return (
        PLATFORM_APP_LAYER.find((e) => matchesEntry(targetRel, e) && !(e.exceptFor ?? []).includes(module)) ??
        (FOREIGN_APP_LAYER[module] ?? []).find((e) => matchesEntry(targetRel, e)) ??
        null
    );
}

/**
 * The repository-relative path an import names, or null for a package.
 * `@/x` is `src/x`; a relative specifier resolves against the importer.
 */
function resolveSpecifier(importerRel, specifier) {
    if (typeof specifier !== 'string') return null;
    if (specifier.startsWith('@/')) return `src/${specifier.slice(2)}`;
    if (specifier.startsWith('./') || specifier.startsWith('../') || specifier === '.' || specifier === '..') {
        return path.posix.normalize(path.posix.join(path.posix.dirname(toPosix(importerRel)), specifier));
    }
    return null;
}

module.exports = {
    PATH_MODULES,
    SEPARATE_WORK_ENGINE_MODULES,
    SEAMS,
    PLATFORM_APP_LAYER,
    FOREIGN_APP_LAYER,
    AGENT_PACKAGES,
    AGENT_ENGINE_TREES,
    AGENT_ENGINE_SEAMS,
    isAgentPackage,
    agentEngineTreeOf,
    agentEngineSeamFor,
    stripExtension,
    modulesOfPath,
    moduleOfPath,
    isContractOf,
    seamAllows,
    appLayerGrantFor,
    resolveSpecifier,
};
