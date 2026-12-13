/**
 * One agentic engine for every module (Inflect Business, U25).
 *
 * WHY THIS EXISTS
 * ───────────────
 * Owner decision, 2026-12-13 (U25): one agentic engine for every module. The
 * workspace chooses its engine once; each module plugs its agent tools in, and
 * the same tool funnel, grants, kill switch and decision log apply underneath.
 * Module users get a lightweight agent builder (P11) on that engine, not the
 * full agent register. The way that decision dies is a module that is "just
 * calling the model for one feature": its own SDK, its own prompt table, its
 * own run log, its own settings page. From then on there are two engines, and
 * only one of them answers to the kill switch.
 *
 * So, held here, beside the import rule (`local/module-boundaries`, which
 * refuses model and agent SDKs in module code and admits from the engine's
 * trees only the tool types, into `src/lib/modules/<m>/agent-tools.ts`):
 *
 *   1. The engine's shared surfaces are PLATFORM in the ownership map: runs,
 *      the proposal queue, the AI settings, the organization's engine
 *      switches, and the jobs that execute, resume, reap and expire. The full
 *      register (agents, harness scans, probes, A2A peers) stays GRC.
 *   2. No module model, enum or job is agent machinery of its own: a name that
 *      says a model or an AI agent's moving parts (LLM, prompt, embedding,
 *      copilot, MCP, A2A, an agent's run, profile, tool, skill or session, a
 *      model or tool call, a workflow run). A CRM's human "sales agent" is not
 *      on it; "agent" alone never matches.
 *   3. No module page or route is an agent surface (`agents`, `agent-…`,
 *      `copilot`, `mcp`, `a2a`, `prompts`, `llm`): a module's agents are built
 *      in the shared builder and run in the shared runs view.
 *   4. Module code touches no engine table (`agentic.prisma`, the decision log
 *      and the receipts) WHATEVER the map says its owner is. The data rule
 *      already refuses them while they are GRC's; this one still holds when
 *      P11 makes the builder's tables Platform, because a Platform table a
 *      module writes directly is a run that skipped the funnel.
 *   5. The import rule's package list covers every model SDK the repository
 *      depends on, and the one engine seam (the tool types into a module's
 *      agent-tools file) is the file the tool registry imports.
 *
 * Which tools a workspace is offered (its grants) is the registry's, and how
 * usage is reported per module is P11's.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseSchemaModels } from '../helpers/prisma-schema-models';
import { parseDeclaredEnums } from '../helpers/prisma-enum-order';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { modelsBySchemaFile, readOwnershipMap, routePopulation, type RouteOnDisk } from '../helpers/module-ownership';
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
    isAgentPackage(specifier: string): boolean;
    SEAMS: readonly { importer: string; target: string; reason: string }[];
    AGENT_ENGINE_SEAMS: readonly { importer: string; path: string; typeOnly: boolean; reason: string }[];
};

/** The engine's shared surfaces, by map route id. */
const ENGINE_ROUTE_ROOTS = [
    'page:agent-runs',
    'api:agent-runs',
    'page:agent-proposals',
    'api:agent-proposals',
    'org-api:agent-switches',
    'org-api:agent-turn-caps',
    'page:admin/ai-features',
    'api:admin/ai-features',
    'api:admin/agent-driver',
    'api:admin/managed-agents',
    'api:admin/hosted-managed-agents',
    'api:admin/flue-wiring',
] as const;

/** The jobs that execute, resume, reap, expire and provision runs. */
const ENGINE_JOBS = [
    'agent-invoke-dispatch',
    'agent-proposal-expiry',
    'agent-run-execute',
    'agent-run-reaper',
    'managed-agents-provision-in-force',
] as const;

/** The full agent register, which stays GRC: module users get the builder, not this. */
const REGISTER_ROOTS = ['page:agents', 'api:agents', 'page:admin/agents', 'api:admin/agents'] as const;

/** Schema files whose every model is the engine's. */
const ENGINE_SCHEMA_FILES = ['agentic.prisma'] as const;

