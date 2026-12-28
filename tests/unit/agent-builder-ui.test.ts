/**
 * Inflect Business P11.3c2b (U25) — the agent builder page's pure helpers.
 *
 * The page offers what the builder routes would accept, so these are checked
 * as the server decides:
 *
 *   • the form refuses what the save refuses, by field, with the server's own
 *     limits, and a revision never asks for a name;
 *   • a template fills the form with only the tools the workspace is offered;
 *   • a version keeps the skills it is taught with when it is revised, and names
 *     those no run may mount any more;
 *   • a Test run is offered as the start path decides it: a waiting or
 *     approved version, the Test-run trigger, the workspace's state, the
 *     version in force on Managed Agents, a runnable flow, a read tool;
 *   • the sheet shows the version in force and the newest other version;
 *   • a refusal comes back as the server's sentence and reason code, and a
 *     network failure never throws.
 */
import {
    BUILDER_NAME_MAX,
    NEXT_STEP_VARIANT,
    agentStatusPath,
    behaviourBody,
    behaviourPath,
    buildBody,
    builderAgentPath,
    emptyForm,
    formErrors,
    formFromTemplate,
    formFromVersion,
    isRunSettled,
    refusalReasonOf,
    riskCompletePath,
    riskPath,
    runPath,
    sendBuilder,
    shownVersions,
    templateMessagePath,
    testRunOffer,
    toggled,
    versionActionPath,
    type BuilderProfileWire,
    type BuilderTemplateWire,
    type BuilderVersionWire,
} from '@/app/t/[tenantSlug]/(app)/admin/agent-builder/agent-builder-ui';
import { PROFILE_INSTRUCTIONS_MAX_CHARS, PROFILE_MAX_TOOLS } from '@/lib/agentic/agent-profile';

function version(over: Partial<BuilderVersionWire> = {}): BuilderVersionWire {
    return {
        id: 'ver-1',
        version: 1,
        status: 'APPROVED',
        instructions: 'Review the open deals every Monday.',
        instructionsHash: 'a'.repeat(64),
        toolNames: ['crm_list_deals'],
        flow: null,
        flowStepsNotRun: [],
        subagents: [],
        skillRefs: [],
        modelTier: 'balanced',
        effort: 'medium',
        maxTurns: 12,
        compactionThresholdTokens: null,
        deferredToolNames: [],
        memory: { mode: 'OFF', retentionDays: null, categories: [] },
        outputKind: 'ANSWER_ONLY',
        allowedTriggers: ['ASK', 'TEST_RUN'],
        author: { label: 'Avery', isViewer: false },
        submittedAt: '2026-12-19T09:00:00.000Z',
        decidedBy: { label: 'Riley', isViewer: false },
        decidedAt: '2026-12-19T10:00:00.000Z',
        rejectionReason: null,
        retiredAt: null,
        createdAt: '2026-12-19T08:00:00.000Z',
        canDecide: false,
        ...over,
    } as BuilderVersionWire;
}

function profile(versions: BuilderVersionWire[], over: Partial<BuilderProfileWire> = {}): BuilderProfileWire {
    const approved = versions.find((v) => v.status === 'APPROVED') ?? null;
    return {
        profile: versions.length
            ? {
                  profileId: 'prof-1',
                  currentApprovedVersion: approved?.version ?? null,
                  runKey: approved ? `agent-profile:prof-1@v${approved.version}` : null,
                  followKey: 'agent-profile:prof-1',
              }
            : null,
        versions,
        options: { tools: ['crm_list_deals', 'crm_get_sales_metrics'], skills: [] },
        testRun: { available: true },
        limits: {
            instructionsMaxChars: PROFILE_INSTRUCTIONS_MAX_CHARS,
            maxTurns: 50,
            rejectionReasonMaxChars: 1_000,
            skillCatalogueBudgetBytes: 2_048,
            compactionThreshold: {
                min: 10_000,
                maxByTier: { balanced: 150_000, deep: 150_000 },
                engineDefaultByTier: { balanced: 30_000, deep: 30_000 },
            },
        },
        ...over,
    } as BuilderProfileWire;
}

