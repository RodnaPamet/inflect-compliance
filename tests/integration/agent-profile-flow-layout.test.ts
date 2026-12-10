/**
 * WHERE AN AGENT FLOW'S BOXES SIT, through the real usecase and database
 * (Phase 3.2 of `docs/ai-architecture/langflow.md`; owner decisions
 * 2026-12-10: one record per profile, the editor's key, audited).
 *
 * What this file proves:
 *   - a saved layout reads back, and saving it creates no profile version;
 *   - each change writes one audit row naming the count of boxes and no
 *     position; a save identical to the stored layout writes nothing;
 *   - only a holder of `admin.agent_registry` saves or reads one;
 *   - the value is a map of step key to `{ x, y }` and nothing else;
 *   - another tenant can neither read nor write it, by the usecase or by RLS;
 *   - a retired agent's layout is not changed.
 */
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => (key === 'AGENT_PROFILES' ? '1' : Reflect.get(target, key)),
        }),
    };
});

import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { approveAgentProfileVersion, createAgentProfile, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import { getAgentFlowLayout, saveAgentFlowLayout } from '@/app-layer/usecases/agent-profile-flow-layout';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `afl-${randomUUID().slice(0, 8)}`;
const TA = `ta-${SUITE}`;
const TB = `tb-${SUITE}`;
const USERS = {
    author: `ua-author-${SUITE}`,
    reviewer: `ua-reviewer-${SUITE}`,
    editor: `ua-editor-${SUITE}`,
    authorB: `ub-author-${SUITE}`,
};
const AGENTS = { a: `ag-a-${SUITE}`, retired: `ag-r-${SUITE}`, b: `ag-b-${SUITE}` };

const ctx = (tenantId: string, role: Role, userId: string): RequestContext =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId });
const author = () => ctx(TA, 'OWNER', USERS.author);
const reviewer = () => ctx(TA, 'ADMIN', USERS.reviewer);
const editor = () => ctx(TA, 'EDITOR', USERS.editor);
const authorB = () => ctx(TB, 'OWNER', USERS.authorB);

const VERSION: AgentProfileVersionInput = {
    instructions: 'Summarise the open risks for the weekly review.',
    skillRefs: [],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 10,
    outputKind: 'ANSWER_ONLY',
    allowedTriggers: ['TEST_RUN', 'ASK'],
    toolNames: ['list_risks'],
} as AgentProfileVersionInput;

