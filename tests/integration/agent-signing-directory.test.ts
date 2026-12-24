/**
 * WHERE AN AGENT PUBLISHES ITS SIGNING KEYS (Agent Pay 2.4), on real rows.
 *
 *   1. WIRED: the daily check is scheduled at its stated minute, one attempt,
 *      registered.
 *   2. RECORDED BY THE REGISTER KEY, read by the inventory key, never for a
 *      retired agent (usecase AND trigger), and only a site's https address.
 *   3. THE READ HOLDS NO TRANSACTION, and its result is written only while the
 *      row still names the address that was read and no later read is recorded.
 *   4. THE FINDING opens at once on a broken directory, after two failed DAILY
 *      checks on a silent one, and only for an agent that holds a live spending
 *      authority. It closes on a valid read or a person's withdrawal of the last
 *      envelope, and on nothing else: not on clearing or changing the address,
 *      not on an envelope that expired.
 *   5. THE DATABASE holds the shapes below the usecase (CHECKs).
 *   6. ISOLATION: one tenant never reaches another's directory (RLS and usecase).
 *   7. THE SWEEP visits live workspaces and agents in service only, reads one
 *      address once, and records its run.
 *
 * No test here touches the network: the reader is replaced by `answer`.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';

import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { runInTenantContext } from '@/lib/db-context';
import {
    SIGNING_DIRECTORY_CHECK_AUTOMATION_KEY,
    SIGNING_DIRECTORY_FINDING_SOURCE_KIND,
    SIGNING_DIRECTORY_OUTCOMES,
} from '@/lib/agentic/signing-directory';
import type { DirectoryFetchResult } from '@/lib/web-bot-auth/directory-reader';
import {
    declareAgentSpendingAuthority,
    withdrawAgentSpendingAuthority,
    withdrawSpendingAuthorityForRecertificationInTx,
} from '@/app-layer/usecases/agent-spending-authority';
import {
    checkAgentSigningDirectory,
    clearAgentSigningDirectory,
    getAgentSigningDirectory,
    recordSigningDirectoryReading,
    setAgentSigningDirectory,
} from '@/app-layer/usecases/agent-signing-directory';
import { runSigningDirectoryCheck } from '@/app-layer/usecases/agent-signing-directory-check';
import { runSigningDirectoryCheckSweep } from '@/app-layer/jobs/agent-signing-directory-check';
import { SCHEDULED_JOBS } from '@/app-layer/jobs/schedules';
import { JOB_DEFAULTS } from '@/app-layer/jobs/types';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { recordSigningDirectoryCheck } from '@/lib/observability/integration-metrics';
import type { RequestContext } from '@/app-layer/types';

const answer = jest.fn<Promise<DirectoryFetchResult>, [string]>();
jest.mock('@/lib/web-bot-auth/directory-reader', () => ({
    ...jest.requireActual('@/lib/web-bot-auth/directory-reader'),
    fetchKeyDirectory: (url: string) => answer(url),
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    ...jest.requireActual('@/lib/observability/integration-metrics'),
    recordSigningDirectoryCheck: jest.fn(),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const T1 = 'sign-dir-one';
const T2 = 'sign-dir-two';
const T3 = 'sign-dir-deleted';
const TENANTS = [T1, T2, T3];

type Person = 'owner' | 'admin' | 'auditor' | 'reader';
const PEOPLE: Person[] = ['owner', 'admin', 'auditor', 'reader'];
const ROLE: Record<Person, Role> = { owner: Role.OWNER, admin: Role.ADMIN, auditor: Role.AUDITOR, reader: Role.READER };

const users: Record<string, Record<Person, string>> = {};
const contexts: Record<string, Record<Person, RequestContext>> = {};
const emailOf = (tenantId: string, who: Person) => `${who}@${tenantId}.test`;
const as = (tenantId: string, who: Person) => contexts[tenantId][who];

const DAY = 86_400_000;
const KEY_A = 'A'.repeat(43);
const KEY_B = 'B'.repeat(43);
const SITE = 'https://agent.example';
const directoryOf = (site: string) => `${site}/.well-known/http-message-signatures-directory`;

type Keys = Extract<DirectoryFetchResult, { ok: true }>['keys'];
const valid = (...ids: string[]): DirectoryFetchResult => ({
    ok: true,
    keys: new Map(ids.map((id) => [id, { kty: 'OKP', crv: 'Ed25519', x: id }])) as unknown as Keys,
});
const VALID = valid(KEY_A);
const BROKEN: DirectoryFetchResult = { ok: false, reason: 'malformed' };
const SILENT: DirectoryFetchResult = { ok: false, reason: 'timeout' };

let seq = 0;
async function makeAgent(tenantId: string, status: 'ACTIVE' | 'RETIRED' = 'ACTIVE') {
    seq += 1;
    const ownerUserId = users[tenantId].admin;
    const sys = await prisma.aiSystem.create({ data: { tenantId, name: `buyer host ${seq}`, ownerUserId, riskTier: 'MINIMAL' } });
    return prisma.registeredAgent.create({
        data: {
            tenantId,
            aiSystemId: sys.id,
            name: `buying agent ${seq}`,
            autonomyLevel: 1,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId,
            status,
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
}

/** Declared, and so live: neither withdrawn nor expired for `days` days. */
const declare = (tenantId: string, agentId: string, rail: 'AGENT_PAY_TOKEN' | 'AP4M' = 'AGENT_PAY_TOKEN', days = 30) =>
    declareAgentSpendingAuthority(as(tenantId, 'admin'), agentId, {
        rail,
        perTransactionLimitMinor: 5_000,
        periodBudgetMinor: 50_000,
        budgetPeriod: 'MONTH',
        currency: 'EUR',
        merchantDomains: ['shop.example.com'],
        merchantCategoryCodes: [],
        expiresAt: new Date(Date.now() + days * DAY).toISOString(),
        consentedByUserId: users[tenantId].reader,
        tokenRequestor: 'Example Agent Platform',
        tokenReference: 'REF-1',
    });