const TEMPLATE: BuilderTemplateWire = {
    key: 'CRM:pipelineReview',
    module: 'CRM',
    name: 'Pipeline review',
    instructions: 'Read the pipeline and name the deals that stalled.',
    toolNames: ['crm_list_deals', 'erp_list_invoices'],
    allowedTriggers: ['ASK', 'TEST_RUN'],
};

describe('paths', () => {
    it('names every builder route under admin/agent-builder', () => {
        expect(builderAgentPath('a1')).toBe('/admin/agent-builder/agents/a1');
        expect(behaviourPath('a1')).toBe('/admin/agent-builder/agents/a1/behaviour');
        expect(agentStatusPath('a1')).toBe('/admin/agent-builder/agents/a1/status');
        expect(riskPath('a1')).toBe('/admin/agent-builder/agents/a1/risk-assessment');
        expect(riskCompletePath('a1')).toBe('/admin/agent-builder/agents/a1/risk-assessment/complete');
        expect(versionActionPath('a1', 3, 'test-run')).toBe('/admin/agent-builder/agents/a1/versions/3/test-run');
        expect(runPath('r1')).toBe('/agent-runs/r1');
    });

    it('encodes an id it puts in a path', () => {
        expect(builderAgentPath('a/b')).toBe('/admin/agent-builder/agents/a%2Fb');
    });
});

describe('display', () => {
    it('gives every next step a badge tone', () => {
        expect(NEXT_STEP_VARIANT.ON).toBe('success');
        expect(NEXT_STEP_VARIANT.REVISE).toBe('error');
        expect(Object.keys(NEXT_STEP_VARIANT)).toHaveLength(8);
    });

    it('settles a run only on a terminal status', () => {
        for (const s of ['COMPLETED', 'FAILED', 'ABORTED', 'EMPTY_CATALOGUE']) expect(isRunSettled(s)).toBe(true);
        for (const s of ['RUNNING', 'QUEUED', 'PAUSED', 'AWAITING_APPROVAL']) expect(isRunSettled(s)).toBe(false);
    });

    it('reads a template key as its message path, and nothing else', () => {
        expect(templateMessagePath('CRM:pipelineReview')).toBe('CRM.pipelineReview');
        expect(templateMessagePath('CRM.pipelineReview')).toBeNull();
        expect(templateMessagePath('crm:x')).toBeNull();
        expect(templateMessagePath('CRM:__proto__')).toBeNull();
    });
});

describe('shownVersions', () => {
    it('shows the newest other version above the version in force', () => {
        const shown = shownVersions(profile([version({ id: 'v2', version: 2, status: 'SUBMITTED' }), version()]));
        expect(shown.map((v) => v.version)).toEqual([2, 1]);
    });

    it('shows the version in force once when it is the newest', () => {
        expect(shownVersions(profile([version()])).map((v) => v.version)).toEqual([1]);
    });

    it('does not show a retired newest version', () => {
        const shown = shownVersions(profile([version({ id: 'v2', version: 2, status: 'RETIRED' }), version()]));
        expect(shown.map((v) => v.version)).toEqual([1]);
    });

    it('shows a waiting first version when none is in force', () => {
        expect(shownVersions(profile([version({ status: 'SUBMITTED' })])).map((v) => v.status)).toEqual(['SUBMITTED']);
    });
});

