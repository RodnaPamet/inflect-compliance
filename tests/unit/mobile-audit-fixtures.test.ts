/**
 * The mobile audit's fixture setup (`scripts/mobile-audit/fixtures.ts`) and
 * how the resolver reads it (`resolve.ts`).
 *
 * The invariants: a detail route the setup can serve is measured, not left
 * "not captured"; a public token route is opened with a token the setup
 * minted, because only a hash is stored; a fixture that fails names its
 * reason on every route that needed it ("setup failed: <why>") and never
 * stops the fixtures after it; and a second run creates no second record.
 */
/*
    The workpaper fixture hands one procedure plan to the real test runner, as
    the scheduler would. Here the runner is a fake that writes the workpaper
    into whichever rows the case gives it (`runWritesWorkpaperInto`).
*/
const mockRunner = jest.fn();
jest.mock('@/app-layer/jobs/control-test-runner', () => ({ runControlTestRunner: (...a: unknown[]) => mockRunner(...a) }));
jest.mock('@/app-layer/services/agent-control-tests', () => ({ registerAgenticControlTestHandler: jest.fn() }));

import {
    AUDIT_EXTERNAL_AUDITOR,
    AUDIT_EXTERNAL_AUDITOR_AREAS,
    FIXTURES,
    setUpAuditFixtures,
    tokenFromUrl,
    type FixtureApi,
    type SetupOutcome,
} from '../../scripts/mobile-audit/fixtures';
import { BUSINESS_SLUGS } from '../../scripts/mobile-audit/business';
import { RESOLVERS, resolveRoute, type ResolveContext } from '../../scripts/mobile-audit/resolve';
import { paramsOf, audienceOf, type AppRoute } from '../../scripts/mobile-audit/routes';
import { LIBRARY_V1_PROCEDURE_IDS } from '@/lib/agentic/audit-procedure-library';
import { DraftStatusReportSchema, StatusReportDefinitionInputSchema } from '@/app-layer/schemas/pm/status-report.schemas';

/** Routes the seed alone cannot fill, which the setup must. */
const SETUP_ROUTES = [
    '/t/[tenantSlug]/agents/[agentId]',
    '/t/[tenantSlug]/admin/agents/[agentId]',
    '/t/[tenantSlug]/processes/agents/[agentId]',
    '/t/[tenantSlug]/processes/agents/[agentId]/flow',
    '/t/[tenantSlug]/agents/runs/[runId]',
    '/t/[tenantSlug]/admin/integrations/[connectionId]',
    '/t/[tenantSlug]/admin/integrations/[connectionId]/reconciliation',
    '/t/[tenantSlug]/admin/external-write-policy/[connectionId]',
    '/t/[tenantSlug]/admin/vendor-assessment-reviews/[assessmentId]',
    '/vendor-assessment/[assessmentId]',
    '/t/[tenantSlug]/agents/peers/[peerId]',
    '/trust/[slug]',
    '/t/[tenantSlug]/audits/nis2-gap/respond/[assignmentId]',
    '/t/[tenantSlug]/audits/requests/[requestId]',
    '/t/[tenantSlug]/audits/workpapers/[workpaperId]',
    '/audit/shared/[token]',
    '/invite/[token]',
    '/invite/org/[token]',
    '/t/[tenantSlug]/external-audit/[area]',
    '/t/[tenantSlug]/external-audit/[area]/[id]',
    '/t/[tenantSlug]/pm/forms/[formId]',
    '/pm-forms/[publicId]',
    '/pm-share/[token]',
    '/t/[tenantSlug]/pm/checklists/records/[recordId]',
    '/t/[tenantSlug]/pm/projects/[projectKey]/status/reports/[reportId]',
    '/t/[tenantSlug]/admin/pm/webhooks/[webhookId]',
    '/t/[tenantSlug]/admin/pm/import/[importId]',
];

/** The runner writes one workpaper into `rows`, as a real run does. */
function runWritesWorkpaperInto(rows: Record<string, unknown>) {
    mockRunner.mockReset().mockImplementation(async () => {
        rows.auditWorkpaper = { id: 'wp-1' };
        return { status: 'COMPLETED', runId: 'run-1' };
    });
}

/** The pilot's answer once the auditor is scored: active, plans scheduled. */
const PILOT_ACTIVE = {
    ok: true,
    applied: true,
    agentId: 'ag-1',
    steps: [{ kind: 'ACTIVATE', outcome: 'CHANGED', detail: '' }, { kind: 'PLAN', outcome: 'CHANGED', detail: '' }],
};

const route = (pattern: string): AppRoute => ({ pattern, file: '', audience: audienceOf(pattern), params: paramsOf(pattern) });

/**
 * A database whose every `findFirst` answers from `rows[model]` (null when
 * absent), recording the models queried. Enough for the resolvers and the
 * fixtures, which only ever ask "is there one, and which".
 */
function fakeDb(rows: Record<string, unknown> = {}) {
    return new Proxy({}, {
        get: (_t, model: string) => ({
            findFirst: async () => rows[model] ?? null,
            findUnique: async () => rows[model] ?? null,
        }),
    }) as unknown as ResolveContext['db'];
}

