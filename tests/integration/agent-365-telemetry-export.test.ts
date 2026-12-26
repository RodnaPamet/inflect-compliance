/**
 * Microsoft Agent 365, Step 3b (#6338): the exporter, on real rows, over a
 * faux Entra and a faux observability service (a mocked `safeFetch`).
 *
 * Held here, each by an owner decision of 2026-12-12 / -13:
 *   - SEND WHAT'S KEPT: the root carries the run's input and summary, each
 *     chat span its model reply, each tool span its arguments; a prompt and a
 *     tool result go as placeholders, never reconstructed.
 *   - THE SCAN FIRST: a summary carrying a secret's shape goes as a
 *     placeholder naming its digest, and the secret is in no request.
 *   - A PERSON'S OWN RECORDS STAY: a run that read them sends no text at all.
 *   - user.id: the starter's Entra object id when the directory sync matches
 *     them, the sponsor's otherwise, labelled as not a person.
 *   - A 200 IS NOT INGESTION: SENT only on a sink that sent; NOT_ROUTED and an
 *     ineligible tenant settle NOT_ELIGIBLE; the missing OtelWrite role is
 *     REFUSED by name; a 503 retries and, past the last attempt, FAILS.
 *   - THE OWNER'S STOP WINS: an opt-in turned off, or an identity no longer
 *     ACTIVE, cancels the row before anything is sent.
 * And: two sweeps never send one run twice; the owner's section counts what
 * happened; one tenant's sweep never reads another's rows.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import { MembershipStatus, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { sealTenantSecret } from '@/lib/security/tenant-sealed';
import { createRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import { getAgent365TelemetrySetting, setAgent365Telemetry } from '@/app-layer/usecases/agent-365-telemetry-setting';
import { exportDueAgent365Telemetry, MAX_ATTEMPTS } from '@/app-layer/usecases/agent-365-telemetry-export';
import { AGENT365_OBSERVABILITY_APP_ID } from '@/app-layer/integrations/providers/microsoft-agent-365/observability';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T1 = `a3x-one-${SUITE}`;
const T2 = `a3x-two-${SUITE}`;
const TENANTS = [T1, T2];

const ENTRA_TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const AGENT_APP = '77777777-2222-4333-8444-555555555555';
const OWNER_OID = '0f0f0f0f-1111-4222-8333-444444444444';
const SPONSOR_OID = '5a5a5a5a-1111-4222-8333-444444444444';
const SECRET_SHAPE = 'sk-ant-api03-' + 'A'.repeat(48); // pragma: allowlist secret — a synthetic key shape

interface Seeded { ownerUserId: string; otherUserId: string; agentId: string; identityId: string }
const seeded: Record<string, Seeded> = {};
const emailOf = (t: string, who = 'owner') => `${who}@${t}.test`;
const ctxFor = (t: string): RequestContext =>
    makeRequestContext('OWNER', { tenantId: t, tenantSlug: t, userId: seeded[t].ownerUserId });

// ── The faux Entra + observability service ─────────────────────────────────
function jwt(claims: Record<string, unknown>): string {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${enc({ alg: 'RS256' })}.${enc(claims)}.sig`;
}
function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
let eligibility: { status: number; body: unknown } = { status: 200, body: { enabled: true } };
let traces: { status: number; body: unknown } = { status: 200, body: { results: [{ sinks: { flashpoint: { status: 'sent' } } }] } };
const posted: { url: string; body: string }[] = [];
mockSafeFetch.mockImplementation(async (url, init) => {
    if (url.startsWith('https://login.microsoftonline.com/')) {
        const form = new URLSearchParams(String(init?.body));
        return form.get('client_assertion')
            ? json(200, { access_token: jwt({ aud: AGENT365_OBSERVABILITY_APP_ID, appid: AGENT_APP, tid: ENTRA_TENANT }) })
            : json(200, { access_token: 'first-hop' });
    }
    if (url.includes('/eligibility?')) return json(eligibility.status, eligibility.body);
    if (url.includes('/traces?')) {
        posted.push({ url, body: String(init?.body) });
        return json(traces.status, traces.body);
    }
    throw new Error(`unexpected request ${url}`);
});

// ── Seed ────────────────────────────────────────────────────────────────────
async function seedTenant(t: string): Promise<void> {
    await createTenantWithDek({ id: t, name: t, slug: t });
    const owner = await prisma.user.create({ data: { email: emailOf(t), emailHash: hashForLookup(emailOf(t)) } });
    const other = await prisma.user.create({ data: { email: emailOf(t, 'other'), emailHash: hashForLookup(emailOf(t, 'other')) } });
    for (const u of [owner, other]) {
        await prisma.tenantMembership.create({ data: { tenantId: t, userId: u.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    }
    seeded[t] = { ownerUserId: owner.id, otherUserId: other.id } as Seeded;
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId: t, name: `Host ${t}`, ownerUserId: owner.id } });
    const agent = await createRegisteredAgent(ctxFor(t), {
        aiSystemId: aiSystem.id,
        name: `Reviewer ${t}`,
        autonomyLevel: 2,
        dataAccessScope: 'READ_TENANT_DATA',
        reversibility: 'COMPENSABLE',
        provenance: 'FIRST_PARTY',
        ownerUserId: owner.id,
    });
    const connection = await prisma.integrationConnection.create({
        data: {
            tenantId: t,
            provider: 'microsoft-agent-365',
            name: 'Agent 365',
            isEnabled: true,
            configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT },
            secretEncrypted: await sealTenantSecret(t, JSON.stringify({ clientSecret: 'fixture' })), // pragma: allowlist secret — a fixture
        },
    });
    const directory = await prisma.integrationConnection.create({
        data: { tenantId: t, provider: 'entra-id', name: 'Entra', isEnabled: true, configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT } },
    });
    // The owner is in the directory; the other member is not.
    await prisma.connectedIdentityAccount.create({
        data: { tenantId: t, provider: 'entra-id', connectionId: directory.id, externalUserId: OWNER_OID, email: emailOf(t), syncedAt: new Date() },
    });
    const identity = await prisma.agentEntraIdentity.create({
        data: {
            tenantId: t,
            registeredAgentId: agent.id,
            connectionId: connection.id,
            state: 'ACTIVE',
            entraTenantId: ENTRA_TENANT,
            blueprintAppId: BLUEPRINT,
            entraObjectId: randomUUID(),
            entraAppId: AGENT_APP,
            sponsorObjectId: SPONSOR_OID,
            registeredByUserId: owner.id,
            registeredAt: new Date(),
        },
    });
    Object.assign(seeded[t], { agentId: agent.id, identityId: identity.id });
}

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: TENANTS } };
    await prisma.agent365TelemetryExport.deleteMany({ where: t });
    await prisma.workflowStep.deleteMany({ where: t });
    await prisma.workflowRun.deleteMany({ where: t });
    await prisma.agentEntraIdentity.deleteMany({ where: t });
    await prisma.connectedIdentityAccount.deleteMany({ where: t });
    await prisma.integrationConnection.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    await prisma.tenantSecuritySettings.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "AiDecisionLog" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({
        where: { emailHash: { in: TENANTS.flatMap((x) => [hashForLookup(emailOf(x)), hashForLookup(emailOf(x, 'other'))]) } },
    });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

beforeAll(async () => {
    await clearOwnRows();
    for (const t of TENANTS) await seedTenant(t);
    for (const t of TENANTS) await setAgent365Telemetry(ctxFor(t), { enabled: true, acknowledged: true });
});
afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});
beforeEach(() => {
    eligibility = { status: 200, body: { enabled: true } };
    traces = { status: 200, body: { results: [{ sinks: { flashpoint: { status: 'sent' } } }] } };
    posted.length = 0;
});

/** A finished run of the registered agent, with one model call and one tool call. */
async function finishedRun(t: string, opts: { starter?: string | null; summary?: string; readPersonalData?: boolean } = {}): Promise<string> {
    const run = await prisma.workflowRun.create({
        data: {
            tenantId: t,
            workflowKey: 'posture-review',
            status: 'RUNNING',
            agentId: seeded[t].agentId,
            startedByUserId: opts.starter === undefined ? seeded[t].ownerUserId : opts.starter,
            contextJson: JSON.stringify({ scope: 'all controls' }),
            summary: opts.summary ?? 'Two controls lack evidence.',
            readPersonalData: opts.readPersonalData ?? false,
        },
    });
    await prisma.aiDecisionLog.create({
        data: {
            tenantId: t,
            feature: 'agentic-run:posture-review',
            provider: 'anthropic',
            model: 'claude-opus-5-5',
            inputDigest: 'd'.repeat(64),
            outputSummary: 'I will list the controls.',
            sessionRef: run.id,
            latencyMs: 1200,
            tokensIn: 100,
            tokensOut: 20,
        },
    });
    await prisma.workflowStep.create({
        data: { runId: run.id, tenantId: t, seq: 1, kind: 'TOOL_CALL', toolCalled: 'list_controls', inputJson: JSON.stringify({ limit: 5 }), status: 'DONE' },
    });
    await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
    return run.id;
}

