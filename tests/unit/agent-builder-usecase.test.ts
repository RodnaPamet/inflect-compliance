/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles mirroring a
 * Prisma transaction client. Per-line typing has poor cost/benefit in test
 * doubles; the file-level disable is this repo's standard for the shape. */
/**
 * The lightweight agent builder (Inflect Business P11.3c; U25): what the
 * usecase decides itself, with the register's own usecases mocked.
 *
 *   - it offers only the agent tools and templates of the modules the
 *     workspace holds, and refuses anything else BEFORE it writes;
 *   - it derives the register's answers (autonomy, data scope) from the
 *     tools, and takes none of them from the caller;
 *   - it shows, and acts on, only agents whose whole authority is module
 *     tools; any other agent is a 404 and no register act is called;
 *   - a second agent with the same name is refused under the lock;
 *   - every module template is a version the profile save would accept;
 *   - a skill is offered while a run may mount it, asked before anything is
 *     written and saved with the version (Islestone module 7.1b).
 *
 * The register acts themselves (four-eyes approval, activation, the grant's
 * checks) are the integration test's, in a CRM-only workspace.
 */

/**
 * The MODULE proposal brake (P11.3c3), read through a getter so a test can
 * hold either side. `Object.defineProperty`, never a getter beside `...actual`
 * in one literal: ts-jest compiles that to `Object.assign`, which reads the
 * getter once.
 */
let mockModuleProposals = false;
jest.mock('@/lib/agentic/proposal-kind-rollout', () =>
    Object.defineProperty({ ...jest.requireActual('@/lib/agentic/proposal-kind-rollout') }, 'MODULE_PROPOSALS_IMPLEMENTED', {
        enumerable: true,
        get: () => mockModuleProposals,
    }),
);

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(),
}));

jest.mock('@/app-layer/usecases/agent-registry', () => ({
    registerAgentInTx: jest.fn(),
    activateRegisteredAgent: jest.fn(),
    suspendRegisteredAgent: jest.fn(),
}));

jest.mock('@/app-layer/usecases/agent-tool-exposure', () => ({
    grantAgentTool: jest.fn(),
}));

jest.mock('@/app-layer/usecases/agent-risk-assessment', () => ({
    getAgentRiskAssessmentState: jest.fn(),
    saveAgentAssessmentAnswer: jest.fn(),
    completeAgentRiskAssessment: jest.fn(),
}));

jest.mock('@/app-layer/usecases/agent-profiles', () => ({
    ...jest.requireActual('@/app-layer/usecases/agent-profiles'),
    assertMayManageProfiles: jest.fn(),
    createAgentProfile: jest.fn(),
    createAgentProfileVersion: jest.fn(),
    submitAgentProfileVersion: jest.fn(),
    approveAgentProfileVersion: jest.fn(),
    rejectAgentProfileVersion: jest.fn(),
    startAgentProfileTestRun: jest.fn(),
    getAgentProfile: jest.fn(),
    checkAgentProfileSkills: jest.fn(),
}));

