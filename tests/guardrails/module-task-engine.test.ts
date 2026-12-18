/**
 * The task engine is the layer every module shares (Inflect Business).
 *
 * WHY THIS EXISTS
 * ───────────────
 * Owner decision, 2026-12-13: the task engine spans every module, current and
 * future, and is the glue between them. A CRM follow-up, an ERP approval or
 * month-end close step, an audit request's chase and a GRC remediation are all
 * Tasks: one list, one assignee model, one status machine, one due-date
 * notifier, one audit trail. The way that decision dies is quietly: a module
 * adds `CrmActivity { dueAt, assigneeUserId, status }` because it is quicker
 * than a TaskLink, and from then on "my work" is two lists that never agree.
 *
 * So, held here:
 *
 *   1. The engine is PLATFORM in the ownership map: every model in
 *      `tasks.prisma`, every `tasks` route (page, workspace API, flat API) and
 *      every `task-…` job. A Platform resource is reachable by every module, so
 *      no workspace that holds only CRM or only ERP loses its tasks.
 *   2. No model outside `tasks.prisma` is a task of its own: its name says
 *      task (task, todo, work item, action item, follow-up), or it carries both
 *      a due date and an assignee. No enum outside the engine's says task
 *      either. Today's legacy cases are listed below, each with its reason;
 *      the list only shrinks.
 *   3. A module's records attach to tasks through `TaskLink` (a polymorphic
 *      entity type and id), never a foreign key from a module model into a
 *      task table, and the engine grows no new foreign key into a domain model
 *      either: the two it has (`Task.control`, `Task.finding`) predate the
 *      modules. That keeps one attachment path the engine can see.
 *   4. Module code never touches a task table itself, by delegate or raw SQL.
 *      It calls the task usecases (`src/app-layer/usecases/task.ts`), which mint
 *      keys, check transitions, sanitise, notify and audit. The import rule
 *      lists those usecases for every module (`PLATFORM_APP_LAYER`), and this
 *      file checks that it still does.
 *
 * Which records a caller sees through a task is the contract's business
 * (`docs/inflect-business/module-contracts.md`), not this file's.
 *
 * ONE MODULE RUNS AN ENGINE OF ITS OWN
 * ────────────────────────────────────
 * Owner decision 799 (2026-12-17) reversed D11 for the Islestone module, root
 * `pm`: it keeps Islestone's work-item engine (`WorkItem`, its projects,
 * workflow states, relations, cycles, reviews), separate from `Task`. So
 * SEPARATE_WORK_ENGINES below names that module, and only it:
 *
 *   - rule 2 does not judge the models of its schema files (`pm.prisma`,
 *     `pm-….prisma`), nor an enum only those models use: they are its engine;
 *   - rule 3 holds it as it holds CRM and ERP: no key into a task table;
 *   - rule 4 is turned round for it: its code neither touches a task table nor
 *     imports the task engine, which the import rule refuses it
 *     (`exceptFor` in `eslint-rules/module-boundaries.js`).
 *
 * The two engines never link but through a versioned contract (D8). Every
 * other module stays held to all four rules, and a module joins the list only
 * by a recorded decision of its own: the entry names the decision.
 */
import { parseSchemaModels, type SchemaModel } from '../helpers/prisma-schema-models';
import { parseDeclaredEnums } from '../helpers/prisma-enum-order';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { modelsBySchemaFile, readOwnershipMap, routePopulation } from '../helpers/module-ownership';
import {
    mapRouteOwner,
    modelOwnership,
    moduleOfPath,
    PATH_MODULES,
    readRepoFile,
    scanDataAccess,
    schemaLookups,
    type DataAccess,
    type ModelOwnership,
} from '../helpers/module-boundaries';

// CommonJS on purpose: the same scope the ESLint rule reads.
const scope = require('../../eslint-rules/module-boundaries') as {
    appLayerGrantFor(module: string, targetRel: string): { path: string; reason: string } | null;
    stripExtension(rel: string): string;
    SEPARATE_WORK_ENGINE_MODULES: readonly string[];
};

/**
 * Modules that run a work engine of their own instead of the task engine, each
 * by a recorded owner decision. A schema or source file is the module's when a
 * segment of its path is the module's root or starts with `<root>-`, the path
 * rule of `eslint-rules/module-boundaries.js`, which holds this list too.
 */
