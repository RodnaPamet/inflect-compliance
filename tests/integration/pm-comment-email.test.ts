/**
 * Comment by email in the PM module (Islestone module A38a; Islestone's
 * `tests/integration/comment-email.test.ts` and `comment-email-isolation.test.ts`,
 * sub-phase 5.4d, same licensor; its owner decisions 714 to 717 and 755 to
 * 758), against a real database, as `app_user`. No real Resend call: the
 * webhook's deliveries are signed here with a test secret, Resend's API is a
 * `global.fetch` fake and the raw message a `safeFetch` fake.
 *
 *   - out: a watcher who asked to hear of comments hears one as itself, in
 *     place of "watched work item updated"; the email carries the comment's
 *     text and, for who may comment, their own reply address; so does a
 *     mention's in a comment, never one in a description; while the deployment
 *     keeps it closed, neither, and no address is made; the outbox sends the
 *     address and keeps no body once sent;
 *   - in: the webhook stores a reply and fetches nothing; the member's own
 *     verified reply becomes their comment, once; anything else is settled with
 *     its code, and rings the member only when the reply was theirs;
 *   - the throttle, the sweep and the purge; two workspaces; the migration.
 *
 * No audit entry, log line or bell holds an address, a token, a subject or a text.
 */
import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

const enqueueMock = jest.fn(async (..._a: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...a: unknown[]) => enqueueMock(...a) }));
const safeFetchMock = jest.fn<Promise<Response>, [string, RequestInit?]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => safeFetchMock(url, init),
}));

import { POST as webhookRoute } from '@/app/api/pm-email/resend/route';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { processOutbox } from '@/app-layer/notifications/processOutbox';
import { CommentEmailRepository } from '@/app-layer/repositories/pm/CommentEmailRepository';
import type { RequestContext } from '@/app-layer/types';
import { COMMENT_EMAIL_MAX_ATTEMPTS, COMMENT_EMAIL_STALE_MS, COMMENT_EMAIL_THROTTLE, processCommentEmail, purgeCommentEmails, sweepCommentEmails } from '@/app-layer/usecases/pm/comment-email';
import { COMMENT_ADDRESS_LIFETIME_DAYS } from '@/app-layer/usecases/pm/comment-mail';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { getEmailProvider, setEmailProvider, StubEmailProvider } from '@/lib/mailer';
import { logger } from '@/lib/observability/logger';
import { commentTokenHash } from '@/lib/pm/comment-email/token';
import { parseCommentAddress } from '@/lib/pm/intake/email/address';
import { svixSignature } from '@/lib/pm/intake/email/svix';
import { clearAllRateLimits } from '@/lib/security/rate-limit';

import { prismaTestClient } from '../helpers/db';
import { PmApiWorld } from '../helpers/pm-api-world';
import { dueOf, withKnowledgeOpen } from '../helpers/pm-knowledge-open';
import { withPmPlanLapsed } from '../helpers/pm-plan-lapsed';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const SUITE = `pm-cmail-${randomUUID().slice(0, 8)}`;
const prisma: PrismaClient = prismaTestClient();
const world = new PmApiWorld(prisma, SUITE);
const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'; // pragma: allowlist secret — Svix's published test vector
const AUTHSERV = 'mx.inbound.test';
const DOMAIN = 'in.islestone.cloud';
const DOWNLOAD = 'https://inbound.resend.com/raw/';
const DAY = 24 * 60 * 60 * 1000;
const TEXT = 'the words of the comment';

interface Message {
    from: string;
    body: string;
    messageId: string;
    verified: boolean;
    extraHeaders?: string[];
    attachment?: boolean;
}
const messages = new Map<string, Message>();

function eml(m: Message): string {
    const domain = m.from.split('@')[1];
    const part = ['Content-Type: text/plain; charset=utf-8', '', m.body];
    return [
        ...(m.verified ? [`Authentication-Results: ${AUTHSERV}; spf=pass smtp.mailfrom=${domain}; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain}`] : []),
        `From: Member <${m.from}>`,
        'Subject: Re: a secret subject',
        `Message-ID: <${m.messageId}>`,
        ...(m.extraHeaders ?? []),
        ...(m.attachment
            ? ['Content-Type: multipart/mixed; boundary="b1"', '', '--b1', ...part, '--b1', 'Content-Type: image/png', 'Content-Disposition: attachment; filename="photo.png"', 'Content-Transfer-Encoding: base64', '', 'AAAA', '--b1--']
            : part),
    ].join('\r\n');
}