import {
    approveBuilderAgentVersion,
    autonomyForTools,
    buildAgent,
    builderNextStep,
    builderToolsFor,
    dataScopeForTools,
    getAgentBuilder,
    isBuilderAgent,
    saveBuilderBehaviour,
    setBuilderAgentStatus,
} from '@/app-layer/usecases/agent-builder';
import { BUILDER_VERSION_DEFAULTS } from '@/lib/modules/agent-template-types';
import {
    approveAgentProfileVersion,
    checkAgentProfileSkills,
    checkAgentProfileVersionInput,
    createAgentProfile,
    createAgentProfileVersion,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import { activateRegisteredAgent, registerAgentInTx } from '@/app-layer/usecases/agent-registry';
import { grantAgentTool } from '@/app-layer/usecases/agent-tool-exposure';
import { runInTenantContext } from '@/lib/db-context';
import { scanSkillText } from '@/lib/agentic/flue/skills/text-scan';
import * as mountGatedTools from '@/lib/mcp/mount-gated-tools';
import { MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES, MCP_OWN_RECORD_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { loadSkill } from '@/lib/agentic/flue/skills';
import { moduleOfSkill } from '@/lib/modules/agent-skills';
import { moduleAgentTemplates, agentTemplatesFor, agentTemplateFor } from '@/lib/modules/agent-templates';
import { makeRequestContext } from '../helpers/make-context';
import { moduleSkillDirectory } from '../helpers/module-skill-fixture';
import { moduleTextDirectory } from '../helpers/module-text-fixture';

const mockRunInTx = runInTenantContext as jest.MockedFunction<any>;

const CRM_TOOLS = [...MCP_MODULE_READ_TOOL_NAMES.CRM];
const crmCtx = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1', heldModules: ['CRM'] });
const bareCtx = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1', heldModules: [] });

/** The EU AI Act questionnaire answered: none of the four applies. */
const CLASSIFICATION = {
    prohibitedPractice: null,
    isAnnexIProductSafetyComponent: false,
    annexIIIArea: null,
    transparencyCase: null,
};

function behaviour(toolNames: string[] = ['crm_list_deals']) {
    return {
        instructions: 'Read the open deals and report the open value per currency. Read only.',
        toolNames,
        allowedTriggers: ['ASK', 'TEST_RUN'],
    };
}

interface Db {
    sameName?: { id: string } | null;
    agent?: Record<string, unknown> | null;
    agents?: Record<string, unknown>[];
}

function agentRow(over: Record<string, unknown> = {}) {
    return {
        id: 'agent-1',
        name: 'Pipeline reviewer',
        description: null,
        status: 'DRAFT',
        riskTier: null,
        ownerUserId: 'user-1',
        isAuditor: false,
        isLegacyPlaceholder: false,
        deletedAt: null,
        createdAt: new Date('2026-12-19T08:00:00Z'),
        tools: [] as { toolName: string }[],
        profile: null,
        ...over,
    };
}

function withDb(opts: Db) {
    const db = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        registeredAgent: {
            findFirst: jest.fn(async (args: any) => {
                if (args?.where?.name) return opts.sameName ?? null;
                return opts.agent === undefined ? agentRow() : opts.agent;
            }),
            findMany: jest.fn(async () => opts.agents ?? []),
        },
    };
    mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
    return db;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockModuleProposals = false;
    (registerAgentInTx as jest.Mock).mockResolvedValue({ id: 'agent-1', status: 'DRAFT', aiActRiskTier: 'MINIMAL' });
    (createAgentProfile as jest.Mock).mockResolvedValue({ version: 1, instructionsHash: 'h1' });
    (createAgentProfileVersion as jest.Mock).mockResolvedValue({ version: 2, instructionsHash: 'h2' });
});

