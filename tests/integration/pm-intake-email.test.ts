/**
 * The PM module's intake by email (Islestone module A9c), against a real
 * database. No real Resend call: the webhook's deliveries are recorded shapes
 * signed here with a test secret, Resend's retrieve API is a `global.fetch`
 * fake, and the raw `.eml` download is a `safeFetch` fake.
 *
 *   - the webhook route: a verified delivery records a PENDING row and
 *     enqueues the fetch job, answering 200 and fetching nothing; a bad, stale
 *     or missing signature is a 401 that stores nothing, whatever the body
 *     holds; an oversized body is a 413; the per-IP bound a 429; an unknown,
 *     closed, retired or foreign address, and a workspace that lost PM, answer
 *     the same 200 and store nothing; a repeat delivery or email is a no-op;
 *   - an email that comes while the module may only be read waits, and is read
 *     when it may be written again (8.1b);
 *   - the job: the email is retrieved with the API key and its raw message
 *     downloaded from the signed URL; a VERIFIED sender is acknowledged with
 *     the request's reply address and counts as confirmed; an unauthenticated
 *     one is stored and never answered; a member's verified address names the
 *     member; a repeat is skipped; an auto-reply is dropped; a delivery that
 *     cannot be fetched or stored is settled, never left pending;
 *   - follow-ups through the reply address, from the requester only; a snoozed
 *     request wakes; a decided request's reply is dropped;
 *   - the throttles, exact under concurrent deliveries; blocked senders at the
 *     webhook, at the job and on a public form; "decline as spam and block"
 *     (`pm_intake.manage`); the address on, off and anew in Settings;
 *   - injection: hostile subjects, senders and bodies are stored sanitised;
 *   - the purge of old deliveries, and the audit chain. No audit entry holds
 *     an address, a name, a subject or a text.
 *
 * Islestone's `tests/integration/intake-email.test.ts` and the inbound email
 * half of `intake-fuzz.test.ts`, same licensor, on the module's tables, keys
 * and contexts.
 */
import { randomUUID } from 'node:crypto';

import type { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';
import sanitizeHtml from 'sanitize-html';

const enqueueMock = jest.fn(async (..._a: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: (...a: unknown[]) => enqueueMock(...a),
}));
const safeFetchMock = jest.fn<Promise<Response>, [string, RequestInit?]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => safeFetchMock(url, init),
}));

import { POST as webhookRoute } from '@/app/api/pm-email/resend/route';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { blockSender, listBlockedSenders, unblockSender } from '@/app-layer/usecases/pm/intake-blocked-senders';
import { askWaitingInboundEmails, INBOUND_MAX_ATTEMPTS, INBOUND_THROTTLE, INBOUND_WAITING_MS, processInboundEmail } from '@/app-layer/usecases/pm/intake-email';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { purgeDecidedRequests } from '@/app-layer/usecases/pm/intake-jobs';
import { acceptIntakeRequest, declineIntakeRequest, getIntakeRequest, sendIntakeRequest, snoozeIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { listProjectIntakeSettings, rotateProjectIntakeAddress, setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { verifyAuditChain } from '@/lib/audit';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { WEBHOOK_MAX_BYTES } from '@/lib/pm/intake/email/http';
import { svixSignature } from '@/lib/pm/intake/email/svix';
import { intakeReference } from '@/lib/pm/intake/reference';
import { requesterAddressHash } from '@/lib/pm/intake/requester-address';
import { hashForLookup } from '@/lib/security/encryption';
import { clearAllRateLimits, PM_INTAKE_EMAIL_WEBHOOK_LIMIT } from '@/lib/security/rate-limit';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { withPmPlanLapsed } from '../helpers/pm-plan-lapsed';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const SLUG = `pm-mail-${SUITE}`;
const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'; // pragma: allowlist secret — Svix's published test vector
const OTHER_SECRET = 'whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // pragma: allowlist secret — a wrong test secret
const AUTHSERV = 'mx.inbound.test';
const DOMAIN = 'in.islestone.cloud';
const DOWNLOAD = 'https://inbound.resend.com/raw/';
const DAY = 24 * 60 * 60 * 1000;
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

/** Payloads a hostile sender writes into a subject, a name and a body. */
const PAYLOADS = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)><circle/></svg>',
    '<scr<script>ipt>alert(1)</scr</script>ipt>',
    '&lt;script&gt;alert(1)&lt;/script&gt;',
    '<a href="javascript:alert(1)">x</a>',
    `Robert'); DROP TABLE "IntakeRequest";--`,
    'right\u202eto left\u202c and \u2066isolated\u2069',
    'zero\u200bwidth\u200djoin\ufeff',
    'line\r\nBcc: victim@example.com',
    'tab\tand\u0085next',
];

/** How many elements an HTML reading of `value` holds. */
function elementsIn(value: string | null | undefined): number {
    if (!value) return 0;
    let n = 0;
    sanitizeHtml(value, {
        allowedTags: false,
        allowedAttributes: false,
        allowVulnerableTags: true,
        transformTags: {
            '*': (tagName, attribs) => {
                n++;
                return { tagName, attribs };
            },
        },
    });
    return n;
}

interface Message {
    from: string;
    subject: string;
    body: string;
    messageId: string;
    verified?: boolean;
    extraHeaders?: string[];
    /** The whole raw message, in place of the one the fields make. */
    raw?: string;
}

/** A received email as Resend keeps it: the API's metadata and the raw `.eml` behind a signed URL. */
const messages = new Map<string, Message>();

function eml(m: Message): string {
    if (m.raw) return m.raw;
    const domain = m.from.split('@')[1];
    return [
        ...(m.verified ? [`Authentication-Results: ${AUTHSERV}; spf=pass smtp.mailfrom=${domain}; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain}`] : []),
        `From: Requester <${m.from}>`,
        `Subject: ${m.subject}`,
        `Message-ID: <${m.messageId}>`,
        ...(m.extraHeaders ?? []),
        'Content-Type: text/plain; charset=utf-8',
        '',
        m.body,
    ].join('\r\n');
}