/** Engine models that live in another schema file, with the reason each is the engine's. */
const ENGINE_MODELS_ELSEWHERE: Readonly<Record<string, string>> = {
    AiDecisionLog: 'The Art 12 decision record every model call writes (automation.prisma), append-only by trigger.',
    AgentActionReceipt: "An agent action's signed receipt (automation.prisma).",
};

/** A token that alone says model or AI-agent machinery. */
const AGENT_WORDS = new Set(['llm', 'prompt', 'prompts', 'copilot', 'chatbot', 'embedding', 'embeddings', 'ai', 'gpt', 'mcp', 'a2a']);

/** A token that says it only before one of these: `AgentRun`, `ModelCall`, `WorkflowRun`. */
const AGENT_PAIRS: Readonly<Record<string, ReadonlySet<string>>> = {
    agent: new Set([
        'run', 'runs', 'profile', 'profiles', 'tool', 'tools', 'skill', 'skills', 'session', 'sessions', 'step', 'steps',
        'proposal', 'proposals', 'config', 'setting', 'settings', 'instruction', 'instructions', 'memory', 'conversation',
        'builder', 'engine', 'driver',
    ]),
    model: new Set(['call', 'calls', 'provider', 'endpoint']),
    tool: new Set(['call', 'calls', 'grant', 'grants']),
    workflow: new Set(['run', 'runs', 'step', 'steps']),
};

/** A page or route segment that makes it an agent surface, read after any `crm-` / `erp-` prefix. */
const AGENT_SEGMENT = /^(?:agents?|agent-[a-z0-9-]+|copilot|mcp|a2a|prompts?|llm)$/i;
const MODULE_PREFIX = new RegExp(`^(?:${PATH_MODULES.join('|')})-`, 'i');

/** A dependency name that looks like a model or agent SDK. */
const MODEL_SDK_NAME = /anthropic|openai|flue|earendil|modelcontextprotocol|langchain|llamaindex|genai|generative-ai|vertexai|mistral|cohere|ollama|ai-sdk|^ai$/;

const TOOL_REGISTRY = 'src/lib/mcp/tools/registry.ts';
const TOOL_TYPES = 'src/lib/mcp/tools/types.ts';

/** PascalCase or kebab-case name → lower-case words. `CrmAIInsight` → crm, ai, insight. */
function words(name: string): string[] {
    if (name.includes('-')) return name.toLowerCase().split('-').filter(Boolean);
    return (name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+/g) ?? []).map((w) => w.toLowerCase());
}

/** What in a name says agent machinery, or null. */
function agentSignal(name: string): string | null {
    const ws = words(name);
    for (let i = 0; i < ws.length; i += 1) {
        if (AGENT_WORDS.has(ws[i])) return `"${ws[i]}"`;
        const after = AGENT_PAIRS[ws[i]];
        if (after !== undefined && i + 1 < ws.length && after.has(ws[i + 1])) return `"${ws[i]} ${ws[i + 1]}"`;
    }
    return null;
}

/**
 * The module a model belongs to: its owner in the map, or, for a schema file
 * the map does not list yet, the module its file is named for.
 */
function modelModuleResolver(
    ownership: ReadonlyMap<string, ModelOwnership>,
    bySchemaFile: ReadonlyMap<string, readonly string[]>,
): (model: string) => string | null {
    const byFile = new Map<string, string>();
    for (const [file, models] of bySchemaFile) {
        const m = moduleOfPath(`prisma/schema/${file}`);
        if (m !== null) for (const model of models) byFile.set(model, m);
    }
    return (model) => {
        const owner = ownership.get(model)?.owner;
        if ((PATH_MODULES as readonly string[]).includes(owner ?? '')) return owner as string;
        return byFile.get(model) ?? null;
    };
}