describe('testRunOffer', () => {
    it('offers a Test run of a waiting or approved version on an engine that runs profiles', () => {
        expect(testRunOffer(profile([version()]), version())).toEqual({ offered: true });
        expect(testRunOffer(profile([version()]), version({ status: 'SUBMITTED' }))).toEqual({ offered: true });
    });

    it('offers nothing at all for a draft, a rejected or a retired version', () => {
        for (const status of ['DRAFT', 'REJECTED', 'RETIRED']) {
            expect(testRunOffer(profile([version()]), version({ status }))).toEqual({ offered: false, reason: null });
        }
    });

    it('says why when the version does not allow Test runs', () => {
        expect(testRunOffer(profile([version()]), version({ allowedTriggers: ['ASK'] }))).toEqual({
            offered: false,
            reason: 'TRIGGER_NOT_ALLOWED',
        });
    });

    it('passes the workspace reason on, with the engine where it names one', () => {
        expect(
            testRunOffer(profile([version()], { testRun: { available: false, reason: 'ENGINE_DOES_NOT_RUN_PROFILES', engine: 'FLUE' } }), version()),
        ).toEqual({ offered: false, reason: 'ENGINE_DOES_NOT_RUN_PROFILES', engine: 'FLUE' });
        expect(testRunOffer(profile([version()], { testRun: { available: false, reason: 'AGENT_NOT_READY' } }), version())).toEqual({
            offered: false,
            reason: 'AGENT_NOT_READY',
        });
    });

    it('offers only the version in force on Managed Agents', () => {
        const p = profile([version()], { testRun: { available: true, approvedVersionOnly: true } });
        expect(testRunOffer(p, version({ status: 'SUBMITTED' }))).toEqual({ offered: false, reason: 'NEEDS_APPROVED_VERSION' });
        expect(testRunOffer(p, version())).toEqual({ offered: true });
    });

    it('refuses a flow with steps the engine does not run', () => {
        const flow = { steps: [] } as unknown as BuilderVersionWire['flow'];
        expect(testRunOffer(profile([version()]), version({ flow, flowStepsNotRun: ['SUBAGENT'] }))).toEqual({
            offered: false,
            reason: 'FLOW_NOT_RUNNABLE',
        });
        expect(testRunOffer(profile([version()]), version({ flow, flowStepsNotRun: [] }))).toEqual({ offered: true });
    });

    it('refuses a version naming only propose tools, as the start does', () => {
        expect(testRunOffer(profile([version()]), version({ toolNames: ['propose_finding'] }))).toEqual({
            offered: false,
            reason: 'NO_READ_TOOL',
        });
    });
});