async function cleanup(): Promise<void> {
    const tenants = [TA, TB];
    await prisma.agentProfileFlowLayout.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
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

const layoutRows = (tenantId: string) =>
    prisma.auditLog.findMany({
        where: { tenantId, action: 'AGENT_PROFILE_FLOW_LAYOUT_SAVED' },
        select: { detailsJson: true, details: true },
        orderBy: { createdAt: 'asc' },
    });

describeFn('where an agent flow’s boxes sit (real DB)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        const member = async (tenantId: string, id: string, role: Role) => {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({ data: { tenantId, userId: id, role, status: 'ACTIVE' } });
        };
        await member(TA, USERS.author, 'OWNER');
        await member(TA, USERS.reviewer, 'ADMIN');
        await member(TA, USERS.editor, 'EDITOR');
        await member(TB, USERS.authorB, 'OWNER');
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
            await prisma.registeredAgentTool.create({ data: { tenantId, agentId: id, toolName: 'list_risks', grantedByUserId: owner } });
        };
        await agent(TA, AGENTS.a, USERS.author);
        await agent(TA, AGENTS.retired, USERS.author);
        await agent(TB, AGENTS.b, USERS.authorB);
        for (const id of [AGENTS.a, AGENTS.retired]) {
            const created = await createAgentProfile(author(), id, VERSION);
            await submitAgentProfileVersion(author(), id, 1);
            await approveAgentProfileVersion(reviewer(), id, 1, { instructionsHash: created.instructionsHash });
        }
        await createAgentProfile(authorB(), AGENTS.b, VERSION);
        await prisma.registeredAgent.update({ where: { id: AGENTS.retired }, data: { status: 'RETIRED' } });
    });

    afterAll(async () => {
        await cleanup();
        await prisma.$disconnect();
    });

    it('a saved layout reads back, and saving it creates no version', async () => {
        const before = await prisma.agentProfileVersion.count({ where: { tenantId: TA } });
        expect(await getAgentFlowLayout(author(), AGENTS.a)).toEqual({});
        const layout = { risks: { x: 40, y: 120 }, answer: { x: 420.5, y: -30 } };
        expect(await saveAgentFlowLayout(author(), AGENTS.a, layout)).toEqual({ changed: true, boxes: 2 });
        expect(await getAgentFlowLayout(reviewer(), AGENTS.a)).toEqual(layout);
        expect(await prisma.agentProfileVersion.count({ where: { tenantId: TA } })).toBe(before);
    });

    it('each change is audited with the number of boxes and no position; an identical save writes nothing', async () => {
        const start = (await layoutRows(TA)).length;
        const layout = { risks: { x: 77, y: 88 } };
        await saveAgentFlowLayout(author(), AGENTS.a, layout);
        const rows = await layoutRows(TA);
        expect(rows).toHaveLength(start + 1);
        const last = rows[rows.length - 1];
        expect(JSON.stringify(last.detailsJson)).toContain('"boxes":1');
        // The coordinates as numbers, never as digits inside a random id
        // (an agent id ending in "77" once failed this as a substring).
        const POSITION = /(?<![\w-])(77|88)(?![\w-])/;
        expect(JSON.stringify(last.detailsJson)).not.toMatch(/"(x|y)":/);
        expect(JSON.stringify(last.detailsJson)).not.toMatch(POSITION);
        expect(last.details ?? '').not.toMatch(POSITION);

        expect(await saveAgentFlowLayout(author(), AGENTS.a, { risks: { x: 77, y: 88 } })).toEqual({ changed: false, boxes: 1 });
        expect(await layoutRows(TA)).toHaveLength(start + 1);
    });

    it('a person without the register key reads and saves nothing', async () => {
        await expect(saveAgentFlowLayout(editor(), AGENTS.a, { risks: { x: 1, y: 1 } })).rejects.toMatchObject({ status: 403 });
        await expect(getAgentFlowLayout(editor(), AGENTS.a)).rejects.toMatchObject({ status: 403 });
        expect(await getAgentFlowLayout(author(), AGENTS.a)).toEqual({ risks: { x: 77, y: 88 } });
    });

    it('a layout is step keys to positions and nothing else', async () => {
        const refused = [
            { 'Not A Key': { x: 1, y: 1 } },
            { risks: { x: 1, y: 1, label: 'Gather' } },
            { risks: { x: 1 } },
            { risks: { x: 1e9, y: 1 } },
            Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`s${i}`, { x: i, y: i }])),
        ];
        for (const value of refused) {
            await expect(saveAgentFlowLayout(author(), AGENTS.a, value)).rejects.toBeTruthy();
        }
        expect(await getAgentFlowLayout(author(), AGENTS.a)).toEqual({ risks: { x: 77, y: 88 } });
    });

    it('another tenant reaches neither the layout nor, through RLS, its row', async () => {
        await expect(getAgentFlowLayout(authorB(), AGENTS.a)).rejects.toMatchObject({ status: 404 });
        await expect(saveAgentFlowLayout(authorB(), AGENTS.a, { risks: { x: 5, y: 5 } })).rejects.toMatchObject({ status: 404 });
        const seen = await runInTenantContext(authorB(), (db) =>
            db.agentProfileFlowLayout.findMany({ where: {}, select: { tenantId: true }, take: 10 }),
        );
        expect(seen.filter((r) => r.tenantId === TA)).toEqual([]);
        // Tenant B's own layout is its own.
        await saveAgentFlowLayout(authorB(), AGENTS.b, { risks: { x: 5, y: 5 } });
        expect(await getAgentFlowLayout(authorB(), AGENTS.b)).toEqual({ risks: { x: 5, y: 5 } });
        expect(await getAgentFlowLayout(author(), AGENTS.a)).toEqual({ risks: { x: 77, y: 88 } });
    });

    it('a retired agent’s layout is not changed', async () => {
        await expect(saveAgentFlowLayout(author(), AGENTS.retired, { risks: { x: 1, y: 1 } })).rejects.toMatchObject({
            status: 409,
        });
        expect(await prisma.agentProfileFlowLayout.count({ where: { tenantId: TA, profile: { agentId: AGENTS.retired } } })).toBe(0);
    });
});
