/**
 * THE PM MODULE'S PERMISSION MATRIX: every route and method of the module, as
 * every kind of person who can reach it and as an API key, against a real
 * Postgres (Islestone module HB; Islestone's Hardening H2, its owner decisions
 * 175 and 176, same licensor).
 *
 * The expected side is the hand-written `tests/helpers/pm-permission-table.ts`.
 * Each cell calls the route's own exported handler with the real context
 * builder, module gate and permission door; only the session cookie's decode
 * and the job queue are stood in for. Three things are asked of a cell:
 *
 *   - a person whose role lacks the key gets 403, with exactly one
 *     `AUTHZ_DENIED` audit row naming that key;
 *   - a person whose role holds it is let past the door: no such row, no 401
 *     and no 403;
 *   - nobody gets a 500.
 *
 * The subjects do not exist and the bodies are empty, so past the door the
 * answer is mostly a 400 or a 404. What each act then does, and to whom it says
 * no by the row (another person's comment, an archived project, somebody else's
 * dashboard), is its own area's suite.
 *
 * A guest of a project (8.4f) is refused before the door: what is not on their
 * list is a 403 of the context, `PROJECT_GUEST_SCOPE`, with no such row, and what is
 * on it is let past, whatever level their one project gives them. What they then
 * see of that project, what of another, and what each level may do there is
 * `pm-guest-in-one-project.test.ts`.
 */
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockSessionId = jest.fn(async (): Promise<string | null> => null);
jest.mock('@/lib/security/session-tracker', () => ({ __esModule: true, ...jest.requireActual('@/lib/security/session-tracker'), currentSessionIdOf: () => mockSessionId(), boundSessionOf: async () => ({ userSessionId: await mockSessionId(), sessionVersion: 0 }) }));
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import path from 'node:path';

import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { createApiKey } from '@/app-layer/usecases/api-keys';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { PM_API_KEY_SCOPES } from '@/lib/modules/pm/contract/api-keys';
import { PM_ASSIGNABLE_MODULE_ROLES } from '@/lib/modules/pm/contract/roles';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { isGuestCall, isPublicApiRow, isUsecaseKeyed, MATRIX, MATRIX_PEOPLE, mayPass, type MatrixPerson, type MatrixRow } from '../helpers/pm-permission-table';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

const SUITE = randomUUID().slice(0, 8);
/** Holds PM. */
const A = `pm-mx-a-${SUITE}`;
/** Does not: its owner is an owner of a workspace without the module. */
const WITHOUT = `pm-mx-w-${SUITE}`;
const ORG = `pm-mx-org-${SUITE}`;
/** Every switch open, so that a door is what answers: closed, those routes are a 404 to everyone (their own suites). */
const OPEN: Readonly<Record<string, string>> = {
    MODULE_PREVIEW_PM_TENANTS: A,
    PM_FILES: '1',
    PM_FILE_UPLOAD_STAGING_PATH: '/tmp/pm-permission-matrix',
    PM_IMPORTS: '1',
    PM_IMPORT_JIRA: '1',
    PM_IMPORT_LINEAR: '1',
    PM_CALENDAR_SYNC: '1',
    PM_SLACK: '1',
    PM_SLACK_APP_ID: 'A0MATRIX',
    PM_SLACK_CLIENT_ID: 'matrix.client',
    PM_SLACK_CLIENT_SECRET: 'matrix-client-placeholder', // pragma: allowlist secret — a made-up value that opens the switch
    PM_SLACK_SIGNING_SECRET: 'matrix-signing-placeholder', // pragma: allowlist secret — a made-up value that opens the switch
    APP_URL: 'http://localhost:3000',
};
const saved = Object.fromEntries(Object.keys(OPEN).map((k) => [k, process.env[k]]));
const PEOPLE = Object.keys(MATRIX_PEOPLE) as MatrixPerson[];
const NOWHERE = 'cmatrix000000000000000000';

type Handler = (req: NextRequest, args: { params: Promise<Record<string, string>> }) => Promise<Response>;

interface Answer {
    readonly cell: string;
    readonly requestId: string;
    readonly status: number;
    readonly reason: string;
}