describeFn('comment by email', () => {
    const KEYS = ['PM_RESEND_API_KEY', 'PM_RESEND_WEBHOOK_SECRET', 'PM_INTAKE_EMAIL_AUTHSERV_ID', 'PM_INTAKE_EMAIL', 'PM_INTAKE_EMAIL_DOMAIN', 'PM_EMAIL_COMMENTS'] as const;
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    const realFetch = global.fetch;
    const realProvider = getEmailProvider();
    const fetchSpy = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
    const logLines: string[] = [];
    let owner: RequestContext;
    let tenantId = '';
    let seq = 0;
    const emailOf = (who: string) => `${SUITE}-${who}@example.com`;
    const as = (who: string, pmRole: string, role: 'EDITOR' | 'READER') => world.as(who, tenantId, pmRole, role);
    const open = (on: boolean) => {
        process.env.PM_EMAIL_COMMENTS = on ? '1' : '0';
    };

    beforeAll(async () => {
        process.env.PM_RESEND_API_KEY = 're_test_key';
        process.env.PM_RESEND_WEBHOOK_SECRET = SECRET;
        process.env.PM_INTAKE_EMAIL_AUTHSERV_ID = AUTHSERV;
        delete process.env.PM_INTAKE_EMAIL_DOMAIN;
        // Intake stays closed: a comment needs only its own switch.
        process.env.PM_INTAKE_EMAIL = '0';
        global.fetch = fetchSpy as unknown as typeof fetch;
        await world.build();
        owner = world.a.ctx;
        tenantId = world.a.tenantId;
        for (const who of ['mia', 'ivo', 'max', 'leo']) await world.person(who, tenantId, 'EDITOR');
        await world.person('rita', tenantId, 'READER');
        // Mia and Rita ask to hear of comments, in the bell and at once; Ivo asked for nothing.
        for (const ctx of [as('mia', 'MEMBER', 'EDITOR'), as('rita', 'VIEWER', 'READER')]) await updateMyPmNotificationPreferences(ctx, [{ type: 'PM_WORK_ITEM_COMMENTED', inApp: true, email: 'IMMEDIATE' }]);
        for (const level of ['debug', 'info', 'warn', 'error'] as const) {
            jest.spyOn(logger, level).mockImplementation((message: string, fields?: unknown) => {
                logLines.push(`${message} ${JSON.stringify(fields ?? {})}`);
            });
        }
    });

    afterAll(async () => {
        jest.restoreAllMocks();
        global.fetch = realFetch;
        setEmailProvider(realProvider);
        for (const k of KEYS) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        clearAllRateLimits();
        await world.destroy();
    });

    beforeEach(async () => {
        open(true);
        enqueueMock.mockReset().mockResolvedValue({ id: 'job' });
        fetchSpy.mockReset().mockImplementation(async (input) => {
            const id = decodeURIComponent(String(input).split('/emails/receiving/')[1] ?? '');
            const m = messages.get(id);
            if (!m) return new Response('{}', { status: 404 });
            return new Response(JSON.stringify({ id, from: m.from, subject: 'Re: a secret subject', message_id: `<${m.messageId}>`, text: m.body, download_url: `${DOWNLOAD}${id}?sig=x` }), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        safeFetchMock.mockReset().mockImplementation(async (url) => {
            const m = messages.get(url.slice(DOWNLOAD.length).split('?')[0]!);
            return m ? new Response(eml(m), { status: 200 }) : new Response('', { status: 404 });
        });
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        await prisma.inboundCommentEmail.deleteMany({ where: { tenantId } });
    });

    /** An item these people watch, with nothing told yet. */
    async function watchedItem(title: string, watchers: readonly string[] = ['mia'], projectId = world.a.projectId) {
        const item = await createWorkItem(owner, { projectId, typeId: world.a.typeId, title });
        for (const who of watchers) await addWatcher(owner, item.id, world.users[who]!);
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        return item;
    }
    const bells = async () => {
        const name = new Map(Object.entries(world.users).map(([k, id]) => [id, k]));
        const rows = await prisma.notification.findMany({ where: { tenantId }, select: { userId: true, type: true, message: true } });
        return rows.map((r) => `${name.get(r.userId)}: ${r.type} ${r.message}`).sort();
    };
    const mailsTo = (who: string) => prisma.notificationOutbox.findMany({ where: { tenantId, toEmail: emailOf(who) }, orderBy: { createdAt: 'asc' } });

    /** An item Mia watches, and the reply address the email about its comment carried. */
    async function itemWithAddress(title: string, who = 'mia', projectId?: string) {
        const item = await watchedItem(title, [who], projectId);
        await addComment(owner, item.id, { body: `Hello <@${world.users[who]!}> ${TEXT}` });
        const [mail] = await mailsTo(who);
        await prisma.notification.deleteMany({ where: { tenantId } });
        return { item, address: mail!.replyTo! };
    }

    function deliver(emailId: string, to: string, svixId = `msg_${SUITE}_${++seq}`, secret = SECRET) {
        const ts = String(Math.floor(Date.now() / 1000));
        const body = JSON.stringify({ type: 'email.received', data: { email_id: emailId, from: 'whoever@example.com', to: ['Somebody <other@example.com>'], cc: [to] } });
        return webhookRoute(
            new NextRequest('http://localhost/api/pm-email/resend', {
                method: 'POST',
                body,
                headers: { 'content-type': 'application/json', 'svix-id': svixId, 'svix-timestamp': ts, 'svix-signature': `v1,${svixSignature(secret, svixId, ts, body)}`, 'x-forwarded-for': `198.51.100.${(seq % 200) + 1}` },
            }),
            { params: Promise.resolve({}) } as never,
        );
    }
    const inboundOf = (emailId: string) => prisma.inboundCommentEmail.findUnique({ where: { emailId } });

    /** Receive a message end to end: the webhook, then the job it queued. */
    async function receive(address: string, over: Partial<Message> = {}) {
        const emailId = `em_${SUITE}_${++seq}`;
        messages.set(emailId, { from: emailOf('mia'), body: 'My answer.\n\nOn Tue, 22 Dec 2026, Olive wrote:\n> the words', messageId: `${SUITE}-${seq}@example.com`, verified: true, ...over });
        expect((await deliver(emailId, address)).status).toBe(200);
        const row = await inboundOf(emailId);
        const outcome = row?.status === 'PENDING' ? await processCommentEmail({ tenantId, inboundId: row.id }) : null;
        return { emailId, outcome, row: await inboundOf(emailId) };
    }
    const commentsOn = (workItemId: string) => runInTenantContext(owner, (db) => db.pmComment.findMany({ where: { workItemId }, orderBy: { createdAt: 'asc' } }));

    describe('what an email about a comment carries', () => {
        it('a watcher who asked hears the comment as itself, with its text and their own reply address; the others as before', async () => {
            const item = await watchedItem('Export', ['mia', 'ivo', 'rita']);
            const label = `${item.key} "Export"`;
            await addComment(owner, item.id, { body: TEXT });
            expect(await bells()).toEqual([
                `ivo: PM_WORK_ITEM_WATCH_UPDATE ${label}: new comment`,
                `mia: PM_WORK_ITEM_COMMENTED olive commented on ${label}.`,
                `rita: PM_WORK_ITEM_COMMENTED olive commented on ${label}.`,
            ]);
            const [mia] = await mailsTo('mia');
            const [rita] = await mailsTo('rita');
            expect(await mailsTo('ivo')).toEqual([]);
            expect(mia).toMatchObject({ type: 'PM_WORK_ITEM_COMMENTED', bodyText: expect.stringContaining(TEXT) });
            expect(mia!.bodyText).toContain('Reply to this email to comment.');
            const token = parseCommentAddress(mia!.replyTo!, DOMAIN)!;
            // Rita reads and may not comment: the text, and no address.
            expect([rita!.replyTo, rita!.bodyText.includes(TEXT), rita!.bodyText.includes('Reply to this email')]).toEqual([null, true, false]);
            const rows = await prisma.emailCommentAddress.findMany({ where: { tenantId, workItemId: item.id } });
            expect(rows.map((r) => [r.userId, r.tokenHash])).toEqual([[world.users.mia, commentTokenHash(token)]]);
            expect(JSON.stringify(rows)).not.toContain(token);

            // A later email carries the same address, its life moved on; an expired one is replaced.
            await prisma.emailCommentAddress.updateMany({ where: { workItemId: item.id }, data: { expiresAt: new Date(Date.now() + DAY) } });
            await addComment(owner, item.id, { body: 'again' });
            const second = (await mailsTo('mia')).at(-1)!;
            expect(second.replyTo).toBe(mia!.replyTo);
            const [kept] = await prisma.emailCommentAddress.findMany({ where: { workItemId: item.id } });
            expect(kept!.expiresAt.getTime()).toBeGreaterThan(Date.now() + (COMMENT_ADDRESS_LIFETIME_DAYS - 1) * DAY);
            await prisma.emailCommentAddress.updateMany({ where: { workItemId: item.id }, data: { createdAt: new Date(0), expiresAt: new Date(Date.now() - 1000) } });
            await addComment(owner, item.id, { body: 'much later' });
            expect((await mailsTo('mia')).at(-1)!.replyTo).not.toBe(mia!.replyTo);
        });

        it("a mention's email carries both too, for a comment and never for a description", async () => {
            const item = await watchedItem('Mentions', []);
            const mention = `<@${world.users.ivo!}>`;
            await addComment(owner, item.id, { body: `${mention} ${TEXT}` });
            const [mail] = await mailsTo('ivo');
            expect(mail).toMatchObject({ type: 'PM_WORK_ITEM_MENTIONED', bodyText: expect.stringContaining(`@ivo ${TEXT}`) });
            expect(parseCommentAddress(mail!.replyTo!, DOMAIN)).not.toBeNull();
            await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
            // Whoever is deactivated is named as on the item's page, and never by an address (8.1d).
            const set = (status: 'ACTIVE' | 'DEACTIVATED') => prisma.tenantMembership.updateMany({ where: { tenantId, userId: world.users.mia }, data: { status } });
            await set('DEACTIVATED');
            await addComment(owner, item.id, { body: `${mention} asks <@${world.users.mia!}>` });
            await set('ACTIVE');
            expect((await mailsTo('ivo'))[0]!.bodyText).toContain('@ivo asks @mia');
            await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
            await updateWorkItem(owner, item.id, { description: `${mention} in the description` }, item.version);
            const [plain] = await mailsTo('ivo');
            expect([plain!.replyTo, plain!.bodyText.includes('in the description of'), plain!.bodyText.includes('Reply to')]).toEqual([null, true, false]);
        });

        it('closed: neither text nor address, and none is made', async () => {
            open(false);
            const item = await watchedItem('Closed');
            await addComment(owner, item.id, { body: `<@${world.users.ivo!}> ${TEXT}` });
            const mails = [...(await mailsTo('mia')), ...(await mailsTo('ivo'))];
            expect(mails.map((m) => [m.type, m.replyTo, m.bodyText.includes(TEXT)])).toEqual([['PM_WORK_ITEM_COMMENTED', null, false], ['PM_WORK_ITEM_MENTIONED', null, false]]);
            expect(await prisma.emailCommentAddress.count({ where: { workItemId: item.id } })).toBe(0);
        });

        it('the outbox sends to the reply address and keeps no body once sent', async () => {
            const item = await watchedItem('Outbox');
            await addComment(owner, item.id, { body: TEXT });
            const [queued] = await mailsTo('mia');
            const stub = new StubEmailProvider();
            setEmailProvider(stub);
            expect(await processOutbox({ tenantId })).toMatchObject({ sent: 1, failed: 0 });
            expect(stub.sentMessages).toEqual([expect.objectContaining({ to: emailOf('mia'), replyTo: queued!.replyTo, text: expect.stringContaining(TEXT) })]);
            expect(await mailsTo('mia')).toEqual([expect.objectContaining({ status: 'SENT', bodyText: '', bodyHtml: null })]);
        });
    });

    describe('a reply', () => {
        it("becomes the member's comment: the text above the quote, once, its attachment counted, with a comment's own effects", async () => {
            const { item, address } = await itemWithAddress('Replied');
            await addWatcher(owner, item.id, world.users.ivo!);
            const emailId = `em_${SUITE}_first`;
            messages.set(emailId, { from: emailOf('mia').toUpperCase(), body: 'My answer.\n\nOn Tue, 22 Dec 2026, Olive wrote:\n> the words', messageId: `${SUITE}-first@example.com`, verified: true, attachment: true });
            const svixId = `msg_${SUITE}_first`;
            expect(await (await deliver(emailId, address, svixId)).json()).toEqual({ received: true });
            const row = (await inboundOf(emailId))!;
            expect(row).toMatchObject({ tenantId, status: 'PENDING', userId: world.users.mia, workItemId: item.id, outcomeCode: null });
            const queued = ['pm-comment-email-fetch', { tenantId, inboundId: row.id }, { jobId: `pm-comment-email-fetch-${row.id}-0` }];
            expect(enqueueMock.mock.calls).toEqual([queued]);
            expect([fetchSpy.mock.calls.length, safeFetchMock.mock.calls.length]).toEqual([0, 0]);
            // The provider's retry: one row, queued again while it waits.
            await deliver(emailId, address, svixId);
            expect(enqueueMock.mock.calls).toEqual([queued, queued]);

            expect(await withKnowledgeOpen(() => processCommentEmail({ tenantId, inboundId: row.id }))).toBe('POSTED');
            const posted = (await commentsOn(item.id)).at(-1)!;
            expect(posted).toMatchObject({ authorUserId: world.users.mia, body: 'My answer.' });
            // A comment made of an email is due in the knowledge index like any other (6.5b2).
            expect(await dueOf(prisma, posted.id)).toEqual([posted.id]);
            expect(await inboundOf(emailId)).toMatchObject({ status: 'PROCESSED', commentId: posted.id, senderCheck: 'VERIFIED', attachmentsDropped: 1, leaseUntil: null });
            expect(await bells()).toContain(`ivo: PM_WORK_ITEM_WATCH_UPDATE ${item.key} "Replied": new comment`);
            const audits = await prisma.auditLog.findMany({ where: { tenantId, entityId: posted.id, action: { startsWith: 'COMMENT_' } }, orderBy: { createdAt: 'asc' } });
            const stamp = expect.objectContaining({ via: 'email', inboundCommentEmailId: row.id });
            expect(audits.map((a) => [a.action, a.userId, a.metadataJson])).toEqual([
                ['COMMENT_ADDED', world.users.mia, stamp],
                ['COMMENT_EMAIL_POSTED', world.users.mia, stamp],
            ]);
            // Settled: the job again, the delivery again, and the same message in another delivery write nothing.
            expect(await processCommentEmail({ tenantId, inboundId: row.id })).toBe('SKIPPED');
            enqueueMock.mockClear();
            await deliver(emailId, address, svixId);
            expect(enqueueMock).not.toHaveBeenCalled();
            const again = await receive(address, { messageId: `${SUITE}-first@example.com` });
            expect([again.outcome, again.row!.outcomeCode]).toEqual(['DROPPED', 'DUPLICATE']);
            expect(await commentsOn(item.id)).toHaveLength(2);
        });

        it('not verified as the member: dropped, and the member hears it in the app alone', async () => {
            const { item, address } = await itemWithAddress('Unverified');
            await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
            const { outcome, row } = await receive(address, { verified: false });
            expect([outcome, row!.outcomeCode]).toEqual(['DROPPED', 'SENDER_UNVERIFIED']);
            expect(await bells()).toEqual([`mia: PM_EMAIL_COMMENT_NOT_POSTED Your email reply to ${item.key} "Unverified" could not be posted. Your email could not be verified as sent by you. Comment in Islestone instead.`]);
            expect((await listPmInbox(as('mia', 'MEMBER', 'EDITOR'), { view: 'inbox' } as never)).items.map((i) => i.type)).toEqual(['PM_EMAIL_COMMENT_NOT_POSTED']);
            expect(await prisma.notificationOutbox.count({ where: { tenantId } })).toBe(0);
            expect(await commentsOn(item.id)).toHaveLength(1);
        });

        it("from another address, a look-alike's or an auto-reply: dropped, and nobody is rung", async () => {
            const { item, address } = await itemWithAddress('Strangers');
            const codes = [];
            for (const over of [{ from: emailOf('ivo') }, { from: emailOf('mia').replace('i', '\u0456') }, { extraHeaders: ['Auto-Submitted: auto-replied'] }]) codes.push((await receive(address, over)).row!.outcomeCode);
            expect(codes).toEqual(['SENDER_MISMATCH', 'SENDER_MISMATCH', 'AUTO_REPLY']);
            expect([await bells(), (await commentsOn(item.id)).length]).toEqual([[], 1]);
        });

        it('with nothing above the quote, from who may no longer comment, or about an item gone: one bell each, which names it only while they see it', async () => {
            const { item, address } = await itemWithAddress('Refused', 'max');
            const from = emailOf('max');
            expect((await receive(address, { from, body: 'On Tue, 22 Dec 2026, Olive wrote:\n> the words' })).row!.outcomeCode).toBe('NO_CONTENT');
            await prisma.tenantMembership.updateMany({ where: { tenantId, userId: world.users.max }, data: { role: 'READER' } });
            expect((await receive(address, { from })).row!.outcomeCode).toBe('NOT_ALLOWED');
            await prisma.tenantMembership.updateMany({ where: { tenantId, userId: world.users.max }, data: { role: 'EDITOR' } });
            const said = 'max: PM_EMAIL_COMMENT_NOT_POSTED Your email reply to';
            expect(await bells()).toEqual([
                `${said} ${item.key} "Refused" could not be posted. No text was found above the quoted email.`,
                `${said} ${item.key} "Refused" could not be posted. You can no longer comment on it.`,
            ]);
            const gone = await itemWithAddress('Gone', 'max', world.a.otherProjectId);
            await setProjectArchived(owner, world.a.otherProjectId, true);
            expect((await receive(gone.address, { from })).row!.outcomeCode).toBe('ITEM_UNAVAILABLE');
            await setProjectArchived(owner, world.a.otherProjectId, false);
            expect(await prisma.notification.findMany({ where: { tenantId }, select: { message: true, linkUrl: true } })).toEqual([
                { message: 'Your email reply to a work item could not be posted. The item is deleted or its project is archived.', linkUrl: null },
            ]);
        });

        it('from a member who is deactivated is dropped and rings nobody; one who left takes their addresses with them', async () => {
            const { address } = await itemWithAddress('Leaver', 'leo');
            await prisma.tenantMembership.updateMany({ where: { tenantId, userId: world.users.leo }, data: { status: 'DEACTIVATED' } });
            expect((await receive(address, { from: emailOf('leo') })).row!.outcomeCode).toBe('MEMBER_NOT_ACTIVE');
            expect((await receive(address, { from: emailOf('leo'), verified: false })).row!.outcomeCode).toBe('SENDER_UNVERIFIED');
            expect(await bells()).toEqual([]);
            await prisma.notification.deleteMany({ where: { tenantId, userId: world.users.leo } });
            await prisma.tenantMembership.deleteMany({ where: { tenantId, userId: world.users.leo } });
            expect((await receive(address, { from: emailOf('leo') })).row).toBeNull();
        });

        it('stores nothing for a bad signature, an unknown or expired address, a workspace without PM, or while closed', async () => {
            const { address } = await itemWithAddress('Nowhere');
            const stored = async (emailId: string, to: string) => {
                const res = await deliver(emailId, to);
                return [res.status, await inboundOf(emailId)];
            };
            expect((await deliver('em_x0', address, undefined, 'whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(401); // pragma: allowlist secret — a wrong test secret
            expect(await stored('em_x1', `c.${'z'.repeat(20)}@${DOMAIN}`)).toEqual([200, null]);
            await prisma.tenantModuleOptOut.create({ data: { tenantId, module: 'PM' } });
            expect(await stored('em_x2', address)).toEqual([200, null]);
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId } });
            open(false);
            expect(await stored('em_x3', address)).toEqual([200, null]);
            open(true);
            await prisma.emailCommentAddress.updateMany({ where: { tokenHash: commentTokenHash(parseCommentAddress(address, DOMAIN)!) }, data: { createdAt: new Date(0), expiresAt: new Date(1000) } });
            expect(await stored('em_x4', address)).toEqual([200, null]);
            expect(enqueueMock).not.toHaveBeenCalled();
        });

        it('received and then closed is dropped; one that cannot be fetched is settled at the last attempt, and gives its lease back before it', async () => {
            const { address } = await itemWithAddress('Settled');
            const pending = async () => {
                const emailId = `em_${SUITE}_${++seq}`;
                await deliver(emailId, address);
                return (await inboundOf(emailId))!;
            };
            const closed = await pending();
            open(false);
            expect(await processCommentEmail({ tenantId, inboundId: closed.id })).toBe('DROPPED');
            open(true);
            const missing = await pending();
            expect(await processCommentEmail({ tenantId, inboundId: missing.id })).toBe('FAILED');
            fetchSpy.mockImplementation(async () => new Response('{}', { status: 503 }));
            const down = await pending();
            for (let i = 1; i < COMMENT_EMAIL_MAX_ATTEMPTS; i++) await expect(processCommentEmail({ tenantId, inboundId: down.id })).rejects.toThrow();
            expect(await inboundOf(down.emailId)).toMatchObject({ status: 'PENDING', attempts: COMMENT_EMAIL_MAX_ATTEMPTS - 1, leaseUntil: null });
            expect(await processCommentEmail({ tenantId, inboundId: down.id })).toBe('FAILED');
            const codes = await prisma.inboundCommentEmail.findMany({ where: { tenantId }, orderBy: { receivedAt: 'asc' }, select: { outcomeCode: true } });
            expect(codes.map((c) => c.outcomeCode)).toEqual(['CLOSED', 'FETCH_NOT_FOUND', 'FETCH_FAILED']);
            expect(await bells()).toEqual([]);
        });
    });

    it('one that comes while the module may only be read waits, and becomes the comment once the plan is paid (8.1b)', async () => {
        const { item, address } = await itemWithAddress('Paid late');
        const emailId = `em_${SUITE}_late`;
        messages.set(emailId, { from: emailOf('mia'), body: 'Said while it was closed.', messageId: `${emailId}@example.com`, verified: true });
        const later = new Date(Date.now() + COMMENT_EMAIL_STALE_MS + 1000);
        const sweep = async () => sweepCommentEmails(await buildTenantSystemJobContext({ tenantId, job: 'pm-comment-email-sweep' }), later);
        enqueueMock.mockClear();
        const before = (await commentsOn(item.id)).length;
        await withPmPlanLapsed(prisma, tenantId, async (paid) => {
            expect((await deliver(emailId, address)).status).toBe(200);
            expect((await deliver(emailId, address)).status).toBe(200);
            expect(await inboundOf(emailId)).toMatchObject({ status: 'PENDING', attempts: 0, workItemId: item.id });
            expect(await sweep()).toEqual({ requeued: 0 });
            expect([enqueueMock.mock.calls, fetchSpy.mock.calls, await bells()]).toEqual([[], [], []]);
            await paid();
            expect(await sweep()).toEqual({ requeued: 1 });
            expect(await processCommentEmail({ tenantId, inboundId: (await inboundOf(emailId))!.id })).toBe('POSTED');
        });
        const comments = await commentsOn(item.id);
        expect([comments.length, comments.at(-1)!.authorUserId]).toEqual([before + 1, world.users.mia]);
    });

    it('drops past 30 an hour on one address, exactly, whoever arrives together', async () => {
        const { item, address } = await itemWithAddress('Flood');
        const [row] = await prisma.emailCommentAddress.findMany({ where: { workItemId: item.id } });
        const before = COMMENT_EMAIL_THROTTLE.addressPerHour - 3;
        await prisma.inboundCommentEmail.createMany({
            data: Array.from({ length: before }, (_, i) => ({ tenantId, addressId: row!.id, userId: row!.userId, workItemId: item.id, svixId: `${SUITE}-f${i}`, emailId: `${SUITE}-f${i}`, status: 'DROPPED' as const, outcomeCode: 'AUTO_REPLY', settledAt: new Date() })),
        });
        await Promise.all(Array.from({ length: 6 }, (_, i) => deliver(`em_${SUITE}_flood${i}`, address)));
        const count = (where: object) => prisma.inboundCommentEmail.count({ where: { tenantId, ...where } });
        expect([await count({ status: 'PENDING' }), await count({ outcomeCode: 'THROTTLED' })]).toEqual([3, 3]);
        expect(await bells()).toEqual([]);
    });

    it('the sweep queues again what lost its job; the purge takes replies past 30 days and expired addresses, never a pending one', async () => {
        const { item } = await itemWithAddress('Upkeep');
        const [address] = await prisma.emailCommentAddress.findMany({ where: { workItemId: item.id } });
        const reply = (id: string, daysAgo: number, over: object = {}) => ({ id: `${SUITE}-${id}`, tenantId, addressId: address!.id, userId: address!.userId, workItemId: item.id, svixId: `${SUITE}-${id}`, emailId: `${SUITE}-${id}`, receivedAt: new Date(Date.now() - daysAgo * DAY), ...over });
        const settled = { status: 'DROPPED' as const, outcomeCode: 'AUTO_REPLY', settledAt: new Date() };
        await prisma.inboundCommentEmail.createMany({ data: [reply('lost', 1, { attempts: 2 }), reply('held', 1, { leaseUntil: new Date(Date.now() + DAY) }), reply('new', 0), reply('old', 31, settled), reply('kept', 29, settled)] });
        const system = await buildTenantSystemJobContext({ tenantId, job: 'pm-comment-email-sweep' });
        expect(await sweepCommentEmails(system)).toEqual({ requeued: 1 });
        expect(enqueueMock.mock.calls).toEqual([['pm-comment-email-fetch', { tenantId, inboundId: `${SUITE}-lost` }, { jobId: `pm-comment-email-fetch-${SUITE}-lost-2` }]]);
        const gone = await prisma.emailCommentAddress.count({ where: { tenantId, expiresAt: { lt: new Date() } } });
        expect(await purgeCommentEmails(system)).toEqual({ replies: 1, addresses: gone });
        await prisma.emailCommentAddress.updateMany({ where: { id: address!.id }, data: { createdAt: new Date(0), expiresAt: new Date(1000) } });
        expect(await purgeCommentEmails(system)).toEqual({ replies: 0, addresses: 1 });
        const left = await prisma.inboundCommentEmail.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, addressId: true } });
        expect(left).toEqual(['held', 'kept', 'lost', 'new'].map((id) => ({ id: `${SUITE}-${id}`, addressId: null })));
        const entry = await prisma.auditLog.findFirst({ where: { tenantId, action: 'EMAIL_COMMENTS_PURGED' }, orderBy: { createdAt: 'desc' } });
        expect(entry!.metadataJson).toMatchObject({ replies: 0, addresses: 1 });
    });

    describe('the tables', () => {
        const TABLES = ['EmailCommentAddress', 'InboundCommentEmail'];

        it("show one workspace nothing of another's, and nobody without PM", async () => {
            const { item, address } = await itemWithAddress('Isolation');
            await deliver(`em_${SUITE}_iso`, address);
            const counts = (ctx: RequestContext) => runInTenantContext(ctx, async (db) => [await db.emailCommentAddress.count({ where: { workItemId: item.id } }), await db.inboundCommentEmail.count({ where: { workItemId: item.id } })]);
            expect(await counts(owner)).toEqual([1, 1]);
            expect(await counts(world.b.ctx)).toEqual([0, 0]);
            expect(await counts({ ...owner, heldModules: [] })).toEqual([0, 0]);
            const foreign = runInTenantContext(world.b.ctx, async (db) => [
                (await db.emailCommentAddress.updateMany({ where: { tenantId }, data: { lastUsedAt: new Date() } })).count,
                (await db.inboundCommentEmail.updateMany({ where: { tenantId }, data: { attempts: 9 } })).count,
                (await db.emailCommentAddress.deleteMany({ where: { tenantId } })).count,
                (await db.inboundCommentEmail.deleteMany({ where: { tenantId } })).count,
            ]);
            expect(await foreign).toEqual([0, 0, 0, 0]);
            await expect(
                runInTenantContext(world.b.ctx, (db) => CommentEmailRepository.insertAddresses(db, { tenantId }, [{ id: `${SUITE}-planted`, userId: world.users.ivo!, workItemId: item.id, tokenHash: 'a'.repeat(64), expiresAt: new Date(Date.now() + DAY) }])),
            ).rejects.toThrow();
        });

        it('force row-level security with the module policy, and hold their CHECKs, the partial index and the grants', async () => {
            const rows = await prisma.$queryRaw<{ name: string; forced: boolean; policies: string[]; grants: string[] }[]>`
                SELECT c."relname" AS "name", c."relforcerowsecurity" AS "forced",
                       ARRAY(SELECT p."policyname"::text FROM pg_policies p WHERE p."schemaname" = 'pm' AND p."tablename" = c."relname" ORDER BY 1) AS "policies",
                       ARRAY(SELECT g."privilege_type"::text FROM information_schema.role_table_grants g WHERE g."table_schema" = 'pm' AND g."grantee" = 'app_user' AND g."table_name" = c."relname" ORDER BY 1) AS "grants"
                FROM pg_class c JOIN pg_namespace n ON n."oid" = c."relnamespace"
                WHERE n."nspname" = 'pm' AND c."relkind" = 'r' AND c."relname" = ANY(${TABLES}) ORDER BY 1`;
            expect(rows).toEqual(TABLES.map((name) => ({ name, forced: true, policies: ['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert'], grants: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'] })));
            const checks = await prisma.$queryRaw<{ name: string }[]>`
                SELECT conname::text AS "name" FROM pg_constraint
                WHERE contype = 'c' AND conrelid IN ('pm."EmailCommentAddress"'::regclass, 'pm."InboundCommentEmail"'::regclass) ORDER BY 1`;
            expect(checks.map((c) => c.name)).toEqual([
                'EmailCommentAddress_expires_after_created',
                'EmailCommentAddress_token_hash_shape',
                'InboundCommentEmail_comment_when_processed',
                'InboundCommentEmail_counts_nonnegative',
                'InboundCommentEmail_outcome_codes',
                'InboundCommentEmail_outcome_with_status',
                'InboundCommentEmail_settled_at',
            ]);
            const [index] = await prisma.$queryRaw<{ def: string }[]>`SELECT indexdef AS "def" FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'InboundCommentEmail_pending'`;
            expect(index!.def).toMatch(/\("tenantId", "receivedAt"\) WHERE \(status = 'PENDING'/);
        });

        it('refuse a token in the place of its hash, a code outside the list, and a settled row that does not say how', async () => {
            const { item } = await itemWithAddress('Checks');
            const address = { tenantId, userId: world.users.ivo!, workItemId: item.id, expiresAt: new Date(Date.now() + DAY) };
            await expect(prisma.emailCommentAddress.create({ data: { ...address, id: `${SUITE}-c1`, tokenHash: 'abcdefghjkmnpqrstuvw' } })).rejects.toThrow(/token_hash_shape/);
            const reply = (over: object) => prisma.inboundCommentEmail.create({ data: { tenantId, userId: world.users.ivo!, workItemId: item.id, svixId: `${SUITE}-k${++seq}`, emailId: `${SUITE}-k${seq}`, ...over } });
            await expect(reply({ status: 'DROPPED', outcomeCode: 'somebody@example.com', settledAt: new Date() })).rejects.toThrow(/outcome_codes/);
            await expect(reply({ status: 'DROPPED', settledAt: new Date() })).rejects.toThrow(/outcome_with_status/);
            await expect(reply({ status: 'PROCESSED', settledAt: new Date() })).rejects.toThrow(/comment_when_processed/);
            await expect(reply({ settledAt: new Date() })).rejects.toThrow(/settled_at/);
        });
    });

    it('keeps the audit chain whole, and no address, token, subject or text outside the comment and its email', async () => {
        expect((await verifyAuditChain(tenantId)).valid).toBe(true);
        const { address } = await itemWithAddress('Last');
        await receive(address, { verified: false });
        await receive(address);
        const audits = await prisma.auditLog.findMany({ where: { tenantId } });
        const said = `${JSON.stringify(audits)}${logLines.join('\n')}${(await bells()).join()}`;
        const secrets = [parseCommentAddress(address, DOMAIN)!, emailOf('mia'), 'secret subject', TEXT, 'My answer'];
        expect(secrets.filter((s) => said.includes(s))).toEqual([]);
    });
});