const exportOf = (runId: string) => prisma.agent365TelemetryExport.findFirstOrThrow({ where: { runId } });
type Span = { attributes: { key: string; value: Record<string, unknown> }[] };
const spansIn = (body: string): Span[] => JSON.parse(body).resourceSpans[0].scopeSpans[0].spans;
const attr = (span: Span, key: string): unknown => Object.values(span.attributes.find((a) => a.key === key)?.value ?? {})[0];
/** A sweep on a clock past any back-off, so a retried row is due again. */
const sweep = (t: string, minutesAhead = 0) =>
    exportDueAgent365Telemetry({ tenantId: t, now: new Date(Date.now() + minutesAhead * 60_000) });

// ═════════════════════════════════════════════════════════════════════

describe('a run reaches Microsoft', () => {
    it('is sent from stored rows, with placeholders for what Inflect does not keep', async () => {
        const runId = await finishedRun(T1);
        const result = await sweep(T1);
        expect(result.sent).toBe(1);
        expect(await exportOf(runId)).toMatchObject({ status: 'SENT', outcomeReason: null, spanCount: 3, routedSpanCount: 3, attempts: 1 });
        expect(posted).toHaveLength(1);
        expect(posted[0].url).toContain(`/tenants/${ENTRA_TENANT}/otlp/agents/${AGENT_APP}/traces`);
        const [root, chat, tool] = spansIn(posted[0].body);
        expect(attr(root, 'gen_ai.conversation.id')).toBe(runId);
        expect(attr(root, 'gen_ai.input.messages')).toContain('all controls');
        expect(attr(root, 'gen_ai.output.messages')).toContain('Two controls lack evidence.');
        expect(attr(chat, 'gen_ai.output.messages')).toContain('I will list the controls.');
        expect(attr(chat, 'gen_ai.input.messages')).toContain(`not retained by Inflect; sha256:${'d'.repeat(64)}`);
        expect(attr(tool, 'gen_ai.tool.call.arguments')).toBe('{"limit":5}');
        expect(attr(tool, 'gen_ai.tool.call.result')).toBe('[not retained by Inflect]');
    });

    it("names the starter by their Entra object id when the directory knows them, and the sponsor otherwise", async () => {
        await finishedRun(T1);
        await sweep(T1);
        const person = spansIn(posted[0].body)[0];
        expect(attr(person, 'user.id')).toBe(OWNER_OID);
        expect(attr(person, 'microsoft.a365.caller.type')).toBe('person');

        posted.length = 0;
        await finishedRun(T1, { starter: seeded[T1].otherUserId });
        await finishedRun(T1, { starter: null });
        await sweep(T1);
        for (const p of posted) {
            const root = spansIn(p.body)[0];
            expect(attr(root, 'user.id')).toBe(SPONSOR_OID);
            expect(attr(root, 'microsoft.a365.caller.type')).toBe('agent_sponsor');
        }
        expect(posted).toHaveLength(2);
    });

    it('holds back a text that looks like a secret, and sends its digest instead', async () => {
        const runId = await finishedRun(T1, { summary: `Done. Key: ${SECRET_SHAPE}` });
        await sweep(T1);
        expect((await exportOf(runId)).status).toBe('SENT');
        expect(posted[0].body).not.toContain(SECRET_SHAPE);
        expect(attr(spansIn(posted[0].body)[0], 'gen_ai.output.messages')).toMatch(/withheld by Inflect: it looked like a secret; sha256:[0-9a-f]{64}/);
    });

    it('sends none of the text of a run that read a person’s own records', async () => {
        const runId = await finishedRun(T1, { readPersonalData: true });
        await sweep(T1);
        // The run is still reported: what ran, when and for whom.
        expect(await exportOf(runId)).toMatchObject({ status: 'SENT', spanCount: 3 });
        const [root, chat, tool] = spansIn(posted[0].body);
        expect(attr(root, 'gen_ai.conversation.id')).toBe(runId);
        for (const text of ['all controls', 'Two controls lack evidence.', 'I will list the controls.', '\\"limit\\"']) {
            expect(posted[0].body).not.toContain(text);
        }
        for (const [span, key] of [
            [root, 'gen_ai.input.messages'],
            [root, 'gen_ai.output.messages'],
            [chat, 'gen_ai.output.messages'],
            [tool, 'gen_ai.tool.call.arguments'],
        ] as const) {
            expect(attr(span, key)).toContain('withheld by Inflect: it may repeat records that are a person’s own');
        }
    });

    it('nor of a run about a project of the PM module that is private', async () => {
        const team = await prisma.team.create({ data: { tenantId: T1, name: 'Site' } });
        const project = await prisma.project.create({ data: { tenantId: T1, teamId: team.id, name: 'Closed', keyPrefix: 'CLO' } });
        const about = async () => {
            const runId = await finishedRun(T1);
            await prisma.workflowRun.update({ where: { id: runId }, data: { sourceModule: 'PM', moduleScopeId: project.id } });
            await sweep(T1);
            expect((await exportOf(runId)).status).toBe('SENT');
            return posted.pop()!.body;
        };
        expect(await about()).toContain('Two controls lack evidence.');
        await prisma.project.update({ where: { id: project.id }, data: { isPrivate: true } });
        const body = await about();
        for (const text of ['all controls', 'Two controls lack evidence.', 'I will list the controls.']) expect(body).not.toContain(text);
        await prisma.project.delete({ where: { id: project.id } });
        await prisma.team.delete({ where: { id: team.id } });
    });

    it('is sent once, however many sweeps run', async () => {
        const runId = await finishedRun(T1);
        await Promise.all([sweep(T1), sweep(T1), sweep(T1)]);
        expect(posted.filter((p) => spansIn(p.body).some((s) => attr(s, 'gen_ai.conversation.id') === runId))).toHaveLength(1);
        expect((await exportOf(runId)).attempts).toBe(1);
    });
});

