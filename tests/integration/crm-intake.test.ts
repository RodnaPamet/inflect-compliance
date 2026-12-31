/**
 * P03.1b — CRM INTAKE FORMS AND CONSENT (Inflect Business), against the real
 * database with row-level security live.
 *
 * The release gate this part carries: A REPLAYED INTAKE YIELDS ONE ASSIGNED
 * LEAD, including replays that arrive together. Around it, what the hardening
 * review will challenge (P03.H): forged tenant and owner fields, a changed
 * submission under an old key, a shared mailbox, Cyrillic names, an assignee
 * who can no longer work leads, a paused or archived form, a workspace that
 * does not hold CRM, two workspaces, and consent that only the prospect's own
 * new submission is recorded but does not end a withdrawal.
 *
 * Staff contexts come from the same reader the request builders use
 * (`resolveTenantContext`); the public side has no context at all.
 */
import { createHash, randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { withSeatsFor } from '../helpers/module-seats';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import {
    createCrmIntakeForm,
    getCrmIntakeForm,
    listCrmIntakeForms,
    membersWhoWorkLeads,
    publishCrmIntakeForm,
    setCrmIntakeFormStatus,
} from '@/app-layer/usecases/crm/intake-forms';
import { readPublishedCrmIntakeForm, submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';
import { readCrmConsentEligibility, recordCrmConsentWithdrawal } from '@/app-layer/usecases/crm/consent';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import { listCrmTimeline } from '@/app-layer/usecases/crm/timeline';
import { runInTenantContext } from '@/lib/db-context';
import { GET, POST } from '@/app/api/crm-intake/[publicId]/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cri-a-${SUITE}`;
const ORG_B = `cri-b-${SUITE}`;
const ORG_C = `cri-c-${SUITE}`;
/** Holds CRM: where the forms live. */
const T1 = `cri-t1-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T2 = `cri-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T3 = `cri-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'seller1' | 'seller2' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    seller1: '',
    seller2: '',
    reader: '',
    owner2: '',
    owner3: '',
};

const NEWSLETTER = 'Send me the monthly newsletter by e-mail.';
const CALLS = 'You may call me about my enquiry.';

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

function definition(overrides: Record<string, unknown> = {}) {
    return {
        fields: [
            { field: 'personName', required: true },
            { field: 'email', required: true },
            { field: 'phone', required: false },
            { field: 'companyName', required: false },
            { field: 'message', required: false },
        ],
        consents: [
            { key: 'newsletter', channel: 'EMAIL', label: NEWSLETTER },
            { key: 'sales_calls', channel: 'PHONE', label: CALLS },
        ],
        sourceCode: 'website-contact',
        assigneeUserIds: [user.seller1, user.seller2],
        ...overrides,
    };
}

/** A published form in `tenantId`, made by its owner. */
async function publishedForm(tenantId: string, ownerId: string, overrides: Record<string, unknown> = {}) {
    const owner = await ctxOf(tenantId, ownerId);
    const form = await createCrmIntakeForm(owner, { title: `Contact us ${randomUUID().slice(0, 6)}` });
    const published = await publishCrmIntakeForm(owner, form.id, {
        expectedVersion: form.version,
        definition: definition(overrides) as never,
    });
    return published.form;
}

function submission(key: string, fields: Record<string, string>, consents: Record<string, true> = {}, formVersion = 1) {
    return { submissionKey: key, formVersion, fields, consents };
}

const leadsWith = (tenantId: string, email: string) =>
    prisma.crmLead.findMany({ where: { tenantId, emailHash: crmEmailHash(email) }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    for (const slug of ORGS) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
        ],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cri-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CRI ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.seller1, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmIntakeSubmission.deleteMany(inTenants);
    await prisma.crmIntakeFormVersion.deleteMany(inTenants);
    await prisma.crmIntakeForm.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('a replayed intake', () => {
    it('yields one assigned lead, even when the replays arrive together', async () => {
        const form = await publishedForm(T1, user.owner);
        const email = `replay-${SUITE}@example.test`;
        const body = submission(`replay-key-${SUITE}`, { personName: 'Ana Replay', email, message: 'Price list?' }, { newsletter: true });

        const results = await Promise.all([1, 2, 3, 4].map(() => submitCrmIntake(form.publicId, body)));
        expect(results).toEqual(Array(4).fill({ status: 'RECEIVED' }));
        expect(await submitCrmIntake(form.publicId, body)).toEqual({ status: 'RECEIVED' });

        const leads = await leadsWith(T1, email);
        expect(leads).toHaveLength(1);
        expect(leads[0]).toMatchObject({ source: 'FORM', sourceCode: 'website-contact', ownerUserId: user.seller1, status: 'NEW' });
        expect(leads[0].assignedAt).not.toBeNull();
        expect(await prisma.crmIntakeSubmission.count({ where: { tenantId: T1, formId: form.id } })).toBe(1);
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: T1, contactHash: crmEmailHash(email)! } })).toBe(1);
        expect(await prisma.crmTimelineEvent.count({ where: { tenantId: T1, leadId: leads[0].id, kind: 'LEAD_CREATED' } })).toBe(1);
        expect(await prisma.crmTimelineEvent.count({ where: { tenantId: T1, leadId: leads[0].id, kind: 'LEAD_ASSIGNED' } })).toBe(1);
        const created = await prisma.crmTimelineEvent.findFirstOrThrow({
            where: { tenantId: T1, leadId: leads[0].id, kind: 'LEAD_CREATED' },
        });
        expect(created.dataJson).toMatchObject({ source: 'FORM', formId: form.id, formVersion: 1, assignment: 'ASSIGNED' });
    });

    it('refuses the same key with other content, and writes nothing for it', async () => {
        const form = await publishedForm(T1, user.owner);
        const email = `reused-${SUITE}@example.test`;
        const key = `reused-key-${SUITE}`;
        await submitCrmIntake(form.publicId, submission(key, { personName: 'Ana Reused', email }));
        await expect(
            submitCrmIntake(form.publicId, submission(key, { personName: 'Ana Reused', email, message: 'changed' })),
        ).rejects.toMatchObject({ details: { reason: 'CRM_INTAKE_KEY_REUSED' } });
        expect(await leadsWith(T1, email)).toHaveLength(1);
    });
});

describe('deduplication', () => {
    it('adds an enquiry from the same person to their open lead, once each, under simultaneous arrival', async () => {
        const form = await publishedForm(T1, user.owner);
        const email = `same-person-${SUITE}@example.test`;
        await Promise.all(
            ['a', 'b', 'c'].map((k) =>
                submitCrmIntake(form.publicId, submission(`dedup-${k}-${SUITE}`, { personName: 'Ivan Dedup', email, message: `ask ${k}` })),
            ),
        );
        const leads = await leadsWith(T1, email);
        expect(leads).toHaveLength(1);
        const subs = await prisma.crmIntakeSubmission.findMany({ where: { tenantId: T1, formId: form.id } });
        expect(subs.map((s) => s.outcome).sort()).toEqual(['ADDED_TO_OPEN_LEAD', 'ADDED_TO_OPEN_LEAD', 'NEW_LEAD']);
        expect(new Set(subs.map((s) => s.leadId))).toEqual(new Set([leads[0].id]));
        const added = await prisma.crmTimelineEvent.findMany({ where: { tenantId: T1, leadId: leads[0].id, kind: 'ENQUIRY_RECEIVED' } });
        expect(added).toHaveLength(2);
        // The enquiry's words are kept on the lead's timeline, encrypted at rest.
        expect(added.every((e) => e.body?.startsWith('v2:'))).toBe(true);
        const seen = await listCrmTimeline(await ctxOf(T1, user.seller1), { leadId: leads[0].id });
        const asked = seen.items.filter((e) => e.kind === 'ENQUIRY_RECEIVED').map((e) => e.body);
        expect(asked).toHaveLength(2);
        expect(asked.every((body) => body !== null && ['ask a', 'ask b', 'ask c'].includes(body))).toBe(true);
        expect(new Set(asked).size).toBe(2);
    });

    it('keeps a shared mailbox used by two names as two leads', async () => {
        const form = await publishedForm(T1, user.owner);
        const email = `office-${SUITE}@example.test`;
        await submitCrmIntake(form.publicId, submission(`shared-1-${SUITE}`, { personName: 'Петър Петров', email }));
        await submitCrmIntake(form.publicId, submission(`shared-2-${SUITE}`, { personName: 'Мария Петрова', email }));
        const leads = await leadsWith(T1, email);
        expect(leads.map((l) => l.personName).sort()).toEqual(['Мария Петрова', 'Петър Петров']);
    });

    it('keeps Cyrillic names as typed and tells Й from И', async () => {
        const form = await publishedForm(T1, user.owner);
        const email = `yordan-${SUITE}@example.test`;
        await submitCrmIntake(form.publicId, submission(`cyr-1-${SUITE}`, { personName: 'Йордан Иванов', email }));
        await submitCrmIntake(form.publicId, submission(`cyr-2-${SUITE}`, { personName: 'йордан  иванов', email }));
        await submitCrmIntake(form.publicId, submission(`cyr-3-${SUITE}`, { personName: 'Иордан Иванов', email }));
        const leads = await leadsWith(T1, email);
        expect(leads.map((l) => l.personName)).toEqual(['Йордан Иванов', 'Иордан Иванов']);
    });

    it('starts a new lead once the old one is no longer open', async () => {
        const form = await publishedForm(T1, user.owner);
        const email = `closed-${SUITE}@example.test`;
        await submitCrmIntake(form.publicId, submission(`closed-1-${SUITE}`, { personName: 'Closed Case', email }));
        const [lead] = await leadsWith(T1, email);
        await prisma.crmLead.update({
            where: { id: lead.id },
            data: { status: 'DISQUALIFIED', disqualifiedReason: 'NO_RESPONSE', version: { increment: 1 } },
        });
        await submitCrmIntake(form.publicId, submission(`closed-2-${SUITE}`, { personName: 'Closed Case', email }));
        expect(await leadsWith(T1, email)).toHaveLength(2);
    });
});

describe('assignment', () => {
    it('sends a lead to the review queue when nobody it is offered to can work leads now', async () => {
        const form = await publishedForm(T1, user.owner, { assigneeUserIds: [user.seller2] });
        await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.seller2 }, data: { role: Role.READER } });
        try {
            const email = `queue-${SUITE}@example.test`;
            await submitCrmIntake(form.publicId, submission(`queue-${SUITE}`, { personName: 'Queue Person', email }));
            const [lead] = await leadsWith(T1, email);
            expect(lead.ownerUserId).toBeNull();
            expect(lead.assignedAt).toBeNull();
            const created = await prisma.crmTimelineEvent.findFirstOrThrow({
                where: { tenantId: T1, leadId: lead.id, kind: 'LEAD_CREATED' },
            });
            expect(created.dataJson).toMatchObject({ assignment: 'REVIEW_QUEUE_NO_ASSIGNEE_ABLE' });
        } finally {
            await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.seller2 }, data: { role: Role.EDITOR } });
        }
    });

    it('refuses to publish a form that offers leads to somebody who cannot work them', async () => {
        const owner = await ctxOf(T1, user.owner);
        const form = await createCrmIntakeForm(owner, { title: 'Reader assignee' });
        await expect(
            publishCrmIntakeForm(owner, form.id, {
                expectedVersion: form.version,
                definition: definition({ assigneeUserIds: [user.reader] }) as never,
            }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_INTAKE_ASSIGNEE_CANNOT_WORK_LEADS' } });
        // Nor somebody without a seat, where CRM is bought by the seat (#6939).
        await withSeatsFor(prisma, T1, 'CRM', [user.owner], () =>
            expect(publishCrmIntakeForm(owner, form.id, { expectedVersion: form.version, definition: definition({ assigneeUserIds: [user.seller1] }) as never }))
                .rejects.toMatchObject({ details: { reason: 'CRM_PERSON_WITHOUT_SEAT' } }));
        // And is passed over when a lead arrives at a form that names them already.
        const able = () => runInTenantContext(owner, (db) => membersWhoWorkLeads(db, T1, [user.seller1, user.owner]));
        expect(await withSeatsFor(prisma, T1, 'CRM', [user.owner], able)).toEqual([user.owner]);
        expect(await able()).toEqual([user.seller1, user.owner]);
        expect((await getCrmIntakeForm(owner, form.id)).form).toMatchObject({ status: 'DRAFT', publishedVersion: null });

        // Once the live version names them, they stay on the next one too, and a newcomer still needs a seat.
        const live = await publishCrmIntakeForm(owner, form.id, { expectedVersion: form.version, definition: definition({ assigneeUserIds: [user.seller1] }) as never });
        await withSeatsFor(prisma, T1, 'CRM', [user.owner], async () => {
            const publish = (assigneeUserIds: string[]) =>
                publishCrmIntakeForm(owner, form.id, { expectedVersion: live.form.version, definition: definition({ assigneeUserIds }) as never });
            await expect(publish([user.seller1, user.seller2])).rejects.toMatchObject({ details: { reason: 'CRM_PERSON_WITHOUT_SEAT' } });
            expect((await publish([user.seller1, user.owner])).version.assigneeUserIds).toEqual([user.seller1, user.owner]);
        });
    });
});

describe('what the public may send', () => {
    it('refuses forged tenant, owner and source fields, and fields the version does not ask for', async () => {
        const form = await publishedForm(T1, user.owner);
        const email = `forged-${SUITE}@example.test`;
        const base = submission(`forged-${SUITE}`, { personName: 'Forged', email });
        for (const forged of [
            { ...base, tenantId: T2 },
            { ...base, ownerUserId: user.owner },
            { ...base, fields: { ...base.fields, ownerUserId: user.owner } },
            { ...base, fields: { ...base.fields, source: 'IMPORT' } },
        ]) {
            await expect(submitCrmIntake(form.publicId, forged)).rejects.toMatchObject({
                details: { reason: 'CRM_INTAKE_SUBMISSION_INVALID' },
            });
        }
        await expect(
            submitCrmIntake(form.publicId, { ...base, fields: { ...base.fields, companyNumber: '201234567' } }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_INTAKE_FIELD_NOT_ASKED' } });
        await expect(submitCrmIntake(form.publicId, { ...base, fields: { email } })).rejects.toMatchObject({
            details: { reason: 'CRM_INTAKE_FIELD_REQUIRED' },
        });
        await expect(submitCrmIntake(form.publicId, { ...base, consents: { other_purpose: true } })).rejects.toMatchObject({
            details: { reason: 'CRM_INTAKE_CONSENT_NOT_OFFERED' },
        });
        await expect(submitCrmIntake(form.publicId, { ...base, consents: { sales_calls: true } })).rejects.toMatchObject({
            details: { reason: 'CRM_INTAKE_CONSENT_WITHOUT_CONTACT' },
        });
        expect(await leadsWith(T1, email)).toHaveLength(0);
        expect(await prisma.crmLead.count({ where: { tenantId: T2, emailHash: crmEmailHash(email) } })).toBe(0);
    });

    it('shows the public the fields and words only, never the title, source or assignees', async () => {
        const form = await publishedForm(T1, user.owner);
        const shown = await readPublishedCrmIntakeForm(form.publicId);
        expect(Object.keys(shown).sort()).toEqual(['consents', 'defaultJurisdiction', 'fields', 'formVersion']);
        expect(shown.consents).toEqual([
            { key: 'newsletter', channel: 'EMAIL', label: NEWSLETTER },
            { key: 'sales_calls', channel: 'PHONE', label: CALLS },
        ]);
        expect(JSON.stringify(shown)).not.toContain(user.seller1);
        expect(JSON.stringify(shown)).not.toContain('website-contact');
    });

    it('answers through the route: the form, 202 RECEIVED, and 404 for an address nobody published', async () => {
        const form = await publishedForm(T1, user.owner);
        const url = `http://localhost/api/crm-intake/${form.publicId}`;
        const read = await GET(new NextRequest(url), { params: Promise.resolve({ publicId: form.publicId }) });
        expect(read.status).toBe(200);
        const body = submission(`route-${SUITE}`, { personName: 'Route Person', email: `route-${SUITE}@example.test` });
        const post = () =>
            POST(new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), {
                params: Promise.resolve({ publicId: form.publicId }),
            });
        const first = await post();
        expect(first.status).toBe(202);
        expect(await first.json()).toEqual({ status: 'RECEIVED' });
        expect((await post()).status).toBe(202);
        const missing = 'cif_' + 'A'.repeat(22);
        const none = await GET(new NextRequest(`http://localhost/api/crm-intake/${missing}`), {
            params: Promise.resolve({ publicId: missing }),
        });
        expect(none.status).toBe(404);
    });
});