const SEPARATE_WORK_ENGINES: Readonly<Record<string, string>> = {
    PM: "Owner decision 799 (2026-12-17), reversing D11 for the Islestone module: it keeps Islestone's work-item engine, separate from Task, and never reads, writes or imports the task engine.",
};

/** The separate-engine module a repository path belongs to, or null. */
function separateEngineOfPath(rel: string): string | null {
    const segments = scope.stripExtension(rel).split('/').map((s) => s.toLowerCase());
    const found = Object.keys(SEPARATE_WORK_ENGINES).filter((m) => {
        const id = m.toLowerCase();
        return segments.some((s) => s === id || s.startsWith(`${id}-`));
    });
    return found.length === 1 ? found[0] : null;
}

interface EnumUse {
    readonly name: string;
    readonly fields: readonly { type: string }[];
}

/**
 * The models of a separate engine's schema files, and the enums only those
 * models use. `byFile` is keyed by schema file name, as `modelsBySchemaFile`.
 */
function separateEngineDeclarations(
    byFile: ReadonlyMap<string, readonly string[]>,
    models: readonly EnumUse[],
    enums: readonly string[],
): { models: Set<string>; enums: Set<string> } {
    const own = new Set<string>();
    for (const [file, names] of byFile) {
        if (separateEngineOfPath(`prisma/schema/${file}`) !== null) names.forEach((n) => own.add(n));
    }
    const enumSet = new Set(enums);
    const usedBy = new Map<string, Set<string>>();
    for (const m of models) {
        for (const f of m.fields) {
            if (!enumSet.has(f.type)) continue;
            if (!usedBy.has(f.type)) usedBy.set(f.type, new Set());
            usedBy.get(f.type)!.add(m.name);
        }
    }
    const ownEnums = new Set(
        [...usedBy].filter(([, users]) => [...users].every((u) => own.has(u))).map(([name]) => name),
    );
    return { models: own, enums: ownEnums };
}

const ENGINE_SCHEMA_FILE = 'tasks.prisma';
const ENGINE_ROOT = 'tasks';
const ENGINE_USECASES = 'src/app-layer/usecases/task.ts';

/** A name that says task. "Reminder", "checklist" and "ticket" are not on it: each is something else as often. */
const TASK_NAME = /task|todo|workitem|actionitem|follow-?up/i;
const DUE_FIELD = /^due/i;
const ASSIGNEE_FIELD = /^(?:assignee|assignedTo)/i;

/**
 * Legacy models and enums that match the rule above, with the reason each is
 * not a second task engine. Remove an entry when its model goes; never add one
 * for a CRM or ERP model, which attaches to Task instead.
 */
const KNOWN_TASK_LOOKALIKES: Readonly<Record<string, string>> = {
    ControlTemplateTask:
        "A control template's authored task: catalogue content. Installing the template writes real Task rows, which point back through Task.templateTaskId.",
    Finding:
        'An audit or assessment finding, its own register with a due date and an owner. Its remediation is a Task (Task.findingId).',
    TaskPhase: "The lifecycle phase of a control template's authored task (ControlTemplateTask.phase), catalogue content.",
};

/** The engine's foreign keys into domain models, which predate the modules. Keyed `Model.field`. */
const ENGINE_DOMAIN_KEYS: Readonly<Record<string, string>> = {
    'Task.control': 'The control a GRC task works on; the control detail Tasks tab reads it.',
    'Task.finding': 'The finding a remediation task closes (TP-3); reconcileTaskSource reads it.',
};

interface ModelShape {
    readonly name: string;
    readonly fields: readonly string[];
}

/** Why a model looks like a task of its own, or an empty list. */
function taskSignals(model: ModelShape): string[] {
    const signals: string[] = [];
    if (TASK_NAME.test(model.name)) signals.push('its name says task');
    const due = model.fields.find((f) => DUE_FIELD.test(f));
    const assignee = model.fields.find((f) => ASSIGNEE_FIELD.test(f));
    if (due !== undefined && assignee !== undefined) signals.push(`it has a due date (${due}) and an assignee (${assignee})`);
    return signals;
}