/** Module models, enums and jobs whose names say agent machinery. */
function judgeNames(input: {
    models: readonly string[];
    enums: readonly string[];
    jobs: readonly string[];
    moduleOfModel: (model: string) => string | null;
}): string[] {
    const problems: string[] = [];
    for (const model of input.models) {
        const owner = input.moduleOfModel(model);
        const signal = owner !== null ? agentSignal(model) : null;
        if (signal !== null) problems.push(`model ${model}: ${owner} agent machinery (${signal}); agents run on the shared engine`);
    }
    for (const name of input.enums) {
        const owner = moduleOfPath(words(name)[0] ?? '');
        const signal = owner !== null ? agentSignal(name) : null;
        if (signal !== null) problems.push(`enum ${name}: ${owner} agent machinery (${signal}); agents run on the shared engine`);
    }
    for (const job of input.jobs) {
        const owner = moduleOfPath(job);
        const signal = owner !== null ? agentSignal(job) : null;
        if (signal !== null) problems.push(`job ${job}: ${owner} agent machinery (${signal}); the engine's jobs run every module's agents`);
    }
    return problems;
}

type RouteShape = Pick<RouteOnDisk, 'template' | 'rel'>;

/** Module pages and routes that are agent surfaces. */
function agentSurfaces(routes: readonly RouteShape[]): string[] {
    const problems: string[] = [];
    for (const route of routes) {
        const owner = moduleOfPath(route.rel);
        if (owner === null) continue;
        const hit = route.template.split('/').find((s) => AGENT_SEGMENT.test(s.replace(MODULE_PREFIX, '')));
        if (hit !== undefined) {
            problems.push(`${route.rel}: ${owner === 'ERP' ? 'an' : 'a'} ${owner} "${hit}" surface; a module's agents are built in the shared builder and run in agent-runs`);
        }
    }
    return problems;
}

/** Module code that touches an engine table. */
function judgeEngineTables(file: string, accesses: readonly DataAccess[], engineModels: ReadonlySet<string>): string[] {
    const owner = moduleOfPath(file);
    if (owner === null) return [];
    return accesses
        .filter((a) => engineModels.has(a.model))
        .map((a) => `${file}:${a.line} ${a.via} ${a.model}: ${owner} reaches the agentic engine through its declared tools, never its tables`);
}

const map = readOwnershipMap();
const ownership = modelOwnership();
const bySchemaFile = modelsBySchemaFile();
const schemaModels = parseSchemaModels().map((m) => m.name);
const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(repoRelative);
const engineModels = new Set([
    ...ENGINE_SCHEMA_FILES.flatMap((f) => bySchemaFile.get(f) ?? []),
    ...Object.keys(ENGINE_MODELS_ELSEWHERE),
]);

describe("the engine's shared surfaces are PLATFORM, and the register stays GRC (U25)", () => {
    it('every engine root is in the map and owned by PLATFORM, and so is every route under it', () => {
        const wrong = ENGINE_ROUTE_ROOTS.filter((id) => map.routes[id]?.owner !== 'PLATFORM').map((id) => `${id}: ${map.routes[id]?.owner ?? 'not in the map'}`);
        expect(wrong).toEqual([]);
        const roots = new Set<string>(ENGINE_ROUTE_ROOTS);
        const routes = routePopulation().filter((r) => roots.has(`${r.surface}:${r.key}`));
        expect(routes.length).toBeGreaterThan(15);
        expect(routes.filter((r) => mapRouteOwner(map, r) !== 'PLATFORM').map((r) => `${r.rel}: ${mapRouteOwner(map, r)}`)).toEqual([]);
    });

    it('every engine job is in the map and owned by PLATFORM', () => {
        expect(ENGINE_JOBS.filter((job) => map.jobs[job]?.owner !== 'PLATFORM').map((job) => `${job}: ${map.jobs[job]?.owner ?? 'not in the map'}`)).toEqual([]);
    });

    it('the full agent register stays GRC: module users get the builder, not the register', () => {
        expect(REGISTER_ROOTS.filter((id) => map.routes[id]?.owner !== 'GRC').map((id) => `${id}: ${map.routes[id]?.owner ?? 'not in the map'}`)).toEqual([]);
    });
});