describe('what the builder offers', () => {
    it('offers the agent tools of the held modules and nothing else', () => {
        expect(builderToolsFor([])).toEqual([]);
        expect(builderToolsFor(null)).toEqual([]);
        expect(builderToolsFor(['CRM']).map((t) => t.name)).toEqual(CRM_TOOLS);
        expect(builderToolsFor(['CRM']).every((t) => t.module === 'CRM')).toBe(true);
        expect(builderToolsFor(['CRM']).every((t) => t.capability === 'read')).toBe(true);
        expect(builderToolsFor(['ERP']).map((t) => t.name)).toEqual([...MCP_MODULE_READ_TOOL_NAMES.ERP]);
        // But for the tools an agent works its own record with: nobody gives those to an agent built here.
        const pm = MCP_MODULE_READ_TOOL_NAMES.PM.filter((name) => !MCP_OWN_RECORD_TOOL_NAMES.includes(name));
        expect(pm).toContain('pm_find_related');
        // The search by meaning waits for its evaluation record, as in every engine's catalogue.
        expect(builderToolsFor(['PM']).map((t) => t.name)).toEqual(pm.filter((name) => name !== 'pm_find_related'));
        const open = jest.spyOn(mountGatedTools, 'toolMounted').mockReturnValue(true);
        try {
            expect(builderToolsFor(['PM']).map((t) => t.name)).toEqual(pm);
        } finally {
            open.mockRestore();
        }
    });

    it("offers a module's propose tools only once the MODULE proposal brake is released", () => {
        expect(MCP_MODULE_PROPOSE_TOOL_NAMES.CRM.length).toBeGreaterThan(0);
        mockModuleProposals = false;
        expect(builderToolsFor(['CRM']).map((t) => t.name)).toEqual(CRM_TOOLS);
        mockModuleProposals = true;
        const offered = builderToolsFor(['CRM']);
        expect(offered.map((t) => t.name)).toEqual([...CRM_TOOLS, ...MCP_MODULE_PROPOSE_TOOL_NAMES.CRM]);
        expect(offered.filter((t) => t.capability === 'propose').map((t) => t.name)).toEqual([
            ...MCP_MODULE_PROPOSE_TOOL_NAMES.CRM,
        ]);
        expect(builderToolsFor([])).toEqual([]);
    });

    it('offers templates only of a held module, by their key', () => {
        expect(agentTemplatesFor([])).toEqual([]);
        expect(agentTemplatesFor(['CRM']).map((t) => t.key)).toEqual(['CRM:pipelineReview', 'CRM:salesBrief']);
        expect(agentTemplatesFor(['ERP']).map((t) => t.key)).toEqual(['ERP:bankMatching']);
        expect(agentTemplateFor([], 'CRM:pipelineReview')).toBeNull();
        expect(agentTemplateFor(['CRM'], 'CRM:pipelineReview')?.module).toBe('CRM');
    });
});

describe('every module template is a version the profile save accepts', () => {
    const templates = moduleAgentTemplates();

    it('has templates to check (an empty registry would pass everything below)', () => {
        expect(templates.length).toBeGreaterThan(0);
    });

    it.each(templates.map((t) => [t.key, t] as const))('%s', (_key, t) => {
        const own: readonly string[] = [...MCP_MODULE_READ_TOOL_NAMES[t.module], ...MCP_MODULE_PROPOSE_TOOL_NAMES[t.module]];
        expect(t.toolNames.length).toBeGreaterThan(0);
        expect(t.toolNames.filter((n) => !own.includes(n))).toEqual([]);
        expect(t.allowedTriggers.length).toBeGreaterThan(0);
        // A skill it names is one its own module ships.
        for (const name of t.skillNames ?? []) expect({ name: loadSkill(name).name, module: moduleOfSkill(name) }).toEqual({ name, module: t.module });
        const scan = scanSkillText({ description: '', instructions: t.instructions, declaredTools: [...t.toolNames] });
        expect([...scan.rules]).toEqual([]);
        expect(() =>
            checkAgentProfileVersionInput({
                instructions: t.instructions,
                toolNames: [...t.toolNames],
                skillRefs: [],
                modelTier: BUILDER_VERSION_DEFAULTS.modelTier,
                effort: BUILDER_VERSION_DEFAULTS.effort,
                maxTurns: BUILDER_VERSION_DEFAULTS.maxTurns,
                outputKind: 'ANSWER_ONLY',
                allowedTriggers: [...t.allowedTriggers],
            }),
        ).not.toThrow();
    });

    it('keys are unique', () => {
        expect(new Set(templates.map((t) => t.key)).size).toBe(templates.length);
    });
});

describe('isBuilderAgent', () => {
    const base = { status: 'DRAFT' as const, isAuditor: false, isLegacyPlaceholder: false, deletedAt: null };

    it('is an agent whose every grant is a module tool, or which holds none yet', () => {
        expect(isBuilderAgent({ ...base, toolNames: CRM_TOOLS })).toBe(true);
        expect(isBuilderAgent({ ...base, toolNames: [] })).toBe(true);
    });

    it('is never an agent holding a legacy tool, an auditor, a placeholder or a retired agent', () => {
        expect(isBuilderAgent({ ...base, toolNames: ['crm_list_deals', 'list_controls'] })).toBe(false);
        expect(isBuilderAgent({ ...base, isAuditor: true, toolNames: [] })).toBe(false);
        expect(isBuilderAgent({ ...base, isLegacyPlaceholder: true, toolNames: [] })).toBe(false);
        expect(isBuilderAgent({ ...base, status: 'RETIRED', toolNames: [] })).toBe(false);
        expect(isBuilderAgent({ ...base, deletedAt: new Date(), toolNames: [] })).toBe(false);
    });
});