/** Every model and enum outside the engine that looks like a task, and is not a known legacy case. */
function judgeLookalikes(
    models: readonly ModelShape[],
    enums: readonly string[],
    engine: { models: ReadonlySet<string>; enums: ReadonlySet<string> },
    known: Readonly<Record<string, string>>,
    separate: { models: ReadonlySet<string>; enums: ReadonlySet<string> } = { models: new Set(), enums: new Set() },
): string[] {
    const problems: string[] = [];
    for (const model of models) {
        if (engine.models.has(model.name) || separate.models.has(model.name) || known[model.name] !== undefined) continue;
        const signals = taskSignals(model);
        if (signals.length > 0) {
            problems.push(`${model.name}: ${signals.join(' and ')}; make its work a Task attached through TaskLink`);
        }
    }
    for (const name of enums) {
        if (engine.enums.has(name) || separate.enums.has(name) || known[name] !== undefined) continue;
        if (TASK_NAME.test(name)) problems.push(`enum ${name}: names a task outside the engine; use the Task enums`);
    }
    return problems;
}

interface RelationShape {
    readonly name: string;
    readonly relations: readonly { field: string; target: string }[];
}

/** Foreign keys that bypass TaskLink, in either direction. */
function judgeEngineKeys(
    models: readonly RelationShape[],
    engineModels: ReadonlySet<string>,
    ownership: ReadonlyMap<string, ModelOwnership>,
    knownEngineKeys: Readonly<Record<string, string>>,
    separateModels: ReadonlyMap<string, string> = new Map(),
): string[] {
    const problems: string[] = [];
    const isPathModule = (m: string | undefined) => (PATH_MODULES as readonly string[]).includes(m ?? '');
    for (const model of models) {
        const owner = ownership.get(model.name)?.owner;
        for (const rel of model.relations) {
            const key = `${model.name}.${rel.field}`;
            if (engineModels.has(model.name)) {
                if (engineModels.has(rel.target) || ownership.get(rel.target)?.owner === 'PLATFORM') continue;
                if (knownEngineKeys[key] !== undefined) continue;
                problems.push(`${key} → ${rel.target}: the task engine holds no new key into a domain model; link it through TaskLink`);
            } else if (separateModels.has(model.name) && engineModels.has(rel.target)) {
                problems.push(`${key} → ${rel.target}: ${separateModels.get(model.name)} runs a separate work engine and holds no key into the task tables`);
            } else if (isPathModule(owner) && engineModels.has(rel.target)) {
                problems.push(`${key} → ${rel.target}: ${owner} attaches to a task through TaskLink, not a key into the task tables`);
            }
        }
    }
    return problems;
}

/** Module code that touches a task table itself. */
function judgeEngineAccess(file: string, accesses: readonly DataAccess[], engineModels: ReadonlySet<string>): string[] {
    const separate = separateEngineOfPath(file);
    const owner = separate ?? moduleOfPath(file);
    if (owner === null) return [];
    const why =
        separate !== null
            ? `${owner} runs a separate work engine and never touches a task table`
            : `${owner} reaches tasks through the task usecases, never the table`;
    return accesses.filter((a) => engineModels.has(a.model)).map((a) => `${file}:${a.line} ${a.via} ${a.model}: ${why}`);
}

const map = readOwnershipMap();
const ownership = modelOwnership();
const engineModels = new Set(modelsBySchemaFile().get(ENGINE_SCHEMA_FILE) ?? []);
const schemaModels = parseSchemaModels();
const enumNames = parseDeclaredEnums().map((e) => e.prismaName);
const enumSet = new Set(enumNames);
const engineEnums = new Set(
    schemaModels
        .filter((m) => engineModels.has(m.name))
        .flatMap((m) => m.fields.map((f) => f.type))
        .filter((t) => enumSet.has(t)),
);
const shapes: ModelShape[] = schemaModels.map((m: SchemaModel) => ({ name: m.name, fields: m.fields.map((f) => f.name) }));
const separate = separateEngineDeclarations(modelsBySchemaFile(), schemaModels, enumNames);
const separateModelOwners = new Map(
    [...modelsBySchemaFile()].flatMap(([file, names]) => {
        const m = separateEngineOfPath(`prisma/schema/${file}`);
        return m === null ? [] : names.map((n) => [n, m] as const);
    }),
);