function ctx(rows: Record<string, unknown> = {}, setup?: SetupOutcome): ResolveContext {
    return { db: fakeDb(rows), tenantId: 't1', tenantSlug: 'acme-corp', orgId: 'o1', orgSlug: 'acme-org', pmTenantId: 'pm1', businessTenantIds: new Map(Object.values(BUSINESS_SLUGS).map((slug) => [slug, `id-of-${slug}`])), setup };
}

/** An API that answers each call from `answers` by the first matching path fragment, and records every call. */
function fakeApi(answers: Array<[RegExp, unknown]>, calls: string[], bodies: Array<[string, unknown]> = []): FixtureApi {
    const answer = async (method: string, path: string, body?: unknown) => {
        calls.push(`${method} ${path}`);
        bodies.push([`${method} ${path}`, body]);
        if (path === '/api/auth/session') return { user: { id: 'owner-1' } };
        const hit = answers.find(([re]) => re.test(path));
        if (!hit) throw new Error(`${method} ${path} → 500 unexpected`);
        if (hit[1] instanceof Error) throw hit[1];
        return hit[1];
    };
    return {
        get: async <T>(path: string) => (await answer('GET', path)) as T,
        post: async <T>(path: string, data?: unknown) => (await answer('POST', path, data)) as T,
        put: async <T>(path: string, data: unknown) => (await answer('PUT', path, data)) as T,
        postText: async <T>(path: string, text: string) => (await answer('POST', path, text)) as T,
    };
}

const TOKEN_ANSWERS: Array<[RegExp, unknown]> = [
    [/action=share$/, { token: 'share-raw' }],
    [/\/admin\/invites$/, { url: '/invite/tenant-raw' }],
    [/\/org\/acme-org\/invites$/, { url: '/invite/org/org-raw' }],
    [/\/assessments\/send$/, { assessmentId: 'va-1', externalAccessToken: 'va-raw' }],
    [/\/resend$/, { externalAccessToken: 'va-rotated' }],
    [/\/pm\/public-links$/, {}],
    [/\/pm\/projects\/pp1\/public-link$/, { address: 'https://app.example.test/pm-share/pub-raw' }],
];

/** Every model the record fixtures look for, present. */
const EVERYTHING = {
    vendor: { id: 'v1' }, incident: { id: 'i1' }, businessImpactAnalysis: { id: 'b1' }, aiSystem: { id: 'a1' },
    evidence: { id: 'e1' }, controlTestRun: { id: 'r1' }, accessReview: { id: 'ar1' }, registeredAgent: { id: 'ag1' },
    workflowRun: { id: 'wr1' }, peerAgent: { id: 'p1' }, integrationConnection: { id: 'c1' }, trustCenter: { id: 'tc1', slug: 'acme-corp' },
    nis2GapAssignment: { id: 'n1' }, nis2ExternalAssessment: { id: 'nx1' }, orgSecurityInitiative: { id: 'oi1' }, auditPack: { id: 'pk1' },
    vendorAssessmentTemplate: { id: 'tpl1' },
    auditEvidenceRequest: { id: 'er1' }, auditWorkpaper: { id: 'wp1' },
    // An ACTIVE External auditor membership (and, for the other fixtures, a member).
    tenantMembership: { id: 'm1' },
    // The seed's PM workspace, and what the setup makes there.
    project: { id: 'pp1', keyPrefix: 'SITE' }, intakeForm: { id: 'pf1', publicId: 'pub-1' }, intakeRequest: { id: 'pr1' },
    checklist: { id: 'pc1' }, checklistRecord: { id: 'pcr1' }, webhook: { id: 'ph1' }, workImport: { id: 'pi1' }, statusReport: { id: 'ps1' },
};