const setDirectory = (tenantId: string, agentId: string, site = SITE) =>
    setAgentSigningDirectory(as(tenantId, 'admin'), agentId, { directoryUrl: site });

/** The daily check, `days` days from now. */
const daily = (tenantId: string, days = 0) =>
    runSigningDirectoryCheck({ tenantId, now: new Date(Date.now() + days * DAY) });

const rowOf = (agentId: string) => prisma.agentSigningDirectory.findFirst({ where: { agentId } });
const findingsOf = (agentId: string) =>
    prisma.finding.findMany({ where: { sourceKind: SIGNING_DIRECTORY_FINDING_SOURCE_KIND, sourceRef: agentId } });
const statusesOf = async (agentId: string) => (await findingsOf(agentId)).map((f) => f.status);
const auditOf = (tenantId: string, action: string) =>
    prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });

async function reasonOf(p: Promise<unknown>): Promise<string | number | undefined> {
    const err = await p.then(
        () => null,
        (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    const e = err as { details?: { reason?: string }; status?: number };
    return e.details?.reason ?? e.status;
}

async function clearAgents(tenantId: string) {
    const t = { tenantId };
    await prisma.integrationExecution.deleteMany({ where: t });
    await prisma.notification.deleteMany({ where: t });
    await prisma.notificationOutbox.deleteMany({ where: t });
    await prisma.task.deleteMany({ where: t });
    await prisma.finding.deleteMany({ where: t });
    await prisma.agentSpendingAuthority.deleteMany({ where: t });
    await prisma.agentSigningDirectory.deleteMany({ where: t });
    await prisma.aiSystemRequirementLink.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, [tenantId]);
}

async function clearOwnRows(): Promise<void> {
    for (const tenantId of TENANTS) await clearAgents(tenantId);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({
        where: {
            OR: [
                { emailHash: { in: TENANTS.flatMap((tn) => PEOPLE.map((p) => hashForLookup(emailOf(tn, p)))) } },
                { id: { in: TENANTS.map((tn) => `sys_${tn}`) } },
            ],
        },
    });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

beforeAll(async () => {
    await resetDatabase(prisma);
    await clearOwnRows();
    for (const tenantId of TENANTS) {
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
        users[tenantId] = {} as Record<Person, string>;
        contexts[tenantId] = {} as Record<Person, RequestContext>;
        for (const who of PEOPLE) {
            const email = emailOf(tenantId, who);
            const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
            users[tenantId][who] = user.id;
            await prisma.tenantMembership.create({
                data: { tenantId, userId: user.id, role: ROLE[who], status: MembershipStatus.ACTIVE },
            });
        }
        for (const who of PEOPLE) {
            const resolved = await resolveTenantContext({ tenantId }, users[tenantId][who]);
            contexts[tenantId][who] = makeRequestContext(resolved.role, {
                tenantId,
                tenantSlug: tenantId,
                userId: users[tenantId][who],
                permissions: resolved.permissions,
                appPermissions: resolved.appPermissions,
            });
        }
    }
});

beforeEach(async () => {
    answer.mockReset();
    answer.mockImplementation(async () => VALID);
    jest.mocked(recordSigningDirectoryCheck).mockClear();
    for (const tenantId of TENANTS) await clearAgents(tenantId);
});

afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

describe('1. wired', () => {
    it('is scheduled daily at 06:19 UTC with one attempt, and registered', () => {
        expect(SCHEDULED_JOBS.find((j) => j.name === 'agent-signing-directory-check')?.pattern).toBe('19 6 * * *');
        expect(JOB_DEFAULTS['agent-signing-directory-check'].attempts).toBe(1);
        expect(executorRegistry.has('agent-signing-directory-check')).toBe(true);
    });
});

describe('2. recording a directory', () => {
    it('stores the well-known address, reads it at once, and says which keys it held', async () => {
        const agent = await makeAgent(T1);
        answer.mockImplementation(async () => valid(KEY_B, KEY_A));

        const state = await setDirectory(T1, agent.id, `${SITE}/`);

        expect(answer.mock.calls).toEqual([[directoryOf(SITE)]]);
        expect(state.directory).toMatchObject({
            origin: SITE,
            outcome: 'VALID',
            keyIds: [KEY_A, KEY_B],
            setByUserId: users[T1].admin,
        });
        expect(state.directory?.lastValidAt).toBe(state.directory?.lastCheckedAt);
        expect(state.holdsSpendingAuthority).toBe(false);

        const [set] = await auditOf(T1, 'AGENT_SIGNING_DIRECTORY_SET');
        expect(set.detailsJson).toMatchObject({ operation: 'create', after: { agentId: agent.id, origin: SITE } });
        const [changed] = await auditOf(T1, 'AGENT_SIGNING_DIRECTORY_VALIDITY_CHANGED');
        expect(changed.detailsJson).toMatchObject({ fromStatus: 'NOT_CHECKED', toStatus: 'VALID', after: { keyCount: 2 } });
    });

    it.each(['http://agent.example', 'https://agent.example:8443', 'https://user:pw@agent.example', 'https://agent.example/keys', 'https://agent.example/?key=1', 'https://127.0.0.1', 'agent'])(
        'refuses %s by name, and neither reads nor stores it',
        async (directoryUrl) => {
            const agent = await makeAgent(T1);
            expect(await reasonOf(setAgentSigningDirectory(as(T1, 'admin'), agent.id, { directoryUrl }))).toBe('DIRECTORY_URL_INVALID');
            expect(answer).not.toHaveBeenCalled();
            expect(await rowOf(agent.id)).toBeNull();
        },
    );

    it('saving the address already on record reads it again and keeps who recorded it', async () => {
        const agent = await makeAgent(T1);
        await setDirectory(T1, agent.id);
        const state = await setAgentSigningDirectory(as(T1, 'owner'), agent.id, { directoryUrl: SITE });
        expect(state.directory?.setByUserId).toBe(users[T1].admin);
        expect(answer).toHaveBeenCalledTimes(2);
        expect(await auditOf(T1, 'AGENT_SIGNING_DIRECTORY_SET')).toHaveLength(1);
    });

    it('changing the address drops what the old directory held', async () => {
        const agent = await makeAgent(T1);
        await setDirectory(T1, agent.id);
        answer.mockImplementation(async () => SILENT);
        const state = await setDirectory(T1, agent.id, 'https://other.example');
        expect(state.directory).toMatchObject({ origin: 'https://other.example', outcome: 'TIMEOUT', lastValidAt: null, keyIds: [] });
    });

    it('a later failure keeps the last valid read and its keys', async () => {
        const agent = await makeAgent(T1);
        const before = await setDirectory(T1, agent.id);
        answer.mockImplementation(async () => ({ ok: false, reason: 'http_error', status: 404 }));
        const after = await checkAgentSigningDirectory(as(T1, 'admin'), agent.id);
        expect(after.directory).toMatchObject({
            outcome: 'HTTP_ERROR',
            httpStatus: 404,
            keyIds: [KEY_A],
            lastValidAt: before.directory?.lastValidAt,
        });
    });

    it('an auditor reads it and is told they may not write; a reader is refused the read', async () => {
        const agent = await makeAgent(T1);
        await setDirectory(T1, agent.id);
        const state = await getAgentSigningDirectory(as(T1, 'auditor'), agent.id);
        expect(state.directory?.origin).toBe(SITE);
        expect(state.viewerMayWrite).toBe(false);
        expect((await getAgentSigningDirectory(as(T1, 'admin'), agent.id)).viewerMayWrite).toBe(true);
        expect(await reasonOf(getAgentSigningDirectory(as(T1, 'reader'), agent.id))).toBe(403);
    });

    it.each<Person>(['auditor', 'reader'])('a %s records, checks and clears nothing', async (who) => {
        const agent = await makeAgent(T1);
        await setDirectory(T1, agent.id);
        answer.mockClear();
        const ctx = as(T1, who);
        expect(await reasonOf(setAgentSigningDirectory(ctx, agent.id, { directoryUrl: 'https://other.example' }))).toBe(403);
        expect(await reasonOf(checkAgentSigningDirectory(ctx, agent.id))).toBe(403);
        expect(await reasonOf(clearAgentSigningDirectory(ctx, agent.id))).toBe(403);
        expect(answer).not.toHaveBeenCalled();
        expect((await rowOf(agent.id))?.directoryUrl).toBe(directoryOf(SITE));
    });

    it('a retired agent takes no record, no check and no clear, and the database refuses a writer that skips the usecase', async () => {
        const agent = await makeAgent(T1);
        await setDirectory(T1, agent.id);
        const other = await makeAgent(T1, 'RETIRED');
        await prisma.registeredAgent.update({ where: { id: agent.id }, data: { status: 'RETIRED' } });

        expect(await reasonOf(setDirectory(T1, agent.id, 'https://other.example'))).toBe('AGENT_RETIRED');
        expect(await reasonOf(checkAgentSigningDirectory(as(T1, 'admin'), agent.id))).toBe('AGENT_RETIRED');
        expect(await reasonOf(clearAgentSigningDirectory(as(T1, 'admin'), agent.id))).toBe('AGENT_RETIRED');
        expect((await getAgentSigningDirectory(as(T1, 'admin'), agent.id)).viewerMayWrite).toBe(false);
        await expect(
            prisma.agentSigningDirectory.create({
                data: { tenantId: T1, agentId: other.id, directoryUrl: directoryOf(SITE), setByUserId: users[T1].admin, setAt: new Date(), keyIds: [] },
            }),
        ).rejects.toThrow(/AGENT_RETIRED/);
    });

    it('clearing goes back to "not recorded", and a second clear says so', async () => {
        const agent = await makeAgent(T1);
        await setDirectory(T1, agent.id);
        const state = await clearAgentSigningDirectory(as(T1, 'admin'), agent.id);
        expect(state.directory).toBeNull();
        const [cleared] = await auditOf(T1, 'AGENT_SIGNING_DIRECTORY_CLEARED');
        expect(cleared.detailsJson).toMatchObject({ before: { agentId: agent.id, origin: SITE } });
        expect(await reasonOf(clearAgentSigningDirectory(as(T1, 'admin'), agent.id))).toBe('DIRECTORY_NOT_RECORDED');
        expect(await reasonOf(checkAgentSigningDirectory(as(T1, 'admin'), agent.id))).toBe('DIRECTORY_NOT_RECORDED');
    });
});

describe('3. the read holds nothing and is written conditionally', () => {
    it('holds no transaction open while the directory answers', async () => {
        const agent = await makeAgent(T1);
        const open: number[] = [];
        answer.mockImplementation(async () => {
            const [row] = await prisma.$queryRaw<Array<{ n: number }>>`
                SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND state LIKE 'idle in transaction%'`;
            open.push(row.n);
            return VALID;
        });
        await setDirectory(T1, agent.id);
        await checkAgentSigningDirectory(as(T1, 'admin'), agent.id);
        await daily(T1);
        expect(open).toEqual([0, 0, 0]);
    });

    it('drops an answer about an address that was changed while it was read', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        await setDirectory(T1, agent.id);
        answer.mockImplementation(async (url) => {
            if (url !== directoryOf(SITE)) return VALID;
            await setDirectory(T1, agent.id, 'https://other.example');
            return BROKEN;
        });

        const state = await checkAgentSigningDirectory(as(T1, 'admin'), agent.id);

        expect(state.directory).toMatchObject({ origin: 'https://other.example', outcome: 'VALID' });
        expect(await findingsOf(agent.id)).toEqual([]);
    });

    it('drops an answer about the old address that lands before the new one was first read', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        await setDirectory(T1, agent.id);
        let late: unknown;
        answer.mockImplementation(async () => {
            // The new address is on record and has no read yet, so no time on the
            // row tells the two apart: only the address does.
            late = await recordSigningDirectoryReading(as(T1, 'admin'), {
                agentId: agent.id,
                directoryUrl: directoryOf(SITE),
                startedAt: new Date(),
                reading: { outcome: 'MALFORMED', httpStatus: null, keyIds: [] },
                dailyCheckOn: null,
            });
            return VALID;
        });

        await setDirectory(T1, agent.id, 'https://other.example');

        expect(late).toEqual({ recorded: false });
        expect(await findingsOf(agent.id)).toEqual([]);
    });

    it('drops an answer about an address that was cleared while it was read', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        await setDirectory(T1, agent.id);
        answer.mockImplementation(async () => {
            await clearAgentSigningDirectory(as(T1, 'admin'), agent.id);
            return BROKEN;
        });
        const result = await daily(T1);
        expect(result).toMatchObject({ status: 'PASSED', checked: 0, superseded: 1, opened: 0 });
        expect(await rowOf(agent.id)).toBeNull();
        expect(await findingsOf(agent.id)).toEqual([]);
    });

    it('never writes an earlier read over a later one', async () => {
        const agent = await makeAgent(T1);
        await setDirectory(T1, agent.id);
        const recorded = await recordSigningDirectoryReading(as(T1, 'admin'), {
            agentId: agent.id,
            directoryUrl: directoryOf(SITE),
            startedAt: new Date(Date.now() - DAY),
            reading: { outcome: 'MALFORMED', httpStatus: null, keyIds: [] },
            dailyCheckOn: null,
        });
        expect(recorded).toEqual({ recorded: false });
        expect((await rowOf(agent.id))?.lastOutcome).toBe('VALID');
    });
});

