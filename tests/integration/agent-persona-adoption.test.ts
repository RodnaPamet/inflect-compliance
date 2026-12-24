/**
 * STARTING AN AGENT'S PROFILE FROM A PERSONA, through the real usecases and the
 * real database (agent personas, Step 3; owner decisions D2 and D4 of
 * 2026-12-21, `docs/agent-personas.md`).
 *
 * Adopting saves an ordinary DRAFT with the persona's mark and grants nothing:
 * a tool the agent lacks is refused by name and nothing is written, the purpose
 * included. Only a person adopts, only the version they were shown, and only
 * where there is no profile yet; a second person still approves. An empty AI
 * system purpose is filled with the profile, and a stated one is never
 * touched. Two tenants.
 *
 * The flag is mocked at the env boundary and the brake at its leaf module; the
 * usecases and the database are real. The last case sets the brake to its
 * off position: nothing is offered or adopted.
 */
let mockPersonasActive = true;
jest.mock('@/lib/agentic/personas/brake', () => ({
    get AGENT_PERSONAS_ACTIVE() {
        return mockPersonasActive;
    },
}));
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => (key === 'AGENT_PROFILES' ? '1' : Reflect.get(target, key)),
        }),
    };
});

import { randomUUID } from 'crypto';
import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { runInTenantContext } from '@/lib/db-context';
import { adoptPersona, listPersonasForAgent } from '@/app-layer/usecases/agent-persona-adoption';
import {
    approveAgentProfileVersion,
    getAgentProfile,
    personaSourceMarkFor,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import { AiSystemRepository } from '@/app-layer/repositories/AiSystemRepository';
import { AdoptAgentPersonaSchema } from '@/app-layer/schemas/agent-profile.schemas';
import { AGENT_PERSONAS, personaByKey, personaProfileInput } from '@/lib/agentic/personas';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `apad-${randomUUID().slice(0, 8)}`;
const TA = `ta-${SUITE}`;
const TB = `tb-${SUITE}`;
const USERS = { authorA: `ua-author-${SUITE}`, reviewerA: `ua-reviewer-${SUITE}`, authorB: `ub-author-${SUITE}` };

const ctx = (tenantId: string, role: Role, userId: string, over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId, ...over });
const authorA = (over: Partial<RequestContext> = {}) => ctx(TA, 'OWNER', USERS.authorA, over);
const reviewerA = () => ctx(TA, 'ADMIN', USERS.reviewerA);
const authorB = () => ctx(TB, 'OWNER', USERS.authorB);

const RISK = personaByKey('risk-analysis')!;
const adopt = { personaKey: RISK.key, personaVersion: RISK.version };
const STATED = 'Helps the risk team prepare the quarterly review.';

async function refusalOf(p: Promise<unknown>): Promise<{ reason: unknown; status: unknown; tools?: unknown }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; message: string; details?: { reason?: string; tools?: string[] } };
        return { reason: e.details?.reason ?? e.message, status: e.status, ...(e.details?.tools ? { tools: e.details.tools } : {}) };
    }
    return { reason: 'NO_REFUSAL', status: null };
}

let seq = 0;
/** An ACTIVE agent of its own, so no test depends on another's writes. */
async function agent(over: { tools?: readonly string[]; purpose?: string | null; status?: 'ACTIVE' | 'RETIRED'; tenantId?: string } = {}): Promise<string> {
    const tenantId = over.tenantId ?? TA;
    const owner = tenantId === TA ? USERS.authorA : USERS.authorB;
    const id = `ag-${(seq += 1)}-${SUITE}`;
    const sys = await prisma.aiSystem.create({ data: { tenantId, name: `sys-${id}`, purpose: over.purpose ?? null } });
    await prisma.registeredAgent.create({
        data: {
            id,
            tenantId,
            aiSystemId: sys.id,
            name: `agent ${id}`,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: owner,
            status: 'ACTIVE',
        },
    });
    for (const toolName of over.tools ?? RISK.toolNames) {
        await prisma.registeredAgentTool.create({ data: { tenantId, agentId: id, toolName, grantedByUserId: owner } });
    }
    if (over.status === 'RETIRED') await prisma.registeredAgent.update({ where: { id }, data: { status: 'RETIRED' } });
    return id;
}