describe('the task engine is Platform in the ownership map', () => {
    it('every model in tasks.prisma is owned by PLATFORM', () => {
        expect([...engineModels]).toEqual(expect.arrayContaining(['Task', 'TaskLink', 'TaskComment', 'TaskWatcher', 'TaskKeySequence']));
        const elsewhere = [...engineModels].filter((m) => ownership.get(m)?.owner !== 'PLATFORM').map((m) => `${m}: ${ownership.get(m)?.owner}`);
        expect(elsewhere).toEqual([]);
    });

    it('every tasks page and route, in the workspace and the flat API, is owned by PLATFORM', () => {
        const routes = routePopulation().filter((r) => r.key === ENGINE_ROOT && ['page', 'api', 'flat'].includes(r.surface));
        expect(new Set(routes.map((r) => r.surface))).toEqual(new Set(['page', 'api', 'flat']));
        expect(routes.length).toBeGreaterThan(20);
        const elsewhere = routes.filter((r) => mapRouteOwner(map, r) !== 'PLATFORM').map((r) => `${r.rel}: ${mapRouteOwner(map, r)}`);
        expect(elsewhere).toEqual([]);
    });

    it('every task job is owned by PLATFORM', () => {
        const jobs = Object.entries(map.jobs).filter(([name]) => name.startsWith('task-'));
        expect(jobs.map(([name]) => name)).toContain('task-due-notification');
        expect(jobs.filter(([, e]) => e.owner !== 'PLATFORM').map(([name, e]) => `${name}: ${e.owner}`)).toEqual([]);
    });
});

describe('no model or enum outside the engine is a task of its own', () => {
    it('holds of the schema', () => {
        expect(shapes.length).toBeGreaterThan(200);
        expect(engineEnums).toEqual(
            new Set([
                'TaskType',
                'TaskSeverity',
                'TaskPriority',
                'TaskStatus',
                'TaskSource',
                'TaskLinkEntityType',
                'TaskLinkRelation',
                'GrantedModule',
                // P05.3: a module task's deadline reminder is the engine's (TaskReminder).
                'TaskReminderChannel',
                'TaskReminderStatus',
            ]),
        );
        expect(judgeLookalikes(shapes, enumNames, { models: engineModels, enums: engineEnums }, KNOWN_TASK_LOOKALIKES, separate)).toEqual([]);
    });

    it('lists no legacy case that no longer matches', () => {
        const byName = new Map(shapes.map((s) => [s.name, s]));
        const stale = Object.keys(KNOWN_TASK_LOOKALIKES).filter((name) => {
            const model = byName.get(name);
            if (model !== undefined) return taskSignals(model).length === 0;
            return !(enumSet.has(name) && TASK_NAME.test(name));
        });
        expect(stale).toEqual([]);
    });

    it('refuses the shapes a module would reach for', () => {
        const engine = { models: new Set(['Task']), enums: new Set(['TaskStatus']) };
        const fixtures: ModelShape[] = [
            { name: 'CrmTask', fields: ['id', 'title'] },
            { name: 'CrmFollowUp', fields: ['id', 'contactId'] },
            { name: 'ErpCloseStep', fields: ['id', 'dueAt', 'assigneeUserId', 'status'] },
            { name: 'CrmActivity', fields: ['id', 'dueDate', 'assignedToUserId'] },
            { name: 'ErpApprovalTodo', fields: ['id'] },
        ];
        expect(judgeLookalikes(fixtures, ['CrmTaskStatus', 'TaskStatus'], engine, {})).toHaveLength(6);
    });

    it("does not judge a separate engine's own schema file, and still judges every other module's", () => {
        const byFile = new Map<string, string[]>([
            ['pm-work.prisma', ['WorkItem', 'WorkItemRelation']],
            ['pm.prisma', ['PmFollowUp']],
            ['crm.prisma', ['CrmWorkItem']],
            ['erp-close.prisma', ['ErpCloseStep']],
            ['spam-filter.prisma', ['SpamTask']],
        ]);
        const models: { name: string; fields: { name: string; type: string }[] }[] = [
            { name: 'WorkItem', fields: [{ name: 'dueDate', type: 'DateTime' }, { name: 'assigneeUserId', type: 'String' }, { name: 'state', type: 'WorkItemStateCategory' }, { name: 'p', type: 'WorkItemPriority' }] },
            { name: 'WorkItemRelation', fields: [{ name: 'type', type: 'WorkItemRelationType' }] },
            { name: 'PmFollowUp', fields: [] },
            { name: 'CrmWorkItem', fields: [{ name: 'p', type: 'WorkItemPriority' }] },
            { name: 'ErpCloseStep', fields: [{ name: 'dueAt', type: 'DateTime' }, { name: 'assigneeUserId', type: 'String' }] },
            { name: 'SpamTask', fields: [] },
        ];
        const enums = ['WorkItemStateCategory', 'WorkItemRelationType', 'WorkItemPriority'];
        const own = separateEngineDeclarations(byFile, models, enums);
        expect([...own.models].sort()).toEqual(['PmFollowUp', 'WorkItem', 'WorkItemRelation']);
        // An enum a model outside the module also uses is not the module's alone.
        expect([...own.enums].sort()).toEqual(['WorkItemRelationType', 'WorkItemStateCategory']);
        const shapesOf = models.map((m) => ({ name: m.name, fields: m.fields.map((f) => f.name) }));
        const problems = judgeLookalikes(shapesOf, enums, { models: new Set(['Task']), enums: new Set() }, {}, own);
        expect(problems.map((p) => p.split(':')[0]).sort()).toEqual(['CrmWorkItem', 'ErpCloseStep', 'SpamTask', 'enum WorkItemPriority'].sort());
    });

    it('names the separate engines the import rule names, each with its decision', () => {
        expect(Object.keys(SEPARATE_WORK_ENGINES)).toEqual([...scope.SEPARATE_WORK_ENGINE_MODULES]);
        expect(Object.values(SEPARATE_WORK_ENGINES).filter((reason) => !/owner decision \d+/i.test(reason))).toEqual([]);
        expect(separateEngineOfPath('prisma/schema/pm-work.prisma')).toBe('PM');
        expect(separateEngineOfPath('src/app-layer/usecases/pm/work-item.ts')).toBe('PM');
        expect(separateEngineOfPath('src/app-layer/usecases/spam-filter.ts')).toBeNull();
        expect(separateEngineOfPath('src/app-layer/usecases/crm/leads.ts')).toBeNull();
    });

    it('lets ordinary records with a due date or an assignment timestamp through', () => {
        const engine = { models: new Set(['Task']), enums: new Set<string>() };
        const fixtures: ModelShape[] = [
            { name: 'ErpInvoice', fields: ['id', 'dueDate', 'ownerUserId'] },
            { name: 'TrainingAssignment', fields: ['id', 'dueAt', 'assignedAt'] },
            { name: 'CrmDeal', fields: ['id', 'ownerUserId', 'expectedCloseAt'] },
            { name: 'Task', fields: ['id', 'dueAt', 'assigneeUserId'] },
        ];
        expect(judgeLookalikes(fixtures, ['ErpInvoiceStatus'], engine, {})).toEqual([]);
    });
});