describe('builderNextStep', () => {
    const none = { currentApprovedVersion: null, latestStatus: null };
    it.each([
        ['no profile', { status: 'DRAFT', riskTier: null, profile: null }, 'SET_UP_BEHAVIOUR'],
        ['a draft', { status: 'DRAFT', riskTier: null, profile: { ...none, latestStatus: 'DRAFT' } }, 'SUBMIT'],
        ['submitted', { status: 'DRAFT', riskTier: null, profile: { ...none, latestStatus: 'SUBMITTED' } }, 'AWAIT_APPROVAL'],
        ['rejected', { status: 'DRAFT', riskTier: null, profile: { ...none, latestStatus: 'REJECTED' } }, 'REVISE'],
        ['retired', { status: 'DRAFT', riskTier: null, profile: { ...none, latestStatus: 'RETIRED' } }, 'SET_UP_BEHAVIOUR'],
        [
            'approved, unscored',
            { status: 'DRAFT', riskTier: null, profile: { currentApprovedVersion: 1, latestStatus: 'APPROVED' } },
            'ASSESS_RISK',
        ],
        [
            'approved, scored',
            { status: 'DRAFT', riskTier: 'LOW', profile: { currentApprovedVersion: 1, latestStatus: 'APPROVED' } },
            'SWITCH_ON',
        ],
        [
            'on, a newer version waiting',
            { status: 'ACTIVE', riskTier: 'LOW', profile: { currentApprovedVersion: 1, latestStatus: 'SUBMITTED' } },
            'ON',
        ],
        ['suspended', { status: 'SUSPENDED', riskTier: 'LOW', profile: null }, 'SUSPENDED'],
    ])('%s', (_label, state, expected) => {
        expect(builderNextStep(state as any)).toBe(expected);
    });
});

describe('what the builder derives', () => {
    it('a read tool needs autonomy 1 and reaches the tenant data', () => {
        expect(autonomyForTools(CRM_TOOLS)).toBe(1);
        expect(dataScopeForTools(CRM_TOOLS)).toBe('READ_TENANT_DATA');
    });

    it('a propose tool needs autonomy 2', () => {
        expect(autonomyForTools([...CRM_TOOLS, ...MCP_MODULE_PROPOSE_TOOL_NAMES.CRM])).toBe(2);
    });
});