describe('no module model, enum or job is agent machinery of its own', () => {
    it('holds of the schema and the job list', () => {
        expect(schemaModels.length).toBeGreaterThan(200);
        const enums = parseDeclaredEnums().map((e) => e.prismaName);
        expect(enums.length).toBeGreaterThan(50);
        expect(judgeNames({ models: schemaModels, enums, jobs: Object.keys(map.jobs), moduleOfModel: modelModuleResolver(ownership, bySchemaFile) })).toEqual([]);
    });

    it('refuses the names a module would reach for, and lets ordinary ones through', () => {
        const owners = new Map<string, ModelOwnership>(
            ['CrmPromptTemplate', 'CrmAIInsight', 'ErpAgentRun', 'CrmLlmUsage', 'ErpInvoiceEmbedding', 'CrmSalesAgent', 'ErpAgentCommission', 'CrmEmailTemplate', 'ErpRetailOrder'].map(
                (m) => [m, { owner: m.startsWith('Crm') ? 'CRM' : 'ERP', shared: [] }] as const,
            ),
        );
        owners.set('WorkflowRun', { owner: 'GRC', shared: [] });
        // A schema file the map does not list yet is judged by the module its name says.
        const files = new Map<string, string[]>([['erp-forecasting.prisma', ['ForecastPromptLog']]]);
        expect(
            judgeNames({
                models: [...owners.keys(), 'ForecastPromptLog'],
                enums: ['CrmCopilotMode', 'ErpModelCallKind', 'CrmLeadStatus', 'AiRiskTier'],
                jobs: ['crm-embedding-backfill', 'erp-agent-session-reaper', 'crm-lead-scoring', 'agent-run-execute'],
                moduleOfModel: modelModuleResolver(owners, files),
            }),
        ).toEqual([
            'model CrmPromptTemplate: CRM agent machinery ("prompt"); agents run on the shared engine',
            'model CrmAIInsight: CRM agent machinery ("ai"); agents run on the shared engine',
            'model ErpAgentRun: ERP agent machinery ("agent run"); agents run on the shared engine',
            'model CrmLlmUsage: CRM agent machinery ("llm"); agents run on the shared engine',
            'model ErpInvoiceEmbedding: ERP agent machinery ("embedding"); agents run on the shared engine',
            'model ForecastPromptLog: ERP agent machinery ("prompt"); agents run on the shared engine',
            'enum CrmCopilotMode: CRM agent machinery ("copilot"); agents run on the shared engine',
            'enum ErpModelCallKind: ERP agent machinery ("model call"); agents run on the shared engine',
            'job crm-embedding-backfill: CRM agent machinery ("embedding"); the engine\'s jobs run every module\'s agents',
            'job erp-agent-session-reaper: ERP agent machinery ("agent session"); the engine\'s jobs run every module\'s agents',
        ]);
    });
});

describe("a module's agents live on the engine's surfaces", () => {
    it('no module page or route is an agent surface', () => {
        const population = routePopulation();
        expect(population.length).toBeGreaterThan(1000);
        expect(agentSurfaces(population)).toEqual([]);
    });

    it('refuses a module agent page, MCP endpoint or prompt API, and nothing else', () => {
        const fixtures: RouteShape[] = [
            { template: 'crm/agents', rel: 'src/app/t/[tenantSlug]/(app)/crm/agents/page.tsx' },
            { template: 'erp/accounting/agent-runs/[runId]', rel: 'src/app/api/t/[tenantSlug]/erp/accounting/agent-runs/[runId]/route.ts' },
            { template: 'crm-mcp', rel: 'src/app/api/crm-mcp/route.ts' },
            { template: 'admin/crm/prompts', rel: 'src/app/api/t/[tenantSlug]/admin/crm/prompts/route.ts' },
            { template: 'crm/accounts/[accountId]', rel: 'src/app/t/[tenantSlug]/(app)/crm/accounts/[accountId]/page.tsx' },
            { template: 'crm/representatives', rel: 'src/app/t/[tenantSlug]/(app)/crm/representatives/page.tsx' },
            { template: 'agents/[agentId]', rel: 'src/app/t/[tenantSlug]/(app)/agents/[agentId]/page.tsx' },
        ];
        expect(agentSurfaces(fixtures)).toEqual([
            'src/app/t/[tenantSlug]/(app)/crm/agents/page.tsx: a CRM "agents" surface; a module\'s agents are built in the shared builder and run in agent-runs',
            'src/app/api/t/[tenantSlug]/erp/accounting/agent-runs/[runId]/route.ts: an ERP "agent-runs" surface; a module\'s agents are built in the shared builder and run in agent-runs',
            'src/app/api/crm-mcp/route.ts: a CRM "crm-mcp" surface; a module\'s agents are built in the shared builder and run in agent-runs',
            'src/app/api/t/[tenantSlug]/admin/crm/prompts/route.ts: a CRM "prompts" surface; a module\'s agents are built in the shared builder and run in agent-runs',
        ]);
    });
});

