/**
 * The PM module's public intake forms (Islestone module A9b), against a real
 * database, driven through the two public route handlers where the HTTP layer
 * matters:
 *
 *   - one identical 404 for every form that is not open to the public
 *     (unknown, members only, unpublished, archived, intake off, an archived
 *     project, a malformed id, a workspace that lost PM, a deleted workspace,
 *     public forms closed on the deployment);
 *   - a public request is stored once, as the workspace's system user, with
 *     the requester's name and address encrypted and the address hashed, its
 *     text sanitised, and nothing personal or typed in its audit entry;
 *   - the bot defence: a replayed token, a filled trap, a token too fast or
 *     for an older version of the form, a wrong proof-of-work;
 *   - the caps, counted in the database, and exact under a flood; the per-IP
 *     limit; the 64 KB body cap; JSON only; a cross-site post refused;
 *   - the requester (Islestone's decision 89): one confirmation email that
 *     never repeats the request's text, the confirmation by POST, single use,
 *     an address confirmed once on a form, and the notices;
 *   - a blocked sender (A9c) is answered like anyone else, and nothing of it is
 *     stored, sent or rung;
 *   - injection: hostile payloads in every field are stored sanitised, and no
 *     CR or LF reaches an outbox header;
 *   - a form is made public only while public forms are open;
 *   - the audit chain verifies.
 *
 * Islestone's `tests/integration/intake-public.test.ts` and the public-form
 * half of `intake-fuzz.test.ts`, same licensor, on the module's tables, keys
 * and contexts. Its bell is held with the others in `pm-bells.test.ts` (A12b),
 * its block list by email in `pm-intake-email.test.ts` (A9c).
 */
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import sanitizeHtml from 'sanitize-html';

import { POST as confirmRoute } from '@/app/api/pm-intake/confirm/route';
import { POST as submitRoute } from '@/app/api/pm-intake/forms/[publicId]/route';
import { blockSender, unblockSender } from '@/app-layer/usecases/pm/intake-blocked-senders';
import { createIntakeForm, updateIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { getPublicIntakeForm, intakeConfirmLinkOpens, submitPublicIntakeRequest, WORKSPACE_PUBLIC_DAILY_CAP } from '@/app-layer/usecases/pm/intake-public';
import { acceptIntakeRequest, declineIntakeRequest, getIntakeRequest, mergeIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { verifyAuditChain } from '@/lib/audit';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { solveProofOfWork } from '@/lib/pm/intake/pow';
import { issueFormToken } from '@/lib/pm/intake/public/form-token';
import { CONFIRM_MAX_BYTES, PUBLIC_SUBMIT_MAX_BYTES } from '@/lib/pm/intake/public/http';
import { requesterAddressHash } from '@/lib/pm/intake/requester-address';
import { hashForLookup } from '@/lib/security/encryption';
import { clearAllRateLimits } from '@/lib/security/rate-limit';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const SLUG = `pm-pub-${SUITE}`;
const DAY = 24 * 60 * 60 * 1000;
const RLO = '\u202e';
const digest = async (s: string) => new Uint8Array(createHash('sha256').update(s).digest());

/** Payloads a hostile sender types into every field. */
const PAYLOADS = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)><circle/></svg>',
    '<scr<script>ipt>alert(1)</scr</script>ipt>',
    '&lt;script&gt;alert(1)&lt;/script&gt;',
    '<a href="javascript:alert(1)">x</a>',
    `Robert'); DROP TABLE "IntakeRequest";--`,
    `right${RLO}to left\u202c and \u2066isolated\u2069`,
    'zero\u200bwidth\u200djoin\ufeff',
    'line\r\nBcc: victim@example.com\r\n\r\nInjected body',
    'tab\tand\u0000nul\u0085next',
];
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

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

