/**
 * THE PERSONA SOURCE MARK on an agent profile version, through the real
 * usecases and the real database (agent personas, Step 2; decision D3 of
 * `docs/agent-personas.md`).
 *
 * A version adopted from a persona records its key, its catalogue version and
 * the hash of what the persona was, all read from the catalogue. An edit
 * carries the mark forward unchanged; "edited from the persona" is derived by
 * hashing the version's own settings, never stored. The mark is all three
 * columns or none (CHECK), frozen with the rest of the version (trigger), and
 * kept out of the content hash. Two tenants.
 *
 * The flag is mocked at the env boundary; the usecases and the database are real.
 */
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => (key === 'AGENT_PROFILES' ? '1' : Reflect.get(target, key)),
        }),
    };
});

import { randomUUID } from 'crypto';
import { Prisma, PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import {
    approveAgentProfileVersion,
    createAgentProfile,
    createAgentProfileVersion,
    getAgentProfile,
    personaSourceMarkFor,
    profileContentHash,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import { personaByKey, personaProfileInput } from '@/lib/agentic/personas';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `appm-${randomUUID().slice(0, 8)}`;
const TA = `ta-${SUITE}`;
const TB = `tb-${SUITE}`;
const USERS = { authorA: `ua-author-${SUITE}`, reviewerA: `ua-reviewer-${SUITE}`, authorB: `ub-author-${SUITE}` };
const AGENTS = {
    adopted: `ag-adopt-${SUITE}`,
    edited: `ag-edit-${SUITE}`,
    skills: `ag-skills-${SUITE}`,
    plain: `ag-plain-${SUITE}`,
    unknown: `ag-unknown-${SUITE}`,
    older: `ag-older-${SUITE}`,
    b: `ag-b-${SUITE}`,
};

const ctx = (tenantId: string, role: Role, userId: string): RequestContext =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId });
const authorA = () => ctx(TA, 'OWNER', USERS.authorA);
const reviewerA = () => ctx(TA, 'ADMIN', USERS.reviewerA);
const authorB = () => ctx(TB, 'OWNER', USERS.authorB);

const RISK = personaByKey('risk-analysis')!;
const DRAFTING = personaByKey('control-drafting')!;
const personaInput = (key: string): AgentProfileVersionInput => personaProfileInput(personaByKey(key)!) as AgentProfileVersionInput;

const PLAIN: AgentProfileVersionInput = {
    instructions: 'Answer questions about the open risks.',
    toolNames: ['list_risks'],
    skillRefs: [],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 10,
    outputKind: 'ANSWER_ONLY',
    allowedTriggers: ['TEST_RUN', 'ASK'],
};

async function refusalOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const details = ((err as { details?: Record<string, unknown> }).details ?? {}) as Record<string, unknown>;
        return typeof details.reason === 'string' ? details.reason : `THREW:${(err as Error).message}`;
    }
    return 'NO_REFUSAL';
}

async function dbError(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        return (err as Error).message;
    }
    return 'NO_ERROR';
}

