/**
 * Calendar sync in the PM module (Islestone module A18a), against a real
 * database as `app_user`, with Google and Microsoft faked at the fetch
 * (`tests/helpers/pm-calendar-fake-provider.ts`) and the job queue captured:
 *
 *   - the catalogue: the CHECKs, the cascades, row-level security forced;
 *   - connecting through the real routes: PKCE, the calendar scope alone, a
 *     sealed single-use state bound to the member and the workspace, the token
 *     encrypted and never audited, also in an organization in explicit module
 *     mode; refused while the switch is closed or off, for Microsoft without
 *     the organisation's consent, to a Guest, to an API key and an agent;
 *   - the push: the member's open assigned items and their projects'
 *     milestones, a title and one link, private, free, all-day; a closed item's
 *     event deleted and restored; a create the provider stored before the
 *     connection dropped adopted, never doubled; a change queued after commit;
 *   - refused tokens (once, terminal, the token destroyed) and throttles;
 *   - the teardown: events before the token, a failed delete kept and retried;
 *     member removal with the switch open and closed, the switch off,
 *     Microsoft's consent withdrawn, and the purge of a deleted workspace;
 *   - two-workspace isolation.
 *
 * Islestone's `tests/integration/calendar-sync.test.ts` and
 * `calendar-sync-isolation.test.ts` (sub-phase 3.3b; its ADR 0011 and owner
 * decisions 226 to 239), same licensor. The callback claims its state once in
 * Redis: the suite's claim is a set in memory, and `claimStateNonce` itself is
 * unit tested.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockQueued: Array<{ name: string; data: Record<string, string>; jobId?: string }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, data: Record<string, string>, opts?: { jobId?: string }) => {
        mockQueued.push({ name, data, jobId: opts?.jobId });
        return { id: `job-${mockQueued.length}` };
    },
}));
const mockClaimed = new Set<string>();
jest.mock('@/lib/pm/calendar-sync/oauth-state', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/pm/calendar-sync/oauth-state'),
    claimStateNonce: async (nonce: string) => !mockClaimed.has(nonce) && Boolean(mockClaimed.add(nonce)),
}));

import { calendarClientEventId } from '@/app-layer/domain/pm/calendar-sync';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import type { RequestContext } from '@/app-layer/types';
import { disconnectCalendar, getMyCalendarSync, startCalendarConnect } from '@/app-layer/usecases/pm/calendar-connection';
import { dispatchCalendarSync, generateDesiredEvents, runCalendarSync, runCalendarTeardown } from '@/app-layer/usecases/pm/calendar-sync-run';
import { getCalendarSyncSettings, setCalendarSyncEnabled } from '@/app-layer/usecases/pm/calendar-sync-settings';
import { markCalendarRemoved } from '@/app-layer/usecases/pm/calendar-sync-state';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { recordAdminConsent, revokeAdminConsent } from '@/app-layer/usecases/tenant-calendar-consent';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { CONNECT_STATE_COOKIE } from '@/lib/pm/calendar-sync/oauth-state';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { FakeCalendarProvider } from '../helpers/pm-calendar-fake-provider';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cal-a-${SUITE}`;
const B = `pm-cal-b-${SUITE}`;
const C = `pm-cal-c-${SUITE}`;
const TENANTS = [A, B, C];
const ORG = `pm-cal-org-${SUITE}`;
const APP = 'http://localhost:3000';
const DIRECTORY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

const ENV = ['MODULE_PREVIEW_PM_TENANTS', 'PM_CALENDAR_SYNC', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET', 'NEXTAUTH_URL', 'AUTH_URL', 'APP_URL', 'RATE_LIMIT_ENABLED'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const users: Record<string, string> = {};
const contexts: Record<string, RequestContext> = {};
const ids: Record<string, string> = {};
let orgId = '';

/** The error's `details.reason`, or its status and message. */
async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { details?: { reason?: string }; status?: number; message?: string };
        return e.details?.reason ?? `${e.status ?? ''} ${e.message ?? ''}`;
    }
    return 'no error';
}