describe("module code reaches the engine through its declared tools, never the engine's tables", () => {
    const { delegates, tables } = schemaLookups();

    it('the engine tables are where this file says, and every one is named', () => {
        expect(bySchemaFile.get('agentic.prisma')).toEqual(expect.arrayContaining(['WorkflowRun', 'WorkflowStep', 'AgentProposal', 'AgentProfile', 'AgentKillSwitch']));
        const live = new Set(schemaModels);
        expect(Object.keys(ENGINE_MODELS_ELSEWHERE).filter((m) => !live.has(m))).toEqual([]);
    });

    it('no module file touches an engine table, whatever its owner in the map', () => {
        expect(files.length).toBeGreaterThan(2000);
        const problems = files
            .filter((f) => moduleOfPath(f) !== null)
            .flatMap((f) => judgeEngineTables(f, scanDataAccess(readRepoFile(f), f, delegates, tables).accesses, engineModels));
        expect(problems).toEqual([]);
    });

    it('refuses a delegate call or raw SQL on an engine table from module code, and only from module code', () => {
        const delegateCall = 'export async function f(db: Db) { await db.workflowRun.create({ data: {} }); return db.aiDecisionLog.findMany({}); }';
        const raw = 'export const q = (db: Db) => db.$executeRaw`UPDATE "AgentProposal" SET status = 1`;';
        const scan = (text: string, file: string) => scanDataAccess(text, file, delegates, tables).accesses;
        const crmFile = 'src/lib/modules/crm/agent-tools.ts';
        const erpFile = 'src/app-layer/usecases/erp/close.ts';
        const legacyFile = 'src/app-layer/usecases/workflow-runs.ts';
        expect(judgeEngineTables(crmFile, scan(delegateCall, crmFile), engineModels)).toEqual([
            `${crmFile}:1 create WorkflowRun: CRM reaches the agentic engine through its declared tools, never its tables`,
            `${crmFile}:1 findMany AiDecisionLog: CRM reaches the agentic engine through its declared tools, never its tables`,
        ]);
        expect(judgeEngineTables(erpFile, scan(raw, erpFile), engineModels)).toHaveLength(1);
        expect(judgeEngineTables(legacyFile, scan(delegateCall, legacyFile), engineModels)).toEqual([]);
    });
});

describe('the import rule covers the engine', () => {
    it('refuses every model or agent SDK the repository depends on', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
        const deps = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((k) => Object.keys(pkg[k] ?? {}));
        const sdks = deps.filter((d) => MODEL_SDK_NAME.test(d));
        expect(sdks).toEqual(expect.arrayContaining(['@anthropic-ai/sdk', '@flue/runtime']));
        expect(sdks.filter((d) => !scope.isAgentPackage(d))).toEqual([]);
    });

    it("admits one engine seam: the tool types into the module's agent-tools file, which the tool registry imports", () => {
        expect(scope.AGENT_ENGINE_SEAMS.filter((s) => s.reason.trim().length < 10)).toEqual([]);
        expect(scope.AGENT_ENGINE_SEAMS.map((s) => [s.importer, s.path, s.typeOnly])).toEqual([
            ['src/lib/modules/{m}/agent-tools', 'src/lib/mcp/tools/types', true],
        ]);
        const registryTargets = scope.SEAMS.filter((s) => `${s.importer}.ts` === TOOL_REGISTRY).map((s) => s.target);
        expect(registryTargets).toEqual(scope.AGENT_ENGINE_SEAMS.map((s) => s.importer));
        expect(files).toEqual(expect.arrayContaining([TOOL_REGISTRY, TOOL_TYPES]));
    });
});