describeFn('the PM intake by email', () => {
    let tenantId = '';
    let orgId = '';
    let teamId = '';
    let typeId = '';
    const users: Record<string, string> = {};
    const emailOf = (key: string) => `pm-mail-${key}-${SUITE}@member.example`;
    let project = { id: '', address: '' };
    let seq = 0;
    const KEYS = ['PM_RESEND_API_KEY', 'PM_RESEND_WEBHOOK_SECRET', 'PM_INTAKE_EMAIL_AUTHSERV_ID', 'PM_INTAKE_EMAIL', 'PM_INTAKE_EMAIL_DOMAIN', 'MODULE_PREVIEW_PM_TENANTS', 'RATE_LIMIT_ENABLED'] as const;
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    const restore = (key: string) => {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
    };
    const realFetch = global.fetch;
    const fetchSpy = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();

    const as = (key: string, pmRole: string, role: Role) => {
        const moduleRoles = { PM: pmRole };
        return makeRequestContext(role, {
            tenantId,
            tenantSlug: SLUG,
            userId: users[key],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
        });
    };
    const owner = () => as('owner', 'OWNER', 'OWNER');
    const member = () => as('member', 'MEMBER', 'EDITOR');

    /** A project whose intake and email are on; an address of its own has throttles of its own. */
    async function openProject(name: string, keyPrefix: string) {
        const id = (await createProject(owner(), { teamId, name, keyPrefix })).id;
        const settings = await setProjectIntake(owner(), id, { enabled: true, emailEnabled: true, notifyUserIds: [users.owner!] });
        return { id, address: settings.emailAddress! };
    }

    beforeAll(async () => {
        process.env.PM_RESEND_API_KEY = 're_test_key';
        process.env.PM_RESEND_WEBHOOK_SECRET = SECRET;
        process.env.PM_INTAKE_EMAIL_AUTHSERV_ID = AUTHSERV;
        process.env.MODULE_PREVIEW_PM_TENANTS = SLUG;
        delete process.env.PM_INTAKE_EMAIL;
        delete process.env.PM_INTAKE_EMAIL_DOMAIN;
        global.fetch = fetchSpy as unknown as typeof fetch;

        orgId = (await prisma.organization.create({ data: { name: SLUG, slug: SLUG } })).id;
        tenantId = (await createTenantWithDek({ name: SLUG, slug: SLUG })).id;
        await prisma.tenant.update({ where: { id: tenantId }, data: { organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['member', 'EDITOR'], ['norole', 'READER']] as const) {
            users[key] = (await prisma.user.create({ data: { email: emailOf(key), emailHash: hashForLookup(emailOf(key)) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        project = await openProject('Support', 'SUP');
    });

    afterAll(async () => {
        global.fetch = realFetch;
        for (const k of KEYS) restore(k);
        clearAllRateLimits();
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        await prisma.workItem.updateMany({ where: { tenantId }, data: { assigneeId: null } });
        // The bells a received request rings, before the memberships they point at.
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    beforeEach(() => {
        enqueueMock.mockReset().mockResolvedValue({ id: 'job' });
        fetchSpy.mockReset().mockImplementation(async (input) => {
            const id = decodeURIComponent(String(input).split('/emails/receiving/')[1] ?? '');
            const m = messages.get(id);
            if (!m) return new Response('{}', { status: 404 });
            return new Response(
                JSON.stringify({ id, from: `Requester <${m.from}>`, subject: m.subject, message_id: `<${m.messageId}>`, text: m.body, download_url: `${DOWNLOAD}${id}?sig=x` }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );
        });
        safeFetchMock.mockReset().mockImplementation(async (url) => {
            const m = messages.get(url.slice(DOWNLOAD.length).split('?')[0]!);
            return m ? new Response(eml(m), { status: 200 }) : new Response('', { status: 404 });
        });
    });

    /** A delivery as Resend posts it: signed, unless the case says otherwise. */
    function deliver(input: { emailId: string; to: string; from: string; svixId?: string; timestamp?: number; secret?: string; raw?: string; ip?: string }) {
        const svixId = input.svixId ?? `msg_${SUITE}_${++seq}`;
        const ts = String(input.timestamp ?? Math.floor(Date.now() / 1000));
        const body = input.raw ?? JSON.stringify({ type: 'email.received', created_at: new Date().toISOString(), data: { email_id: input.emailId, from: input.from, to: [input.to], subject: 'ignored here' } });
        return webhookRoute(
            new NextRequest('http://localhost/api/pm-email/resend', {
                method: 'POST',
                body,
                headers: {
                    'content-type': 'application/json',
                    'svix-id': svixId,
                    'svix-timestamp': ts,
                    'svix-signature': `v1,${svixSignature(input.secret ?? SECRET, svixId, ts, body)}`,
                    'x-forwarded-for': input.ip ?? '198.51.100.9',
                    'x-request-id': 'fixed-request-id',
                },
            }),
            { params: Promise.resolve({}) } as never,
        );
    }

    const inboundOf = (emailId: string) => prisma.intakeInboundEmail.findUnique({ where: { emailId } });
    const countInbound = () => prisma.intakeInboundEmail.count({ where: { tenantId } });
    const countRequests = () => prisma.intakeRequest.count({ where: { tenantId } });
    const acksFor = (requestId: string) => prisma.notificationOutbox.findMany({ where: { tenantId, type: 'PM_INTAKE_RECEIVED_ACK', bodyText: { contains: intakeReference(requestId) } } });
    const msg = (over: Partial<Message> = {}): Message => ({ from: 'ada@sender.example', subject: 'Printer on fire', body: 'It smokes.', messageId: `${SUITE}-${++seq}@sender.example`, ...over });

    /** Receive a message end to end: the webhook, then the job it enqueued. */
    async function receive(m: Message, to = project.address) {
        const emailId = `em_${SUITE}_${++seq}`;
        messages.set(emailId, m);
        const res = await deliver({ emailId, to, from: m.from });
        expect(res.status).toBe(200);
        const row = await inboundOf(emailId);
        const job = enqueueMock.mock.calls.find((c) => (c[1] as { inboundId: string }).inboundId === row?.id);
        const outcome = row && job ? await processInboundEmail(job[1] as { tenantId: string; inboundId: string }) : null;
        return { emailId, row, outcome, inbound: row ? await inboundOf(emailId) : null };
    }

    describe('the webhook', () => {
        it('records a PENDING delivery and enqueues the fetch, fetching nothing inline; a repeat is a no-op', async () => {
            const emailId = `em_${SUITE}_hook`;
            messages.set(emailId, msg());
            const res = await deliver({ emailId, to: `Support <${project.address.toUpperCase()}>`, from: 'Ada <ada@sender.example>' });
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ received: true });
            const row = (await inboundOf(emailId))!;
            expect(row).toMatchObject({ tenantId, status: 'PENDING', projectId: project.id, senderAddressHash: requesterAddressHash('ada@sender.example'), outcome: null });
            expect(enqueueMock).toHaveBeenCalledWith('pm-intake-email-fetch', { tenantId, inboundId: row.id }, { jobId: `pm-intake-email-fetch-${row.id}` });
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(safeFetchMock).not.toHaveBeenCalled();
            // The same delivery again, and the same email in another delivery: no second row; a pending one is enqueued again.
            expect((await deliver({ emailId, to: project.address, from: 'ada@sender.example', svixId: row.svixId })).status).toBe(200);
            expect((await deliver({ emailId, to: project.address, from: 'ada@sender.example' })).status).toBe(200);
            expect(await prisma.intakeInboundEmail.count({ where: { emailId } })).toBe(1);
            expect(enqueueMock).toHaveBeenCalledTimes(3);
            // Settled, a repeat enqueues nothing.
            expect(await processInboundEmail({ tenantId, inboundId: row.id })).toBe('REQUEST_CREATED');
            expect((await deliver({ emailId, to: project.address, from: 'ada@sender.example', svixId: row.svixId })).status).toBe(200);
            expect(enqueueMock).toHaveBeenCalledTimes(3);
        });

        it('a queue that cannot be reached is a 500, so the provider retries, and the retry enqueues the pending row', async () => {
            const emailId = `em_${SUITE}_queue`;
            messages.set(emailId, msg());
            enqueueMock.mockRejectedValueOnce(new Error('redis is away'));
            expect((await deliver({ emailId, to: project.address, from: 'ada@sender.example' })).status).toBe(500);
            const row = (await inboundOf(emailId))!;
            expect(row.status).toBe('PENDING');
            expect((await deliver({ emailId, to: project.address, from: 'ada@sender.example', svixId: row.svixId })).status).toBe(200);
            expect(enqueueMock).toHaveBeenLastCalledWith('pm-intake-email-fetch', { tenantId, inboundId: row.id }, { jobId: `pm-intake-email-fetch-${row.id}` });
        });

        it('refuses a bad, stale or missing signature with a 401 and stores nothing', async () => {
            const before = await countInbound();
            const from = 'x@sender.example';
            const now = Math.floor(Date.now() / 1000);
            const bare = await webhookRoute(
                new NextRequest('http://localhost/api/pm-email/resend', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }),
                { params: Promise.resolve({}) } as never,
            );
            const refused = [
                await deliver({ emailId: 'em_bad', to: project.address, from, secret: OTHER_SECRET }),
                await deliver({ emailId: 'em_old', to: project.address, from, timestamp: now - 600 }),
                await deliver({ emailId: 'em_new', to: project.address, from, timestamp: now + 600 }),
                // Not JSON, and unsigned: refused for its signature, never parsed first.
                await deliver({ emailId: 'em_junk', to: project.address, from, secret: OTHER_SECRET, raw: '{not json' }),
                bare,
            ];
            expect(refused.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
            const codes = await Promise.all(refused.map(async (r) => ((await r.json()) as { error: { code: string } }).error.code));
            expect(new Set(codes)).toEqual(new Set(['WEBHOOK_SIGNATURE_REFUSED']));
            // Without the deployment's secret nothing is believed.
            delete process.env.PM_RESEND_WEBHOOK_SECRET;
            try {
                expect((await deliver({ emailId: 'em_unset', to: project.address, from })).status).toBe(401);
            } finally {
                process.env.PM_RESEND_WEBHOOK_SECRET = SECRET;
            }
            expect(await countInbound()).toBe(before);
            expect(enqueueMock).not.toHaveBeenCalled();
        });

        it('answers the same 200 and stores nothing for an unknown address, another domain, another event or a closed deployment', async () => {
            const before = await countInbound();
            const from = 'x@sender.example';
            const token = project.address.split('@')[0];
            const answers = [
                await deliver({ emailId: 'em_u1', to: `zzzzzzzzzzzz@${DOMAIN}`, from }),
                await deliver({ emailId: 'em_u2', to: `${token}@elsewhere.example`, from }),
                await deliver({ emailId: 'em_u3', to: project.address, from, raw: JSON.stringify({ type: 'email.sent', data: { email_id: 'em_u3' } }) }),
                await deliver({ emailId: 'em_u4', to: project.address, from, raw: JSON.stringify({ type: 'email.received', data: {} }) }),
                await deliver({ emailId: 'em_u5', to: project.address, from, raw: 'null' }),
            ];
            process.env.PM_INTAKE_EMAIL = '0';
            try {
                answers.push(await deliver({ emailId: 'em_u6', to: project.address, from }));
                // Closed, nothing is read: not even the signature.
                answers.push(await deliver({ emailId: 'em_u7', to: project.address, from, secret: OTHER_SECRET }));
            } finally {
                delete process.env.PM_INTAKE_EMAIL;
            }
            expect(answers.map((a) => a.status)).toEqual(Array(7).fill(200));
            expect(new Set(await Promise.all(answers.map((a) => a.text()))).size).toBe(1);
            expect(await countInbound()).toBe(before);
            expect(enqueueMock).not.toHaveBeenCalled();
        });

        it('a project that is archived, whose intake or email is off, and a workspace that lost PM or was deleted take nothing', async () => {
            const shut = await openProject('Shut', 'SHU');
            const before = await countInbound();
            const send = async () => {
                expect((await deliver({ emailId: `em_${SUITE}_${++seq}`, to: shut.address, from: 'x@sender.example' })).status).toBe(200);
                expect(await countInbound()).toBe(before);
            };
            await prisma.project.update({ where: { id: shut.id }, data: { archivedAt: new Date() } });
            await send();
            await prisma.project.update({ where: { id: shut.id }, data: { archivedAt: null } });
            await setProjectIntake(owner(), shut.id, { enabled: false });
            await send();
            await setProjectIntake(owner(), shut.id, { enabled: true, emailEnabled: false });
            await send();
            await setProjectIntake(owner(), shut.id, { enabled: true, emailEnabled: true });
            // PM leaves the workspace: the same answer, by the same door.
            process.env.MODULE_PREVIEW_PM_TENANTS = 'another-workspace';
            try {
                await send();
            } finally {
                process.env.MODULE_PREVIEW_PM_TENANTS = SLUG;
            }
            await prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: new Date() } });
            try {
                await send();
            } finally {
                await prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: null } });
            }
            expect(enqueueMock).not.toHaveBeenCalled();
            // Open again, it takes the next one.
            expect((await receive(msg(), shut.address)).outcome).toBe('REQUEST_CREATED');
        });

        it('an email that comes while the module may only be read is kept waiting, unread and unanswered, and becomes a request once the plan is paid', async () => {
            const mail = await openProject('Waiting', 'WAI');
            const [first, second] = [`em_${SUITE}_wait1`, `em_${SUITE}_wait2`];
            const [requests, asked] = [await countRequests(), new Date(Date.now() + INBOUND_WAITING_MS + 1000)];
            messages.set(first, msg({ subject: 'Asked while closed', verified: true }));
            messages.set(second, msg({ subject: 'Queued before', from: 'bob@sender.example' }));
            const system = () => buildTenantSystemJobContext({ tenantId, job: 'pm-intake-snooze-wake' });
            // One whose job was queued just before the plan lapsed: the job meets it so, and is not tried again.
            await deliver({ emailId: second, to: mail.address, from: 'bob@sender.example' });
            enqueueMock.mockClear();

            await withPmPlanLapsed(prisma, tenantId, async (paid) => {
                const res = await deliver({ emailId: first, to: mail.address, from: 'ada@sender.example' });
                // The provider hears what it always hears: nothing says that the plan lapsed.
                expect([res.status, await res.json()]).toEqual([200, { received: true }]);
                expect(await inboundOf(first)).toMatchObject({ status: 'PENDING', attempts: 0, outcome: null, projectId: mail.id, senderAddressHash: requesterAddressHash('ada@sender.example') });
                // Again: still one row, and still nothing asked of the queue.
                expect((await deliver({ emailId: first, to: mail.address, from: 'ada@sender.example' })).status).toBe(200);
                expect(await prisma.intakeInboundEmail.count({ where: { emailId: first } })).toBe(1);
                // A sender's throttle holds as ever.
                for (let i = 0; i < INBOUND_THROTTLE.senderPerHour; i++) await deliver({ emailId: `em_${SUITE}_flood${i}`, to: mail.address, from: 'flood@sender.example' });
                await deliver({ emailId: `em_${SUITE}_over`, to: mail.address, from: 'flood@sender.example' });
                expect(await inboundOf(`em_${SUITE}_over`)).toMatchObject({ status: 'DROPPED', outcome: 'THROTTLED_SENDER' });
                expect([enqueueMock.mock.calls, fetchSpy.mock.calls, await countRequests()]).toEqual([[], [], requests]);
                // The night's job would find nothing either, had it run.
                expect(await askWaitingInboundEmails(await system(), asked)).toEqual({ asked: 0 });
                await paid();
                await prisma.intakeInboundEmail.deleteMany({ where: { tenantId, emailId: { contains: 'flood' } } });

                // Younger than an hour, it may still have its job; after that the night asks for both.
                const night = Math.floor(asked.getTime() / DAY);
                expect(await askWaitingInboundEmails(await system())).toEqual({ asked: 0 });
                await askWaitingInboundEmails(await system(), asked);
                const jobs = enqueueMock.mock.calls.map((c) => c as [string, { tenantId: string; inboundId: string }, { jobId: string }]);
                const mine = await Promise.all([first, second].map(async (id) => (await inboundOf(id))!.id));
                expect(jobs.filter(([, { inboundId }]) => mine.includes(inboundId)).map(([name, , { jobId }]) => [name, jobId]).sort()).toEqual(mine.map((id) => ['pm-intake-email-fetch', `pm-intake-email-fetch-${id}-${night}`]).sort());
                for (const inboundId of mine) expect(await processInboundEmail({ tenantId, inboundId })).toBe('REQUEST_CREATED');
                expect(await askWaitingInboundEmails(await system(), asked)).toEqual({ asked: jobs.length - mine.length });
            });
            const [read] = await prisma.intakeRequest.findMany({ where: { tenantId, id: (await inboundOf(first))!.requestId! }, select: { id: true, projectId: true } });
            expect(read!.projectId).toBe(mail.id);
            // Its sender is answered then, as anybody is.
            expect(await acksFor(read!.id)).toHaveLength(1);
        });

        it('refuses a body over the cap with a 413 before reading the signature, and more than the bound a minute from one address with a 429', async () => {
            const raw = JSON.stringify({ type: 'email.received', data: { email_id: 'em_big', to: [project.address], pad: 'x'.repeat(WEBHOOK_MAX_BYTES) } });
            expect((await deliver({ emailId: 'em_big', to: project.address, from: 'x@sender.example', raw, secret: OTHER_SECRET })).status).toBe(413);

            process.env.RATE_LIMIT_ENABLED = '1';
            clearAllRateLimits();
            try {
                const ip = '198.51.100.77';
                const statuses: number[] = [];
                // guardrail-allow: n+1 — one request after another, up to the bound.
                for (let i = 0; i <= PM_INTAKE_EMAIL_WEBHOOK_LIMIT.maxAttempts; i++) statuses.push((await deliver({ emailId: 'em_rl', to: 'nobody', from: 'x@sender.example', secret: OTHER_SECRET, ip })).status);
                expect(statuses.pop()).toBe(429);
                expect(new Set(statuses)).toEqual(new Set([401]));
            } finally {
                restore('RATE_LIMIT_ENABLED');
                clearAllRateLimits();
            }
        });
    });

    describe('the fetch job', () => {
        it('makes a request from a verified sender: acknowledged with its reply address, rung, nothing personal in the audit entry', async () => {
            await prisma.notification.deleteMany({ where: { tenantId } });
            const { outcome, inbound, emailId } = await receive(msg({ verified: true, subject: '=?utf-8?B?UHJpbnRlciDwn5Sl?=', body: 'It smokes.\n\nOn Mon, Ada wrote:\n> older' }));
            expect(outcome).toBe('REQUEST_CREATED');
            expect(fetchSpy).toHaveBeenCalledWith(`https://api.resend.com/emails/receiving/${emailId}`, expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer re_test_key' }) }));
            expect(safeFetchMock).toHaveBeenCalledWith(`${DOWNLOAD}${emailId}?sig=x`, expect.objectContaining({ redirect: 'error' }));
            expect(inbound).toMatchObject({ status: 'PROCESSED', outcome: null, attempts: 1 });
            const request = await getIntakeRequest(owner(), inbound!.requestId!);
            expect(request).toMatchObject({
                channel: 'EMAIL',
                title: 'Printer 🔥',
                body: 'It smokes.',
                senderCheck: 'VERIFIED',
                requesterEmail: 'ada@sender.example',
                requesterName: 'Requester',
                requesterUpdates: 'CONFIRMED',
                senderBlockable: true,
                requesterUserId: null,
                followUps: [],
            });
            const stored = (await prisma.intakeRequest.findUnique({ where: { id: request.id } }))!;
            // The name, the address and the text are ciphertext at rest (the client decrypts, so read the columns raw).
            const [cipher] = await prisma.$queryRaw<Array<Record<string, string>>>`
                SELECT "requesterAddress", "requesterDisplayName", "requestBody" FROM "pm"."IntakeRequest" WHERE "id" = ${request.id}`;
            expect(JSON.stringify(cipher)).not.toMatch(/ada@|Requester|smokes/);

            const [ack, ...more] = await acksFor(request.id);
            expect(more).toEqual([]);
            expect(ack!.toEmail).toBe('ada@sender.example');
            const replyAddress = `${project.address.split('@')[0]}+r${stored.replyToken}@${DOMAIN}`;
            expect(ack!.bodyText).toContain(replyAddress);
            expect(ack!.replyTo).toBe(replyAddress);
            expect(`${ack!.subject}${ack!.bodyText}`).not.toMatch(/Printer|smokes/);

            const audit = await prisma.auditLog.findFirst({ where: { tenantId, action: 'INTAKE_REQUEST_RECEIVED', entityId: request.id } });
            expect(audit).toBeTruthy();
            expect(JSON.stringify(audit)).not.toMatch(/ada@|Printer|smokes|"Requester"/);
            expect(await prisma.notification.findMany({ where: { tenantId }, select: { userId: true, type: true } })).toEqual([{ userId: users.owner, type: 'PM_INTAKE_REQUEST_RECEIVED' }]);
            // The job again: the row is settled, so nothing more.
            expect(await processInboundEmail({ tenantId, inboundId: inbound!.id })).toBe('SKIPPED');
            expect(await prisma.intakeRequest.count({ where: { tenantId, sourceDedupeHash: stored.sourceDedupeHash } })).toBe(1);
        });

        it('stores an unauthenticated sender and never answers it, not even about the decision', async () => {
            const { outcome, inbound } = await receive(msg({ from: 'forged@sender.example' }));
            expect(outcome).toBe('REQUEST_CREATED');
            const request = await getIntakeRequest(owner(), inbound!.requestId!);
            expect(request).toMatchObject({ senderCheck: 'NONE', requesterUpdates: 'NONE' });
            expect(await acksFor(request.id)).toEqual([]);
            const mails = await prisma.notificationOutbox.count({ where: { tenantId } });
            await acceptIntakeRequest(owner(), request.id, { typeId }, request.version);
            expect(await prisma.notificationOutbox.count({ where: { tenantId } })).toBe(mails);
        });

        it('tells a verified sender about the decision, in words that name no form', async () => {
            const { inbound } = await receive(msg({ from: 'told@sender.example', verified: true }));
            const request = await getIntakeRequest(owner(), inbound!.requestId!);
            await acceptIntakeRequest(owner(), request.id, { typeId }, request.version);
            const told = await prisma.notificationOutbox.findMany({ where: { tenantId, type: 'PM_INTAKE_ACCEPTED', toEmail: 'told@sender.example' } });
            expect(told).toHaveLength(1);
            expect(told[0]!.bodyText).toContain('by email');
        });

        it("names a member by their verified address, never by an unverified one, nor one with no role in the module's workspace", async () => {
            const verified = await receive(msg({ from: emailOf('member'), verified: true }));
            expect((await getIntakeRequest(owner(), verified.inbound!.requestId!)).requesterUserId).toBe(users.member);
            const forged = await receive(msg({ from: emailOf('member') }));
            expect((await getIntakeRequest(owner(), forged.inbound!.requestId!)).requesterUserId).toBeNull();
            await prisma.tenantMembership.updateMany({ where: { tenantId, userId: users.norole }, data: { status: 'DEACTIVATED' } });
            const gone = await receive(msg({ from: emailOf('norole'), verified: true }));
            expect((await getIntakeRequest(owner(), gone.inbound!.requestId!)).requesterUserId).toBeNull();
        });

        it('stores a message once, and drops an auto-reply unanswered', async () => {
            const m = msg({ verified: true });
            expect((await receive(m)).outcome).toBe('REQUEST_CREATED');
            const [requests, mails] = [await countRequests(), await prisma.notificationOutbox.count({ where: { tenantId } })];
            const again = await receive({ ...m });
            expect(again.outcome).toBe('DUPLICATE');
            expect(again.inbound).toMatchObject({ status: 'DROPPED', outcome: 'DUPLICATE' });
            for (const header of ['Auto-Submitted: auto-replied', 'Precedence: bulk', 'X-Autoreply: yes']) {
                // guardrail-allow: n+1 — one delivery and its job per header.
                const auto = await receive(msg({ verified: true, extraHeaders: [header] }));
                expect(auto.inbound).toMatchObject({ status: 'DROPPED', outcome: 'AUTO_REPLY', requestId: null });
            }
            expect(await countRequests()).toBe(requests);
            expect(await prisma.notificationOutbox.count({ where: { tenantId } })).toBe(mails);
        });

        it('settles a delivery FAILED when Resend does not know the email, or stays away to the last attempt', async () => {
            const [missing, away] = [`em_${SUITE}_missing`, `em_${SUITE}_away`];
            await deliver({ emailId: missing, to: project.address, from: 'x@sender.example' });
            const row = (await inboundOf(missing))!;
            expect(await processInboundEmail({ tenantId, inboundId: row.id })).toBe('FAILED');
            expect(await inboundOf(missing)).toMatchObject({ status: 'FAILED', outcome: 'FETCH_NOT_FOUND' });

            await deliver({ emailId: away, to: project.address, from: 'x@sender.example' });
            const later = (await inboundOf(away))!;
            fetchSpy.mockImplementation(async () => new Response('', { status: 503 }));
            for (let attempt = 1; attempt < INBOUND_MAX_ATTEMPTS; attempt++) {
                // guardrail-allow: n+1 — the queue's own retries, one after another.
                await expect(processInboundEmail({ tenantId, inboundId: later.id })).rejects.toThrow('503');
            }
            expect(await inboundOf(away)).toMatchObject({ status: 'PENDING', attempts: INBOUND_MAX_ATTEMPTS - 1 });
            expect(await processInboundEmail({ tenantId, inboundId: later.id })).toBe('FAILED');
            expect(await inboundOf(away)).toMatchObject({ status: 'FAILED', outcome: 'FETCH_FAILED' });
        });

        it('stops at the job too: the address turned off meanwhile, a download host that is not the provider’s', async () => {
            const off = await openProject('Turned off', 'OFF');
            const emailId = `em_${SUITE}_off`;
            messages.set(emailId, msg());
            await deliver({ emailId, to: off.address, from: 'ada@sender.example' });
            await setProjectIntake(owner(), off.id, { enabled: true, emailEnabled: false });
            expect(await processInboundEmail({ tenantId, inboundId: (await inboundOf(emailId))!.id })).toBe('ADDRESS_OFF');

            // The raw message is not fetched from another host; the parsed fields are used, unauthenticated.
            const other = `em_${SUITE}_host`;
            await deliver({ emailId: other, to: project.address, from: 'ada@sender.example' });
            safeFetchMock.mockClear();
            fetchSpy.mockImplementation(
                async () => new Response(JSON.stringify({ id: other, from: 'ada@sender.example', subject: 'Fields only', text: 'Hi', message_id: `<${SUITE}-host@x>`, download_url: 'https://169.254.169.254/latest' }), { status: 200 }),
            );
            const row = (await inboundOf(other))!;
            expect(await processInboundEmail({ tenantId, inboundId: row.id })).toBe('REQUEST_CREATED');
            expect(safeFetchMock).not.toHaveBeenCalled();
            expect(await getIntakeRequest(owner(), (await inboundOf(other))!.requestId!)).toMatchObject({ title: 'Fields only', senderCheck: 'NONE' });
        });
    });

    describe('follow-ups', () => {
        it('adds a reply from the requester to its request, wakes a snoozed one, and turns another sender into a new request', async () => {
            const talk = await openProject('Talk', 'TLK');
            const first = await receive(msg({ from: 'bea@sender.example', verified: true }), talk.address);
            const request = await getIntakeRequest(owner(), first.inbound!.requestId!);
            const { replyToken } = (await prisma.intakeRequest.findUnique({ where: { id: request.id } }))!;
            const reply = `${talk.address.split('@')[0]}+r${replyToken}@${DOMAIN}`;
            await snoozeIntakeRequest(owner(), request.id, { until: '2099-01-01' }, request.version);

            const said = msg({ from: 'bea@sender.example', body: 'Still smoking.\n\n> It smokes.' });
            const follow = await receive(said, reply);
            expect(follow.outcome).toBe('FOLLOW_UP_ADDED');
            const after = await getIntakeRequest(owner(), request.id);
            expect(after.status).toBe('PENDING');
            expect(after.followUps).toEqual([expect.objectContaining({ body: 'Still smoking.', attachmentsDropped: 0 })]);
            const [cipher] = await prisma.$queryRaw<Array<{ followUpBody: string }>>`SELECT "followUpBody" FROM "pm"."IntakeFollowUp" WHERE "requestId" = ${request.id}`;
            expect(cipher!.followUpBody).not.toContain('smoking');
            const entries = await prisma.auditLog.findMany({ where: { tenantId, action: 'INTAKE_FOLLOW_UP_RECEIVED', entityId: request.id } });
            expect(entries).toHaveLength(1);
            expect(JSON.stringify(entries)).not.toMatch(/smoking|bea@/);
            // The same message again adds nothing.
            expect((await receive({ ...said }, reply)).inbound).toMatchObject({ status: 'DROPPED', outcome: 'DUPLICATE' });

            const stranger = await receive(msg({ from: 'eve@sender.example' }), reply);
            expect(stranger.outcome).toBe('REQUEST_CREATED');
            expect(stranger.inbound!.requestId).not.toBe(request.id);

            await declineIntakeRequest(owner(), request.id, { reason: 'NOT_PLANNED' }, after.version);
            const late = await receive(msg({ from: 'bea@sender.example', body: 'Hello?' }), reply);
            expect(late.inbound).toMatchObject({ status: 'DROPPED', outcome: 'REQUEST_CLOSED' });
            expect((await getIntakeRequest(owner(), request.id)).followUps).toHaveLength(1);
        });
    });

    describe('throttles', () => {
        it('records one delivery for 40 concurrent webhooks with the same svix-id', async () => {
            const emailId = `em_${SUITE}_dup`;
            const svixId = `msg_${SUITE}_dup`;
            messages.set(emailId, msg());
            const busy = await openProject('Repeats', 'REP');
            const responses = await Promise.all(Array.from({ length: 40 }, () => deliver({ emailId, to: busy.address, from: 'dup@sender.example', svixId })));
            expect(new Set(responses.map((r) => r.status))).toEqual(new Set([200]));
            expect(await prisma.intakeInboundEmail.count({ where: { OR: [{ svixId }, { emailId }] } })).toBe(1);
        });

        it('holds the per-sender throttle, then the per-address one, under concurrent deliveries; a throttled one is counted, never fetched', async () => {
            const noisy = await openProject('Noisy', 'NOI');
            const send = async (n: number, name: string, from: (i: number) => string) => {
                const statuses = (await Promise.all(Array.from({ length: n }, (_, i) => deliver({ emailId: `em_${SUITE}_${name}_${i}`, to: noisy.address, from: from(i) })))).map((r) => r.status);
                expect(new Set(statuses)).toEqual(new Set([200]));
                const rows = await prisma.intakeInboundEmail.findMany({ where: { emailId: { startsWith: `em_${SUITE}_${name}_` } }, select: { status: true, outcome: true } });
                expect(rows).toHaveLength(n);
                return rows;
            };
            const one = await send(15, 'noisy', () => 'noisy@sender.example');
            expect(one.filter((r) => r.status === 'PENDING')).toHaveLength(INBOUND_THROTTLE.senderPerHour);
            expect(one.filter((r) => r.outcome === 'THROTTLED_SENDER')).toHaveLength(15 - INBOUND_THROTTLE.senderPerHour);
            const room = INBOUND_THROTTLE.addressPerHour - 15;
            const many = await send(25, 'many', (i) => `s${i}@many.example`);
            expect(many.filter((r) => r.status === 'PENDING')).toHaveLength(room);
            expect(many.filter((r) => r.outcome === 'THROTTLED')).toHaveLength(25 - room);
            expect(enqueueMock).toHaveBeenCalledTimes(INBOUND_THROTTLE.senderPerHour + room);
            expect(fetchSpy).not.toHaveBeenCalled();
        });
    });

    describe('blocked senders', () => {
        let shield = { id: '', address: '' };
        beforeAll(async () => {
            shield = await openProject('Shield', 'SHD');
        });

        it('drops a blocked address at the webhook and, blocked meanwhile, at the job; across the workspace too', async () => {
            const block = await blockSender(owner(), { email: 'Spam@Sender.example', projectId: shield.id });
            expect(block.created).toBe(true);
            expect((await blockSender(owner(), { email: 'spam@sender.example', projectId: shield.id })).created).toBe(false);
            const atHook = await receive(msg({ from: 'spam@sender.example' }), shield.address);
            expect(atHook.row).toMatchObject({ status: 'DROPPED', outcome: 'BLOCKED' });
            expect(enqueueMock).not.toHaveBeenCalled();
            // On that project only.
            expect((await receive(msg({ from: 'spam@sender.example' }))).outcome).toBe('REQUEST_CREATED');

            const emailId = `em_${SUITE}_late_block`;
            messages.set(emailId, msg({ from: 'later@sender.example' }));
            await deliver({ emailId, to: shield.address, from: 'later@sender.example' });
            const row = (await inboundOf(emailId))!;
            expect(row.status).toBe('PENDING');
            await blockSender(owner(), { email: 'later@sender.example', projectId: null });
            expect(await processInboundEmail({ tenantId, inboundId: row.id })).toBe('BLOCKED');

            expect((await listBlockedSenders(owner())).map((b) => b.projectId)).toEqual(expect.arrayContaining([shield.id, null]));
            expect(await listBlockedSenders(owner(), { email: 'LATER@sender.example' })).toEqual([expect.objectContaining({ projectId: null })]);
            // The address itself is never stored: the row holds its keyed hash only.
            const raw = await prisma.$queryRaw<Array<Record<string, unknown>>>`SELECT * FROM "pm"."IntakeBlockedSender" WHERE "tenantId" = ${tenantId}`;
            expect(raw).toHaveLength(2);
            expect(JSON.stringify(raw)).not.toMatch(/sender\.example/i);

            // Unblocked, the next one is taken; both are audited, without the address.
            await unblockSender(owner(), block.row.id);
            expect((await receive(msg({ from: 'spam@sender.example' }), shield.address)).outcome).toBe('REQUEST_CREATED');
            const entries = await prisma.auditLog.findMany({ where: { tenantId, entity: 'IntakeBlockedSender', action: { startsWith: 'INTAKE_' } } });
            expect(entries.map((e) => e.action).sort()).toEqual(['INTAKE_SENDER_BLOCKED', 'INTAKE_SENDER_BLOCKED', 'INTAKE_SENDER_UNBLOCKED']);
            expect(JSON.stringify(entries)).not.toMatch(/sender\.example/i);
            expect(JSON.stringify(entries)).not.toContain(requesterAddressHash('spam@sender.example'));
            await expect(unblockSender(owner(), block.row.id)).rejects.toMatchObject({ status: 404 });
        });

        it('is managed under pm_intake.manage: a member may neither list, block nor unblock', async () => {
            const refused = { status: 403 };
            await expect(listBlockedSenders(member())).rejects.toMatchObject(refused);
            await expect(blockSender(member(), { email: 'a@b.example', projectId: null })).rejects.toMatchObject(refused);
            await expect(unblockSender(member(), 'any')).rejects.toMatchObject(refused);
            await expect(blockSender(owner(), { email: 'a@b.example', projectId: 'no-such-project' })).rejects.toMatchObject({ status: 404 });
        });

        it('declines as spam and blocks the sender; a member may decline but not block', async () => {
            const { inbound } = await receive(msg({ from: 'junk@sender.example' }), shield.address);
            const request = await getIntakeRequest(owner(), inbound!.requestId!);
            await expect(declineIntakeRequest(member(), request.id, { reason: 'SPAM', blockSender: true }, request.version)).rejects.toMatchObject({ status: 403 });
            await expect(declineIntakeRequest(owner(), request.id, { reason: 'OTHER', blockSender: true }, request.version)).rejects.toMatchObject({ status: 400 });
            const declined = await declineIntakeRequest(owner(), request.id, { reason: 'SPAM', blockSender: true }, request.version);
            expect(declined).toMatchObject({ status: 'DECLINED', declineReason: 'SPAM' });
            expect(await listBlockedSenders(owner(), { email: 'junk@sender.example' })).toEqual([expect.objectContaining({ projectId: shield.id })]);
            const entry = await prisma.auditLog.findFirst({ where: { tenantId, action: 'INTAKE_SENDER_BLOCKED' }, orderBy: { createdAt: 'desc' } });
            expect(JSON.stringify(entry)).toContain('SPAM_DECLINE');
            expect(JSON.stringify(entry)).not.toMatch(/junk|sender\.example/);
            expect((await receive(msg({ from: 'junk@sender.example' }), shield.address)).row).toMatchObject({ status: 'DROPPED', outcome: 'BLOCKED' });

            // A colleague's internal request has no address to block, and stays undecided.
            const form = await createIntakeForm(owner(), { projectId: shield.id, name: 'Colleagues', published: true, definition: { fields: [] } } as never);
            const internal = await sendIntakeRequest(member(), form.id, { title: 'From a colleague', answers: {} });
            const read = await getIntakeRequest(owner(), internal.id);
            expect(read).toMatchObject({ senderBlockable: false, senderCheck: null, followUps: [] });
            await expect(declineIntakeRequest(owner(), internal.id, { reason: 'SPAM', blockSender: true }, read.version)).rejects.toMatchObject({ status: 409, details: { reason: 'NO_SENDER_ADDRESS' } });
            expect((await getIntakeRequest(owner(), internal.id)).status).toBe('PENDING');
        });
    });

    describe('the address in Settings', () => {
        it('is generated anew, retiring the old one; turned off, it takes nothing; on needs the deployment open', async () => {
            const spare = await openProject('Spare', 'SPA');
            const rotated = await rotateProjectIntakeAddress(owner(), spare.id);
            expect(rotated.emailAddress).toMatch(new RegExp(`^[a-z2-9]{12}@${DOMAIN.replaceAll('.', '\\.')}$`));
            expect(rotated.emailAddress).not.toBe(spare.address);
            const audited = await prisma.auditLog.findMany({ where: { tenantId, action: 'INTAKE_ADDRESS_ROTATED' } });
            expect(audited).toHaveLength(1);
            expect(JSON.stringify(audited)).not.toContain(rotated.emailAddress!.split('@')[0]);
            expect((await receive(msg(), spare.address)).row).toBeNull();
            expect((await receive(msg(), rotated.emailAddress!)).outcome).toBe('REQUEST_CREATED');

            await setProjectIntake(owner(), spare.id, { enabled: true, emailEnabled: false });
            expect((await receive(msg(), rotated.emailAddress!)).row).toBeNull();
            process.env.PM_INTAKE_EMAIL = '0';
            try {
                await expect(setProjectIntake(owner(), spare.id, { enabled: true, emailEnabled: true })).rejects.toMatchObject({ status: 409, details: { reason: 'INBOUND_EMAIL_CLOSED' } });
            } finally {
                delete process.env.PM_INTAKE_EMAIL;
            }
            // Turning it back on keeps the address; leaving it out leaves it.
            expect(await setProjectIntake(owner(), spare.id, { enabled: true, emailEnabled: true })).toMatchObject({ emailEnabled: true, emailAddress: rotated.emailAddress });
            await setProjectIntake(owner(), spare.id, { enabled: true });
            expect((await listProjectIntakeSettings(owner())).find((p) => p.projectId === spare.id)).toMatchObject({ emailEnabled: true, emailAddress: rotated.emailAddress });
            await expect(rotateProjectIntakeAddress(member(), spare.id)).rejects.toMatchObject({ status: 403 });
            const plain = (await createProject(owner(), { teamId, name: 'Plain', keyPrefix: 'PLN' })).id;
            await expect(rotateProjectIntakeAddress(owner(), plain)).rejects.toMatchObject({ status: 409, details: { reason: 'NO_ADDRESS' } });
        });
    });

    describe('hostile mail', () => {
        it('stores every payload of a subject, a name and a body sanitised, and the acknowledgement carries no CR or LF in a header', async () => {
            const fuzz = await openProject('Hostile', 'HOS');
            for (const [i, p] of PAYLOADS.entries()) {
                const from = `grace${i}@sender.example`;
                const raw = [
                    `Authentication-Results: ${AUTHSERV}; dmarc=pass header.from=sender.example`,
                    `From: "Grace ${p.replace(/[\r\n"]/g, ' ')}" <${from}>`,
                    `Subject: ${`S${i} ${p}`.replace(/\r\n/g, '\r\n ')}`, // folded, as a header must be
                    `Message-ID: <${SUITE}-inj-${i}@sender.example>`,
                    'Content-Type: text/html; charset=utf-8',
                    '',
                    `<p>Text ${p}</p>`,
                ].join('\r\n');
                // guardrail-allow: n+1 — one delivery, its job and its request per payload.
                const { outcome, inbound } = await receive(msg({ from, raw }), fuzz.address);
                expect(outcome).toBe('REQUEST_CREATED');
                const r = await getIntakeRequest(owner(), inbound!.requestId!);
                expect(r.title).not.toMatch(CONTROL_OR_BIDI);
                expect(r.requesterName ?? '').not.toMatch(CONTROL_OR_BIDI);
                for (const stored of [r.title, r.body, r.requesterName]) expect(elementsIn(stored)).toBe(0);
                expect(await acksFor(r.id)).toHaveLength(1);
            }
            const mails = await prisma.notificationOutbox.findMany({ where: { tenantId }, select: { toEmail: true, subject: true } });
            for (const m of mails) expect(`${m.toEmail}${m.subject}`).not.toMatch(/[\r\n]/);
        });

        it('a subject that is only markup is a request with no subject, not a delivery that fails for good', async () => {
            const { outcome, inbound } = await receive(msg({ from: 'blank@sender.example', subject: '<b></b>\u202e' }));
            expect(outcome).toBe('REQUEST_CREATED');
            expect((await getIntakeRequest(owner(), inbound!.requestId!)).title.length).toBeGreaterThan(0);
        });

        it('makes one request from a 1 MB email of 2,000 parts, its attachments counted, in bounded time', async () => {
            const filler = 'x'.repeat(500);
            const head = `From: big@sender.example\r\nSubject: Many parts\r\nMessage-ID: <${SUITE}-parts@sender.example>\r\nContent-Type: multipart/mixed; boundary="p"\r\n\r\n--p\r\nContent-Type: text/plain\r\n\r\nSee attached.\r\n`;
            const raw = `${head}${`--p\r\nContent-Type: application/octet-stream\r\n\r\n${filler}\r\n`.repeat(1_999)}--p--\r\n`;
            expect(raw.length).toBeGreaterThan(1_000_000);
            const t0 = Date.now();
            const { outcome, inbound } = await receive(msg({ from: 'big@sender.example', raw }));
            expect(outcome).toBe('REQUEST_CREATED');
            expect(Date.now() - t0).toBeLessThan(15_000);
            expect(await getIntakeRequest(owner(), inbound!.requestId!)).toMatchObject({ title: 'Many parts', attachmentsDropped: 1_999 });
        });
    });

    describe('the purge and the chain', () => {
        it('purges deliveries past 30 days, whatever became of them, and keeps the rest', async () => {
            const row = (name: string, status: 'PROCESSED' | 'PENDING', days: number) => ({
                tenantId,
                projectId: project.id,
                svixId: `${name}-${SUITE}`,
                emailId: `${name}-${SUITE}`,
                status,
                createdAt: new Date(Date.now() - days * DAY),
            });
            await prisma.intakeInboundEmail.createMany({ data: [row('old-1', 'PROCESSED', 31), row('old-2', 'PENDING', 31), row('young', 'PENDING', 29)] });
            const before = await countInbound();
            await purgeDecidedRequests(await buildTenantSystemJobContext({ tenantId, tenantSlug: SLUG, job: 'pm-intake-purge' }), new Date());
            expect(await countInbound()).toBe(before - 2);
            expect(await inboundOf(`young-${SUITE}`)).toBeTruthy();
            expect(await prisma.auditLog.count({ where: { tenantId, action: 'INTAKE_INBOUND_EMAILS_PURGED' } })).toBe(1);
        });

        it('the audit chain verifies', async () => {
            expect((await verifyAuditChain(tenantId)).valid).toBe(true);
        });
    });
});