async function callRoute(row: MatrixRow, tenant: string, who: string, headers: Record<string, string> = {}): Promise<Answer> {
    const requestId = `${SUITE}-${randomUUID()}`;
    const names = [...row.route.matchAll(/\[(\w+)\]/g)].map((m) => m[1]!);
    const at = row.route.replaceAll(/\[\w+\]/g, NOWHERE);
    const file = path.join(process.cwd(), 'src/app/api/t/[tenantSlug]/pm', row.route, 'route.ts');
    const handler = ((await import(file)) as Record<string, Handler>)[row.method]!;
    const writes = ['POST', 'PUT', 'PATCH'].includes(row.method);
    const leave = new AbortController();
    const req = new NextRequest(`http://localhost/api/t/${tenant}/pm/${at}`, {
        method: row.method,
        headers: { 'x-request-id': requestId, 'if-match': '"1"', ...(writes ? { 'content-type': 'application/json' } : {}), ...headers },
        signal: leave.signal,
        ...(writes ? { body: '{}' } : {}),
    });
    const res = await handler(req, { params: Promise.resolve({ tenantSlug: tenant, ...Object.fromEntries(names.map((n) => [n, NOWHERE])) }) });
    let reason = '';
    if (res.headers.get('content-type')?.includes('json')) {
        const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; details?: { reason?: string } } | string };
        const error = typeof body.error === 'object' ? body.error : { message: body.error };
        reason = error?.details?.reason ?? [error?.code, error?.message].filter(Boolean).join(': ');
    } else {
        await res.body?.cancel().catch(() => undefined);
    }
    leave.abort();
    return { cell: `${who}: ${row.method} ${row.route}`, requestId, status: res.status, reason };
}