describeFn('the PM public intake forms', () => {
    let tenantId = '';
    let orgId = '';
    let userId = '';
    let teamId = '';
    let projectId = '';
    let typeId = '';
    let formId = '';
    let publicId = '';
    const hidden: Record<string, string> = {};
    const saved = { flag: process.env.PM_INTAKE_PUBLIC_FORMS, rl: process.env.RATE_LIMIT_ENABLED, pm: process.env.MODULE_PREVIEW_PM_TENANTS };
    const restore = (key: string, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    };

    const owner = () => {
        const moduleRoles = { PM: 'OWNER' };
        return makeRequestContext('OWNER', {
            tenantId,
            tenantSlug: SLUG,
            userId,
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
        });
    };

    const definition = (over: Record<string, unknown> = {}) => ({
        intro: 'Tell us what broke.',
        confirmation: 'We read every request.',
        fields: [
            { id: 'f1', kind: 'SHORT_TEXT', label: 'Where', required: false },
            { id: 'f2', kind: 'URL', label: 'Link', required: false },
        ],
        requester: { name: 'OPTIONAL', email: 'OPTIONAL' },
        ...over,
    });

    beforeAll(async () => {
        process.env.PM_INTAKE_PUBLIC_FORMS = '1';
        process.env.MODULE_PREVIEW_PM_TENANTS = SLUG;
        orgId = (await prisma.organization.create({ data: { name: SLUG, slug: SLUG } })).id;
        tenantId = (await createTenantWithDek({ name: SLUG, slug: SLUG })).id;
        await prisma.tenant.update({ where: { id: tenantId }, data: { organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const email = `pm-pub-${SUITE}@example.com`;
        userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId, role: 'OWNER' } });

        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Support', keyPrefix: 'SUP' })).id;
        const quietProjectId = (await createProject(owner(), { teamId, name: 'Quiet', keyPrefix: 'QUI' })).id;
        const goneProjectId = (await createProject(owner(), { teamId, name: 'Gone', keyPrefix: 'GON' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        await setProjectIntake(owner(), projectId, { enabled: true, notifyUserIds: [userId] });
        await setProjectIntake(owner(), goneProjectId, { enabled: true });

        const make = (name: string, over: Record<string, unknown> = {}) => createIntakeForm(owner(), { projectId, name, access: 'PUBLIC', definition: definition(), ...over } as never);
        const form = await make('Report a problem');
        formId = form.id;
        publicId = form.publicId!;
        const members = await make('Members');
        await updateIntakeForm(owner(), members.id, { access: 'MEMBERS' }, members.version);
        hidden.members = members.publicId!;
        hidden.draft = (await make('Draft', { published: false })).publicId!;
        const archived = await make('Old');
        await updateIntakeForm(owner(), archived.id, { archived: true }, archived.version);
        hidden.archived = archived.publicId!;
        hidden.quiet = (await make('Quiet', { projectId: quietProjectId })).publicId!;
        hidden.gone = (await make('Gone', { projectId: goneProjectId })).publicId!;
        await prisma.project.update({ where: { id: goneProjectId }, data: { archivedAt: new Date() } });
    });

    afterAll(async () => {
        restore('PM_INTAKE_PUBLIC_FORMS', saved.flag);
        restore('RATE_LIMIT_ENABLED', saved.rl);
        restore('MODULE_PREVIEW_PM_TENANTS', saved.pm);
        clearAllRateLimits();
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        await prisma.workItem.updateMany({ where: { tenantId }, data: { assigneeId: null } });
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, [userId]);
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    /** An envelope as the page would send it: a token minted ten seconds ago, its proof solved. */
    async function envelope(request: unknown, opts: { id?: string; extra?: Record<string, unknown> } = {}) {
        const id = opts.id ?? publicId;
        const version = (await prisma.intakeForm.findUnique({ where: { publicId: id }, select: { definitionVersion: true } }))?.definitionVersion ?? 1;
        const token = issueFormToken(id, version, Date.now() - 10_000);
        const proof = await solveProofOfWork(token, digest, { batch: 1 << 30, yieldNow: async () => undefined });
        return { token, proof, request, ...opts.extra };
    }

    function post(id: string, body: BodyInit, headers: Record<string, string> = {}) {
        return submitRoute(
            new NextRequest(`http://localhost/api/pm-intake/forms/${encodeURIComponent(id)}`, {
                method: 'POST',
                body,
                headers: { 'content-type': 'application/json', 'x-request-id': 'fixed-request-id', 'x-forwarded-for': '203.0.113.7', ...headers },
                // A stream body (the chunked case) needs the half-duplex flag.
                ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
            } as ConstructorParameters<typeof NextRequest>[1]),
            { params: Promise.resolve({ publicId: id }) },
        );
    }
    const submit = (id: string, body: unknown, headers: Record<string, string> = {}) => post(id, JSON.stringify(body), headers);

    function confirm(token: unknown, headers: Record<string, string> = {}) {
        return confirmRoute(
            new NextRequest('http://localhost/api/pm-intake/confirm', {
                method: 'POST',
                body: JSON.stringify({ token }),
                headers: { 'content-type': 'application/json', 'x-request-id': 'fixed-request-id', ...headers },
            }),
            { params: Promise.resolve({}) } as never,
        );
    }

    const countRequests = () => prisma.intakeRequest.count({ where: { tenantId, channel: 'PUBLIC_FORM' } });
    const outbox = (type: string) => prisma.notificationOutbox.findMany({ where: { tenantId, type: type as never }, orderBy: { createdAt: 'asc' } });
    const byTitle = async (title: string) => (await prisma.intakeRequest.findFirst({ where: { tenantId, title } }))!;
    const confirmLinkIn = (bodyText: string) => /\/pm-forms\/confirm\/([A-Za-z0-9_-]{43})/.exec(bodyText)?.[1];
    const reasonOf = async (res: Response) => ((await res.json()) as { error: { code: string; details?: { reason?: string } } }).error;

    describe('resolution without disclosure', () => {
        it('every form that is not open to the public is the same 404', async () => {
            const req = { title: 'Hello' };
            const answers: Array<{ status: number; body: string }> = [];
            const ask = async (id: string, env: unknown) => {
                const res = await submit(id, env);
                answers.push({ status: res.status, body: await res.text() });
                expect(await getPublicIntakeForm(id)).toBeNull();
            };
            for (const id of ['A'.repeat(22), hidden.members!, hidden.draft!, hidden.archived!, hidden.quiet!, hidden.gone!, 'not-a-public-id', '../confirm']) {
                await ask(id, await envelope(req, { id: id.length === 22 ? id : publicId }));
            }
            const good = await envelope(req);
            // Each of these closes the good form while it lasts.
            const whileClosed = async (close: () => Promise<unknown>, open: () => Promise<unknown>) => {
                await close();
                try {
                    await ask(publicId, good);
                } finally {
                    await open();
                }
            };
            await whileClosed(async () => (process.env.PM_INTAKE_PUBLIC_FORMS = '0'), async () => (process.env.PM_INTAKE_PUBLIC_FORMS = '1'));
            await whileClosed(async () => (process.env.MODULE_PREVIEW_PM_TENANTS = 'someone-else'), async () => (process.env.MODULE_PREVIEW_PM_TENANTS = SLUG));
            await whileClosed(
                () => prisma.organizationModuleGrant.updateMany({ where: { organizationId: orgId, module: 'PM' }, data: { revokedAt: new Date() } }),
                () => prisma.organizationModuleGrant.updateMany({ where: { organizationId: orgId, module: 'PM' }, data: { revokedAt: null } }),
            );
            await whileClosed(
                () => prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: new Date() } }),
                () => prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: null } }),
            );
            expect(answers).toHaveLength(12);
            expect(new Set(answers.map((a) => a.status))).toEqual(new Set([404]));
            expect(new Set(answers.map((a) => a.body)).size).toBe(1);
            expect(answers[0]!.body).not.toMatch(/PM|MODULE|tenant|workspace/i);
            expect(await countRequests()).toBe(0);
        });

        it("a closed form answers 404 whatever was sent, before the envelope is read", async () => {
            expect((await submit(hidden.draft!, { nonsense: true })).status).toBe(404);
            expect((await submit(publicId, { nonsense: true })).status).toBe(400);
        });

        it("the page view carries the form's own text and a token, and nothing about the workspace", async () => {
            const view = await getPublicIntakeForm(publicId);
            expect(view).toMatchObject({ publicId, name: 'Report a problem', definition: { confirmation: 'We read every request.' } });
            expect(Object.keys(view!).sort()).toEqual(['definition', 'locale', 'name', 'publicId', 'token']);
            expect(JSON.stringify(view)).not.toMatch(new RegExp(`${SLUG}|Support|SUP|${tenantId}|${projectId}|${formId}`));
        });

        it("the page and the emailed link are in the workspace's language", async () => {
            expect((await getPublicIntakeForm(publicId))!.locale).toBe('en');
            await prisma.tenant.update({ where: { id: tenantId }, data: { defaultLocale: 'bg' } });
            try {
                expect((await getPublicIntakeForm(publicId))!.locale).toBe('bg');
                const form = await createIntakeForm(owner(), { projectId, name: 'Bulgarian', access: 'PUBLIC', definition: definition() } as never);
                await submitPublicIntakeRequest(form.publicId!, await envelope({ title: 'Language', requesterEmail: 'lang@example.com', wantsUpdates: true }, { id: form.publicId! }));
                const sent = await prisma.notificationOutbox.findFirstOrThrow({ where: { tenantId, toEmail: 'lang@example.com' } });
                expect(sent.bodyText).toMatch(/\/pm-forms\/confirm\/[A-Za-z0-9_-]{43}\?lang=bg\b/);
                await prisma.notificationOutbox.deleteMany({ where: { id: sent.id } });
                await prisma.intakeRequest.deleteMany({ where: { tenantId, title: 'Language' } });
                await prisma.intakeForm.delete({ where: { id: form.id } });
            } finally {
                await prisma.tenant.update({ where: { id: tenantId }, data: { defaultLocale: 'en' } });
            }
        });
    });

    describe('a public request', () => {
        let firstId = '';
        let firstEnvelope: Awaited<ReturnType<typeof envelope>>;

        it('is stored once, as the system user, encrypted, sanitised, and audited without anything personal', async () => {
            firstEnvelope = await envelope({
                title: `Printer ${RLO}on fire <script>alert(1)</script>`,
                body: 'It smokes <img src=x onerror=alert(1)>',
                answers: { f1: 'Floor 3' },
                requesterName: 'Ada <b>Lovelace</b>',
                requesterEmail: 'Ada@Example.com',
                wantsUpdates: true,
            });
            const res = await submit(publicId, firstEnvelope);
            expect(res.status).toBe(201);
            const receipt = (await res.json()) as { reference: string; confirmation: string; updates: string };
            expect(Object.keys(receipt).sort()).toEqual(['confirmation', 'reference', 'updates']);
            expect(receipt).toMatchObject({ confirmation: 'We read every request.', updates: 'CONFIRM_PENDING' });
            expect(receipt.reference).toMatch(/^[A-Z0-9]{8}$/);

            const [raw] = await prisma.$queryRaw<Array<Record<string, string | null>>>`
                SELECT "id", "title", "requestBody", "requesterDisplayName", "requesterAddress", "requesterAddressHash", "requesterUserId", "formTokenNonce", "confirmTokenHash"
                  FROM "pm"."IntakeRequest" WHERE "tenantId" = ${tenantId} AND "channel" = 'PUBLIC_FORM'`;
            firstId = raw!.id!;
            expect(firstId.slice(-8).toUpperCase()).toBe(receipt.reference);
            expect(raw!.requesterUserId).toBeNull();
            expect(raw!.title).not.toMatch(/\u202e|<script/i);
            for (const [column, typed] of [['requesterDisplayName', 'Lovelace'], ['requesterAddress', 'Example.com'], ['requestBody', 'smokes']] as const) {
                expect(raw![column]).toMatch(/^v\d+:/);
                expect(raw![column]).not.toContain(typed);
            }
            expect(raw!.requesterAddressHash).toBe(requesterAddressHash('ada@example.com'));
            expect(raw!.requesterAddressHash).not.toBe(hashForLookup('ada@example.com'));
            expect(raw!.formTokenNonce).toBe(firstEnvelope.token.split('.')[3]);
            expect(raw!.confirmTokenHash).toMatch(/^[0-9a-f]{64}$/);

            const detail = await getIntakeRequest(owner(), firstId);
            expect(detail).toMatchObject({ channel: 'PUBLIC_FORM', requesterName: 'Ada Lovelace', requesterEmail: 'Ada@Example.com', requesterUpdates: 'ASKED' });
            expect(detail.body).not.toMatch(/<img|onerror/i);

            const audit = await prisma.auditLog.findFirst({ where: { tenantId, entityId: firstId, action: 'INTAKE_REQUEST_RECEIVED' } });
            expect(audit).toBeTruthy();
            expect(audit!.userId).not.toBe(userId);
            const auditText = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId } }));
            for (const leak of ['Lovelace', 'xample.com', 'Printer', 'smokes', 'Floor', raw!.requesterAddressHash!, raw!.confirmTokenHash!]) expect(auditText).not.toContain(leak);
        });

        it('rings the notify list, naming the project and the title and nothing about the requester', async () => {
            const row = (await prisma.intakeRequest.findFirst({ where: { tenantId, formTokenNonce: firstEnvelope.token.split('.')[3] } }))!;
            const bells = await prisma.notification.findMany({ where: { tenantId, dedupeKey: `${tenantId}:PM_INTAKE_REQUEST_RECEIVED:${row.id}:${userId}` } });
            expect(bells).toHaveLength(1);
            expect(bells[0]).toMatchObject({ type: 'PM_INTAKE_REQUEST_RECEIVED', userId });
            expect(JSON.stringify(bells[0])).not.toMatch(/@example/);
        });

        it('sends ONE confirmation email, naming the form and the reference and never the request text', async () => {
            const out = await outbox('PM_INTAKE_CONFIRM_ADDRESS');
            expect(out).toHaveLength(1);
            expect(out[0]!.toEmail).toBe('Ada@Example.com');
            expect(out[0]!.subject).toBe('Confirm your email address for Report a problem');
            expect(out[0]!.bodyText).toContain(firstId.slice(-8).toUpperCase());
            expect(confirmLinkIn(out[0]!.bodyText)).toBeTruthy();
            for (const typed of ['Printer', 'smokes', 'Floor', 'Lovelace', 'Support', SLUG]) {
                expect(out[0]!.bodyText).not.toContain(typed);
                expect(out[0]!.bodyHtml ?? '').not.toContain(typed);
            }
        });

        it('the same token cannot make a second request', async () => {
            const res = await submit(publicId, firstEnvelope);
            expect(res.status).toBe(409);
            expect((await reasonOf(res)).code).toBe('CONFLICT');
            expect(await countRequests()).toBe(1);
        });

        it('a filled trap answers the success screen and stores nothing', async () => {
            const res = await submit(publicId, await envelope({ title: 'Buy now', requesterEmail: 'bot@example.com', wantsUpdates: true }, { extra: { website: 'http://spam.example' } }));
            expect(res.status).toBe(201);
            const receipt = (await res.json()) as { reference: string };
            expect(receipt).toMatchObject({ updates: 'CONFIRM_PENDING', confirmation: 'We read every request.' });
            expect(receipt.reference).toMatch(/^[A-Z0-9]{8}$/);
            expect(await countRequests()).toBe(1);
            expect(await outbox('PM_INTAKE_CONFIRM_ADDRESS')).toHaveLength(1);
        });

        it('refuses a token too fast, a wrong proof, a token for another form, and an older form version', async () => {
            const { definitionVersion } = (await prisma.intakeForm.findUnique({ where: { id: formId } }))!;
            const fresh = issueFormToken(publicId, definitionVersion, Date.now());
            const proof = await solveProofOfWork(fresh, digest, { batch: 1 << 30, yieldNow: async () => undefined });
            const tooFast = await submit(publicId, { token: fresh, proof, request: { title: 'x' } });
            expect(tooFast.status).toBe(400);
            const good = await envelope({ title: 'x' });
            // Find a counter that does not solve it: the next one is all but always wrong.
            const wrong = await submit(publicId, { ...good, proof: (good.proof ?? 0) + 1 });
            const other = await submit(publicId, await envelope({ title: 'x' }, { id: hidden.quiet! }));
            // Too fast, unsolved and forged read the same: the answer teaches a script nothing.
            const said = await Promise.all([tooFast, wrong, other].map(async (r) => ({ status: r.status, body: await r.text() })));
            expect(new Set(said.map((s) => `${s.status} ${s.body}`)).size).toBe(1);
            expect(said[0]!.body).toContain('FORM_TOKEN_REFUSED');

            const stale = await envelope({ title: 'x' });
            const { version } = (await prisma.intakeForm.findUnique({ where: { id: formId } }))!;
            await updateIntakeForm(owner(), formId, { definition: definition({ intro: 'Changed.' }) } as never, version);
            expect((await submit(publicId, stale)).status).toBe(409);
            expect(await countRequests()).toBe(1);
        });

        it("refuses a request that breaks the form's own schema, field by field, and anything extra in the envelope", async () => {
            for (const [request, extra] of [
                [{ title: 'x', requesterEmail: 'not an address' }],
                [{ title: 'x', answers: { nope: 'y' } }],
                [{ title: 'x', answers: { f2: 'javascript:alert(1)' } }],
                [{ title: 'x', tenantId: 'other', projectId: 'other' }],
                [{ title: 'x' }, { tenantId: 'other' }],
                [{ title: 'x', requesterEmail: 'ada@example.com\r\nBcc: victim@example.com' }],
            ] as Array<[unknown, Record<string, unknown>?]>) {
                expect((await submit(publicId, await envelope(request, { extra }))).status).toBe(400);
            }
            expect(await countRequests()).toBe(1);
        });
    });

    describe('caps and request hygiene', () => {
        it("the form's daily cap is counted in the database, and exact under a flood", async () => {
            const taken = await prisma.intakeRequest.count({ where: { tenantId, formId } });
            await prisma.intakeForm.update({ where: { id: formId }, data: { dailyCap: taken + 5 } });
            try {
                const envelopes = await Promise.all(Array.from({ length: 40 }, (_, i) => envelope({ title: `Flood ${i}` })));
                const statuses = (await Promise.all(envelopes.map((e) => submit(publicId, e)))).map((r) => r.status);
                expect(statuses.filter((s) => s === 201)).toHaveLength(5);
                expect(statuses.filter((s) => s === 429)).toHaveLength(35);
                expect(await prisma.intakeRequest.count({ where: { tenantId, formId } })).toBe(taken + 5);
                const over = await submit(publicId, await envelope({ title: 'Over the cap' }));
                expect(over.status).toBe(429);
                expect((await reasonOf(over)).code).toBe('FORM_RESTING');
                // Yesterday's requests count for nothing today.
                await prisma.intakeRequest.updateMany({ where: { tenantId, title: { startsWith: 'Flood ' } }, data: { createdAt: new Date(Date.now() - DAY - 60_000) } });
                expect((await submit(publicId, await envelope({ title: 'Flood next day' }))).status).toBe(201);
            } finally {
                await prisma.intakeForm.update({ where: { id: formId }, data: { dailyCap: 200 } });
                await prisma.intakeRequest.deleteMany({ where: { tenantId, title: { startsWith: 'Flood ' } } });
            }
        });

        it("the workspace's daily cap on public requests is counted across its forms", async () => {
            const filler = Array.from({ length: WORKSPACE_PUBLIC_DAILY_CAP - (await countRequests()) }, (_, i) => ({ tenantId, projectId, channel: 'PUBLIC_FORM' as const, formId, title: `filler ${i}` }));
            await prisma.intakeRequest.createMany({ data: filler });
            await prisma.intakeForm.update({ where: { id: formId }, data: { dailyCap: 2_000 } });
            // The requests sit on the other form, so only the workspace's cap can refuse.
            const elsewhere = (await prisma.intakeForm.findUnique({ where: { publicId: hidden.quiet! } }))!.id;
            await prisma.intakeRequest.updateMany({ where: { tenantId, title: { startsWith: 'filler ' } }, data: { formId: elsewhere } });
            try {
                await expect(submitPublicIntakeRequest(publicId, await envelope({ title: 'One too many' }))).rejects.toMatchObject({ status: 429, code: 'FORM_RESTING' });
            } finally {
                await prisma.intakeRequest.deleteMany({ where: { tenantId, title: { startsWith: 'filler ' } } });
                await prisma.intakeForm.update({ where: { id: formId }, data: { dailyCap: 200 } });
            }
        });

        it('refuses anything but JSON and a cross-site post, storing nothing', async () => {
            const before = await countRequests();
            expect((await submit(publicId, await envelope({ title: 'x' }), { 'content-type': 'text/plain' })).status).toBe(415);
            expect((await submit(publicId, await envelope({ title: 'x' }), { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415);
            expect((await submit(publicId, await envelope({ title: 'x' }), { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
            expect((await confirm('A'.repeat(43), { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
            expect((await confirm('A'.repeat(43), { 'content-type': 'text/plain' })).status).toBe(415);
            expect(await countRequests()).toBe(before);
        });

        it('reads a body at the 64 KB cap, refuses one byte over, and stops an endless one at the cap', async () => {
            const bodyOfSize = (size: number) => {
                const shell = JSON.stringify({ token: 'x', proof: 0, request: { title: '' } });
                return shell.replace('"title":""', `"title":"${'a'.repeat(size - shell.length)}"`);
            };
            expect((await post(publicId, bodyOfSize(PUBLIC_SUBMIT_MAX_BYTES))).status).toBe(400);
            const over = await post(publicId, bodyOfSize(PUBLIC_SUBMIT_MAX_BYTES + 1));
            expect(over.status).toBe(413);
            expect((await reasonOf(over)).code).toBe('PAYLOAD_TOO_LARGE');

            let pulled = 0;
            let cancelled = false;
            const chunk = new Uint8Array(4_096).fill(0x61);
            const endless = new ReadableStream<Uint8Array>(
                {
                    pull(controller) {
                        pulled += chunk.byteLength;
                        controller.enqueue(chunk);
                    },
                    cancel() {
                        cancelled = true;
                    },
                },
                { highWaterMark: 0 },
            );
            expect((await post(publicId, endless)).status).toBe(413);
            expect(pulled).toBeLessThanOrEqual(PUBLIC_SUBMIT_MAX_BYTES + 2 * chunk.byteLength);
            expect(cancelled).toBe(true);
            expect((await confirm('a'.repeat(CONFIRM_MAX_BYTES))).status).toBe(413);
        });

        it('answers a typed 400 or 413, never a 500, for gzip, deep nesting, many keys, bad UTF-8, junk and nothing', async () => {
            const valid = JSON.stringify(await envelope({ title: 'Packed' }));
            const cases: Array<[string, BodyInit, Record<string, string>?]> = [
                ['gzip', gzipSync(Buffer.from(valid)), { 'content-encoding': 'gzip' }],
                ['nested 10,000 deep', `{"token":"x","proof":0,"request":${'['.repeat(10_000)}${']'.repeat(10_000)}}`],
                ['nested objects 10,000 deep', `${'{"a":'.repeat(10_000)}1${'}'.repeat(10_000)}`],
                ['10,000 answer keys', JSON.stringify({ token: 'x', proof: 0, request: { title: 'x', answers: Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [i.toString(36), 1])) } })],
                ['invalid UTF-8', Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])],
                ['not JSON', 'token=x&proof=0'],
                ['empty', ''],
                ['a JSON string', '"just a string"'],
            ];
            for (const [name, body, headers] of cases) {
                const { status } = await post(publicId, body, headers);
                expect({ name, refused: status === 400 || status === 413 }).toEqual({ name, refused: true });
            }
            expect(await prisma.intakeRequest.count({ where: { tenantId, title: 'Packed' } })).toBe(0);
        });

        it('limits one address to five submits a minute on a form, and no forwarding header mints a budget', async () => {
            process.env.RATE_LIMIT_ENABLED = '1';
            clearAllRateLimits();
            try {
                const ip = '198.51.100.9';
                const statuses: number[] = [];
                for (let i = 0; i < 5; i++) statuses.push((await submit(publicId, {}, { 'x-forwarded-for': ip })).status);
                expect(statuses).toEqual([400, 400, 400, 400, 400]);
                for (const headers of [{ 'x-forwarded-for': ip }, { 'x-forwarded-for': `${ip}, 192.0.2.1` }, { 'x-forwarded-for': ip, 'x-real-ip': '192.0.2.77' }]) {
                    const res = await submit(publicId, {}, headers as Record<string, string>);
                    expect(res.status).toBe(429);
                    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
                }
                // Ids of the wrong shape share one budget.
                const guesses: number[] = [];
                for (let i = 0; i < 6; i++) guesses.push((await submit(`guess-${i}`, {}, { 'x-forwarded-for': ip })).status);
                expect(guesses).toEqual([404, 404, 404, 404, 404, 429]);
                // The confirmation: ten a minute.
                const confirms: number[] = [];
                for (let i = 0; i < 11; i++) confirms.push((await confirm('A'.repeat(43), { 'x-forwarded-for': ip })).status);
                expect(confirms).toEqual([...Array.from({ length: 10 }, () => 404), 429]);
            } finally {
                restore('RATE_LIMIT_ENABLED', saved.rl);
                clearAllRateLimits();
            }
        });
    });

    describe('the requester', () => {
        let confirmedId = '';

        it('confirms their address by POST, once; a second use, a made-up token and a stale one are the same 404', async () => {
            const token = confirmLinkIn((await outbox('PM_INTAKE_CONFIRM_ADDRESS'))[0]!.bodyText)!;
            const row = (await prisma.intakeRequest.findFirst({ where: { tenantId, requesterAddressHash: requesterAddressHash('ada@example.com') }, orderBy: { createdAt: 'asc' } }))!;
            confirmedId = row.id;
            const said: string[] = [];
            const refused = async (t: unknown) => {
                // The link's page says so before anybody presses its button.
                expect(await intakeConfirmLinkOpens(t as string)).toBe(false);
                const res = await confirm(t);
                said.push(`${res.status} ${await res.text()}`);
            };
            // Older than seven days.
            await prisma.intakeRequest.update({ where: { id: row.id }, data: { createdAt: new Date(row.createdAt.getTime() - 8 * DAY) } });
            await refused(token);
            await prisma.intakeRequest.update({ where: { id: row.id }, data: { createdAt: row.createdAt } });
            // A workspace that lost PM.
            process.env.MODULE_PREVIEW_PM_TENANTS = 'someone-else';
            await refused(token);
            process.env.MODULE_PREVIEW_PM_TENANTS = SLUG;
            process.env.PM_INTAKE_PUBLIC_FORMS = '0';
            expect(await intakeConfirmLinkOpens(token)).toBe(false);
            process.env.PM_INTAKE_PUBLIC_FORMS = '1';

            // Opening the page confirms nothing, however often a mail scanner does it.
            for (let i = 0; i < 2; i++) expect(await intakeConfirmLinkOpens(token)).toBe(true);
            expect(await prisma.intakeRequest.findUnique({ where: { id: row.id }, select: { updatesConfirmedAt: true, confirmTokenHash: true } })).toEqual({ updatesConfirmedAt: null, confirmTokenHash: row.confirmTokenHash });

            const ok = await confirm(token);
            expect(ok.status).toBe(200);
            expect(await ok.json()).toEqual({ confirmed: true });
            const after = (await prisma.intakeRequest.findUnique({ where: { id: row.id } }))!;
            expect(after.confirmTokenHash).toBeNull();
            expect(after.updatesConfirmedAt).toBeInstanceOf(Date);
            expect(await prisma.auditLog.count({ where: { tenantId, action: 'INTAKE_REQUEST_REQUESTER_CONFIRMED' } })).toBe(1);
            for (const t of [token, 'A'.repeat(43), 'short']) await refused(t);
            expect(said).toHaveLength(5);
            expect(new Set(said).size).toBe(1);
            expect(said[0]).toMatch(/^404 /);
            expect((await confirm(17)).status).toBe(400);
        });

        it('an address confirmed on a form is not asked again on that form', async () => {
            const res = await submit(publicId, await envelope({ title: 'Again', requesterEmail: 'ada@example.com', wantsUpdates: true }));
            expect(await res.json()).toMatchObject({ updates: 'CONFIRMED' });
            expect(await outbox('PM_INTAKE_CONFIRM_ADDRESS')).toHaveLength(1);
        });

        it('a confirmed requester is told accepted, declined (with the explanation) and merged; spam and an address that never asked hear nothing', async () => {
            await acceptIntakeRequest(owner(), confirmedId, { typeId }, (await getIntakeRequest(owner(), confirmedId)).version);
            const accepted = await outbox('PM_INTAKE_ACCEPTED');
            expect(accepted).toHaveLength(1);
            expect(accepted[0]!.subject).toBe(`Request ${confirmedId.slice(-8).toUpperCase()} accepted`);
            expect(accepted[0]!.bodyText).not.toContain('Printer');

            const second = await byTitle('Again');
            await declineIntakeRequest(owner(), second.id, { reason: 'NOT_PLANNED', explanation: 'Not <b>this</b> quarter.' }, (await getIntakeRequest(owner(), second.id)).version);
            const declined = await outbox('PM_INTAKE_DECLINED');
            expect(declined).toHaveLength(1);
            expect(declined[0]!.bodyText).toContain('Reason: Not planned.');
            expect(declined[0]!.bodyText).toContain('Not this quarter.');
            expect(declined[0]!.bodyText).not.toContain('<b>');

            // Spam on a confirmed address sends nothing.
            expect((await submit(publicId, await envelope({ title: 'Spam', requesterEmail: 'ada@example.com', wantsUpdates: true }))).status).toBe(201);
            const spam = await byTitle('Spam');
            await declineIntakeRequest(owner(), spam.id, { reason: 'SPAM', explanation: 'ignored' }, (await getIntakeRequest(owner(), spam.id)).version);
            expect(await outbox('PM_INTAKE_DECLINED')).toHaveLength(1);

            // Merged, into a work item.
            expect((await submit(publicId, await envelope({ title: 'Merge me', requesterEmail: 'ada@example.com', wantsUpdates: true }))).status).toBe(201);
            const toMerge = await byTitle('Merge me');
            const item = await createWorkItem(owner(), { projectId, typeId, title: 'Existing work' });
            await mergeIntakeRequest(owner(), toMerge.id, { workItemId: item.id }, (await getIntakeRequest(owner(), toMerge.id)).version);
            expect(await outbox('PM_INTAKE_MERGED')).toHaveLength(1);

            // An address that never asked for updates hears nothing.
            expect(await (await submit(publicId, await envelope({ title: 'Quiet one', requesterEmail: 'quiet@example.com' }))).json()).toMatchObject({ updates: 'NONE' });
            const quiet = await byTitle('Quiet one');
            await acceptIntakeRequest(owner(), quiet.id, { typeId }, (await getIntakeRequest(owner(), quiet.id)).version);
            expect(await outbox('PM_INTAKE_ACCEPTED')).toHaveLength(1);
        });

        it('a decision made before the address was confirmed is sent once it is, and not before', async () => {
            expect(await (await submit(publicId, await envelope({ title: 'Late', requesterEmail: 'late@example.com', wantsUpdates: true }))).json()).toMatchObject({ updates: 'CONFIRM_PENDING' });
            const late = await byTitle('Late');
            await acceptIntakeRequest(owner(), late.id, { typeId }, (await getIntakeRequest(owner(), late.id)).version);
            expect(await outbox('PM_INTAKE_ACCEPTED')).toHaveLength(1);
            const mail = (await outbox('PM_INTAKE_CONFIRM_ADDRESS')).find((m) => m.toEmail === 'late@example.com')!;
            expect((await confirm(confirmLinkIn(mail.bodyText)!)).status).toBe(200);
            expect(await outbox('PM_INTAKE_ACCEPTED')).toHaveLength(2);
        });
    });

    describe('injection', () => {
        it('stores every payload of a public request sanitised, and no CR or LF reaches an outbox header', async () => {
            for (const [i, p] of PAYLOADS.entries()) {
                const env = await envelope({
                    title: `T${i} ${p}`,
                    body: `Body ${p}`,
                    answers: { f1: `Where ${p}` },
                    requesterName: `Name ${p}`.slice(0, 100),
                    requesterEmail: `inj${i}@example.com`,
                    wantsUpdates: true,
                });
                expect((await submit(publicId, env)).status).toBe(201);
                const row = (await prisma.intakeRequest.findFirst({ where: { tenantId, formTokenNonce: env.token.split('.')[3] } }))!;
                const r = await getIntakeRequest(owner(), row.id);
                expect(r.title).not.toMatch(CONTROL_OR_BIDI);
                expect(r.requesterName ?? '').not.toMatch(CONTROL_OR_BIDI);
                for (const stored of [r.title, r.body, r.requesterName, ...(r.answers ?? []).map((a) => String(a.value))]) expect(elementsIn(stored)).toBe(0);
                if (p.startsWith('Robert')) expect(r.title).toBe(`T${i} ${p}`);
            }
            const mails = await prisma.notificationOutbox.findMany({ where: { tenantId }, select: { toEmail: true, subject: true } });
            expect(mails.length).toBeGreaterThanOrEqual(PAYLOADS.length);
            for (const m of mails) expect(`${m.toEmail}${m.subject}`).not.toMatch(/[\r\n]/);
        });
    });

    describe('a blocked sender (A9c)', () => {
        it('is answered as a taken request would be, with nothing stored, sent or rung, before the daily caps; unblocked, it is taken', async () => {
            const [here, everywhere] = ['blocked-here@example.com', 'blocked-everywhere@example.com'];
            const block = (await blockSender(owner(), { email: here, projectId })).row;
            await blockSender(owner(), { email: everywhere, projectId: null });
            const counts = async () => [
                await countRequests(),
                await prisma.notificationOutbox.count({ where: { tenantId } }),
                await prisma.notification.count({ where: { tenantId } }),
                await prisma.auditLog.count({ where: { tenantId } }),
            ];
            const before = await counts();
            // Its spelling is the address's, not the sender's.
            for (const requesterEmail of [here, everywhere, 'Blocked-Here@Example.com']) {
                // guardrail-allow: n+1 — one submit per address.
                const res = await submit(publicId, await envelope({ title: 'Blocked', requesterEmail, wantsUpdates: true }));
                expect(res.status).toBe(201);
                const body = (await res.json()) as { reference: string };
                expect(body).toMatchObject({ confirmation: 'We read every request.', updates: 'CONFIRM_PENDING' });
                expect(body.reference).toMatch(/^[0-9A-Z]{8}$/);
            }
            expect(await counts()).toEqual(before);
            await unblockSender(owner(), block.id);
            expect((await submit(publicId, await envelope({ title: 'Taken again', requesterEmail: here }))).status).toBe(201);
            expect(await byTitle('Taken again')).toBeTruthy();
            expect(await countRequests()).toBe(before[0]! + 1);
        });
    });

    describe('the switch', () => {
        it('a form is made public only while public forms are open; one already public can still be edited and taken back', async () => {
            process.env.PM_INTAKE_PUBLIC_FORMS = '0';
            try {
                const refused = { status: 409, details: { reason: 'PUBLIC_FORMS_CLOSED' } };
                await expect(createIntakeForm(owner(), { projectId, name: 'Closed', access: 'PUBLIC', definition: definition() } as never)).rejects.toMatchObject(refused);
                const members = await createIntakeForm(owner(), { projectId, name: 'Still members', definition: definition() } as never);
                await expect(updateIntakeForm(owner(), members.id, { access: 'PUBLIC' }, members.version)).rejects.toMatchObject(refused);
                const already = (await prisma.intakeForm.findUnique({ where: { publicId: hidden.draft! } }))!;
                const edited = await updateIntakeForm(owner(), already.id, { name: 'Draft two', access: 'PUBLIC' }, already.version);
                expect(edited).toMatchObject({ name: 'Draft two', access: 'PUBLIC', publicId: hidden.draft });
                expect(await updateIntakeForm(owner(), already.id, { access: 'MEMBERS' }, edited.version)).toMatchObject({ access: 'MEMBERS', publicId: null });
                expect((await confirm('A'.repeat(43))).status).toBe(404);
            } finally {
                process.env.PM_INTAKE_PUBLIC_FORMS = '1';
            }
        });

        it('the audit chain verifies', async () => {
            expect((await verifyAuditChain(tenantId)).valid).toBe(true);
        });
    });
});