async function markOf(agentId: string, tenantId = TA) {
    return prisma.agentProfileVersion.findMany({
        where: { tenantId, profile: { agentId } },
        orderBy: { version: 'asc' },
        select: { id: true, version: true, personaKey: true, personaVersion: true, personaContentHash: true, instructionsHash: true },
    });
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

describeFn('the persona source mark on a profile version (real DB)', () => {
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
        const tools = [...new Set([...RISK.toolNames, ...DRAFTING.toolNames, 'list_risks'])];
        const agent = async (tenantId: string, id: string, owner: string) => {
            const sys = await prisma.aiSystem.create({ data: { tenantId, name: `sys-${id}` } });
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
            for (const toolName of tools) {
                await prisma.registeredAgentTool.create({ data: { tenantId, agentId: id, toolName, grantedByUserId: owner } });
            }
        };
        for (const id of [AGENTS.adopted, AGENTS.edited, AGENTS.skills, AGENTS.plain, AGENTS.unknown, AGENTS.older]) await agent(TA, id, USERS.authorA);
        await agent(TB, AGENTS.b, USERS.authorB);
    });

    afterAll(async () => {
        await cleanup();
        await prisma.$disconnect();
    });

    it('marks an adopted version from the catalogue, and an unedited one reads as not edited', async () => {
        await createAgentProfile(authorA(), AGENTS.adopted, personaInput('risk-analysis'), { personaKey: 'risk-analysis' });
        const [v1] = await markOf(AGENTS.adopted);
        const expected = personaSourceMarkFor('risk-analysis');
        expect({ key: v1.personaKey, version: v1.personaVersion, hash: v1.personaContentHash }).toEqual({
            key: 'risk-analysis',
            version: RISK.version,
            hash: expected.personaContentHash,
        });
        // The mark is not in the content hash: approval still binds the text alone.
        expect(v1.instructionsHash).toBe(profileContentHash(RISK.instructions, null, null));

        const view = await getAgentProfile(authorA(), AGENTS.adopted);
        expect(view.versions[0].persona).toEqual({ key: 'risk-analysis', version: RISK.version, edited: false, catalogueVersion: RISK.version });
    });

    it('reads a version with skills and memory back as unedited (the stored shape hashes as the prepared one)', async () => {
        await createAgentProfile(authorA(), AGENTS.skills, personaInput('control-drafting'), { personaKey: 'control-drafting' });
        const view = await getAgentProfile(authorA(), AGENTS.skills);
        expect(view.versions[0].persona).toEqual({ key: 'control-drafting', version: DRAFTING.version, edited: false, catalogueVersion: DRAFTING.version });
    });

    it('reads an adopted version whose input differs as edited, with the persona\'s own hash', async () => {
        const input = { ...personaInput('risk-analysis'), maxTurns: personaInput('risk-analysis').maxTurns + 1 };
        await createAgentProfile(authorA(), AGENTS.edited, input, { personaKey: 'risk-analysis' });
        const [v1] = await markOf(AGENTS.edited);
        expect(v1.personaContentHash).toBe(personaSourceMarkFor('risk-analysis').personaContentHash);
        const view = await getAgentProfile(authorA(), AGENTS.edited);
        expect(view.versions[0].persona?.edited).toBe(true);
    });

    it('carries the mark forward unchanged on an edit, and derives edited from each version', async () => {
        await createAgentProfileVersion(authorA(), AGENTS.adopted, { ...personaInput('risk-analysis'), instructions: `${RISK.instructions}\nKeep each answer short.` });
        await createAgentProfileVersion(authorA(), AGENTS.adopted, personaInput('risk-analysis'));
        const rows = await markOf(AGENTS.adopted);
        expect(rows.map((r) => r.version)).toEqual([1, 2, 3]);
        expect(new Set(rows.map((r) => `${r.personaKey}@${r.personaVersion}:${r.personaContentHash}`)).size).toBe(1);

        const view = await getAgentProfile(authorA(), AGENTS.adopted);
        const edited = Object.fromEntries(view.versions.map((v) => [v.version, v.persona?.edited]));
        expect(edited).toEqual({ 1: false, 2: true, 3: false });
    });

    it('keeps the mark of an older persona version on an edit, never re-basing it on the catalogue', async () => {
        // A version adopted before the catalogue moved: its mark matches nothing
        // the catalogue holds now, so a writer that re-read it would show here.
        const older = { personaKey: 'risk-analysis', personaVersion: RISK.version + 6, personaContentHash: 'a'.repeat(64) };
        const profile = await prisma.agentProfile.create({
            data: { tenantId: TA, agentId: AGENTS.older, createdByUserId: USERS.authorA },
            select: { id: true },
        });
        await prisma.agentProfileVersion.create({
            data: {
                tenantId: TA,
                profileId: profile.id,
                version: 1,
                ...PLAIN,
                memory: undefined,
                skillRefs: [],
                toolNames: ['list_risks'],
                instructionsHash: profileContentHash(PLAIN.instructions, null, null),
                authoredByUserId: USERS.authorA,
                ...older,
            } as Prisma.AgentProfileVersionUncheckedCreateInput,
        });
        await createAgentProfileVersion(authorA(), AGENTS.older, personaInput('risk-analysis'));
        const rows = await markOf(AGENTS.older);
        expect(rows.map((r) => [r.version, r.personaKey, r.personaVersion, r.personaContentHash])).toEqual([
            [1, older.personaKey, older.personaVersion, older.personaContentHash],
            [2, older.personaKey, older.personaVersion, older.personaContentHash],
        ]);
        const view = await getAgentProfile(authorA(), AGENTS.older);
        expect(view.versions.find((v) => v.version === 2)?.persona).toEqual({
            key: 'risk-analysis',
            version: older.personaVersion,
            edited: true,
            catalogueVersion: RISK.version,
        });
    });

    it('never adds a mark to a profile that was not adopted', async () => {
        await createAgentProfile(authorA(), AGENTS.plain, PLAIN);
        await createAgentProfileVersion(authorA(), AGENTS.plain, personaInput('risk-analysis'));
        const rows = await markOf(AGENTS.plain);
        expect(rows.map((r) => [r.personaKey, r.personaVersion, r.personaContentHash])).toEqual([
            [null, null, null],
            [null, null, null],
        ]);
        const view = await getAgentProfile(authorA(), AGENTS.plain);
        expect(view.versions.map((v) => v.persona)).toEqual([null, null]);
    });

    it('refuses a persona the catalogue does not hold, and writes nothing', async () => {
        expect(await refusalOf(createAgentProfile(authorA(), AGENTS.unknown, PLAIN, { personaKey: 'no-such-persona' }))).toBe('PERSONA_UNKNOWN');
        expect(await prisma.agentProfile.count({ where: { tenantId: TA, agentId: AGENTS.unknown } })).toBe(0);
    });

    it('approves a marked version as any other, and the mark survives the decision', async () => {
        const [v1] = await markOf(AGENTS.skills);
        await submitAgentProfileVersion(authorA(), AGENTS.skills, 1);
        await approveAgentProfileVersion(reviewerA(), AGENTS.skills, 1, { instructionsHash: v1.instructionsHash });
        const [after] = await markOf(AGENTS.skills);
        expect([after.personaKey, after.personaVersion, after.personaContentHash]).toEqual([v1.personaKey, v1.personaVersion, v1.personaContentHash]);
    });

    it('freezes the mark for every role: it is never relabelled, removed or added', async () => {
        const [marked] = await markOf(AGENTS.edited);
        const [plain] = await markOf(AGENTS.plain);
        const other = personaSourceMarkFor('control-drafting');
        expect(await dbError(prisma.agentProfileVersion.update({ where: { id: marked.id }, data: { personaContentHash: other.personaContentHash } }))).toMatch(
            /IMMUTABLE_AGENT_PROFILE_VERSION/,
        );
        // One column at a time, so a freeze that lost any of the three shows.
        for (const data of [{ personaKey: 'control-drafting' }, { personaVersion: RISK.version + 1 }]) {
            expect(await dbError(prisma.agentProfileVersion.update({ where: { id: marked.id }, data }))).toMatch(/IMMUTABLE_AGENT_PROFILE_VERSION/);
        }
        expect(
            await dbError(prisma.agentProfileVersion.update({ where: { id: marked.id }, data: { personaKey: null, personaVersion: null, personaContentHash: null } })),
        ).toMatch(/IMMUTABLE_AGENT_PROFILE_VERSION/);
        expect(
            await dbError(
                prisma.agentProfileVersion.update({
                    where: { id: plain.id },
                    data: { personaKey: other.personaKey, personaVersion: other.personaVersion, personaContentHash: other.personaContentHash },
                }),
            ),
        ).toMatch(/IMMUTABLE_AGENT_PROFILE_VERSION/);
    });

    it('holds the mark to all three columns or none, in the catalogue\'s form', async () => {
        const profile = await prisma.agentProfile.findFirstOrThrow({ where: { tenantId: TA, agentId: AGENTS.plain }, select: { id: true } });
        const base = {
            tenantId: TA,
            profileId: profile.id,
            instructions: 'x',
            instructionsHash: 'b'.repeat(64),
            toolNames: ['list_risks'],
            skillRefs: [],
            modelTier: 'balanced',
            effort: 'medium',
            maxTurns: 1,
            outputKind: 'ANSWER_ONLY' as const,
            allowedTriggers: ['ASK'],
            authoredByUserId: USERS.authorA,
        };
        const hash = 'a'.repeat(64);
        const attempts = [
            { version: 90, personaKey: 'risk-analysis' },
            { version: 91, personaContentHash: hash },
            { version: 92, personaKey: 'risk-analysis', personaVersion: 1 },
            { version: 96, personaVersion: 1 },
            { version: 97, personaVersion: 1, personaContentHash: hash },
            { version: 98, personaKey: 'risk-analysis', personaContentHash: hash },
            { version: 93, personaKey: 'Risk Analysis', personaVersion: 1, personaContentHash: hash },
            { version: 94, personaKey: 'risk-analysis', personaVersion: 0, personaContentHash: hash },
            { version: 95, personaKey: 'risk-analysis', personaVersion: 1, personaContentHash: 'not-a-hash' },
        ];
        for (const a of attempts) {
            expect(await dbError(prisma.agentProfileVersion.create({ data: { ...base, ...a } }))).toMatch(/AgentProfileVersion_persona_mark_shape/);
        }
    });

    it('refuses another tenant the marked profile, to read or to edit', async () => {
        const before = await markOf(AGENTS.adopted);
        expect(await refusalOf(getAgentProfile(authorB(), AGENTS.adopted))).toBe('AGENT_NOT_FOUND');
        expect(await refusalOf(createAgentProfileVersion(authorB(), AGENTS.adopted, personaInput('risk-analysis')))).toBe('AGENT_NOT_FOUND');
        expect(await markOf(AGENTS.adopted)).toEqual(before);
        await createAgentProfile(authorB(), AGENTS.b, PLAIN);
        expect((await getAgentProfile(authorB(), AGENTS.b)).versions.map((v) => v.persona)).toEqual([null]);
    });
});