describe('buildAgent', () => {
    it('refuses where the workspace holds no module, and writes nothing', async () => {
        withDb({});
        await expect(
            buildAgent(bareCtx, { name: 'Reviewer', classification: CLASSIFICATION, behaviour: behaviour() }),
        ).rejects.toMatchObject({ details: { reason: 'NO_MODULE_TOOLS' } });
        expect(mockRunInTx).not.toHaveBeenCalled();
        expect(registerAgentInTx).not.toHaveBeenCalled();
    });

    it('refuses a tool outside the held modules, by name, and writes nothing', async () => {
        withDb({});
        await expect(
            buildAgent(crmCtx, {
                name: 'Reviewer',
                classification: CLASSIFICATION,
                behaviour: behaviour(['crm_list_deals', 'list_controls']),
            }),
        ).rejects.toMatchObject({ details: { reason: 'TOOL_NOT_OFFERED', tools: ['list_controls'] } });
        expect(registerAgentInTx).not.toHaveBeenCalled();
    });

    it('refuses a template of a module the workspace does not hold', async () => {
        withDb({});
        await expect(
            buildAgent(crmCtx, {
                name: 'Reviewer',
                templateKey: 'ERP:nothing',
                classification: CLASSIFICATION,
                behaviour: behaviour(),
            }),
        ).rejects.toMatchObject({ details: { reason: 'TEMPLATE_NOT_OFFERED' } });
        expect(registerAgentInTx).not.toHaveBeenCalled();
    });

    it('refuses a second agent with the same name, under the lock', async () => {
        const db = withDb({ sameName: { id: 'agent-0' } });
        await expect(
            buildAgent(crmCtx, { name: 'Reviewer', classification: CLASSIFICATION, behaviour: behaviour() }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'AGENT_NAME_IN_USE', agentId: 'agent-0' } });
        expect(db.$executeRaw).toHaveBeenCalled();
        expect(registerAgentInTx).not.toHaveBeenCalled();
    });

    it('registers with what it derives, grants each tool, writes and submits the first version', async () => {
        withDb({});
        const out = await buildAgent(crmCtx, {
            name: 'Pipeline reviewer',
            templateKey: 'CRM:pipelineReview',
            classification: CLASSIFICATION,
            behaviour: behaviour(['crm_list_deals', 'crm_get_sales_metrics', 'crm_list_deals']),
        });
        const registration = (registerAgentInTx as jest.Mock).mock.calls[0][2];
        expect(registration).toMatchObject({
            name: 'Pipeline reviewer',
            autonomyLevel: 1,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: 'user-1',
            deploymentRole: 'DEPLOYER',
        });
        expect((grantAgentTool as jest.Mock).mock.calls.map((c) => c[2].toolName)).toEqual([
            'crm_get_sales_metrics',
            'crm_list_deals',
        ]);
        expect(createAgentProfile).toHaveBeenCalledWith(
            crmCtx,
            'agent-1',
            expect.objectContaining({
                toolNames: ['crm_get_sales_metrics', 'crm_list_deals'],
                allowedTriggers: ['ASK', 'TEST_RUN'],
                skillRefs: [],
                outputKind: 'ANSWER_ONLY',
            }),
        );
        expect(submitAgentProfileVersion).toHaveBeenCalledWith(crmCtx, 'agent-1', 1);
        expect(out).toMatchObject({ agentId: 'agent-1', behaviour: { version: 1, status: 'SUBMITTED' } });
    });

    it('asks about the skills before it writes, and saves them with the version', async () => {
        withDb({});
        const skillRefs = [{ origin: 'repository' as const, name: 'crm-made-up' }];
        const input = { name: 'Taught', classification: CLASSIFICATION, behaviour: { ...behaviour(), skillRefs } };
        (checkAgentProfileSkills as jest.Mock).mockRejectedValueOnce(new Error('SKILL_UNKNOWN'));
        await expect(buildAgent(crmCtx, input)).rejects.toThrow('SKILL_UNKNOWN');
        expect(registerAgentInTx).not.toHaveBeenCalled();
        await buildAgent(crmCtx, input);
        expect(checkAgentProfileSkills).toHaveBeenLastCalledWith(crmCtx, skillRefs);
        expect(createAgentProfile).toHaveBeenCalledWith(crmCtx, 'agent-1', expect.objectContaining({ skillRefs }));
    });

    it('refuses an agent role without the register key', async () => {
        withDb({});
        const reader = makeRequestContext('READER', { tenantId: 'tenant-1', heldModules: ['CRM'] });
        await expect(
            buildAgent(reader, { name: 'Reviewer', classification: CLASSIFICATION, behaviour: behaviour() }),
        ).rejects.toMatchObject({ status: 403 });
        expect(registerAgentInTx).not.toHaveBeenCalled();
    });
});