describe('records attach to tasks through TaskLink', () => {
    it('holds of the schema', () => {
        expect(judgeEngineKeys(schemaModels, engineModels, ownership, ENGINE_DOMAIN_KEYS, separateModelOwners)).toEqual([]);
    });

    it('lists no engine key that no longer exists', () => {
        const live = new Set(schemaModels.filter((m) => engineModels.has(m.name)).flatMap((m) => m.relations.map((r) => `${m.name}.${r.field}`)));
        expect(Object.keys(ENGINE_DOMAIN_KEYS).filter((k) => !live.has(k))).toEqual([]);
    });

    it('refuses a module key into a task table and a new engine key into a domain model', () => {
        const owners = new Map<string, ModelOwnership>([
            ['Task', { owner: 'PLATFORM', shared: [] }],
            ['TaskLink', { owner: 'PLATFORM', shared: [] }],
            ['User', { owner: 'PLATFORM', shared: [] }],
            ['Control', { owner: 'GRC', shared: [] }],
            ['Risk', { owner: 'GRC', shared: [] }],
            ['CrmActivity', { owner: 'CRM', shared: [] }],
            ['ErpInvoice', { owner: 'ERP', shared: [] }],
            ['Evidence', { owner: 'GRC', shared: [] }],
        ]);
        const engine = new Set(['Task', 'TaskLink']);
        const fixtures: RelationShape[] = [
            { name: 'CrmActivity', relations: [{ field: 'task', target: 'Task' }, { field: 'owner', target: 'User' }] },
            { name: 'ErpInvoice', relations: [{ field: 'approvalTask', target: 'Task' }] },
            { name: 'Task', relations: [{ field: 'control', target: 'Control' }, { field: 'risk', target: 'Risk' }, { field: 'assignee', target: 'User' }] },
            { name: 'TaskLink', relations: [{ field: 'task', target: 'Task' }] },
            { name: 'Evidence', relations: [{ field: 'task', target: 'Task' }] },
        ];
        expect(judgeEngineKeys(fixtures, engine, owners, { 'Task.control': 'fixture' })).toEqual([
            'CrmActivity.task → Task: CRM attaches to a task through TaskLink, not a key into the task tables',
            'ErpInvoice.approvalTask → Task: ERP attaches to a task through TaskLink, not a key into the task tables',
            'Task.risk → Risk: the task engine holds no new key into a domain model; link it through TaskLink',
        ]);
        // A separate engine's model holds no key into a task table either,
        // whoever the ownership map names as its owner.
        const pmFixtures: RelationShape[] = [
            { name: 'WorkItem', relations: [{ field: 'task', target: 'Task' }, { field: 'creator', target: 'User' }] },
        ];
        expect(judgeEngineKeys(pmFixtures, engine, owners, {}, new Map([['WorkItem', 'PM']]))).toEqual([
            'WorkItem.task → Task: PM runs a separate work engine and holds no key into the task tables',
        ]);
    });
});