/** The purpose as a reader sees it (decrypted), and whether a profile exists. */
async function stateOf(agentId: string, reader: RequestContext = authorA()) {
    return runInTenantContext(reader, async (db) => {
        const row = await db.registeredAgent.findFirstOrThrow({ where: { id: agentId }, select: { aiSystem: { select: { id: true, purpose: true } } } });
        const versions = await db.agentProfileVersion.count({ where: { profile: { agentId } } });
        return { aiSystemId: row.aiSystem.id, purpose: row.aiSystem.purpose, versions };
    });
}

const purposeRows = (aiSystemId: string) =>
    prisma.auditLog.findMany({ where: { entityId: aiSystemId, action: 'AI_SYSTEM_PURPOSE_FILLED' }, select: { detailsJson: true } });

/** What the profile's creation row says of the persona. */
async function createdPersona(agentId: string): Promise<unknown> {
    const profile = await prisma.agentProfile.findFirstOrThrow({ where: { agentId }, select: { id: true } });
    const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: profile.id, action: 'AGENT_PROFILE_CREATED' }, select: { detailsJson: true } });
    return (row.detailsJson as { after: { persona: unknown } }).after.persona;
}

async function cleanup(): Promise<void> {
    const tenants = [TA, TB];
    await prisma.agentProfileVersion.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.agentProfile.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.registeredAgentTool.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await deleteAuditRowsForTenants(prisma, tenants).catch(() => {});
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "RegisteredAgent" WHERE "tenantId" = ANY($1::text[])`, tenants);
        await tx.$executeRawUnsafe(`DELETE FROM "AiSystem" WHERE "tenantId" = ANY($1::text[])`, tenants);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenants);
    });
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(USERS) } } });
}

describeFn('adopting a persona (real DB)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        const member = async (tenantId: string, id: string, role: Role) => {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({ data: { tenantId, userId: id, role, status: 'ACTIVE' } });
        };
        await member(TA, USERS.authorA, 'OWNER');
        await member(TA, USERS.reviewerA, 'ADMIN');
        await member(TB, USERS.authorB, 'OWNER');
    });

    afterAll(async () => {
        await cleanup();
        await prisma.$disconnect();
    });

    it('saves the persona as an ordinary draft with its mark, and fills an empty purpose', async () => {
        const id = await agent();
        const adopted = await adoptPersona(authorA(), id, adopt);
        expect(adopted).toMatchObject({ version: 1, persona: { key: RISK.key, version: RISK.version }, purposeFilled: true });

        const view = await getAgentProfile(authorA(), id);
        expect(view.profile?.currentApprovedVersion).toBeNull();
        expect(view.versions[0]).toMatchObject({
            status: 'DRAFT',
            instructions: RISK.instructions,
            toolNames: [...RISK.toolNames].sort(),
            persona: { key: RISK.key, version: RISK.version, edited: false },
        });
        const after = await stateOf(id);
        expect(after.purpose).toBe(RISK.intendedPurpose);

        // One row, naming the entry, the agent and the persona, never the text.
        const rows = await purposeRows(after.aiSystemId);
        expect(rows).toHaveLength(1);
        expect(rows[0].detailsJson).toMatchObject({ after: { agentId: id, persona: { key: RISK.key, version: RISK.version } } });
        expect(JSON.stringify(rows[0].detailsJson).includes(RISK.intendedPurpose)).toBe(false);
    });

    it('adopts the version as the person edited it, marked as edited', async () => {
        const id = await agent({ tools: ['list_risks'] });
        const edited = { ...personaProfileInput(RISK), instructions: 'Answer questions about the open risks.', toolNames: ['list_risks'], outputKind: 'ANSWER_ONLY' as const };
        // The persona's purpose may not describe what the person wrote, so none is filed.
        expect((await adoptPersona(authorA(), id, { ...adopt, edited })).purposeFilled).toBe(false);
        const state = await stateOf(id);
        expect(state.purpose).toBeNull();
        expect(await purposeRows(state.aiSystemId)).toHaveLength(0);
        const [v1] = (await getAgentProfile(authorA(), id)).versions;
        expect(v1.toolNames).toEqual(['list_risks']);
        expect(v1.persona).toMatchObject({ key: RISK.key, edited: true });
        const stored = await prisma.agentProfileVersion.findFirstOrThrow({ where: { id: v1.id }, select: { personaContentHash: true } });
        expect(stored.personaContentHash).toBe(personaSourceMarkFor(RISK.key).personaContentHash);
        expect(await createdPersona(id)).toEqual({ key: RISK.key, version: RISK.version, edited: true });
    });

    it('treats the persona sent back unchanged as unedited, purpose included', async () => {
        const id = await agent();
        expect((await adoptPersona(authorA(), id, { ...adopt, edited: personaProfileInput(RISK) })).purposeFilled).toBe(true);
        expect((await stateOf(id)).purpose).toBe(RISK.intendedPurpose);
        expect(await createdPersona(id)).toEqual({ key: RISK.key, version: RISK.version, edited: false });
    });

    it.each([
        ['a stated purpose', STATED, STATED, false],
        ['a blank purpose', '  \n ', RISK.intendedPurpose, true],
    ])('treats %s as D4 says', async (_name, before, after, filled) => {
        const id = await agent({ purpose: before });
        expect((await listPersonasForAgent(authorA(), id)).fillsPurpose).toBe(filled);
        expect((await adoptPersona(authorA(), id, adopt)).purposeFilled).toBe(filled);
        const state = await stateOf(id);
        expect(state.purpose).toBe(after);
        expect(await purposeRows(state.aiSystemId)).toHaveLength(filled ? 1 : 0);
    });

    it('refuses a tool the agent is not granted by name, grants nothing and writes nothing', async () => {
        const missing = RISK.toolNames.find((t) => t.startsWith('propose_'))!;
        const id = await agent({ tools: RISK.toolNames.filter((t) => t !== missing) });
        const option = (await listPersonasForAgent(authorA(), id)).personas.find((p) => p.key === RISK.key);
        expect(option?.ungrantedTools).toEqual([missing]);

        expect(await refusalOf(adoptPersona(authorA(), id, adopt))).toEqual({ reason: 'TOOL_NOT_GRANTED', status: 400, tools: [missing] });
        expect(await stateOf(id)).toMatchObject({ purpose: null, versions: 0 });
        expect(await prisma.registeredAgentTool.count({ where: { agentId: id, toolName: missing } })).toBe(0);
    });

    it.each([
        ['an API key', { apiKeyId: 'key-1' }],
        ['an agent', { agentId: 'agent-1' }],
        ['a job', { actorType: 'JOB' as const }],
    ])('refuses %s, however much it may do', async (_name, over) => {
        const id = await agent();
        expect((await listPersonasForAgent(authorA(over), id)).blocked).toBe('ADOPTER_NOT_A_PERSON');
        expect((await getAgentProfile(authorA(over), id)).personasOffered).toBe(false);
        expect(await refusalOf(adoptPersona(authorA(over), id, adopt))).toEqual({ reason: 'ADOPTER_NOT_A_PERSON', status: 403 });
        expect(await stateOf(id)).toMatchObject({ purpose: null, versions: 0 });
    });

    it('refuses a persona version the person was not shown, and an unknown persona', async () => {
        const id = await agent();
        expect(await refusalOf(adoptPersona(authorA(), id, { ...adopt, personaVersion: RISK.version + 1 }))).toEqual({ reason: 'PERSONA_VERSION_CHANGED', status: 409 });
        expect(await refusalOf(adoptPersona(authorA(), id, { ...adopt, personaKey: 'no-such-persona' }))).toEqual({ reason: 'PERSONA_UNKNOWN', status: 400 });
        expect(await stateOf(id)).toMatchObject({ purpose: null, versions: 0 });
    });

    it('starts a profile only where there is none, and leaves the purpose alone when it refuses', async () => {
        const id = await agent({ purpose: STATED });
        await adoptPersona(authorA(), id, adopt);
        await prisma.aiSystem.updateMany({ where: { id: (await stateOf(id)).aiSystemId }, data: { purpose: null } });
        expect((await listPersonasForAgent(authorA(), id)).blocked).toBe('PROFILE_EXISTS');
        expect((await getAgentProfile(authorA(), id)).personasOffered).toBe(false);
        expect(await refusalOf(adoptPersona(authorA(), id, adopt))).toEqual({ reason: 'PROFILE_EXISTS', status: 409 });
        expect(await stateOf(id)).toMatchObject({ purpose: null, versions: 1 });
    });

    it('lets one of two concurrent adoptions through, with one purpose row', async () => {
        const id = await agent();
        const settled = await Promise.allSettled([adoptPersona(authorA(), id, adopt), adoptPersona(authorA(), id, adopt)]);
        expect(settled.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
        const state = await stateOf(id);
        expect(state).toMatchObject({ purpose: RISK.intendedPurpose, versions: 1 });
        expect(await purposeRows(state.aiSystemId)).toHaveLength(1);
    });

    it('saves the profile and the purpose together, or neither', async () => {
        const id = await agent();
        const fill = AiSystemRepository.fillEmptyPurpose.bind(AiSystemRepository);
        const spy = jest.spyOn(AiSystemRepository, 'fillEmptyPurpose').mockImplementationOnce(async (...args) => {
            expect(await fill(...args)).toBe(true);
            throw new Error('forced after the purpose was written');
        });
        try {
            await expect(adoptPersona(authorA(), id, adopt)).rejects.toThrow('forced after the purpose was written');
        } finally {
            spy.mockRestore();
        }
        expect(await stateOf(id)).toMatchObject({ purpose: null, versions: 0 });
    });

    it('refuses a retired agent', async () => {
        const id = await agent({ status: 'RETIRED' });
        expect((await listPersonasForAgent(authorA(), id)).blocked).toBe('AGENT_RETIRED');
        expect((await getAgentProfile(authorA(), id)).personasOffered).toBe(false);
        expect((await refusalOf(adoptPersona(authorA(), id, adopt))).reason).toBe('AGENT_RETIRED');
        expect(await stateOf(id)).toMatchObject({ purpose: null, versions: 0 });
    });

    it('still needs a second person to approve what was adopted', async () => {
        const id = await agent();
        const { instructionsHash } = await adoptPersona(authorA(), id, adopt);
        await submitAgentProfileVersion(authorA(), id, 1);
        expect((await refusalOf(approveAgentProfileVersion(authorA(), id, 1, { instructionsHash }))).reason).toBe('SELF_DECISION');
        await approveAgentProfileVersion(reviewerA(), id, 1, { instructionsHash });
        expect((await getAgentProfile(authorA(), id)).profile?.currentApprovedVersion).toBe(1);
    });

    it('lists every persona with its text, and every tool as missing for an agent granted none', async () => {
        const id = await agent({ tools: [] });
        const options = await listPersonasForAgent(authorA(), id);
        expect(options.blocked).toBeNull();
        expect((await getAgentProfile(authorA(), id)).personasOffered).toBe(true);
        expect(options.personas.map((p) => [p.key, p.version, p.ungrantedTools])).toEqual(AGENT_PERSONAS.map((p) => [p.key, p.version, [...p.toolNames]]));
        // Document search is off in this deployment: said, because a grant would not change it.
        expect(options.personas.map((p) => p.unavailableTools)).toEqual(
            AGENT_PERSONAS.map((p) => ((p.toolNames as readonly string[]).includes('search_knowledge') ? ['search_knowledge'] : [])),
        );
        // What the list offers, the route's body schema takes back.
        const taken = options.personas.map((p) => AdoptAgentPersonaSchema.safeParse({ personaKey: p.key, personaVersion: p.version, edited: p.input }).success);
        expect(taken).toEqual(AGENT_PERSONAS.map(() => true));
    });

    it('needs the register key, and answers another tenant as if the agent did not exist', async () => {
        const id = await agent();
        const reader = ctx(TA, 'READER', USERS.reviewerA);
        expect((await refusalOf(listPersonasForAgent(reader, id))).status).toBe(403);
        expect((await refusalOf(adoptPersona(reader, id, adopt))).status).toBe(403);
        expect((await refusalOf(listPersonasForAgent(authorB(), id))).status).toBe(404);
        expect((await refusalOf(adoptPersona(authorB(), id, adopt))).status).toBe(404);
        expect(await stateOf(id)).toMatchObject({ purpose: null, versions: 0 });
    });

    it('offers and adopts nothing while personas are off, and leaves what was adopted alone', async () => {
        const id = await agent();
        const adoptedBefore = await agent();
        const { instructionsHash } = await adoptPersona(authorA(), adoptedBefore, adopt);
        mockPersonasActive = false;
        try {
            const refused = { reason: 'PERSONAS_NOT_AVAILABLE', status: 404 };
            expect(await refusalOf(listPersonasForAgent(authorA(), id))).toEqual(refused);
            expect((await getAgentProfile(authorA(), id)).personasOffered).toBe(false);
            expect(await refusalOf(adoptPersona(authorA(), id, adopt))).toEqual(refused);
            expect(await stateOf(id)).toMatchObject({ purpose: null, versions: 0 });

            await submitAgentProfileVersion(authorA(), adoptedBefore, 1);
            await approveAgentProfileVersion(reviewerA(), adoptedBefore, 1, { instructionsHash });
            const view = await getAgentProfile(authorA(), adoptedBefore);
            expect(view.profile?.currentApprovedVersion).toBe(1);
            expect(view.versions[0].persona).toMatchObject({ key: RISK.key, edited: false });
        } finally {
            mockPersonasActive = true;
        }
    });
});