describeFn("every route of the PM module, as everyone who can reach it", () => {
    const users: Record<string, string> = {};
    let orgId = '';
    let projectId = '';
    const session = MATRIX.filter((r) => !isPublicApiRow(r));

    async function person(who: string, tenantId: string, role: Role, moduleRole: string | null): Promise<void> {
        const email = `pm-mx-${who}-${SUITE}@example.com`;
        users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[who]!, role } });
        if (moduleRole) await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[who]!, module: 'PM', role: moduleRole } });
    }
    async function signIn(who: string): Promise<void> {
        const userId = users[who]!;
        const row = await prisma.userSession.create({ data: { sessionId: `${who}-${randomUUID()}`, userId, expiresAt: new Date(Date.now() + 86_400_000) } });
        mockSession.mockResolvedValue({ userId, user: { id: userId } });
        mockSessionId.mockResolvedValue(row.sessionId);
    }
    const ownerCtx = () => {
        const moduleRoles = { PM: 'OWNER' };
        return makeRequestContext('OWNER', { tenantId: A, tenantSlug: A, userId: users.owner!, heldModules: ['PM'], moduleRoles, appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never) });
    };

    /** The door's own refusals, by request: the key each names. */
    async function deniedKeys(answers: readonly Answer[]): Promise<Map<string, string[]>> {
        const rows = await prisma.auditLog.findMany({
            where: { action: 'AUTHZ_DENIED', entity: 'Permission', requestId: { in: answers.map((a) => a.requestId) } },
            select: { requestId: true, entityId: true },
        });
        const out = new Map<string, string[]>();
        for (const r of rows) out.set(r.requestId!, [...(out.get(r.requestId!) ?? []), r.entityId]);
        return out;
    }

    beforeAll(async () => {
        Object.assign(process.env, OPEN);
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, WITHOUT]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const who of PEOPLE) await person(who, A, MATRIX_PEOPLE[who].role, MATRIX_PEOPLE[who].module);
        await person('elsewhere', WITHOUT, 'OWNER', null);
        const teamId = (await createTeam(ownerCtx(), { name: 'Team' })).id;
        projectId = (await createProject(ownerCtx(), { teamId, name: 'Launch', keyPrefix: 'MX' })).id;
        // The guest's place, as an accepted invitation leaves it, in a workspace that has guests (8.4g).
        await prisma.tenantGuestSettings.create({ data: { tenantId: A, guestsOn: true, levels: ['READ'] } });
        await prisma.projectMember.create({ data: { tenantId: A, projectId, userId: users.guest!, addedById: users.owner!, guestLevel: 'READ' } });
    });

    afterAll(async () => {
        for (const [k, was] of Object.entries(saved)) {
            if (was === undefined) delete process.env[k];
            else process.env[k] = was;
        }
        const tenantId = { in: [A, WITHOUT] };
        await deleteAuditRowsForTenants(prisma, [A, WITHOUT]);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.apiKeyProjectLimit.deleteMany({ where: { tenantId } });
        await prisma.tenantApiKey.deleteMany({ where: { tenantId } });
        await prisma.project.deleteMany({ where: { tenantId } });
        await prisma.team.deleteMany({ where: { tenantId } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await prisma.userSession.deleteMany({ where: { userId: { in: Object.values(users) } } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it.each(PEOPLE)('%s: denied and audited at every door it holds no key to, let past every other', async (who) => {
        await signIn(who);
        const answers: Array<Answer & { row: MatrixRow }> = [];
        for (const row of session) answers.push({ row, ...(await callRoute(row, A, who)) });
        const denied = await deniedKeys(answers);
        const wrong = answers.flatMap(({ row, cell, requestId, status, reason }) => {
            const said = `${cell} -> ${status} ${reason}`;
            if (status >= 500) return [said];
            const keys = denied.get(requestId) ?? [];
            if (mayPass(who, row)) {
                if (keys.length > 0) return [`${said} (denied for ${keys.join()})`];
                return status === 401 || status === 403 ? [said] : [];
            }
            if (status !== 403) return [`${said} (expected 403 for want of ${row.key})`];
            // Refused by the context, which every route builds before its door.
            if (who === 'guest') return keys.length === 0 && reason === 'PROJECT_GUEST_SCOPE' ? [] : [`${said} (expected PROJECT_GUEST_SCOPE and no denial of a key)`];
            if (isUsecaseKeyed(row)) return keys.length === 0 ? [] : [`${said} (denied at the door)`];
            return keys.length === 1 && keys[0] === row.key ? [] : [`${said} (audited as ${keys.join() || 'nothing'}, expected ${row.key})`];
        });
        expect(answers.length).toBeGreaterThan(400);
        expect(wrong).toEqual([]);
    });

    it('the owner of a workspace without the module finds no route of it', async () => {
        await signIn('elsewhere');
        const answers: Answer[] = [];
        for (const row of session) answers.push(await callRoute(row, WITHOUT, 'elsewhere'));
        expect(answers.filter((a) => a.status !== 404 || a.reason !== 'MODULE_NOT_GRANTED').map((a) => `${a.cell} -> ${a.status} ${a.reason}`)).toEqual([]);
    });

    it('a member of the other workspace is told nothing of this one', async () => {
        await signIn('elsewhere');
        const answers: Answer[] = [];
        for (const row of session) answers.push(await callRoute(row, A, 'elsewhere'));
        const statuses = [...new Set(answers.map((a) => `${a.status} ${a.reason}`))];
        expect(statuses).toHaveLength(1);
        expect(answers.filter((a) => ![403, 404].includes(a.status)).map((a) => `${a.cell} -> ${a.status}`)).toEqual([]);
    });

    it("an owner's API key with every scope, limited to a project, is refused at every route but the public API's", async () => {
        const { plaintext } = await createApiKey(ownerCtx(), { name: 'matrix', scopes: [...PM_API_KEY_SCOPES], moduleLimits: { PM: { projectIds: [projectId] } } } as never);
        mockSession.mockRejectedValue(new Error('a key was not read as a key'));
        const refused: Answer[] = [];
        const admitted: Answer[] = [];
        for (const row of MATRIX) (isPublicApiRow(row) ? admitted : refused).push(await callRoute(row, A, 'key', { authorization: `Bearer ${plaintext}` }));
        expect(refused.filter((a) => a.status !== 403).map((a) => `${a.cell} -> ${a.status} ${a.reason}`)).toEqual([]);
        // What the key then sees of its projects and of no other is `pm-api-v1.test.ts`, row by row.
        expect(admitted.length).toBeGreaterThan(30);
        expect(admitted.filter((a) => a.status === 401 || a.status === 403 || a.status >= 500).map((a) => `${a.cell} -> ${a.status} ${a.reason}`)).toEqual([]);
    });

    it("the public API is a key's: no signed-in person gets an answer from it", async () => {
        await signIn('owner');
        const answers: Answer[] = [];
        for (const row of MATRIX.filter(isPublicApiRow)) answers.push(await callRoute(row, A, 'owner'));
        expect(answers.filter((a) => a.status !== 401 && a.status !== 403).map((a) => `${a.cell} -> ${a.status} ${a.reason}`)).toEqual([]);
    });

    it('a guest is let past seventy-odd doors of more than four hundred, and no key opens one more', () => {
        const calls = session.filter(isGuestCall);
        expect(calls.length).toBeGreaterThan(65);
        // With their own Inbox and their choice of notices (8.4g). Another door is a decision: `contract/guest-routes.ts`.
        expect(calls.length).toBeLessThan(75);
        // Nobody is given the module's GUEST by the module: the workspace role brings it, which an accepted invitation alone writes.
        expect(PM_ASSIGNABLE_MODULE_ROLES).not.toContain('GUEST');
    });
});