describe('a 200 is not ingestion', () => {
    it('settles NOT_ELIGIBLE when no sink routed the spans', async () => {
        traces = { status: 200, body: { results: [{ sinks: { flashpoint: { status: 'not_routed', reason: 'tenant_not_licensed' } } }] } };
        const runId = await finishedRun(T1);
        await sweep(T1);
        expect(await exportOf(runId)).toMatchObject({ status: 'NOT_ELIGIBLE', outcomeReason: 'TENANT_NOT_LICENSED' });
    });

    it('settles NOT_ELIGIBLE, sending nothing, when the tenant is not eligible', async () => {
        eligibility = { status: 200, body: { enabled: false } };
        const runId = await finishedRun(T1);
        await sweep(T1);
        expect(await exportOf(runId)).toMatchObject({ status: 'NOT_ELIGIBLE', outcomeReason: 'TENANT_NOT_ELIGIBLE' });
        expect(posted).toHaveLength(0);
    });

    it('settles REJECTED on an answer with no readable sink', async () => {
        traces = { status: 200, body: {} };
        const runId = await finishedRun(T1);
        await sweep(T1);
        expect(await exportOf(runId)).toMatchObject({ status: 'REJECTED', outcomeReason: 'UNREADABLE_RESPONSE' });
    });

    it('names the missing OtelWrite role, and the owner sees it', async () => {
        traces = { status: 403, body: { error: 'insufficient_scope' } };
        const runId = await finishedRun(T1);
        await sweep(T1);
        expect(await exportOf(runId)).toMatchObject({ status: 'REFUSED', outcomeReason: 'MISSING_OTELWRITE_ROLE' });
        const { recent } = await getAgent365TelemetrySetting(ctxFor(T1));
        expect(recent.sent).toBeGreaterThan(0);
        expect(recent.notSent).toBeGreaterThan(0);
        expect(recent.lastProblem).toMatchObject({ status: 'REFUSED', reason: 'MISSING_OTELWRITE_ROLE' });
    });

    it('retries a 503 with back-off, and fails past the last attempt', async () => {
        eligibility = { status: 503, body: {} };
        const runId = await finishedRun(T1);
        let minutes = 0;
        for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
            const r = await sweep(T1, minutes);
            expect(r.retrying).toBe(1);
            expect(await exportOf(runId)).toMatchObject({ status: 'PENDING', attempts: attempt, outcomeReason: 'SERVICE_UNAVAILABLE' });
            // Not due again before its back-off.
            expect((await sweep(T1, minutes)).due).toBe(0);
            minutes += 5 * 60;
        }
        await sweep(T1, minutes);
        expect(await exportOf(runId)).toMatchObject({ status: 'FAILED', attempts: MAX_ATTEMPTS, outcomeReason: 'SERVICE_UNAVAILABLE' });
    });
});