describe('4. the finding', () => {
    it('opens at once when a spending agent directory is broken, once, for the agent owner', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        answer.mockImplementation(async () => BROKEN);
        await setDirectory(T1, agent.id);
        await checkAgentSigningDirectory(as(T1, 'admin'), agent.id);

        const findings = await runInTenantContext(as(T1, 'admin'), (db) =>
            db.finding.findMany({ where: { sourceKind: SIGNING_DIRECTORY_FINDING_SOURCE_KIND }, take: 5 }),
        );
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
            status: 'OPEN',
            severity: 'HIGH',
            type: 'NONCONFORMITY',
            sourceRef: agent.id,
            assigneeUserId: agent.ownerUserId,
        });
        expect(findings[0].title).toContain(agent.name);
        expect(findings[0].description).toContain(SITE);
        expect(findings[0].description).not.toContain('/.well-known/');
        const raised = await auditOf(T1, 'AGENT_SIGNING_DIRECTORY_FINDING_RAISED');
        expect(raised.map((r) => r.detailsJson)).toEqual([expect.objectContaining({ reason: 'MALFORMED', after: { agentId: agent.id } })]);
    });

    it('raises nothing about an agent with no authority, a withdrawn one or an expired one', async () => {
        const [none, withdrawn, expired] = [await makeAgent(T1), await makeAgent(T1), await makeAgent(T1)];
        await declare(T1, withdrawn.id);
        await withdrawAgentSpendingAuthority(as(T1, 'admin'), withdrawn.id, 'AGENT_PAY_TOKEN');
        await declare(T1, expired.id, 'AGENT_PAY_TOKEN', 2);
        for (const a of [none, withdrawn, expired]) await setDirectory(T1, a.id);
        answer.mockImplementation(async () => BROKEN);

        const result = await daily(T1, 5);

        expect(result).toMatchObject({ checked: 3, byOutcome: { MALFORMED: 3 }, opened: 0 });
        expect(await prisma.finding.count({ where: { tenantId: T1, sourceKind: SIGNING_DIRECTORY_FINDING_SOURCE_KIND } })).toBe(0);
    });

    it('raises nothing about a spending agent whose directory nobody recorded', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        expect(await daily(T1)).toMatchObject({ status: 'NOT_APPLICABLE', checked: 0 });
        expect(await findingsOf(agent.id)).toEqual([]);
        expect(await getAgentSigningDirectory(as(T1, 'admin'), agent.id)).toMatchObject({ directory: null, holdsSpendingAuthority: true });
    });

    it('waits for a second failed DAILY check when nobody answers, and a person clicking is not a day', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        answer.mockImplementation(async () => SILENT);
        await setDirectory(T1, agent.id);
        await daily(T1);
        for (let i = 0; i < 3; i += 1) await checkAgentSigningDirectory(as(T1, 'admin'), agent.id);
        // The job delivered twice on one day reads nothing the second time.
        expect(await daily(T1)).toMatchObject({ status: 'NOT_APPLICABLE' });
        expect(await findingsOf(agent.id)).toEqual([]);

        expect(await daily(T1, 1)).toMatchObject({ opened: 1 });
        expect(await statusesOf(agent.id)).toEqual(['OPEN']);
    });

    it('a day that answers starts the count again', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        const days = [SILENT, VALID, SILENT, SILENT];
        await setDirectory(T1, agent.id);
        const opened: number[] = [];
        for (const [i, result] of days.entries()) {
            answer.mockImplementation(async () => result);
            opened.push((await daily(T1, i)).opened);
        }
        expect(opened).toEqual([0, 0, 0, 1]);
    });

    it('closes on a valid read, and a directory that breaks again reopens the same finding', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        answer.mockImplementation(async () => BROKEN);
        await setDirectory(T1, agent.id);
        const [opened] = await findingsOf(agent.id);

        answer.mockImplementation(async () => VALID);
        await checkAgentSigningDirectory(as(T1, 'admin'), agent.id);
        const [closed] = await findingsOf(agent.id);
        expect(closed).toMatchObject({ id: opened.id, status: 'CLOSED' });
        expect(closed.verifiedAt).not.toBeNull();

        answer.mockImplementation(async () => BROKEN);
        await checkAgentSigningDirectory(as(T1, 'admin'), agent.id);
        expect((await findingsOf(agent.id)).map((f) => [f.id, f.status])).toEqual([[opened.id, 'OPEN']]);
        expect(await auditOf(T1, 'AGENT_SIGNING_DIRECTORY_FINDING_CLOSED')).toHaveLength(1);
        expect(await auditOf(T1, 'AGENT_SIGNING_DIRECTORY_FINDING_REOPENED')).toHaveLength(1);
    });

    it('is held by clearing and by changing the address, until a valid read of the new one', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id);
        answer.mockImplementation(async () => BROKEN);
        await setDirectory(T1, agent.id);

        await clearAgentSigningDirectory(as(T1, 'admin'), agent.id);
        expect(await statusesOf(agent.id)).toEqual(['OPEN']);
        answer.mockImplementation(async () => SILENT);
        await setDirectory(T1, agent.id, 'https://other.example');
        expect(await statusesOf(agent.id)).toEqual(['OPEN']);

        answer.mockImplementation(async () => VALID);
        await checkAgentSigningDirectory(as(T1, 'admin'), agent.id);
        expect(await statusesOf(agent.id)).toEqual(['CLOSED']);
    });

    it('is held when the authority merely expires', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id, 'AGENT_PAY_TOKEN', 2);
        answer.mockImplementation(async () => BROKEN);
        await setDirectory(T1, agent.id);
        await daily(T1, 5);
        expect(await statusesOf(agent.id)).toEqual(['OPEN']);
    });

    it('ends when a person withdraws the LAST live envelope, and not before', async () => {
        const agent = await makeAgent(T1);
        await declare(T1, agent.id, 'AGENT_PAY_TOKEN');
        await declare(T1, agent.id, 'AP4M');
        answer.mockImplementation(async () => BROKEN);
        await setDirectory(T1, agent.id);

        await withdrawAgentSpendingAuthority(as(T1, 'admin'), agent.id, 'AP4M');
        expect(await statusesOf(agent.id)).toEqual(['OPEN']);
        await withdrawAgentSpendingAuthority(as(T1, 'admin'), agent.id, 'AGENT_PAY_TOKEN');
        expect(await statusesOf(agent.id)).toEqual(['CLOSED']);
        const closed = await auditOf(T1, 'AGENT_SIGNING_DIRECTORY_FINDING_CLOSED');
        expect(closed.map((r) => r.detailsJson)).toEqual([expect.objectContaining({ reason: 'SPENDING_AUTHORITY_WITHDRAWN' })]);
    });

    it('ends when a recertification withdraws the last live envelope', async () => {
        const agent = await makeAgent(T1);
        const { authority } = await declare(T1, agent.id);
        answer.mockImplementation(async () => BROKEN);
        await setDirectory(T1, agent.id);
        await runInTenantContext(as(T1, 'admin'), (db) =>
            withdrawSpendingAuthorityForRecertificationInTx(db, as(T1, 'admin'), {
                agentId: agent.id,
                rail: 'AGENT_PAY_TOKEN',
                declaredAt: new Date(authority.declaredAt),
                accessReviewId: 'campaign-1',
                accessReviewName: 'Quarterly agents',
            }),
        );
        expect(await statusesOf(agent.id)).toEqual(['CLOSED']);
    });
});

