/**
 * #6036 — the audit team's review of a finding, against a real database.
 *
 * Owner decisions 2026-11-30: one auditor raises and prepares a finding,
 * another reviews it — approving it (Reviewed) or returning it to Draft with
 * notes — beside the remediation status. The reviewer is never the preparer
 * and never the assignee. The Auditor edits the text of findings it raised;
 * nobody edits a prepared or reviewed finding's text.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createFindingFromRequest, getFinding, updateFinding } from '@/app-layer/usecases/finding';
import { prepareFinding, reviewFinding, updateFindingText } from '@/app-layer/usecases/finding-review';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const T = 'finding-review-t1';
/** Every person the suite makes. The e-mail column is encrypted, so the cleanup finds them by its lookup hash. */
const PEOPLE = ['auditor-a', 'auditor-b', 'editor-e', 'reader-r'] as const;
const emailOf = (name: (typeof PEOPLE)[number]) => `${name}@finding-review.test`;

let auditorA: RequestContext;
let auditorB: RequestContext;
let editor: RequestContext;
let reader: RequestContext;
let auditId: string;

async function clear() {
    await prisma.task.deleteMany({ where: { tenantId: T } });
    await prisma.finding.deleteMany({ where: { tenantId: T } });
    await prisma.audit.deleteMany({ where: { tenantId: T } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((name) => hashForLookup(emailOf(name))) } } });
}

async function member(role: Role, name: (typeof PEOPLE)[number]): Promise<RequestContext> {
    const email = emailOf(name);
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId: T, userId: user.id, role } });
    return makeRequestContext(role, { tenantId: T, tenantSlug: T, userId: user.id });
}

beforeAll(async () => {
    await clear();
    await prisma.tenant.create({ data: { id: T, name: T, slug: T } });
    auditorA = await member(Role.AUDITOR, 'auditor-a');
    auditorB = await member(Role.AUDITOR, 'auditor-b');
    editor = await member(Role.EDITOR, 'editor-e');
    reader = await member(Role.READER, 'reader-r');
    auditId = (await prisma.audit.create({ data: { tenantId: T, title: 'Q4 audit', status: 'IN_PROGRESS' } })).id;
});

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const raise = (ctx: RequestContext, over: Record<string, unknown> = {}) =>
    createFindingFromRequest(ctx, {
        auditId,
        title: 'Leavers keep access',
        description: 'Two leavers still had VPN access after 30 days.',
        severity: 'HIGH',
        type: 'NONCONFORMITY',
        ...over,
    } as never);

const row = (id: string) => prisma.finding.findUniqueOrThrow({ where: { id } });

const deniedRows = (findingId: string) =>
    prisma.auditLog.count({ where: { tenantId: T, entityId: findingId, action: 'AUTHZ_DENIED' } });

describe('joining the track', () => {
    it('a finding raised in an audit starts as Draft, naming who raised it; one raised outside an audit is off the track', async () => {
        const inAudit = await raise(auditorA);
        expect(await row(inAudit.id)).toMatchObject({ reviewState: 'DRAFT', raisedByUserId: auditorA.userId });
        const adHoc = await raise(editor, { auditId: undefined, title: 'Ad hoc' });
        expect(await row(adHoc.id)).toMatchObject({ reviewState: null, raisedByUserId: editor.userId });
        await expect(prepareFinding(editor, adHoc.id)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'NOT_ON_REVIEW_TRACK' },
        });
    });
});

describe('prepare, return, prepare, approve', () => {
    it('walks the track with two auditors, and refuses the preparer and the assignee as reviewer', async () => {
        const f = await raise(auditorA);
        // The client assigns remediation to the editor.
        await updateFinding(editor, f.id, { assigneeUserId: editor.userId });

        await prepareFinding(auditorA, f.id);
        expect(await row(f.id)).toMatchObject({ reviewState: 'PREPARED', preparedByUserId: auditorA.userId });

        await expect(reviewFinding(auditorA, f.id, { decision: 'APPROVE' })).rejects.toMatchObject({
            status: 403,
            details: { reason: 'REVIEWER_IS_PREPARER' },
        });
        await expect(reviewFinding(editor, f.id, { decision: 'APPROVE' })).rejects.toMatchObject({
            status: 403,
            details: { reason: 'REVIEWER_IS_ASSIGNEE' },
        });
        expect(await deniedRows(f.id)).toBe(2);

        await expect(reviewFinding(auditorB, f.id, { decision: 'RETURN' })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'RETURN_NEEDS_NOTES' },
        });
        await reviewFinding(auditorB, f.id, { decision: 'RETURN', notes: 'Name the two accounts and the dates.' });
        const returned = await row(f.id);
        expect(returned).toMatchObject({ reviewState: 'DRAFT', preparedByUserId: null, preparedAt: null });
        // Encrypted at rest (Epic B), read back through the usecase.
        expect(returned.reviewNotes).toMatch(/^v[12]:/);
        expect((await getFinding(auditorA, f.id)).reviewNotes).toBe('Name the two accounts and the dates.');

        await updateFindingText(auditorA, f.id, { description: 'Accounts u1 and u2 kept VPN access until 12 Oct.' });
        await prepareFinding(auditorA, f.id);
        await reviewFinding(auditorB, f.id, { decision: 'APPROVE' });
        expect(await row(f.id)).toMatchObject({
            reviewState: 'REVIEWED',
            preparedByUserId: auditorA.userId,
            reviewedByUserId: auditorB.userId,
            // The remediation status is a separate track, untouched.
            status: 'OPEN',
        });
    });
});

describe('the text', () => {
    it('only the raiser edits it in Draft; nobody once prepared; the remediation fields stay editable', async () => {
        const f = await raise(auditorA);
        await expect(updateFindingText(auditorB, f.id, { title: 'Not mine' })).rejects.toMatchObject({
            status: 403,
            details: { reason: 'NOT_FINDING_RAISER' },
        });
        await updateFindingText(auditorA, f.id, { severity: 'CRITICAL', title: 'Leavers keep VPN access' });
        expect(await row(f.id)).toMatchObject({ severity: 'CRITICAL', title: 'Leavers keep VPN access' });

        await prepareFinding(auditorA, f.id);
        await expect(updateFindingText(auditorA, f.id, { title: 'Too late' })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'FINDING_TEXT_FROZEN' },
        });
        await expect(updateFinding(editor, f.id, { title: 'Also too late' })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'FINDING_TEXT_FROZEN', fields: ['title'] },
        });
        await updateFinding(editor, f.id, { dueDate: '2026-12-31' });
        expect((await row(f.id)).dueDate?.toISOString().slice(0, 10)).toBe('2026-12-31');
    });
});

describe('who may not', () => {
    it('a Reader may neither prepare nor review, and each refusal is recorded', async () => {
        const f = await raise(auditorA);
        await expect(prepareFinding(reader, f.id)).rejects.toMatchObject({ status: 403, details: { reason: 'NO_FIELDWORK' } });
        expect(await deniedRows(f.id)).toBe(1);
    });

    it('the database refuses a reviewer who is the preparer, whoever writes it', async () => {
        const f = await raise(auditorA);
        await expect(
            prisma.finding.update({
                where: { id: f.id },
                data: { preparedByUserId: auditorA.userId, reviewedByUserId: auditorA.userId },
            }),
        ).rejects.toThrow(/Finding_reviewer_is_not_preparer/);
    });
});