describe('fixture setup', () => {
    it('creates nothing a second time, and still mints every token (only hashes are stored)', async () => {
        const calls: string[] = [];
        const api = fakeApi(TOKEN_ANSWERS, calls);
        const out = await setUpAuditFixtures(api, api, ctx(EVERYTHING), FIXTURES, { anonymous: api, signIn: async () => api });
        expect(out.created).toEqual([]);
        expect(out.failed.size).toBe(0);
        expect(out.minted.sort()).toEqual(['PM public link', 'audit share link', 'org invite', 'tenant invite', 'vendor assessment']);
        expect(out.tokens).toEqual({
            auditShare: 'share-raw',
            tenantInvite: 'tenant-raw',
            orgInvite: 'org-raw',
            vendorAssessment: { assessmentId: 'va-1', token: 'va-raw' },
            pmPublicLink: 'pub-raw',
        });
        // No record-creating call went out.
        expect(calls.filter((c) => /\/(admin\/agents|agent-runs|trust-center|integrations|rerun|vendors)$/.test(c))).toEqual([]);
    });

    it('resends an assessment already out to the audit respondent rather than sending a second', async () => {
        const calls: string[] = [];
        const api = fakeApi(TOKEN_ANSWERS, calls);
        const out = await setUpAuditFixtures(api, api, ctx({ ...EVERYTHING, vendorAssessment: { id: 'va-open' } }));
        expect(out.tokens.vendorAssessment).toEqual({ assessmentId: 'va-open', token: 'va-rotated' });
        expect(calls.some((c) => c.endsWith('/assessments/send'))).toBe(false);
    });

    it('creates each missing record through the API, as the signed-in owner', async () => {
        const calls: string[] = [];
        const api = fakeApi([
            ...TOKEN_ANSWERS,
            [/\/admin\/agents$/, { id: 'ag' }],
            [/\/agent-runs$/, { id: 'wr' }],
            [/\/rerun$/, { id: 'nis2-run' }],
            [/\/assignments$/, {}],
            [/\/trust-center(\/enable)?$/, {}],
            [/\/nis2-gap\/external$/, { id: 'nx-new' }],
        ], calls);
        const missing = { ...EVERYTHING, registeredAgent: null, workflowRun: null, trustCenter: null, nis2GapAssignment: null, nis2ExternalAssessment: null };
        const out = await setUpAuditFixtures(api, api, ctx(missing), FIXTURES, { anonymous: api, signIn: async () => api });
        expect(out.failed).toEqual(new Map());
        expect(out.created).toEqual(['registered agent', 'workflow run', 'trust center', 'NIS2 gap assignment', 'external NIS2 assessment']);
        expect(calls).toEqual(expect.arrayContaining([
            'GET /api/auth/session',
            'POST /api/t/acme-corp/admin/agents',
            'POST /api/t/acme-corp/agent-runs',
            'PUT /api/t/acme-corp/admin/trust-center',
            'POST /api/t/acme-corp/admin/trust-center/enable',
            'POST /api/t/acme-corp/gap-assessments/nis2-run/assignments',
            'POST /api/t/acme-corp/audits/nis2-gap/external',
        ]));
    });

    it('opens the evidence request WITH a requestee, and names a second-line member, not the owner, as the auditor\'s owner', async () => {
        /*
            These two fixtures are in `EVERYTHING`, so every case above skips
            them — which is how both of them shipped broken and failed on the
            real product for two nights. Nulling them here is what exercises
            them, and the BODY assertions are what the earlier harness could
            not make: the evidence request failed on a missing body field
            (`400 NO_REQUESTEES`), invisible to a method-and-path recorder.
        */
        const calls: string[] = [];
        const bodies: Array<[string, unknown]> = [];
        const api = fakeApi([
            ...TOKEN_ANSWERS,
            [/\/audits\/evidence-requests$/, { id: 'er-1' }],
            [/\/line-of-defence$/, {}],
            [/\/audit-pilot$/, PILOT_ACTIVE],
            [/\/risk-assessment\/complete$/, {}],
        ], calls, bodies);
        const missing: Record<string, unknown> = {
            ...EVERYTHING,
            auditEvidenceRequest: null,
            auditWorkpaper: null,
            audit: { id: 'a1' },
            tenantMembership: { id: 'm1', userId: 'u-other' },
            controlTestPlan: { id: 'ctp1' },
            control: { id: 'c1' },
        };
        runWritesWorkpaperInto(missing);
        // The Client request fixture reads the same model, in another
        // workspace, as another person; it has its own tests below, and so has
        // the public link of the PM workspace.
        const out = await setUpAuditFixtures(api, api, ctx(missing), FIXTURES.filter((f) => f.what !== 'Client request' && f.what !== 'PM public link'));
        expect(out.failed).toEqual(new Map());
        expect(out.created).toEqual(expect.arrayContaining(['evidence request', 'audit workpaper']));
        // The pilot registers the auditor, the owner scores it, the pilot's
        // second run activates it, and one plan goes to the runner.
        expect(calls.filter((c) => /audit-pilot|risk-assessment|line-of-defence/.test(c))).toEqual([
            'PUT /api/t/acme-corp/admin/members/m1/line-of-defence',
            'POST /api/t/acme-corp/admin/agents/audit-pilot',
            'POST /api/t/acme-corp/admin/agents/ag-1/risk-assessment/complete',
            'POST /api/t/acme-corp/admin/agents/audit-pilot',
        ]);
        expect(mockRunner).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 't1', testPlanId: 'ctp1' }));
        // A requestee who is not the caller, and opened rather than drafted:
        // the resolver takes the newest NON-draft request.
        const request = bodies.find(([k]) => k.endsWith('/audits/evidence-requests'))?.[1] as Record<string, unknown>;
        expect(request).toMatchObject({ auditId: 'a1', open: true, requesteeIds: ['u-other'] });
        // Second line, because the pilot refuses any other owner and the seed
        // declares no line at all. It is set on ANOTHER member's membership:
        // an OWNER setting their own is refused 403, which failed the audit
        // every night until the pilot could be told whose auditor it is.
        expect(bodies.find(([k]) => k.endsWith('/line-of-defence'))?.[1]).toEqual({ lineOfDefence: 'SECOND' });
        // Every library-v1 procedure is named the one control the fake
        // database answers, because the seed maps none of them by clause.
        expect(bodies.find(([k]) => k.endsWith('/audit-pilot'))?.[1]).toEqual({
            apply: true,
            ownerUserId: 'u-other',
            controls: Object.fromEntries(LIBRARY_V1_PROCEDURE_IDS.map((p) => [p, 'c1'])),
        });
    });

    it('leaves a member already on the second line as it is', async () => {
        const calls: string[] = [];
        const api = fakeApi([
            ...TOKEN_ANSWERS,
            [/\/audit-pilot$/, PILOT_ACTIVE],
            [/\/risk-assessment\/complete$/, {}],
        ], calls);
        const rows: Record<string, unknown> = {
            ...EVERYTHING,
            auditWorkpaper: null,
            tenantMembership: { id: 'm1', userId: 'u-other', lineOfDefence: 'SECOND' },
            controlTestPlan: { id: 'ctp1' },
            control: { id: 'c1' },
        };
        runWritesWorkpaperInto(rows);
        const out = await setUpAuditFixtures(api, api, ctx(rows), FIXTURES, { anonymous: api, signIn: async () => api });
        expect(out.failed).toEqual(new Map());
        expect(calls.some((c) => c.endsWith('/line-of-defence'))).toBe(false);
        expect(calls).toContain('POST /api/t/acme-corp/admin/agents/audit-pilot');
    });

    it('fails, naming the steps, when the auditor is not activated, and runs no plan', async () => {
        mockRunner.mockReset();
        const api = fakeApi([
            ...TOKEN_ANSWERS,
            [/\/audit-pilot$/, { ok: true, applied: true, agentId: 'ag-1', steps: [{ kind: 'ACTIVATE', outcome: 'PENDING', waitingOn: 'UNSCORED' }] }],
            [/\/risk-assessment\/complete$/, {}],
        ], []);
        const out = await setUpAuditFixtures(api, api, ctx({
            ...EVERYTHING,
            auditWorkpaper: null,
            tenantMembership: { id: 'm1', userId: 'u-other', lineOfDefence: 'SECOND' },
            controlTestPlan: { id: 'ctp1' },
            control: { id: 'c1' },
        }));
        expect(out.failed.get('audit workpaper')).toContain('did not activate the auditor');
        expect(out.failed.get('audit workpaper')).toContain('ACTIVATE=PENDING(UNSCORED)');
        expect(mockRunner).not.toHaveBeenCalled();
    });

    it('fails, naming the runner\'s answer, when the plan ran and wrote no workpaper', async () => {
        mockRunner.mockReset().mockResolvedValue({ status: 'SKIPPED', reason: 'AUDITOR_INACTIVE' });
        const api = fakeApi([
            ...TOKEN_ANSWERS,
            [/\/audit-pilot$/, PILOT_ACTIVE],
            [/\/risk-assessment\/complete$/, {}],
        ], []);
        const out = await setUpAuditFixtures(api, api, ctx({
            ...EVERYTHING,
            auditWorkpaper: null,
            tenantMembership: { id: 'm1', userId: 'u-other', lineOfDefence: 'SECOND' },
            controlTestPlan: { id: 'ctp1' },
            control: { id: 'c1' },
        }));
        expect(out.failed.get('audit workpaper')).toContain('wrote no audit workpaper');
        expect(out.failed.get('audit workpaper')).toContain('AUDITOR_INACTIVE');
        expect(out.created).not.toContain('audit workpaper');
    });

    it("reports the pilot's OWN refusal, not a sentence of its own", async () => {
        // The first version ignored the response and reported "set up no
        // procedure test plan to run", which named nothing anybody could act
        // on. The pilot returns a refusal rather than throwing.
        const api = fakeApi([
            ...TOKEN_ANSWERS,
            [/\/audits\/evidence-requests$/, { id: 'er-1' }],
            [/\/line-of-defence$/, {}],
            [/\/audit-pilot$/, { ok: false, refusal: 'OWNER_NOT_INDEPENDENT', detail: 'owner-1 cannot own an auditor: owns a scanned agent.' }],
        ], []);
        const out = await setUpAuditFixtures(api, api, ctx({ ...EVERYTHING, auditEvidenceRequest: null, auditWorkpaper: null, audit: { id: 'a1' }, tenantMembership: { id: 'm1', userId: 'u-other' }, control: { id: 'c1' } }));
        expect(out.failed.get('audit workpaper')).toContain('OWNER_NOT_INDEPENDENT');
        expect(out.failed.get('audit workpaper')).toContain('owns a scanned agent');
    });

    it('records a failure with its reason, never throws, and runs the fixtures after it', async () => {
        const calls: string[] = [];
        const api = fakeApi([...TOKEN_ANSWERS, [/\/admin\/agents\/peers$/, new Error('POST peers → 400 bad key')]], calls);
        const out = await setUpAuditFixtures(api, api, ctx({ ...EVERYTHING, peerAgent: null, integrationConnection: null }));
        expect(out.failed.get('A2A peer')).toBe('POST peers → 400 bad key');
        // The connection needs the peer, and says so.
        expect(out.failed.get('integration connection')).toBe('needs an A2A peer, and the database holds none');
        // Later fixtures still ran.
        expect(out.tokens.orgInvite).toBe('org-raw');
    });

    it('reads the raw token off the URL an invite returns, and refuses another URL', () => {
        expect(tokenFromUrl('/invite/abc_DEF-1', '/invite/')).toBe('abc_DEF-1');
        expect(tokenFromUrl('/invite/org/xyz', '/invite/org/')).toBe('xyz');
        expect(() => tokenFromUrl('/elsewhere/xyz', '/invite/')).toThrow();
        expect(() => tokenFromUrl(undefined, '/invite/')).toThrow();
    });
});