describe('5. what the database refuses below the usecase', () => {
    const base = () => ({
        tenantId: T1,
        directoryUrl: directoryOf(SITE),
        setByUserId: users[T1].admin,
        setAt: new Date(),
        keyIds: [] as string[],
    });

    it('takes every outcome a read can have', async () => {
        for (const lastOutcome of SIGNING_DIRECTORY_OUTCOMES) {
            const { id: agentId } = await makeAgent(T1);
            const at = new Date();
            await prisma.agentSigningDirectory.create({
                data: {
                    ...base(),
                    agentId,
                    lastOutcome,
                    lastCheckedAt: at,
                    ...(lastOutcome === 'VALID' ? { lastValidAt: at, keyIds: [KEY_A] } : {}),
                    ...(lastOutcome === 'HTTP_ERROR' ? { lastHttpStatus: 500 } : {}),
                },
            });
        }
        expect(await prisma.agentSigningDirectory.count({ where: { tenantId: T1 } })).toBe(SIGNING_DIRECTORY_OUTCOMES.length);
    });

    const at = new Date('2026-12-22T06:19:00.000Z');
    it.each<[string, Record<string, unknown>, RegExp]>([
        ['an address with a query', { directoryUrl: `${directoryOf(SITE)}?token=1` }, /_url_shape/],
        ['an address with a port', { directoryUrl: directoryOf(`${SITE}:8443`) }, /_url_shape/],
        ['an address that is not https', { directoryUrl: directoryOf('http://agent.example') }, /_url_shape/],
        ['an outcome nobody defined', { lastOutcome: 'FINE', lastCheckedAt: at }, /_outcome_known/],
        ['an outcome with no read', { lastOutcome: 'TIMEOUT' }, /_reading_shape/],
        ['a status beside another outcome', { lastOutcome: 'TIMEOUT', lastCheckedAt: at, lastHttpStatus: 500 }, /_reading_shape/],
        ['a valid read with no key', { lastOutcome: 'VALID', lastCheckedAt: at, lastValidAt: at }, /_valid_read_shape/],
        ['a key id that is not a thumbprint', { lastOutcome: 'VALID', lastCheckedAt: at, lastValidAt: at, keyIds: ['short'] }, /_valid_read_shape/],
        ['a valid read that is not the last read', { lastOutcome: 'VALID', lastCheckedAt: at, lastValidAt: new Date(at.getTime() - DAY), keyIds: [KEY_A] }, /_valid_read_shape/],
    ])('refuses %s', async (_what, over, constraint) => {
        const { id: agentId } = await makeAgent(T1);
        await expect(prisma.agentSigningDirectory.create({ data: { ...base(), agentId, ...over } })).rejects.toThrow(constraint);
    });

    it('holds one directory per agent', async () => {
        const { id: agentId } = await makeAgent(T1);
        await prisma.agentSigningDirectory.create({ data: { ...base(), agentId } });
        await expect(
            prisma.agentSigningDirectory.create({ data: { ...base(), agentId, directoryUrl: directoryOf('https://other.example') } }),
        ).rejects.toThrow(/Unique constraint/);
    });
});