describe('acting on an agent', () => {
    it('a new version grants only what is missing, and is submitted', async () => {
        withDb({
            agent: agentRow({
                tools: [{ toolName: 'crm_list_deals' }],
                profile: { currentApprovedVersion: 1, versions: [{ version: 1, status: 'APPROVED' }] },
            }),
        });
        await saveBuilderBehaviour(crmCtx, 'agent-1', behaviour(['crm_list_deals', 'crm_get_sales_metrics']));
        expect((grantAgentTool as jest.Mock).mock.calls.map((c) => c[2].toolName)).toEqual(['crm_get_sales_metrics']);
        expect(createAgentProfile).not.toHaveBeenCalled();
        expect(createAgentProfileVersion).toHaveBeenCalled();
        expect(submitAgentProfileVersion).toHaveBeenCalledWith(crmCtx, 'agent-1', 2);
    });

    it('answers 404 for an agent holding a legacy tool, and calls no register act', async () => {
        withDb({ agent: agentRow({ tools: [{ toolName: 'list_controls' }] }) });
        await expect(
            approveBuilderAgentVersion(crmCtx, 'agent-1', 1, { instructionsHash: 'h' }),
        ).rejects.toMatchObject({ status: 404, details: { reason: 'AGENT_NOT_IN_BUILDER' } });
        await expect(setBuilderAgentStatus(crmCtx, 'agent-1', 'ACTIVE')).rejects.toMatchObject({ status: 404 });
        expect(approveAgentProfileVersion).not.toHaveBeenCalled();
        expect(activateRegisteredAgent).not.toHaveBeenCalled();
    });

    it('answers 404 for an agent of no row (another workspace’s, or none)', async () => {
        withDb({ agent: null });
        await expect(setBuilderAgentStatus(crmCtx, 'agent-x', 'ACTIVE')).rejects.toMatchObject({ status: 404 });
        expect(activateRegisteredAgent).not.toHaveBeenCalled();
    });
});

describe('getAgentBuilder', () => {
    it('lists only builder agents, each with its next step', async () => {
        withDb({
            agents: [
                agentRow({ id: 'a1', tools: [{ toolName: 'crm_list_deals' }] }),
                agentRow({ id: 'a2', tools: [{ toolName: 'list_controls' }] }),
            ],
        });
        const page = await getAgentBuilder(crmCtx);
        expect(page.agents.map((a) => [a.id, a.nextStep])).toEqual([['a1', 'SET_UP_BEHAVIOUR']]);
        expect(page.tools.map((t) => t.name)).toEqual(CRM_TOOLS);
        expect(page.templates.map((t) => t.key)).toEqual(['CRM:pipelineReview', 'CRM:salesBrief']);
        expect(page.truncated).toBe(false);
    });

    it('leaves out a template naming a tool it does not offer', async () => {
        const erpCtx = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1', heldModules: ['ERP'] });
        withDb({ agents: [] });
        mockModuleProposals = false;
        expect((await getAgentBuilder(erpCtx)).templates).toEqual([]);
        mockModuleProposals = true;
        expect((await getAgentBuilder(erpCtx)).templates.map((t) => t.key)).toEqual(['ERP:bankMatching']);
    });

    it('leaves out a template whose tool waits for a skill no model has passed, and offers no such skill', async () => {
        mockModuleProposals = true;
        withDb({ agents: [] });
        // A directory without the skill's record, as a workspace meets it until a model has passed; `pm-plan-tool.test.ts` opens it.
        const pm = moduleSkillDirectory('PM');
        const texts = moduleTextDirectory();
        const builder = () => getAgentBuilder(makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1', heldModules: ['PM'] }));
        // The template's own text is passed, so the skill alone keeps it out.
        texts.record('pm-agent-planner');
        const passed = agentTemplatesFor(['PM']);
        const page = await builder().finally(pm.restore).finally(texts.restore);
        expect(passed.find((t) => t.key === 'PM:planner')).toMatchObject({ toolNames: expect.arrayContaining(['pm_propose_plan']), skillNames: ['pm-project-planning'] });
        expect(page.templates.map((t) => t.key)).toEqual(passed.filter((t) => t.skillNames === undefined).map((t) => t.key));
        expect(page.tools.map((t) => t.name)).toContain('pm_propose_work_item');
        expect(page.tools.map((t) => t.name)).not.toContain('pm_propose_plan');
        expect(page.skills).toEqual([]);
    });
});