describe('the form', () => {
    it('starts empty, asked and tested', () => {
        expect(emptyForm()).toMatchObject({ name: '', toolNames: [], allowedTriggers: ['ASK', 'TEST_RUN'], templateKey: null });
    });

    it('copies a template with only the tools the workspace is offered', () => {
        const form = formFromTemplate(TEMPLATE, [{ name: 'crm_list_deals', module: 'CRM', capability: 'read' }], 'Weekly pipeline');
        expect(form.name).toBe('Weekly pipeline');
        expect(form.toolNames).toEqual(['crm_list_deals']);
        expect(form.templateKey).toBe('CRM:pipelineReview');
        expect(form.instructions).toBe(TEMPLATE.instructions);
    });

    it('starts a revision from the version, keeping only triggers it knows', () => {
        const form = formFromVersion(version({ allowedTriggers: ['DELEGATION', 'TEST_RUN', 'SOMETHING_ELSE'] }), []);
        expect(form.instructions).toBe('Review the open deals every Monday.');
        expect(form.allowedTriggers).toEqual(['TEST_RUN', 'DELEGATION']);
        expect(form.name).toBe('');
    });

    it('names every setting of a version from the full register that a new version would be without', () => {
        expect(formFromVersion(version(), []).settingsLeftOut).toEqual([]);
        const full = version({
            flow: { nodes: [], edges: [] } as unknown as BuilderVersionWire['flow'],
            subagents: [{ name: 'reader' }] as unknown as BuilderVersionWire['subagents'],
            modelTier: 'deep',
            effort: 'high',
            maxTurns: 40,
            compactionThresholdTokens: 0,
            deferredToolNames: ['crm_propose_task'],
            memory: { mode: 'RECALL', retentionDays: 30, categories: [] } as unknown as BuilderVersionWire['memory'],
            allowedTriggers: ['ASK', 'MESSAGE', 'SOMETHING_ELSE'],
        });
        const form = formFromVersion(full, []);
        expect(form.settingsLeftOut).toEqual(['flow', 'subagents', 'modelTier', 'effort', 'maxTurns', 'compaction', 'deferral', 'memory', 'trigger.MESSAGE']);
        expect(behaviourBody(form)).not.toHaveProperty('settingsLeftOut');
    });

    it('starts a revision without the tools that are offered no more, and names them', () => {
        const offered = [{ name: 'crm_list_deals', module: 'CRM', capability: 'read' }] as const;
        const form = formFromVersion(version({ toolNames: ['crm_gone', 'crm_list_deals'] }), offered);
        expect(form).toMatchObject({ toolNames: ['crm_list_deals'], toolsLeftOut: ['crm_gone'] });
        expect(behaviourBody(form)).toMatchObject({ toolNames: ['crm_list_deals'] });
        expect(behaviourBody(form)).not.toHaveProperty('toolsLeftOut');
        expect(formFromVersion(version({ toolNames: ['crm_list_deals'] }), offered).toolsLeftOut).toEqual([]);
    });

    it('takes the skills a template names, and sends them only where there are some', () => {
        const [plan, other] = [{ origin: 'repository' as const, name: 'crm-plan' }, { origin: 'repository' as const, name: 'crm-other' }];
        const form = formFromTemplate({ ...TEMPLATE, skillNames: ['crm-plan'] }, [], 'Weekly', [plan, other]);
        expect(form).toMatchObject({ skillRefs: [plan], skillChoices: [plan, other], skillsLeftOut: [] });
        expect(behaviourBody(form)).toMatchObject({ skillRefs: [plan] });
        expect(behaviourBody(form)).not.toHaveProperty('skillChoices');
        expect(behaviourBody({ ...form, skillRefs: [] })).not.toHaveProperty('skillRefs');
        expect(formFromTemplate(TEMPLATE, [], 'Weekly', [plan]).skillRefs).toEqual([]);
    });

    it('keeps the skills of the version a revision starts from, and names those that are gone', () => {
        const [plan, own, gone] = [{ origin: 'repository' as const, name: 'crm-plan' }, { origin: 'tenant' as const, name: 'our-words' }, { origin: 'repository' as const, name: 'crm-gone' }];
        // The workspace's own skill is not the builder's to offer, and stays one of this version's.
        const form = formFromVersion(version({ skillRefs: [plan, own, gone] } as Partial<BuilderVersionWire>), [], { offered: [plan], mountable: [plan, own] as BuilderProfileWire['options']['skills'] });
        expect(form).toMatchObject({ skillRefs: [plan, own], skillsLeftOut: ['crm-gone'] });
        expect(form.skillChoices).toEqual(expect.arrayContaining([plan, own]));
        expect(behaviourBody(form)).toMatchObject({ skillRefs: expect.arrayContaining([plan, own]) });
    });

    it('refuses by field what the save refuses', () => {
        expect(formErrors(emptyForm(), 'build')).toEqual({
            name: 'NAME_LENGTH',
            instructions: 'INSTRUCTIONS_REQUIRED',
            toolNames: 'TOOLS_REQUIRED',
        });
        const long = { ...emptyForm(), name: 'x'.repeat(BUILDER_NAME_MAX + 1), instructions: 'y'.repeat(PROFILE_INSTRUCTIONS_MAX_CHARS + 1) };
        expect(formErrors(long, 'build')).toMatchObject({ name: 'NAME_LENGTH', instructions: 'INSTRUCTIONS_TOO_LONG' });
        const many = { ...emptyForm(), toolNames: Array.from({ length: PROFILE_MAX_TOOLS + 1 }, (_, i) => `t${i}`) };
        expect(formErrors(many, 'revise').toolNames).toBe('TOOLS_TOO_MANY');
        expect(formErrors({ ...emptyForm(), allowedTriggers: [] }, 'revise').allowedTriggers).toBe('TRIGGERS_REQUIRED');
    });

    it('never asks a revision for a name', () => {
        const form = { ...emptyForm(), instructions: 'Do it.', toolNames: ['crm_list_deals'] };
        expect(formErrors(form, 'revise')).toEqual({});
        expect(formErrors(form, 'build')).toEqual({ name: 'NAME_LENGTH' });
    });

    it('builds the bodies the routes take, every classification question answered', () => {
        const form = {
            ...formFromTemplate(TEMPLATE, [{ name: 'crm_list_deals', module: 'CRM' as const, capability: 'read' as const }], '  Weekly  '),
            toolNames: ['crm_list_deals', 'crm_get_sales_metrics'],
        };
        expect(buildBody(form)).toEqual({
            name: 'Weekly',
            description: null,
            templateKey: 'CRM:pipelineReview',
            classification: {
                prohibitedPractice: null,
                isAnnexIProductSafetyComponent: false,
                annexIIIArea: null,
                transparencyCase: null,
            },
            behaviour: {
                instructions: TEMPLATE.instructions,
                toolNames: ['crm_get_sales_metrics', 'crm_list_deals'],
                allowedTriggers: ['ASK', 'TEST_RUN'],
            },
        });
        expect(behaviourBody(form)).toEqual(buildBody(form).behaviour);
    });

    it('toggles one name, keeping the order stable', () => {
        expect(toggled(['a', 'b'], 'c', true)).toEqual(['a', 'b', 'c']);
        expect(toggled(['a', 'b'], 'a', false)).toEqual(['b']);
        expect(toggled(['a', 'b'], 'a', true)).toEqual(['b', 'a']);
    });
});