describe('6. one tenant never reaches another tenant’s directory', () => {
    it('not to read, record, check, clear, or write a row for', async () => {
        const agent = await makeAgent(T1);
        await setDirectory(T1, agent.id);
        answer.mockClear();
        const intruder = as(T2, 'owner');
        for (const act of [
            getAgentSigningDirectory(intruder, agent.id),
            setAgentSigningDirectory(intruder, agent.id, { directoryUrl: 'https://other.example' }),
            checkAgentSigningDirectory(intruder, agent.id),
            clearAgentSigningDirectory(intruder, agent.id),
        ]) {
            expect(await reasonOf(act)).toBe('AGENT_NOT_FOUND');
        }
        expect(answer).not.toHaveBeenCalled();

        // RLS, not only the usecase's filter.
        expect(await runInTenantContext(intruder, (db) => db.agentSigningDirectory.findMany({ take: 5 }))).toEqual([]);
        expect(await runInTenantContext(intruder, (db) => db.agentSigningDirectory.deleteMany({ where: { agentId: agent.id } }))).toEqual({ count: 0 });
        const other = await makeAgent(T1);
        await expect(
            runInTenantContext(intruder, (db) =>
                db.agentSigningDirectory.create({
                    data: { tenantId: T1, agentId: other.id, directoryUrl: directoryOf(SITE), setByUserId: users[T2].owner, setAt: new Date(), keyIds: [] },
                }),
            ),
        ).rejects.toThrow(/row-level security/);
        expect((await rowOf(agent.id))?.directoryUrl).toBe(directoryOf(SITE));
    });
});

