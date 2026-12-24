/**
 * A decision on evidence is about the content the reviewer read (integration).
 *
 * Evidence waiting for review can still be edited, and it stays SUBMITTED when
 * it is, so a status alone does not say which content was approved. The list
 * and the record carry a `reviewMarker`; the page sends back the one it
 * showed, and the server:
 *
 *   - refuses (409, EVIDENCE_CHANGED_SINCE_OPENED) a single approval or
 *     rejection when the title, description, body, file or controls changed;
 *   - skips such a row in a bulk approval and counts it, and skips a row the
 *     caller names no marker for;
 *   - reads the content under a lock, so an edit already under way is seen;
 *   - does not refuse because of a write that changes none of that.
 */
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-evidence-review-marker';

import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import {
    bulkApproveEvidence,
    getEvidence,
    linkEvidenceToControl,
    listEvidence,
    listEvidencePaginated,
    replaceEvidenceFile,
    reviewEvidence,
    updateEvidence,
    uploadEvidenceFile,
} from '@/app-layer/usecases/evidence';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(30_000);

const TAG = `ev-marker-${randomUUID().slice(0, 8)}`;
const TENANT_ID = `t-${TAG}`;
const CHANGED = { status: 409, details: { reason: 'EVIDENCE_CHANGED_SINCE_OPENED' } };

let reviewer: ReturnType<typeof makeRequestContext>;
let author: ReturnType<typeof makeRequestContext>;
let userIds: string[] = [];
let controlId = '';

async function member(label: string, role: Role): Promise<string> {
    const email = `${TAG}-${label}@example.test`;
    const user = await db.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await db.tenantMembership.create({
        data: { tenantId: TENANT_ID, userId: user.id, role, status: MembershipStatus.ACTIVE },
    });
    userIds.push(user.id);
    return user.id;
}

const textFile = () => new File([`export ${randomUUID()}`], 'export.txt', { type: 'text/plain' });

/** A note the author submitted. */
async function submittedNote(title: string): Promise<string> {
    const { id } = await db.evidence.create({
        data: { tenantId: TENANT_ID, type: 'TEXT', title, status: 'DRAFT', ownerUserId: author.userId },
    });
    await updateEvidence(author, id, { content: 'as submitted', description: 'what it shows' });
    await reviewEvidence(author, id, { action: 'SUBMITTED' });
    return id;
}

/** The marker the reviewer's page would send: the record's own. */
async function markerOf(id: string): Promise<string> {
    const marker = (await getEvidence(reviewer, id)).reviewMarker;
    expect(marker).toEqual(expect.any(String));
    return marker;
}

const statusOf = async (id: string) => (await db.evidence.findUniqueOrThrow({ where: { id } })).status;