describe('module code reaches tasks through the task usecases', () => {
    const { delegates, tables } = schemaLookups();
    const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(repoRelative);

    it('no module file touches a task table', () => {
        expect(files.length).toBeGreaterThan(2000);
        const problems = files
            .filter((f) => moduleOfPath(f) !== null || separateEngineOfPath(f) !== null)
            .flatMap((f) => judgeEngineAccess(f, scanDataAccess(readRepoFile(f), f, delegates, tables).accesses, engineModels));
        expect(problems).toEqual([]);
    });

    it("every module but a separate engine's may import the task usecases, and they exist", () => {
        expect(files).toContain(ENGINE_USECASES);
        const sharing = PATH_MODULES.filter((m) => SEPARATE_WORK_ENGINES[m] === undefined);
        expect(sharing.length).toBeGreaterThan(0);
        expect(sharing.filter((m) => scope.appLayerGrantFor(m, ENGINE_USECASES) === null)).toEqual([]);
    });

    it('refuses the task engine to a separate engine, whether or not it is a path module yet', () => {
        for (const m of Object.keys(SEPARATE_WORK_ENGINES)) {
            expect(scope.appLayerGrantFor(m, ENGINE_USECASES)).toBeNull();
            expect(scope.appLayerGrantFor(m, 'src/app-layer/repositories/TaskRepository.ts')).toBeNull();
            expect(scope.appLayerGrantFor(m, 'src/app-layer/usecases/task-module.ts')).toBeNull();
        }
    });

    it('refuses a delegate call or raw SQL on a task table from module code, and only from module code', () => {
        const delegateCall = 'export async function f(db: Db) { await db.task.create({ data: {} }); return db.taskLink.findMany({}); }';
        const raw = 'export const q = (db: Db) => db.$queryRaw`SELECT * FROM "Task" WHERE 1 = 1`;';
        const scan = (text: string, file: string) => scanDataAccess(text, file, delegates, tables).accesses;
        const crmFile = 'src/lib/modules/crm/activities.ts';
        const erpFile = 'src/app-layer/usecases/erp-close.ts';
        const legacyFile = 'src/app-layer/usecases/risk.ts';
        expect(judgeEngineAccess(crmFile, scan(delegateCall, crmFile), engineModels)).toHaveLength(2);
        expect(judgeEngineAccess(erpFile, scan(raw, erpFile), engineModels)).toHaveLength(1);
        expect(judgeEngineAccess(legacyFile, scan(delegateCall, legacyFile), engineModels)).toEqual([]);
        const pmFile = 'src/app-layer/usecases/pm/work-item.ts';
        expect(judgeEngineAccess(pmFile, scan(delegateCall, pmFile), engineModels)).toEqual([
            expect.stringContaining('PM runs a separate work engine and never touches a task table'),
            expect.stringContaining('PM runs a separate work engine and never touches a task table'),
        ]);
        expect(judgeEngineAccess(pmFile, scan(raw, pmFile), engineModels)).toHaveLength(1);
    });
});