describe('7. the daily sweep', () => {
    const sweep = async (tenantId?: string) =>
        (await runSigningDirectoryCheckSweep(tenantId ? { tenantId } : {}, 'job-1')).filter((r) => TENANTS.includes(r.tenantId));

    it('visits live workspaces and agents in service, reads a shared address once, and records its runs', async () => {
        const [a, b, c, gone, retired] = [await makeAgent(T1), await makeAgent(T1), await makeAgent(T2), await makeAgent(T3), await makeAgent(T1)];
        for (const [t, agent] of [[T1, a], [T1, b], [T2, c], [T3, gone], [T1, retired]] as const) await setDirectory(t, agent.id);
        await prisma.registeredAgent.update({ where: { id: retired.id }, data: { status: 'RETIRED' } });
        await prisma.tenant.update({ where: { id: T3 }, data: { deletedAt: new Date() } });
        const [goneBefore, retiredBefore] = [await rowOf(gone.id), await rowOf(retired.id)];
        answer.mockClear();
        try {
            const results = await sweep();
            expect(results.map((r) => [r.tenantId, r.status, r.checked])).toEqual([
                [T1, 'PASSED', 2],
                [T2, 'PASSED', 1],
            ]);
            expect(answer).toHaveBeenCalledTimes(1);
            expect(await rowOf(gone.id)).toEqual(goneBefore);
            expect(await rowOf(retired.id)).toEqual(retiredBefore);
            // Naming the deleted workspace does not widen the sweep to it.
            expect(await sweep(T3)).toEqual([]);

            const execution = await prisma.integrationExecution.findUniqueOrThrow({ where: { id: results[0].executionId as string } });
            expect(execution).toMatchObject({ automationKey: SIGNING_DIRECTORY_CHECK_AUTOMATION_KEY, status: 'PASSED', jobRunId: 'job-1' });
            expect(execution.resultJson).toMatchObject({ checked: 2, byOutcome: { VALID: 2 } });
            expect(jest.mocked(recordSigningDirectoryCheck).mock.calls.map(([m]) => m)).toContainEqual({
                outcome: 'checked',
                byOutcome: { VALID: 2 },
            });
        } finally {
            await prisma.tenant.update({ where: { id: T3 }, data: { deletedAt: null } });
        }
    });

    it('a directory that cannot be recorded fails the run and does not stop the others', async () => {
        const [bad, good] = [await makeAgent(T1), await makeAgent(T1)];
        await setDirectory(T1, bad.id, 'https://bad.example');
        await setDirectory(T1, good.id);
        answer.mockImplementation(async (url) => {
            if (url === directoryOf('https://bad.example')) throw new Error('the reader broke');
            return VALID;
        });
        const [result] = await sweep(T1);
        expect(result).toMatchObject({ status: 'ERROR', checked: 1, failed: 1 });
        expect((await rowOf(good.id))?.lastDailyCheckOn).not.toBeNull();
        // Not counted as a failed day: nothing was learned about it.
        expect(await rowOf(bad.id)).toMatchObject({ lastDailyCheckOn: null, failedDailyChecks: 0 });
    });
});