describeFn('a decision on evidence names the content that was read', () => {
    beforeAll(async () => {
        await db.tenant.create({ data: { id: TENANT_ID, name: `t ${TAG}`, slug: TAG } });
        const reviewerId = await member('reviewer', Role.ADMIN);
        const authorId = await member('author', Role.EDITOR);
        reviewer = makeRequestContext('ADMIN', { tenantId: TENANT_ID, tenantSlug: TAG, userId: reviewerId });
        author = makeRequestContext('EDITOR', { tenantId: TENANT_ID, tenantSlug: TAG, userId: authorId });
        controlId = (await db.control.create({ data: { tenantId: TENANT_ID, name: `c ${TAG}` } })).id;
    });

    afterAll(async () => {
        if (DB_AVAILABLE) {
            await db.evidence.deleteMany({ where: { tenantId: TENANT_ID } });
            await db.fileRecord.deleteMany({ where: { tenantId: TENANT_ID } });
            await db.control.deleteMany({ where: { tenantId: TENANT_ID } });
            await deleteAuditRowsForTenants(db, TENANT_ID);
            await db.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                for (const table of ['EvidenceControlLink', 'Evidence', 'Control', 'FileRecord', 'EvidenceReview', 'Notification', 'TenantMembership']) {
                    await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, TENANT_ID);
                }
            });
            await db.user.deleteMany({ where: { id: { in: userIds } } });
            await db.tenant.deleteMany({ where: { id: TENANT_ID } });
        }
        await db.$disconnect();
    });

    it('the list, the paged list and the record name the same content the same way', async () => {
        const id = await submittedNote('same marker everywhere');
        await linkEvidenceToControl(author, id, controlId);
        const marker = await markerOf(id);
        const listed = (await listEvidence(reviewer)).find((e) => e.id === id);
        expect(listed?.reviewMarker).toBe(marker);
        const paged = (await listEvidencePaginated(reviewer, { limit: 100 })).items as { id: string; reviewMarker: string }[];
        expect(paged.find((e) => e.id === id)?.reviewMarker).toBe(marker);
    });

    const CHANGES: Record<string, (id: string) => Promise<unknown>> = {
        body: (id) => updateEvidence(author, id, { content: 'different text' }),
        title: (id) => updateEvidence(author, id, { title: 'a different title' }),
        description: (id) => updateEvidence(author, id, { description: 'shows something else' }),
        controls: (id) => linkEvidenceToControl(author, id, controlId),
    };

    it.each(Object.keys(CHANGES))('refuses to approve or reject when the %s changed after it was opened', async (what) => {
        const id = await submittedNote(`changed ${what}`);
        const shown = await markerOf(id);
        await CHANGES[what](id);
        expect(await statusOf(id)).toBe('SUBMITTED');

        await expect(reviewEvidence(reviewer, id, { action: 'APPROVED', reviewMarker: shown })).rejects.toMatchObject(CHANGED);
        await expect(
            reviewEvidence(reviewer, id, { action: 'REJECTED', comment: 'no', reviewMarker: shown }),
        ).rejects.toMatchObject(CHANGED);
        expect(await statusOf(id)).toBe('SUBMITTED');

        // The new content, once read, is decided as usual.
        await reviewEvidence(reviewer, id, { action: 'APPROVED', reviewMarker: await markerOf(id) });
        expect(await statusOf(id)).toBe('APPROVED');
    });

    it('refuses to approve when the file was replaced after it was opened', async () => {
        const { id } = await uploadEvidenceFile(author, textFile(), { title: 'changed file' });
        await reviewEvidence(author, id, { action: 'SUBMITTED' });
        const shown = await markerOf(id);
        await replaceEvidenceFile(author, id, textFile());

        await expect(reviewEvidence(reviewer, id, { action: 'APPROVED', reviewMarker: shown })).rejects.toMatchObject(CHANGED);
        expect(await statusOf(id)).toBe('SUBMITTED');
    });

    it('a write that changes none of the content does not stand in the way', async () => {
        const id = await submittedNote('filed elsewhere');
        const shown = await markerOf(id);
        await updateEvidence(author, id, { folder: 'Q4', category: 'Reports' });
        await db.evidence.update({ where: { id }, data: { nextReviewDate: new Date('2027-01-01') } });

        await reviewEvidence(reviewer, id, { action: 'APPROVED', reviewMarker: shown });
        expect(await statusOf(id)).toBe('APPROVED');
    });

    it('sees an edit that was already under way when the decision was made', async () => {
        const id = await submittedNote('edit under way');
        const shown = await markerOf(id);
        let decision: Promise<unknown> = Promise.resolve();
        await db.$transaction(async (tx) => {
            await tx.evidence.update({ where: { id }, data: { title: 'edited at the same time' } });
            decision = reviewEvidence(reviewer, id, { action: 'APPROVED', reviewMarker: shown }).then(
                () => 'approved',
                (err: unknown) => err,
            );
            await new Promise((resolve) => setTimeout(resolve, 500));
        });
        expect(await decision).toMatchObject(CHANGED);
        expect(await statusOf(id)).toBe('SUBMITTED');
    });

    it('a bulk approval skips and counts a row that changed, or that it has no marker for', async () => {
        const same = await submittedNote('bulk same');
        const changed = await submittedNote('bulk changed');
        const unnamed = await submittedNote('bulk unnamed');
        const reviewMarkers = { [same]: await markerOf(same), [changed]: await markerOf(changed) };
        await updateEvidence(author, changed, { content: 'different text' });

        expect(await bulkApproveEvidence(reviewer, [same, changed, unnamed], reviewMarkers)).toEqual({
            approved: 1,
            skipped: 2,
            skippedNotSubmitted: 0,
            skippedSelfReview: 0,
            skippedChanged: 2,
        });
        expect(await statusOf(same)).toBe('APPROVED');
        expect(await statusOf(changed)).toBe('SUBMITTED');
        expect(await statusOf(unnamed)).toBe('SUBMITTED');
    });

    it('a caller that names no content decides on the evidence as it stands', async () => {
        const one = await submittedNote('no marker, single');
        const many = await submittedNote('no marker, bulk');
        await reviewEvidence(reviewer, one, { action: 'APPROVED' });
        expect(await bulkApproveEvidence(reviewer, [many])).toMatchObject({ approved: 1, skippedChanged: 0 });
        expect(await statusOf(one)).toBe('APPROVED');
    });
});