describe('the Client request fixture', () => {
    const fixture = FIXTURES.find((f) => f.what === 'Client request')!;

    it('has the partner open a request in the client workspace, asked of the seed Client', async () => {
        const calls: string[] = [];
        const bodies: Array<[string, unknown]> = [];
        const partner = fakeApi([
            [/\/api\/t\/acme-client\/audits\/evidence-requests$/, { id: 'er-c' }],
            [/\/api\/t\/acme-client\/audits$/, { id: 'audit-c' }],
        ], calls, bodies);
        const signedIn: string[] = [];
        const sessions = { anonymous: fakeApi([], []), signIn: async (u: { email: string }) => { signedIn.push(u.email); return partner; } };
        const rows = { auditEvidenceRequest: null, tenantMembership: { userId: 'client-1' } };
        const owner = fakeApi([], []);
        const out = await setUpAuditFixtures(owner, owner, ctx(rows), [fixture], sessions);
        expect(out.failed).toEqual(new Map());
        expect(out.created).toEqual(['Client request']);
        expect(signedIn).toEqual(['partner@acme.com']);
        expect(calls).toEqual(['POST /api/t/acme-client/audits', 'POST /api/t/acme-client/audits/evidence-requests']);
        const request = bodies.find(([k]) => k.endsWith('/evidence-requests'))![1] as {
            auditId: string; requesteeIds: string[]; open: boolean;
        };
        expect(request).toMatchObject({ auditId: 'audit-c', requesteeIds: ['client-1'], open: true });
    });

    it('creates nothing when the client workspace already holds such a request', async () => {
        const owner = fakeApi([], []);
        const out = await setUpAuditFixtures(owner, owner, ctx({ auditEvidenceRequest: { id: 'er-c' } }), [fixture]);
        expect(out.created).toEqual([]);
        expect(out.failed).toEqual(new Map());
    });

    it('measures the Client\'s pages in the client workspace, as the Client', async () => {
        expect(audienceOf('/t/[tenantSlug]/client')).toBe('client');
        expect(audienceOf('/t/[tenantSlug]/client/requests/[requestId]')).toBe('client');
        expect(audienceOf('/t/[tenantSlug]/clients')).toBe('tenant');
        const home = await resolveRoute(route('/t/[tenantSlug]/client'), ctx());
        expect('url' in home && home.url).toBe('/t/acme-client/client');
        const page = await resolveRoute(route('/t/[tenantSlug]/client/requests/[requestId]'), ctx({ auditEvidenceRequest: { id: 'er-c' } }));
        expect('url' in page && page.url).toBe('/t/acme-client/client/requests/er-c');
    });
});