/** Wait until `read` answers (what is queued after a commit is not awaited by the write). */
async function eventually<T>(read: () => T | undefined | false): Promise<T> {
    for (let i = 0; i < 100; i++) {
        const v = read();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('nothing was queued in time');
}

describeFn("the PM module's calendar sync, end to end against a fake provider", () => {
    const fake = new FakeCalendarProvider();
    const ctx = (key: string): RequestContext => ({ ...contexts[key]!, requestId: `${SUITE}-${randomUUID()}` });

    async function mk(key: string, pmRole: string, inflectRole: Role, tenantId: string): Promise<void> {
        const email = `pm-cal-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role: inflectRole } });
        await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole as never } });
        const moduleRoles = { PM: pmRole };
        contexts[key] = makeRequestContext(inflectRole, {
            tenantId,
            tenantSlug: tenantId,
            userId: users[key],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
        });
    }

    const signIn = (key: string) => mockSession.mockResolvedValue({ userId: users[key], tenantId: contexts[key]!.tenantId, email: '', role: 'READER', membershipTenantIds: [contexts[key]!.tenantId], mfaPendingTenantIds: [] });

    /** The browser's first half: the member presses "Connect". */
    async function startThroughRoute(key: string, provider: 'google' | 'microsoft') {
        signIn(key);
        const { POST } = await import('@/app/api/t/[tenantSlug]/pm/calendar-sync/connect/route');
        const slug = contexts[key]!.tenantId;
        const res = await POST(new NextRequest(`${APP}/api/t/${slug}/pm/calendar-sync/connect?provider=${provider}`, { method: 'POST' }), { params: Promise.resolve({ tenantSlug: slug }) });
        const cookie = res.headers.get('set-cookie') ?? '';
        const body = (await res.json()) as { authorizeUrl?: string };
        return { status: res.status, authorizeUrl: body.authorizeUrl ? new URL(body.authorizeUrl) : null, cookie, sealed: new RegExp(`${CONNECT_STATE_COOKIE}=([^;]+)`).exec(cookie)?.[1] ?? '' };
    }

    /** The second half: the provider sends the browser back. */
    async function comeBack(key: string, sealed: string, query: string) {
        signIn(key);
        const { GET } = await import('@/app/api/pm-calendar/callback/route');
        const res = await GET(new NextRequest(`${APP}/api/pm-calendar/callback?${query}`, { headers: { cookie: `${CONNECT_STATE_COOKIE}=${sealed}` } }), {});
        return { status: res.status, location: res.headers.get('location') ?? '' };
    }

    async function connect(key: string, provider: 'google' | 'microsoft') {
        const { authorizeUrl, sealed } = await startThroughRoute(key, provider);
        const back = await comeBack(key, sealed, `state=${authorizeUrl!.searchParams.get('state')}&code=code-${key}`);
        expect(back.location).toContain('calendar=connected');
        return connectionOf(key, provider === 'google' ? 'GOOGLE' : 'MICROSOFT');
    }

    const connectionOf = (key: string, provider: 'GOOGLE' | 'MICROSOFT') =>
        prisma.calendarConnection.findUniqueOrThrow({ where: { tenantId_userId_provider: { tenantId: contexts[key]!.tenantId, userId: users[key]!, provider } } });
    const byId = (id: string) => prisma.calendarConnection.findUniqueOrThrow({ where: { id } });
    const run = (tenantId: string, connectionId: string) => runCalendarSync({ tenantId, connectionId });
    const teardown = (tenantId: string, connectionId: string) => runCalendarTeardown({ tenantId, connectionId });
    const titles = (calendarId: string) => fake.liveEvents().filter((e) => e.calendarId === calendarId).map((e) => String(e.body.summary ?? e.body.subject)).sort();
    const queuedConnections = (name: string) => mockQueued.filter((j) => j.name === name).map((j) => j.data.connectionId);
    const audits = (tenantId: string, action: string) => prisma.auditLog.findMany({ where: { tenantId, action } });

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        process.env.PM_CALENDAR_SYNC = '1';
        process.env.GOOGLE_CLIENT_ID = 'test-google-client';
        process.env.GOOGLE_CLIENT_SECRET = 'test-google-secret'; // pragma: allowlist secret
        process.env.MICROSOFT_CLIENT_ID = 'test-microsoft-client';
        process.env.MICROSOFT_CLIENT_SECRET = 'test-microsoft-secret'; // pragma: allowlist secret
        for (const k of ['NEXTAUTH_URL', 'AUTH_URL', 'APP_URL'] as const) process.env[k] = APP;
        process.env.RATE_LIMIT_ENABLED = '0';
        fake.install();

        // Explicit module mode: the workspace reaches Platform's paths and its modules alone, the callback included.
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG, modulePolicy: 'EXPLICIT' } })).id;
        for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await mk('owner', 'OWNER', 'OWNER', A);
        await mk('meg', 'MEMBER', 'EDITOR', A);
        await mk('vic', 'VIEWER', 'READER', A);
        await mk('otto', 'MEMBER', 'EDITOR', A);
        await mk('gus', 'GUEST', 'PROJECT_GUEST', A);
        await mk('ownerB', 'OWNER', 'OWNER', B);
        await mk('megB', 'MEMBER', 'EDITOR', B);
        await mk('ownerC', 'OWNER', 'OWNER', C);
        for (const [key, tag] of [['owner', 'a'], ['ownerB', 'b'], ['ownerC', 'c']] as const) {
            const team = await createTeam(ctx(key), { name: 'Cal' });
            const project = await createProject(ctx(key), { teamId: team.id, name: 'Calendar', keyPrefix: `CAL${tag.toUpperCase()}` });
            const states = await prisma.workflowState.findMany({ where: { teamId: team.id } });
            ids[`${tag}:project`] = project.id;
            ids[`${tag}:type`] = (await listWorkItemTypes(ctx(key)))[0]!.id;
            ids[`${tag}:done`] = states.find((s) => s.category === 'DONE')!.id;
            ids[`${tag}:started`] = states.find((s) => s.category === 'STARTED')!.id;
            await setCalendarSyncEnabled(ctx(key), { syncEnabled: true });
        }
        const item = async (key: string, tag: string, title: string, extra: Record<string, unknown>) =>
            (await createWorkItem(ctx(key), { projectId: ids[`${tag}:project`]!, typeId: ids[`${tag}:type`]!, title, ...extra } as never)).id;
        ids.soon = await item('owner', 'a', 'Ship the release', { assigneeId: users.meg, dueDate: day(3), description: 'SECRET-DESCRIPTION-TEXT' });
        ids.later = await item('owner', 'a', 'Write the notes', { assigneeId: users.meg, dueDate: day(40) });
        await item('owner', 'a', 'No date', { assigneeId: users.meg });
        await item('owner', 'a', 'Next year', { assigneeId: users.meg, dueDate: day(400) });
        ids.others = await item('owner', 'a', 'Somebody else has this', { assigneeId: users.owner, dueDate: day(5) });
        ids.milestone = (await createMilestone(ctx('owner'), ids['a:project']!, { name: 'Launch', dueDate: day(10) })).id;
        await item('owner', 'a', 'The review', { assigneeId: users.vic, dueDate: day(6) });
        await item('ownerB', 'b', 'Workspace B item', { assigneeId: users.ownerB, dueDate: day(4) });
        await createMilestone(ctx('ownerB'), ids['b:project']!, { name: 'Launch B', dueDate: day(9) });
        await item('ownerC', 'c', 'Workspace C item', { assigneeId: users.ownerC, dueDate: day(4) });
    });

    afterAll(async () => {
        fake.uninstall();
        for (const k of ENV) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.tenantCalendarConsent.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.workItem.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('the catalogue holds the CHECKs, the cascades and forced row-level security, and no application DELETE on the settings', async () => {
        const constraints = await prisma.$queryRaw<Array<{ conname: string; contype: string; deltype: string }>>`
            SELECT conname::text, contype::text, confdeltype::text AS deltype FROM pg_constraint
             WHERE conrelid IN ('pm."TenantCalendarSettings"'::regclass, 'pm."CalendarConnection"'::regclass, 'pm."CalendarSyncedEvent"'::regclass)
               AND contype IN ('c', 'f') ORDER BY conname`;
        expect(constraints.filter((c) => c.contype === 'f').map((c) => c.deltype)).toEqual(['c', 'c', 'c', 'c', 'c']);
        expect(constraints.filter((c) => c.contype === 'c').length).toBeGreaterThanOrEqual(5);
        const rls = await prisma.$queryRaw<Array<{ relname: string }>>`
            SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'pm' AND c.relname IN ('TenantCalendarSettings', 'CalendarConnection', 'CalendarSyncedEvent')
               AND c.relrowsecurity AND c.relforcerowsecurity ORDER BY c.relname`;
        expect(rls.map((r) => r.relname)).toEqual(['CalendarConnection', 'CalendarSyncedEvent', 'TenantCalendarSettings']);
        const [{ del }] = await prisma.$queryRaw<Array<{ del: boolean }>>`SELECT has_table_privilege('app_user', 'pm."TenantCalendarSettings"', 'DELETE') AS del`;
        expect(del).toBe(false);
    });

    describe('connecting', () => {
        it('PKCE, the calendar scope alone, a sealed state; the callback stores an encrypted token, audits no secret, makes the Islestone calendar and queues the first run', async () => {
            const { status, authorizeUrl, cookie, sealed } = await startThroughRoute('meg', 'google');
            expect(status).toBe(200);
            expect(authorizeUrl!.origin).toBe('https://accounts.google.com');
            expect(authorizeUrl!.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/calendar.app.created');
            expect(authorizeUrl!.searchParams.get('code_challenge_method')).toBe('S256');
            expect(authorizeUrl!.searchParams.get('redirect_uri')).toBe(`${APP}/api/pm-calendar/callback`);
            expect(cookie).toMatch(/HttpOnly/i);
            expect(cookie).toMatch(/SameSite=lax/i);
            expect(cookie).toMatch(/Path=\/api\/pm-calendar\/callback/);

            const state = authorizeUrl!.searchParams.get('state');
            const back = await comeBack('meg', sealed, `state=${state}&code=meg-code`);
            expect(back).toEqual({ status: 307, location: `${APP}/t/${A}/pm/inbox/notification-preferences?calendar=connected` });
            const exchange = fake.requests.find((x) => x.url === 'https://oauth2.googleapis.com/token')!;
            expect((exchange.body as Record<string, string>).code_verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);

            const row = await connectionOf('meg', 'GOOGLE');
            ids.megConnection = row.id;
            expect(row.state).toBe('CONNECTED');
            expect(row.tokenEncrypted).toMatch(/^v[12]:/);
            expect(row.tokenEncrypted).not.toContain('rt-');
            expect(fake.calendars.get(row.externalCalendarId!)).toEqual({ provider: 'GOOGLE', name: 'Islestone' });
            const trail = await prisma.auditLog.findMany({ where: { tenantId: A } });
            expect(trail.filter((e) => e.action === 'CALENDAR_CONNECTED')).toHaveLength(1);
            expect(JSON.stringify(trail)).not.toMatch(/at-\d|rt-\d/);
            expect(queuedConnections('pm-calendar-sync-connection')).toContain(row.id);

            // The same state again: refused, nothing exchanged twice.
            const calls = fake.requests.length;
            expect((await comeBack('meg', sealed, `state=${state}&code=meg-code`)).location).toContain('calendar=failed');
            expect(fake.requests).toHaveLength(calls);
        });

        it('refuses a state minted for another person or workspace, a wrong state and a missing cookie; a provider refusal is told by its code alone', async () => {
            const { authorizeUrl, sealed } = await startThroughRoute('otto', 'google');
            const state = authorizeUrl!.searchParams.get('state')!;
            const outcomes = [
                await comeBack('vic', sealed, `state=${state}&code=x`),
                await comeBack('megB', sealed, `state=${state}&code=x`),
                await comeBack('otto', sealed, 'state=not-the-state&code=x'),
                await comeBack('otto', '', `state=${state}&code=x`),
            ];
            expect(outcomes.filter((o) => !o.location.includes('calendar=failed'))).toEqual([]);
            expect(await prisma.calendarConnection.count({ where: { userId: { in: [users.vic!, users.otto!, users.megB!] } } })).toBe(0);
            const declined = await comeBack('otto', sealed, `state=${state}&error=access_denied&error_description=Someone%20said%20no`);
            expect(declined.location).toBe(`${APP}/t/${A}/pm/inbox/notification-preferences?calendar=declined`);
        });

        it('is refused while the workspace has it off, for Microsoft without consent, to a Guest, an API key and an agent; a 404 while the deployment has it closed', async () => {
            const uri = `${APP}/api/pm-calendar/callback`;
            await setCalendarSyncEnabled(ctx('ownerB'), { syncEnabled: false });
            expect(await reasonOf(startCalendarConnect(ctx('megB'), 'GOOGLE', uri))).toBe('CALENDAR_SYNC_OFF');
            await setCalendarSyncEnabled(ctx('ownerB'), { syncEnabled: true });
            expect(await reasonOf(startCalendarConnect(ctx('megB'), 'MICROSOFT', uri))).toBe('MICROSOFT_NOT_AUTHORISED');
            expect(await reasonOf(startCalendarConnect(ctx('gus'), 'GOOGLE', uri))).toBe('PM_WORK_ITEMS_VIEW_REQUIRED');
            expect(await reasonOf(startCalendarConnect({ ...ctx('meg'), apiKeyId: 'key' }, 'GOOGLE', uri))).toBe('NOT_A_PERSON');
            expect(await reasonOf(setCalendarSyncEnabled(ctx('meg'), { syncEnabled: false }))).toBe('PM_INTEGRATIONS_MANAGE_REQUIRED');

            process.env.PM_CALENDAR_SYNC = '0';
            try {
                const calls = fake.requests.length;
                expect((await startThroughRoute('meg', 'google')).status).toBe(404);
                expect((await comeBack('meg', 'x', 'state=x&code=x')).status).toBe(404);
                expect((await run(A, ids.megConnection!)).outcome).toBe('nothing');
                expect(await dispatchCalendarSync(ctx('owner'))).toEqual({ runs: 0, teardowns: 0 });
                expect(fake.requests).toHaveLength(calls);
            } finally {
                process.env.PM_CALENDAR_SYNC = '1';
            }
        });
    });

    describe('the push', () => {
        it("writes the member's open assigned items in the window and their projects' milestone: a title and one link, private, free, all-day, and nothing else", async () => {
            const before = fake.requests.length;
            expect((await run(A, ids.megConnection!)).outcome).toBe('pushed');
            const calendarId = (await byId(ids.megConnection!)).externalCalendarId!;
            expect(titles(calendarId)).toEqual(['Launch', 'Ship the release', 'Write the notes']);
            const ship = fake.liveEvents('GOOGLE').find((e) => e.body.summary === 'Ship the release')!;
            const { number } = await prisma.workItem.findUniqueOrThrow({ where: { id: ids.soon } });
            expect(String(ship.body.description).endsWith(`/t/${A}/pm/work-items/CALA-${number}`)).toBe(true);
            expect(ship.body).toMatchObject({ start: { date: day(3) }, end: { date: day(4) }, visibility: 'private', transparency: 'transparent' });
            const launch = fake.liveEvents('GOOGLE').find((e) => e.body.summary === 'Launch')!;
            expect(String(launch.body.description).endsWith(`/t/${A}/pm/projects/CALA/milestones/${ids.milestone}`)).toBe(true);
            const inserts = fake.requests.slice(before).filter((x) => x.method === 'POST' && x.url.includes('/events'));
            const shapes = [...new Set(inserts.map((x) => Object.keys(x.body as object).sort().join(',')))];
            expect(shapes).toEqual(['description,end,extendedProperties,id,start,summary,transparency,visibility']);
            expect(JSON.stringify(fake.requests.slice(before))).not.toMatch(/SECRET-DESCRIPTION-TEXT|Somebody else|Next year|No date/);
            const rows = await prisma.calendarSyncedEvent.findMany({ where: { connectionId: ids.megConnection! } });
            expect(rows.map((r) => r.state)).toEqual(['PUSHED', 'PUSHED', 'PUSHED']);
            expect(rows.filter((r) => !r.remoteEventId || !r.remoteVersion)).toEqual([]);

            // Unchanged: the next run writes nothing.
            const settled = fake.requests.length;
            expect((await run(A, ids.megConnection!)).outcome).toBe('nothing');
            expect(fake.requests.slice(settled).filter((x) => x.method !== 'GET')).toEqual([]);
        });

        it("holds what the member may see in their own workspace, and tells the member's section how many", async () => {
            const { events } = await generateDesiredEvents({ ...ctx('meg'), actorType: 'JOB' }, A);
            expect(events.map((e) => e.title).sort()).toEqual(['Launch', 'Ship the release', 'Write the notes']);
            const mine = await getMyCalendarSync(ctx('meg'));
            expect(mine).toMatchObject({ syncEnabled: true, readOnly: false, items: { inWindow: 2 } });
            expect(mine.connections.map((c) => [c.provider, c.state])).toEqual([['GOOGLE', 'CONNECTED']]);
            expect((await getMyCalendarSync(ctx('vic'))).readOnly).toBe(true);
            expect(await getCalendarSyncSettings(ctx('owner'))).toMatchObject({ syncEnabled: true, google: { configured: true, connected: 1 }, microsoft: { configured: true, connected: 0, consentGranted: false }, removing: 0 });
        });

        it("a retitled item is patched; a closed item's event goes; reopened, Google's reserved id is restored, never doubled", async () => {
            const calendarId = (await byId(ids.megConnection!)).externalCalendarId!;
            const { version } = await prisma.workItem.findUniqueOrThrow({ where: { id: ids.soon } });
            await updateWorkItem(ctx('owner'), ids.soon!, { title: 'Ship it, renamed' }, version);
            await run(A, ids.megConnection!);
            expect(titles(calendarId)).toContain('Ship it, renamed');
            await setWorkItemState(ctx('owner'), ids.soon!, { stateId: ids['a:done']! });
            await run(A, ids.megConnection!);
            expect(titles(calendarId)).toEqual(['Launch', 'Write the notes']);
            await setWorkItemState(ctx('owner'), ids.soon!, { stateId: ids['a:started']! });
            await run(A, ids.megConnection!);
            expect(titles(calendarId)).toEqual(['Launch', 'Ship it, renamed', 'Write the notes']);
            const clientId = calendarClientEventId({ tenantId: A, connectionId: ids.megConnection!, kind: 'WORK_ITEM', sourceId: ids.soon! });
            expect([...fake.events.values()].filter((e) => e.clientId === clientId)).toHaveLength(1);
        });

        it('a create the provider stored before the connection dropped is adopted by the next run, never sent twice inside one', async () => {
            const id = (await createWorkItem(ctx('owner'), { projectId: ids['a:project']!, typeId: ids['a:type']!, title: 'Crash test', assigneeId: users.meg, dueDate: day(8) } as never)).id;
            fake.crashAfterInserts = 1;
            fake.detectCollisions = false;
            expect((await run(A, ids.megConnection!)).outcome).toBe('failed');
            expect(await prisma.calendarSyncedEvent.findFirstOrThrow({ where: { connectionId: ids.megConnection!, workItemId: id } })).toMatchObject({ remoteEventId: '', state: 'FAILED' });
            await run(A, ids.megConnection!);
            await run(A, ids.megConnection!);
            fake.detectCollisions = true;
            const clientId = calendarClientEventId({ tenantId: A, connectionId: ids.megConnection!, kind: 'WORK_ITEM', sourceId: id });
            expect([...fake.events.values()].filter((e) => e.clientId === clientId)).toHaveLength(1);
            expect((await prisma.calendarSyncedEvent.findFirstOrThrow({ where: { connectionId: ids.megConnection!, workItemId: id } })).state).toBe('PUSHED');
        });

        it('a change queues a run for the assignee after it commits, a milestone for every connection; nothing for a change nobody\'s calendar shows', async () => {
            mockQueued.length = 0;
            await updateWorkItem(ctx('owner'), ids.others!, { title: 'Still nobody connected' }, (await prisma.workItem.findUniqueOrThrow({ where: { id: ids.others } })).version);
            await assignWorkItem(ctx('owner'), ids.others!, { assigneeId: users.meg! });
            await eventually(() => queuedConnections('pm-calendar-sync-connection').length > 0);
            expect(queuedConnections('pm-calendar-sync-connection')).toEqual([ids.megConnection]);
            expect(mockQueued.filter((j) => j.jobId?.includes(':'))).toEqual([]);
            mockQueued.length = 0;
            await createMilestone(ctx('owner'), ids['a:project']!, { name: 'Undated' });
            await assignWorkItem(ctx('owner'), ids.others!, { assigneeId: null });
            await eventually(() => queuedConnections('pm-calendar-sync-connection').length > 0);
            mockQueued.length = 0;
            expect(await dispatchCalendarSync(ctx('owner'))).toEqual({ runs: 1, teardowns: 0 });
            expect(queuedConnections('pm-calendar-sync-connection')).toEqual([ids.megConnection]);
        });
    });

    describe('refused tokens', () => {
        it('a throttle is not a revocation; a refused call is: REVOKED once, the token destroyed, audited as the system user, never called again', async () => {
            const conn = await connect('otto', 'google');
            await assignWorkItem(ctx('owner'), ids.others!, { assigneeId: users.otto! });
            fake.throttle = true;
            expect((await run(A, conn.id)).outcome).toBe('throttled');
            fake.throttle = false;
            expect((await byId(conn.id)).state).toBe('CONNECTED');
            expect((await run(A, conn.id)).outcome).toBe('pushed');

            await prisma.workItem.update({ where: { id: ids.others }, data: { title: 'Force a patch' } });
            fake.refuseCalls = true;
            expect((await run(A, conn.id)).outcome).toBe('revoked');
            fake.refuseCalls = false;
            expect(await byId(conn.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'ACCESS_WITHDRAWN', tokenEncrypted: null });
            const entries = await audits(A, 'CALENDAR_CONNECTION_REVOKED');
            expect(entries.map((e) => e.userId)).toEqual([`sys_${A}`]);
            const calls = fake.requests.length;
            expect((await run(A, conn.id)).outcome).toBe('nothing');
            expect(fake.requests).toHaveLength(calls);
            expect(await prisma.calendarSyncedEvent.count({ where: { connectionId: conn.id, state: { not: 'PENDING_DELETE' } } })).toBe(0);
            // A connection that ended is not ended again, nor audited twice.
            await markCalendarRemoved(ctx('owner'), { id: conn.id, provider: 'GOOGLE' });
            expect((await byId(conn.id)).state).toBe('REVOKED');
            expect(await audits(A, 'CALENDAR_REMOVED_AT_PROVIDER')).toEqual([]);
            // Disconnecting it is local: nothing can be removed without a token.
            await disconnectCalendar(ctx('otto'), 'GOOGLE');
            expect((await teardown(A, conn.id)).outcome).toBe('torn_down');
            expect(fake.requests).toHaveLength(calls);
            expect(await prisma.calendarConnection.count({ where: { id: conn.id } })).toBe(0);
        });

        it('a refused refresh revokes with its own reason, and nothing ever asks Google to revoke a token', async () => {
            const conn = await connect('megB', 'google');
            await runInTenantContext(ctx('ownerB'), (db) =>
                db.calendarConnection.update({ where: { id: conn.id }, data: { tokenEncrypted: JSON.stringify({ accessToken: 'old', refreshToken: 'rt-old', expiresAt: 1 }) } }),
            );
            await assignWorkItem(ctx('ownerB'), (await prisma.workItem.findFirstOrThrow({ where: { tenantId: B } })).id, { assigneeId: users.megB! });
            fake.refuseRefresh = true;
            expect((await run(B, conn.id)).outcome).toBe('revoked');
            fake.refuseRefresh = false;
            expect(await byId(conn.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'GRANT_INVALID', tokenEncrypted: null });
            expect(fake.requests.filter((x) => /revoke/.test(x.url))).toEqual([]);
        });
    });

    describe('the teardown', () => {
        it("removes every event before the token, keeps a row whose delete failed and tries again, then the empty calendar; a Viewer's feed included", async () => {
            const conn = await connect('vic', 'google');
            await run(A, conn.id);
            const calendarId = conn.externalCalendarId!;
            expect(titles(calendarId)).toEqual(['Launch', 'The review']);
            mockQueued.length = 0;
            await disconnectCalendar(ctx('vic'), 'GOOGLE');
            expect(queuedConnections('pm-calendar-teardown')).toEqual([conn.id]);
            fake.failDeletes = true;
            await expect(teardown(A, conn.id)).rejects.toThrow(/could not be removed/);
            fake.failDeletes = false;
            const kept = await byId(conn.id);
            expect(kept.state).toBe('DISCONNECTING');
            expect(kept.tokenEncrypted).not.toBeNull();
            expect(await prisma.calendarSyncedEvent.count({ where: { connectionId: conn.id, state: 'PENDING_DELETE' } })).toBe(2);

            const mark = fake.requests.length;
            expect((await teardown(A, conn.id)).outcome).toBe('torn_down');
            const deletes = fake.requests.slice(mark).filter((x) => x.method === 'DELETE').map((x) => (x.url.includes('/events/') ? 'event' : 'calendar'));
            expect(deletes).toEqual(['event', 'event', 'calendar']);
            expect(fake.calendars.has(calendarId)).toBe(false);
            expect(await prisma.calendarConnection.count({ where: { id: conn.id } })).toBe(0);
            expect(await prisma.calendarSyncedEvent.count({ where: { connectionId: conn.id } })).toBe(0);
        });

        it("Microsoft: consent recorded in Platform's settings, pushed through Graph; the consent withdrawn or the switch off tears it down", async () => {
            await recordAdminConsent(ctx('ownerB'), { provider: 'outlook-calendar', externalTenantId: DIRECTORY });
            const conn = await connect('ownerB', 'microsoft');
            expect(fake.requests.filter((x) => x.url === `https://login.microsoftonline.com/${DIRECTORY}/oauth2/v2.0/token`)).toHaveLength(1);
            await assignWorkItem(ctx('ownerB'), (await prisma.workItem.findFirstOrThrow({ where: { tenantId: B } })).id, { assigneeId: users.ownerB! });
            await run(B, conn.id);
            const outlook = fake.liveEvents('MICROSOFT');
            expect(outlook.map((e) => e.body.subject).sort()).toEqual(['Launch B', 'Workspace B item']);
            expect(outlook.filter((e) => e.body.sensitivity !== 'private' || e.body.showAs !== 'free' || e.body.isAllDay !== true)).toEqual([]);

            await revokeAdminConsent(ctx('ownerB'), 'outlook-calendar', 'withdrawn by administrator');
            expect((await run(B, conn.id)).outcome).toBe('nothing');
            expect((await byId(conn.id)).state).toBe('DISCONNECTING');
            await teardown(B, conn.id);
            expect(fake.liveEvents('MICROSOFT')).toEqual([]);

            const left = await connect('ownerB', 'google');
            mockQueued.length = 0;
            const view = await setCalendarSyncEnabled(ctx('ownerB'), { syncEnabled: false });
            expect(view).toMatchObject({ syncEnabled: false, google: { connected: 0 } });
            expect((await byId(left.id)).state).toBe('DISCONNECTING');
            expect(queuedConnections('pm-calendar-teardown')).toContain(left.id);
        });

        it('removing a member moves their connection to the teardown while one can run; where none can, the token goes at once', async () => {
            const calendarId = (await byId(ids.megConnection!)).externalCalendarId!;
            const membershipOf = async (key: string) => (await prisma.tenantMembership.findFirstOrThrow({ where: { userId: users[key] } })).id;
            await removeTenantMember(ctx('owner'), { membershipId: await membershipOf('meg') });
            expect((await byId(ids.megConnection!)).state).toBe('DISCONNECTING');
            expect(await dispatchCalendarSync(ctx('owner'))).toEqual({ runs: 0, teardowns: 1 });
            expect((await teardown(A, ids.megConnection!)).outcome).toBe('torn_down');
            expect(titles(calendarId)).toEqual([]);

            const vic = await connect('vic', 'google');
            process.env.PM_CALENDAR_SYNC = '0';
            try {
                await removeTenantMember(ctx('owner'), { membershipId: await membershipOf('vic') });
            } finally {
                process.env.PM_CALENDAR_SYNC = '1';
            }
            expect(await prisma.calendarConnection.count({ where: { id: vic.id } })).toBe(0);
            const entries = await audits(A, 'CALENDAR_CONNECTIONS_TORN_DOWN_ON_MEMBER_REMOVAL');
            expect(entries.map((e) => (e.detailsJson as { operation?: string }).operation).sort()).toEqual(['deleted', 'updated']);
        });

        it('the purge of a deleted workspace takes its connections, tokens and rows', async () => {
            const conn = await connect('ownerC', 'google');
            await run(C, conn.id);
            expect(await prisma.calendarSyncedEvent.count({ where: { tenantId: C } })).toBeGreaterThan(0);
            await prisma.tenant.update({ where: { id: C }, data: { deletedAt: new Date(Date.now() - 400 * DAY) } });
            await purgeSoftDeletedTenants({ tenantId: C });
            expect(await prisma.calendarConnection.count({ where: { tenantId: C } })).toBe(0);
            expect(await prisma.calendarSyncedEvent.count({ where: { tenantId: C } })).toBe(0);
        });
    });

    it('two workspaces: B reads, changes, removes and plants nothing of A', async () => {
        const connection = await prisma.calendarConnection.create({ data: { tenantId: A, userId: users.owner!, provider: 'GOOGLE', state: 'REVOKED', revokedReason: 'ACCESS_WITHDRAWN' } });
        const event = { tenantId: A, connectionId: connection.id, kind: 'WORK_ITEM' as const, workItemId: 'x', clientEventId: 'a'.repeat(40), pushedDueDate: new Date('2037-03-02T00:00:00.000Z'), contentHash: 'b'.repeat(32) };
        await prisma.calendarSyncedEvent.create({ data: event });
        const where = { tenantId: A };
        const seen = await runInTenantContext(ctx('ownerB'), async (db) => [
            await db.tenantCalendarSettings.count({ where }),
            await db.calendarConnection.count({ where }),
            await db.calendarSyncedEvent.count({ where }),
            (await db.tenantCalendarSettings.updateMany({ where, data: { syncEnabled: false } })).count,
            (await db.calendarConnection.updateMany({ where, data: { lastSyncedAt: new Date() } })).count,
            (await db.calendarSyncedEvent.updateMany({ where, data: { lastError: 'NOT_FOUND' } })).count,
            (await db.calendarSyncedEvent.deleteMany({ where })).count,
            (await db.calendarConnection.deleteMany({ where })).count,
        ]);
        expect(seen).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
        await expect(runInTenantContext(ctx('ownerB'), (db) => db.calendarSyncedEvent.create({ data: { ...event, workItemId: 'planted' } }))).rejects.toThrow();
        // A's connection under B's name: the composite key refuses it, row-level security bypassed.
        await expect(prisma.calendarSyncedEvent.create({ data: { ...event, tenantId: B, workItemId: 'crossed' } })).rejects.toThrow();
        // And a workspace that does not hold PM reads nothing of its own.
        const unheld = await runInTenantContext({ ...ctx('owner'), heldModules: [] }, (db) => db.calendarConnection.count({ where }));
        expect(unheld).toBe(0);
    });

    it("the workspaces' audit chains verify", async () => {
        expect((await verifyAuditChain(A)).valid).toBe(true);
        expect((await verifyAuditChain(B)).valid).toBe(true);
    });
});