describe('a form that takes nothing', () => {
    it('is not found while a draft, paused or archived, and an archived form stays archived', async () => {
        const owner = await ctxOf(T1, user.owner);
        const draft = await createCrmIntakeForm(owner, { title: 'Draft only' });
        await expect(readPublishedCrmIntakeForm(draft.publicId)).rejects.toMatchObject({ status: 404 });

        const form = await publishedForm(T1, user.owner);
        const email = `paused-${SUITE}@example.test`;
        const paused = await setCrmIntakeFormStatus(owner, form.id, { expectedVersion: form.version, status: 'PAUSED' });
        await expect(readPublishedCrmIntakeForm(form.publicId)).rejects.toMatchObject({ status: 404 });
        await expect(
            submitCrmIntake(form.publicId, submission(`paused-${SUITE}`, { personName: 'Paused', email })),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
            setCrmIntakeFormStatus(owner, form.id, { expectedVersion: form.version, status: 'PUBLISHED' }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_STALE_VERSION' } });
        const resumed = await setCrmIntakeFormStatus(owner, form.id, { expectedVersion: paused.version, status: 'PUBLISHED' });
        await submitCrmIntake(form.publicId, submission(`resumed-${SUITE}`, { personName: 'Paused', email }));
        expect(await leadsWith(T1, email)).toHaveLength(1);

        const archived = await setCrmIntakeFormStatus(owner, form.id, { expectedVersion: resumed.version, status: 'ARCHIVED' });
        await expect(readPublishedCrmIntakeForm(form.publicId)).rejects.toMatchObject({ status: 404 });
        await expect(
            setCrmIntakeFormStatus(owner, form.id, { expectedVersion: archived.version, status: 'PUBLISHED' }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_INTAKE_STATUS_MOVE' } });
        await expect(
            publishCrmIntakeForm(owner, form.id, { expectedVersion: archived.version, definition: definition() as never }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_INTAKE_FORM_ARCHIVED' } });
        await expect(
            prisma.crmIntakeForm.update({ where: { id: form.id }, data: { status: 'PUBLISHED' } }),
        ).rejects.toThrow(/CRM_INTAKE_FORM_ARCHIVED/);
    });

    it('takes a replay of a recorded key after a new version, and refuses a new submission on the old one', async () => {
        const owner = await ctxOf(T1, user.owner);
        const form = await publishedForm(T1, user.owner);
        const email = `versioned-${SUITE}@example.test`;
        const old = submission(`v1-${SUITE}`, { personName: 'Versioned', email });
        await submitCrmIntake(form.publicId, old);
        const v2 = await publishCrmIntakeForm(owner, form.id, { expectedVersion: form.version, definition: definition() as never });
        expect(v2.form.publishedVersion).toBe(2);
        expect(await submitCrmIntake(form.publicId, old)).toEqual({ status: 'RECEIVED' });
        await expect(
            submitCrmIntake(form.publicId, submission(`v1-late-${SUITE}`, { personName: 'Versioned', email })),
        ).rejects.toMatchObject({ details: { reason: 'CRM_FORM_VERSION_CHANGED' } });
        const v1 = await prisma.crmIntakeFormVersion.findFirstOrThrow({ where: { tenantId: T1, formId: form.id, number: 1 } });
        await expect(
            prisma.crmIntakeFormVersion.update({ where: { id: v1.id }, data: { sourceCode: 'rewritten' } }),
        ).rejects.toThrow(/CRM_WRITTEN_ONCE/);
    });
});

describe('who may run forms', () => {
    it('takes crm.forms_manage, and the module', async () => {
        const seller = await ctxOf(T1, user.seller1);
        await expect(createCrmIntakeForm(seller, { title: 'Not mine to make' })).rejects.toMatchObject({
            details: { reason: 'CRM_FORMS_MANAGE_REQUIRED' },
        });
        await expect(listCrmIntakeForms(seller)).rejects.toMatchObject({ status: 403 });
        const off = await ctxOf(T3, user.owner3);
        await expect(createCrmIntakeForm(off, { title: 'No CRM here' })).rejects.toMatchObject({ status: 404 });
    });

    it('keeps each workspace to its own forms and leads', async () => {
        const t1Form = await publishedForm(T1, user.owner);
        const t2Form = await publishedForm(T2, user.owner2, { assigneeUserIds: [user.owner2] });
        const email = `both-${SUITE}@example.test`;
        await submitCrmIntake(t1Form.publicId, submission(`both-1-${SUITE}`, { personName: 'Two Places', email }));
        await submitCrmIntake(t2Form.publicId, submission(`both-1-${SUITE}`, { personName: 'Two Places', email }));
        expect(await leadsWith(T1, email)).toHaveLength(1);
        const [t2Lead] = await leadsWith(T2, email);
        expect(t2Lead.ownerUserId).toBe(user.owner2);
        const owner1 = await ctxOf(T1, user.owner);
        await expect(getCrmIntakeForm(owner1, t2Form.id)).rejects.toMatchObject({ status: 404 });
        expect((await listCrmIntakeForms(owner1)).map((f) => f.id)).not.toContain(t2Form.id);
    });

    it('shows another workspace none of the forms, versions, submissions or consent, with RLS live', async () => {
        const form = await publishedForm(T1, user.owner);
        const email = `rls-${SUITE}@example.test`;
        await submitCrmIntake(form.publicId, submission(`rls-1-${SUITE}`, { personName: 'Rls Person', email }, { newsletter: true }));
        const seller = await ctxOf(T1, user.seller1);
        const other = await ctxOf(T2, user.owner2);
        const hash = crmEmailHash(email)!;
        const counts = (ctx: RequestContext) =>
            runInTenantContext(ctx, async (db) => ({
                forms: await db.crmIntakeForm.count({ where: { id: form.id } }),
                versions: await db.crmIntakeFormVersion.count({ where: { formId: form.id } }),
                submissions: await db.crmIntakeSubmission.count({ where: { formId: form.id } }),
                consent: await db.crmConsentEvent.count({ where: { contactHash: hash } }),
            }));
        expect(Object.values(await counts(seller)).every((n) => n > 0)).toBe(true);
        expect(await counts(other)).toEqual({ forms: 0, versions: 0, submissions: 0, consent: 0 });
        await expect(
            runInTenantContext(other, (db) =>
                db.crmConsentEvent.create({
                    data: { tenantId: T1, channel: 'EMAIL', contactHash: hash, purposeKey: '*', kind: 'WITHDRAWN', source: 'MANUAL', recordedByUserId: user.owner2, withdrawalCode: 'OTHER' },
                }),
            ),
        ).rejects.toThrow(/row-level security/i);
        const stripped = { ...seller, heldModules: [] as const };
        expect(await counts(stripped)).toEqual({ forms: 0, versions: 0, submissions: 0, consent: 0 });
    });

    it('is not found for a workspace that does not hold CRM, even with a published form on file', async () => {
        const form = await prisma.crmIntakeForm.create({
            data: { tenantId: T3, title: 'Off', publicId: `cif_${randomUUID().replace(/-/g, '').slice(0, 22)}`, status: 'DRAFT' },
        });
        await expect(readPublishedCrmIntakeForm(form.publicId)).rejects.toMatchObject({ status: 404 });
        await expect(
            submitCrmIntake(form.publicId, submission(`off-${SUITE}`, { personName: 'Off', email: `off-${SUITE}@example.test` })),
        ).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmLead.count({ where: { tenantId: T3 } })).toBe(0);
    });
});

describe('consent', () => {
    it('is granted only by the prospect, with the words agreed to, and a withdrawal stands over every form submission', async () => {
        const form = await publishedForm(T1, user.owner);
        const seller = await ctxOf(T1, user.seller1);
        const email = `consent-${SUITE}@example.test`;
        await submitCrmIntake(form.publicId, submission(`consent-1-${SUITE}`, { personName: 'Consent Person', email }, { newsletter: true }));

        const grant = await prisma.crmConsentEvent.findFirstOrThrow({ where: { tenantId: T1, contactHash: crmEmailHash(email)! } });
        expect(grant).toMatchObject({ kind: 'GRANTED', source: 'FORM', purposeKey: 'newsletter', channel: 'EMAIL' });
        expect(grant.labelHash).toBe(createHash('sha256').update(NEWSLETTER).digest('hex'));
        expect(grant.submissionId).not.toBeNull();
        expect(grant.formVersionId).not.toBeNull();

        const point = { channel: 'EMAIL' as const, value: email.toUpperCase() };
        expect(await readCrmConsentEligibility(seller, { ...point, purposeKey: 'newsletter' })).toMatchObject({
            eligible: true,
            reason: 'GRANTED',
        });
        expect(await readCrmConsentEligibility(seller, { ...point, purposeKey: 'webinars' })).toMatchObject({
            eligible: false,
            reason: 'NO_CONSENT_RECORDED',
        });

        await recordCrmConsentWithdrawal(seller, { ...point, purposeKey: '*', code: 'PROSPECT_REQUEST' });
        expect(await readCrmConsentEligibility(seller, { ...point, purposeKey: 'newsletter' })).toMatchObject({
            eligible: false,
            reason: 'WITHDRAWN_FROM_EVERY_PURPOSE',
        });

        // A replay of the old submission grants nothing new.
        await submitCrmIntake(form.publicId, submission(`consent-1-${SUITE}`, { personName: 'Consent Person', email }, { newsletter: true }));
        expect(await readCrmConsentEligibility(seller, { ...point, purposeKey: 'newsletter' })).toMatchObject({ eligible: false });

        // A new submission is kept with its evidence, but a form does not show
        // that its sender holds the address, so the withdrawal stands.
        await submitCrmIntake(form.publicId, submission(`consent-2-${SUITE}`, { personName: 'Consent Person', email }, { newsletter: true }));
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: T1, contactHash: crmEmailHash(email)!, kind: 'GRANTED' } })).toBe(2);
        expect(await readCrmConsentEligibility(seller, { ...point, purposeKey: 'newsletter' })).toMatchObject({
            eligible: false,
            reason: 'WITHDRAWN_FROM_EVERY_PURPOSE',
        });
    });

    it('cannot be granted by an import or a seller, and a fact is never changed', async () => {
        const hash = crmEmailHash(`nogrant-${SUITE}@example.test`)!;
        for (const source of ['IMPORT', 'MANUAL'] as const) {
            await expect(
                prisma.crmConsentEvent.create({
                    data: {
                        tenantId: T1,
                        channel: 'EMAIL',
                        contactHash: hash,
                        purposeKey: 'newsletter',
                        kind: 'GRANTED',
                        source,
                        recordedByUserId: user.owner,
                        labelHash: 'a'.repeat(64),
                    },
                }),
            ).rejects.toThrow(/CrmConsentEvent_grant_evidence/);
        }
        const seller = await ctxOf(T1, user.seller1);
        const { id } = await recordCrmConsentWithdrawal(seller, {
            channel: 'EMAIL',
            value: `nogrant-${SUITE}@example.test`,
            purposeKey: 'newsletter',
            code: 'UNSUBSCRIBED',
        });
        await expect(prisma.crmConsentEvent.update({ where: { id }, data: { withdrawalCode: 'OTHER' } })).rejects.toThrow(
            /CRM_WRITTEN_ONCE/,
        );
        await expect(
            recordCrmConsentWithdrawal(seller, { channel: 'EMAIL', value: 'not an address', purposeKey: '*', code: 'OTHER' }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_EMAIL_INVALID' } });
    });
});