describe('the PM module', () => {
    // The records; the public link is a token, minted by every run, and has its own test.
    const fixtures = FIXTURES.filter((f) => f.what.startsWith('PM ') && f.what !== 'PM public link');
    const SEEDED = { project: { id: 'pp1', keyPrefix: 'SITE' }, checklist: { id: 'pc1' } };

    it("has the workspace's owner make what the seed lacks, signed in once", async () => {
        const calls: string[] = [];
        const bodies: Array<[string, unknown]> = [];
        const signedIn: string[] = [];
        const owner = fakeApi([[/\/api\/t\/acme-projects\/pm\//, { id: 'new' }]], calls, bodies);
        const sessions = { anonymous: fakeApi([], []), signIn: async (u: { email: string }) => { signedIn.push(u.email); return owner; } };
        const nobody = fakeApi([], []);
        const out = await setUpAuditFixtures(nobody, nobody, ctx(SEEDED), fixtures.filter((f) => f.what !== 'PM intake request'), sessions);
        expect(out.failed).toEqual(new Map());
        expect(out.created).toEqual(['PM intake form', 'PM public intake form', 'PM checklist record', 'PM webhook', 'PM import', 'PM status report']);
        expect(signedIn).toEqual(['pm-owner@acme.com']);
        expect(calls).toEqual([
            'PUT /api/t/acme-projects/pm/projects/pp1/intake',
            'POST /api/t/acme-projects/pm/intake/forms',
            'PUT /api/t/acme-projects/pm/projects/pp1/intake',
            'POST /api/t/acme-projects/pm/intake/forms',
            'POST /api/t/acme-projects/pm/checklist-records',
            'POST /api/t/acme-projects/pm/webhooks',
            'POST /api/t/acme-projects/pm/imports/csv?name=site-ideas.csv',
            'POST /api/t/acme-projects/pm/projects/pp1/status-report-definitions',
            'POST /api/t/acme-projects/pm/projects/pp1/status-reports',
        ]);
        const body = (end: string) => bodies.find(([k]) => k.endsWith(end))![1];
        // A member sends a request through a form for members only; a public one has its own page.
        expect(bodies.filter(([k]) => k.endsWith('/intake/forms')).map(([, b]) => b)).toMatchObject([
            { projectId: 'pp1', access: 'MEMBERS', published: true },
            { projectId: 'pp1', access: 'PUBLIC', published: true },
        ]);
        // Nothing is ever sent from an audit.
        expect(body('/webhooks')).toMatchObject({ status: 'DISABLED', url: expect.stringContaining('.example.invalid/') });
        // The bodies are what the routes take, and the period is a week that has ended.
        expect(StatusReportDefinitionInputSchema.safeParse(body('/status-report-definitions')).success).toBe(true);
        const draft = DraftStatusReportSchema.parse(body('/status-reports'));
        expect(draft.definitionId).toBe('new');
        expect(Date.parse(draft.to) - Date.parse(draft.from)).toBe(6 * 86_400_000);
        expect(body('site-ideas.csv')).toMatch(/^What to do,What we want to show,Where it stands,Needed by\n/);
    });

    it('sends a request through the form it made', async () => {
        const calls: string[] = [];
        const owner = fakeApi([[/\/requests$/, { id: 'pr1' }]], calls);
        const sessions = { anonymous: fakeApi([], []), signIn: async () => owner };
        const nobody = fakeApi([], []);
        const out = await setUpAuditFixtures(nobody, nobody, ctx({ intakeForm: { id: 'pf1', publicId: 'pub-1' } }), fixtures.filter((f) => f.what === 'PM intake request'), sessions);
        expect(out.created).toEqual(['PM intake request']);
        expect(calls).toEqual(['POST /api/t/acme-projects/pm/intake/forms/pf1/requests']);
    });

    it('makes nothing twice', async () => {
        const nobody = fakeApi([], []);
        const out = await setUpAuditFixtures(nobody, nobody, ctx(EVERYTHING), fixtures);
        expect({ created: out.created, failed: [...out.failed] }).toEqual({ created: [], failed: [] });
    });

    it("mints a public link to the seeded project's roadmap, in the place of the last run's", async () => {
        const calls: string[] = [];
        const bodies: Array<[string, unknown]> = [];
        // An app that knows no address of its own answers the path alone.
        const owner = fakeApi([[/\/public-links$/, {}], [/\/public-link$/, { address: '/pm-share/raw' }]], calls, bodies);
        const nobody = fakeApi([], []);
        const out = await setUpAuditFixtures(nobody, nobody, ctx(EVERYTHING), FIXTURES.filter((f) => f.what === 'PM public link'), { anonymous: nobody, signIn: async () => owner });
        expect({ minted: out.minted, failed: [...out.failed], token: out.tokens.pmPublicLink }).toEqual({ minted: ['PM public link'], failed: [], token: 'raw' });
        expect(calls).toEqual(['PUT /api/t/acme-projects/pm/public-links', 'POST /api/t/acme-projects/pm/projects/pp1/public-link']);
        expect(bodies.map(([, b]) => b)).toEqual([{ linksOn: true }, { lastDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }]);
    });

    it('says what is missing when the seed made the workspace without its records', async () => {
        const nobody = fakeApi([], []);
        const out = await setUpAuditFixtures(nobody, nobody, ctx({}), fixtures, { anonymous: nobody, signIn: async () => nobody });
        expect(out.failed.get('PM intake form')).toMatch(/while MODULE_PREVIEW_PM_TENANTS names that workspace$/);
    });

    it('is measured in the workspace and the organization that hold it, as their owner', async () => {
        expect(['/t/[tenantSlug]/pm', '/t/[tenantSlug]/pm/work-items/[workItemKey]', '/t/[tenantSlug]/admin/pm/teams', '/org/[orgSlug]/pm'].map(audienceOf)).toEqual(['pm', 'pm', 'pm', 'pm']);
        expect(audienceOf('/t/[tenantSlug]/pmo')).toBe('tenant');
        expect(audienceOf('/pm-forms/[publicId]')).toBe('anonymous');
        expect(audienceOf('/pm-share/[token]')).toBe('anonymous');
        const url = async (pattern: string, rows: Record<string, unknown> = {}) => {
            const r = await resolveRoute(route(pattern), ctx(rows));
            return 'url' in r ? r.url : r.uncaptured;
        };
        expect(await url('/t/[tenantSlug]/pm/cycles')).toBe('/t/acme-projects/pm/cycles');
        expect(await url('/org/[orgSlug]/pm')).toBe('/org/acme-pm/pm');
        expect(await url('/t/[tenantSlug]/pm/projects/[projectKey]/milestones/[milestoneId]', { ...SEEDED, milestone: { id: 'mi1' } })).toBe('/t/acme-projects/pm/projects/SITE/milestones/mi1');
        expect(await url('/t/[tenantSlug]/pm/work-items/[workItemKey]', { ...SEEDED, workItem: { number: 1 } })).toBe('/t/acme-projects/pm/work-items/SITE-1');
        expect(await url('/pm-forms/[publicId]', { intakeForm: { id: 'pf1', publicId: 'pub-1' } })).toBe('/pm-forms/pub-1');
        expect(await url('/t/[tenantSlug]/pm/cycles/[cycleId]')).toBe('the database holds no PM cycle');
    });

    it('is reported, every page of it, when the database holds no such workspace', async () => {
        for (const pattern of ['/t/[tenantSlug]/pm', '/t/[tenantSlug]/pm/cycles/[cycleId]', '/org/[orgSlug]/pm']) {
            const r = await resolveRoute(route(pattern), { ...ctx(EVERYTHING), pmTenantId: null });
            expect('uncaptured' in r && r.uncaptured).toMatch(/^the database holds no acme-projects workspace/);
        }
    });
});

describe('the CRM, ERP and client-data pages', () => {
    const url = async (pattern: string, rows: Record<string, unknown> = {}) => {
        const r = await resolveRoute(route(pattern), ctx(rows));
        return 'url' in r ? r.url : r.uncaptured;
    };

    it('are measured in the workspace that holds their records, as its owner', async () => {
        expect(['/t/[tenantSlug]/crm', '/t/[tenantSlug]/admin/erp/tax', '/org/[orgSlug]/crm/templates', '/t/[tenantSlug]/audits/datasets'].map(audienceOf)).toEqual(['business', 'business', 'business', 'business']);
        expect(['/t/[tenantSlug]/crmx', '/t/[tenantSlug]/audits', '/t/[tenantSlug]/admin'].map(audienceOf)).toEqual(['tenant', 'tenant', 'tenant']);
        expect(await url('/t/[tenantSlug]/crm/deals')).toBe('/t/acme-sales/crm/deals');
        expect(await url('/org/[orgSlug]/erp')).toBe('/org/acme-books/erp');
        expect(await url('/t/[tenantSlug]/erp/hr')).toBe('/t/acme-people/erp/hr');
        expect(await url('/t/[tenantSlug]/crm/leads/[leadId]', { crmLead: { id: 'l1' } })).toBe('/t/acme-sales/crm/leads/l1');
        expect(await url('/t/[tenantSlug]/audits/inventory/ageing/[runId]', { auditInventoryRun: { id: 'r1' } })).toBe('/t/acme-stock/audits/inventory/ageing/r1');
        expect(await url('/t/[tenantSlug]/audits/inventory/comparison/[runId]', { auditInventoryRun: { id: 'r2' } })).toBe('/t/acme-stock/audits/inventory/comparison/r2');
        expect(await url('/t/[tenantSlug]/audits/profitability/[runId]', { auditInventoryRun: { id: 'r3' } })).toBe('/t/acme-stock/audits/profitability/r3');
        expect(await url('/t/[tenantSlug]/audits/inventory/cut-off/[testId]', { auditInventoryCutoffTest: { id: 't1' } })).toBe('/t/acme-stock/audits/inventory/cut-off/t1');
        expect(await url('/t/[tenantSlug]/crm/leads/[leadId]')).toBe('the database holds no CRM lead');
    });

    it('are reported, every one of them, when the seed made no such workspace', async () => {
        for (const pattern of ['/t/[tenantSlug]/crm', '/t/[tenantSlug]/erp/journals/[journalId]', '/t/[tenantSlug]/audits/datasets/[datasetId]']) {
            const r = await resolveRoute(route(pattern), { ...ctx(EVERYTHING), businessTenantIds: new Map() });
            expect('uncaptured' in r && r.uncaptured).toMatch(/run scripts\/mobile-audit\/business-seed\.ts first$/);
        }
    });
});

describe('the External auditor fixture', () => {
    const fixture = FIXTURES.find((f) => f.what === 'External auditor')!;
    const rows = { ...EVERYTHING, tenantMembership: null };

    function sessionsFor(register: unknown) {
        const calls: string[] = [];
        const bodies: Array<[string, unknown]> = [];
        const anonymous = fakeApi([[/\/api\/auth\/register$/, register]], calls, bodies);
        const auditor = fakeApi([[/\/api\/invites\/inv-raw$/, { ok: true }]], calls, bodies);
        const signedIn: string[] = [];
        return {
            calls, bodies, signedIn,
            sessions: { anonymous, signIn: async (u: { email: string }) => { signedIn.push(u.email); return auditor; } },
        };
    }

    it('registers the auditor, the owner invites them, and they redeem it in their own session', async () => {
        const s = sessionsFor({ ok: true });
        const ownerCalls: string[] = [];
        const ownerBodies: Array<[string, unknown]> = [];
        const owner = fakeApi([[/\/admin\/external-auditors$/, { url: '/invite/inv-raw' }]], ownerCalls, ownerBodies);
        const out = await setUpAuditFixtures(owner, owner, ctx(rows), [fixture], s.sessions);
        expect(out.failed).toEqual(new Map());
        expect(out.created).toEqual(['External auditor']);
        expect(s.calls).toEqual(['POST /api/auth/register', 'POST /api/invites/inv-raw']);
        expect(s.signedIn).toEqual([AUDIT_EXTERNAL_AUDITOR.email]);
        const invite = ownerBodies.find(([k]) => k.endsWith('/admin/external-auditors'))![1] as {
            email: string; grant: { scopeMode: string; areas: Array<{ area: string; canView: boolean; canDownload: boolean }> };
        };
        expect(invite.email).toBe(AUDIT_EXTERNAL_AUDITOR.email);
        expect(invite.grant.scopeMode).toBe('WORKSPACE');
        expect(invite.grant.areas.map((a) => a.area).sort()).toEqual([...AUDIT_EXTERNAL_AUDITOR_AREAS].sort());
        expect(invite.grant.areas.every((a) => a.canView && !a.canDownload)).toBe(true);
        // Registering with no workspace name is refused without an invitation cookie.
        const register = s.bodies.find(([k]) => k.endsWith('/api/auth/register'))![1] as { orgName?: string };
        expect(register.orgName).toBeTruthy();
    });

    it('takes an account registered by an earlier run', async () => {
        const s = sessionsFor(new Error('POST /api/auth/register → 409 EMAIL_ALREADY_REGISTERED'));
        const owner = fakeApi([[/\/admin\/external-auditors$/, { url: '/invite/inv-raw' }]], []);
        const out = await setUpAuditFixtures(owner, owner, ctx(rows), [fixture], s.sessions);
        expect(out.failed).toEqual(new Map());
        expect(s.calls).toContain('POST /api/invites/inv-raw');
    });

    it('fails, naming why, when registering fails for another reason', async () => {
        const s = sessionsFor(new Error('POST /api/auth/register → 500 boom'));
        const owner = fakeApi([[/\/admin\/external-auditors$/, { url: '/invite/inv-raw' }]], []);
        const out = await setUpAuditFixtures(owner, owner, ctx(rows), [fixture], s.sessions);
        expect(out.failed.get('External auditor')).toMatch(/500 boom/);
    });

    it('fails without sessions to act as the auditor', async () => {
        const owner = fakeApi([], []);
        const out = await setUpAuditFixtures(owner, owner, ctx(rows), [fixture]);
        expect(out.failed.get('External auditor')).toMatch(/needs sessions/);
    });

    it('creates nothing when the workspace already has an External auditor', async () => {
        const s = sessionsFor({ ok: true });
        const owner = fakeApi([], []);
        const out = await setUpAuditFixtures(owner, owner, ctx(EVERYTHING), [fixture], s.sessions);
        expect(out.created).toEqual([]);
        expect(s.calls).toEqual([]);
    });
});

describe('resolving the routes the setup serves', () => {
    const fixtureNames = new Set(FIXTURES.map((f) => f.what));

    it('every one has a resolver that names a fixture the setup runs', async () => {
        for (const pattern of SETUP_ROUTES) {
            expect(RESOLVERS[pattern]).toBeDefined();
            const r = await RESOLVERS[pattern](ctx({}, { created: [], minted: [], failed: new Map(), tokens: {} }));
            expect({ pattern, fixture: 'fixture' in r ? r.fixture : undefined }).toEqual({ pattern, fixture: expect.any(String) });
            expect(fixtureNames.has((r as { fixture: string }).fixture)).toBe(true);
        }
    });

    it('reports "setup failed: <why>" on every route whose fixture failed', async () => {
        const failed = new Map(FIXTURES.map((f) => [f.what, `${f.what} broke`]));
        const c = ctx({}, { created: [], minted: [], failed, tokens: {} });
        for (const pattern of SETUP_ROUTES) {
            const r = await resolveRoute(route(pattern), c);
            expect('uncaptured' in r && r.uncaptured).toMatch(/^setup failed: .+ broke$/);
        }
    });

    it('fills every one once the setup made its record and minted its token', async () => {
        const setup: SetupOutcome = {
            created: [], minted: [], failed: new Map(),
            tokens: { auditShare: 's', tenantInvite: 'ti', orgInvite: 'oi', vendorAssessment: { assessmentId: 'va-1', token: 'tok/+=' }, pmPublicLink: 'pl' },
        };
        const c = ctx({ ...EVERYTHING, integrationConnection: { id: 'c1' } }, setup);
        const urls = await Promise.all(SETUP_ROUTES.map(async (p) => resolveRoute(route(p), c)));
        expect(urls.filter((r) => 'uncaptured' in r)).toEqual([]);
        const url = (p: string) => (urls[SETUP_ROUTES.indexOf(p)] as { url: string }).url;
        expect(url('/audit/shared/[token]')).toBe('/audit/shared/s');
        expect(url('/invite/[token]')).toBe('/invite/ti');
        expect(url('/invite/org/[token]')).toBe('/invite/org/oi');
        expect(url('/pm-share/[token]')).toBe('/pm-share/pl');
        expect(url('/t/[tenantSlug]/pm/projects/[projectKey]/status/reports/[reportId]')).toBe('/t/acme-projects/pm/projects/SITE/status/reports/ps1');
        // The respondent's page takes its token from `?t=`, encoded.
        expect(url('/vendor-assessment/[assessmentId]')).toBe('/vendor-assessment/va-1?t=tok%2F%2B%3D');
        // The review page shows the same assessment the link was minted for.
        expect(url('/t/[tenantSlug]/admin/vendor-assessment-reviews/[assessmentId]')).toBe('/t/acme-corp/admin/vendor-assessment-reviews/va-1');
        expect(url('/t/[tenantSlug]/agents/[agentId]')).toBe('/t/acme-corp/agents/ag1');
        // The External auditor's pages: a shared area, and the frozen pack in it.
        expect(url('/t/[tenantSlug]/external-audit/[area]')).toBe('/t/acme-corp/external-audit/risks');
        expect(url('/t/[tenantSlug]/external-audit/[area]/[id]')).toBe('/t/acme-corp/external-audit/audit-packs/pk1');
    });

    it('measures the External auditor\'s pages as the External auditor', () => {
        expect(audienceOf('/t/[tenantSlug]/external-audit')).toBe('external-auditor');
        expect(audienceOf('/t/[tenantSlug]/external-audit/[area]/[id]')).toBe('external-auditor');
        expect(audienceOf('/t/[tenantSlug]/external-auditors')).toBe('tenant');
    });

    it('without the setup, a token route says only the setup can mint one', async () => {
        const r = await resolveRoute(route('/invite/[token]'), ctx());
        expect('uncaptured' in r && r.uncaptured).toMatch(/--create-records/);
    });
});