describe('sending', () => {
    const realFetch = global.fetch;
    afterEach(() => {
        global.fetch = realFetch;
    });

    it('reads only a well-formed reason code from a refusal', () => {
        expect(refusalReasonOf({ error: { details: { reason: 'AGENT_NOT_READY' } } })).toBe('AGENT_NOT_READY');
        expect(refusalReasonOf({ error: { details: { reason: 'not a code' } } })).toBeNull();
        expect(refusalReasonOf({ error: { details: ['AGENT_NOT_READY'] } })).toBeNull();
        expect(refusalReasonOf(null)).toBeNull();
    });

    it('answers the body of an accepted change', async () => {
        global.fetch = jest.fn(async () => new Response(JSON.stringify({ id: 'a1' }), { status: 201 })) as typeof fetch;
        await expect(sendBuilder('/x', 'POST', { a: 1 }, 'Failed')).resolves.toEqual({ ok: true, body: { id: 'a1' } });
        expect(global.fetch).toHaveBeenCalledWith('/x', expect.objectContaining({ method: 'POST', body: '{"a":1}' }));
    });

    it('answers a refusal with the server sentence, status and reason, never a throw', async () => {
        global.fetch = jest.fn(
            async () => new Response(JSON.stringify({ error: { message: 'Not ready.', details: { reason: 'AGENT_NOT_READY' } } }), { status: 409 }),
        ) as typeof fetch;
        const result = await sendBuilder('/x', 'POST', undefined, 'Failed');
        expect(result).toMatchObject({ ok: false, status: 409, reason: 'AGENT_NOT_READY' });
    });

    it('answers the fallback when the request never arrives', async () => {
        global.fetch = jest.fn(async () => {
            throw new TypeError('network');
        }) as typeof fetch;
        await expect(sendBuilder('/x', 'PUT', {}, 'Failed')).resolves.toEqual({ ok: false, message: 'Failed', status: 0, reason: null });
    });
});
