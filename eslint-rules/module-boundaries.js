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
 *   src/app/api/t/[tenantSlug]/erp/accounting/route.ts   ERP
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
 *   3. The SEAMS below may import a module's declared entry point. Today that
 *      is the module registry importing each manifest (P01.1).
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
const PATH_MODULES = ['CRM', 'ERP'];

const SOURCE_EXTENSIONS = /\.(?:d\.ts|tsx|ts|jsx|js|mjs|cjs|json|prisma)$/;

/**
 * Seams: a legacy file that may import a module's declared entry point.
 * `{m}` is the module's lower-case name. Each one is a reviewed decision.
 */
const SEAMS = [
    {
        importer: 'src/lib/modules/registry',
        target: 'src/lib/modules/{m}/manifest',
        reason: 'P01.1: the registry imports one manifest per module; navigation, the gate and the switcher read modules only through it.',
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
    { path: 'src/app-layer/execute', reason: 'executeInTenant / executeInLegacy: context plus tenant binding.' },
    { path: 'src/app-layer/request-context-kind', reason: 'Which kind of principal a context carries.' },
    { path: 'src/app-layer/policies/common', reason: 'assertCanRead / assertCanWrite / assertCanAdmin, the shared policy floor.' },
    { path: 'src/app-layer/events/audit', reason: 'logEvent, the one writer of the hash-chained audit trail.' },
    { path: 'src/app-layer/events/webhook-headers', reason: 'The canonical outbound webhook headers (Epic E.2).' },
    { path: 'src/app-layer/automation/', reason: 'The automation event backbone, owned by Platform.' },
    { path: 'src/app-layer/notifications/', reason: 'Notifications and the outbox, owned by Platform.' },
    { path: 'src/app-layer/jobs/types', reason: 'Job payload and executor types.' },
    { path: 'src/app-layer/jobs/queue', reason: 'Enqueueing a BullMQ job.' },
    { path: 'src/app-layer/utils/', reason: 'Shared app-layer utilities.' },
    // The task engine is Platform (owner decision 2026-12-13): every module's
    // work items are Tasks, attached through TaskLink. A module calls these;
    // it never touches a task table itself (module-task-engine guardrail).
    { path: 'src/app-layer/usecases/task', reason: 'The task engine: create, assign, link (TaskLink), status, comments, watchers.' },
    { path: 'src/app-layer/usecases/task-checklist', reason: "A task's checklist items, re-exported by the task usecases." },
    { path: 'src/app-layer/repositories/TaskRepository', reason: "Task writes inside a module's own transaction; key minting lives here. A caller asserts policies/task.policies and writes the task's audit row, as the usecase does." },
    { path: 'src/app-layer/policies/task.policies', reason: 'Who may read, write, create, assign and comment on tasks.' },
    { path: 'src/app-layer/domain/task-status', reason: 'Task status values and the transition check.' },
    { path: 'src/app-layer/schemas/task-checklist.schemas', reason: 'The checklist item shape.' },
];

/**
 * Per-module grants into GRC, Audit or Platform domain code in `src/app-layer/`,
 * beyond PLATFORM_APP_LAYER. Same path dialect. Empty until a phase decides one.
 */
const FOREIGN_APP_LAYER = {
    CRM: [],
    ERP: [],
};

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
        PLATFORM_APP_LAYER.find((e) => matchesEntry(targetRel, e)) ??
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
    SEAMS,
    PLATFORM_APP_LAYER,
    FOREIGN_APP_LAYER,
    stripExtension,
    modulesOfPath,
    moduleOfPath,
    isContractOf,
    seamAllows,
    appLayerGrantFor,
    resolveSpecifier,
};