describe("the owner's stop wins", () => {
    it('cancels, sending nothing, when the identity is no longer ACTIVE', async () => {
        const runId = await finishedRun(T1);
        await prisma.agentEntraIdentity.update({ where: { id: seeded[T1].identityId }, data: { state: 'DISABLED', disabledAt: new Date() } });
        await sweep(T1);
        await prisma.agentEntraIdentity.update({ where: { id: seeded[T1].identityId }, data: { state: 'ACTIVE', disabledAt: null } });
        expect(await exportOf(runId)).toMatchObject({ status: 'CANCELLED', outcomeReason: 'IDENTITY_NOT_ACTIVE' });
        expect(posted).toHaveLength(0);
    });

    it('cancels a row the opt-in no longer allows, even one still pending', async () => {
        const runId = await finishedRun(T2);
        // Off, directly on the row, as a concurrent turn-off would race the claim.
        await prisma.tenantSecuritySettings.update({ where: { tenantId: T2 }, data: { agent365TelemetryEnabled: false } });
        await sweep(T2);
        expect(await exportOf(runId)).toMatchObject({ status: 'CANCELLED', outcomeReason: 'TELEMETRY_DISABLED' });
        expect(posted).toHaveLength(0);
        await setAgent365Telemetry(ctxFor(T2), { enabled: true, acknowledged: true });
    });

    it("never reads another tenant's rows", async () => {
        const mine = await finishedRun(T2);
        const theirs = await finishedRun(T1);
        await sweep(T2);
        expect((await exportOf(mine)).status).toBe('SENT');
        expect((await exportOf(theirs)).status).toBe('PENDING');
        await sweep(T1);
    });
});
