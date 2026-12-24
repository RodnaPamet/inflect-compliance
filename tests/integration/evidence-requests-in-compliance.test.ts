/**
 * Evidence requests in Inflect Compliance (Infleqt Audit 4UH, #6460; owner
 * decision 168), against a real database: a workspace with no organization
 * and one of a COMPLIANCE organization behave alike.
 *
 *   - the list, the page and an act answer the plain request: no notes, tags,
 *     templates, release date or primary mark, each people list in the order
 *     added. The keys are exact, so what a later audit-firm step adds to the
 *     shared view has to be decided here too;
 *   - everything decision 168 keeps to the audit edition is refused by name
 *     (NOT_IN_EDITION) and changes nothing, over rows stored before it;
 *   - a stored bell choice is ignored, by every reader;
 *   - a stored release date still runs, and one that fails still rings;
 *   - the CSV export and import work as they did.
 */
import { PrismaClient, Role, type ProductEdition } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { addDays, dayAsDate } from '@/lib/audit-evidence-requests/release';
import { stockNotificationTitle } from '@/lib/notifications/stock-notifications';
import {
    EVIDENCE_REQUEST_EXPORT_COLUMNS,
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    exportEvidenceRequests,
    getEvidenceRequest,
    importEvidenceRequests,
    listEvidenceRequests,
    openEvidenceRequests,
    previewEvidenceRequestReplace,
    releaseToday,
    replaceInEvidenceRequests,
    setEvidenceRequestRelease,
    setEvidenceRequestRestrictions,
    transitionEvidenceRequest,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { getEvidenceRequestBell, setEvidenceRequestBell } from '@/app-layer/usecases/evidence-request-bells';
import { exportEvidenceRequestsWorkbook } from '@/app-layer/usecases/evidence-request-export';
import { getMyDay } from '@/app-layer/usecases/evidence-request-my-day';
import {
    addRequestNote,
    deleteRequestNote,
    editRequestNote,
    listRequestNotes,
} from '@/app-layer/usecases/evidence-request-notes';
import { linkRelatedRequest, listRelatedRequests, unlinkRelatedRequest } from '@/app-layer/usecases/evidence-request-relations';
import { addRequestTag, listWorkspaceRequestTags, removeRequestTag } from '@/app-layer/usecases/evidence-request-tags';
import {
    addRequestTemplate,
    downloadRequestTemplate,
    listRequestTemplates,
    removeRequestTemplate,
} from '@/app-layer/usecases/evidence-request-templates';
import { addComment } from '@/app-layer/usecases/comments';
import { processEvidenceRequestDueNotifications } from '@/app-layer/jobs/evidence-request-due-notification';
import { processEvidenceRequestReleases } from '@/app-layer/jobs/evidence-request-release';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();

/** What a single read and every act answer. */
const VIEW_KEYS = [
    'actions', 'auditId', 'auditTitle', 'cancelledAt', 'checklistItem', 'clientItems', 'control', 'createdAt',
    'createdByUserId', 'decidedAt', 'decidedByUserId', 'description', 'dueDate', 'evidence', 'firmFields', 'id',
    'label', 'notesVisible', 'number', 'openedAt', 'openedByUserId', 'overdue', 'requestees', 'requesters', 'responseNote',
    'returnReason', 'stampedBy', 'status', 'submittedAt', 'submittedByUserId', 'title', 'updatedAt',
];
/** What a list row answers: the same, less who took each step. */
const ROW_KEYS = VIEW_KEYS.filter((k) => k !== 'stampedBy');
const PERSON_KEYS = ['id', 'name'];
const BELL = {
    opened: stockNotificationTitle('EVIDENCE_REQUEST_OPENED'),
    submitted: stockNotificationTitle('EVIDENCE_REQUEST_SUBMITTED'),
    comment: stockNotificationTitle('COMMENT_ADDED'),
    dueToday: stockNotificationTitle('EVIDENCE_REQUEST_DUE_TODAY'),
    releaseFailed: stockNotificationTitle('EVIDENCE_REQUEST_RELEASE_FAILED'),
};

const keysOf = (o: object) => Object.keys(o).sort();

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as Error).name;
    }
    return 'RESOLVED';
}

describe.each<{ workspace: string; slug: string; edition: ProductEdition | null }>([
    { workspace: 'a workspace with no organization', slug: 'req-comp-alone', edition: null },
    { workspace: "a Compliance organization's workspace", slug: 'req-comp-org', edition: 'COMPLIANCE' },
])('$workspace', ({ slug: T, edition }) => {
    const ORG = `${T}-firm`;
    const EMAIL = `@${T}.test`;
    const KEYS = ['lead', 'second', 'reader', 'asked', 'asked2', 'left'];
    const people: Record<string, string> = {};
    const ctx: Record<string, RequestContext> = {};
    let auditId = '';
    /** A request holding everything the audit edition can put on one, stored directly. */
    let storedId = '';
    let noteId = '';
    let tagId = '';
    let templateId = '';

    async function clear() {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: T } });
        await prisma.notification.deleteMany({ where: { tenantId: T } });
        await prisma.comment.deleteMany({ where: { tenantId: T } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: T } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: T } });
        await prisma.fileRecord.deleteMany({ where: { tenantId: T } });
        await prisma.audit.deleteMany({ where: { tenantId: T } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
        await deleteAuditRowsForTenants(prisma, [T]);
        await prisma.tenant.deleteMany({ where: { id: T } });
        await prisma.organization.deleteMany({ where: { id: ORG } });
        await prisma.user.deleteMany({ where: { id: `sys_${T}` } });
        await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
    }

    async function member(key: string, role: Role) {
        const email = `${key}${EMAIL}`;
        const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
        people[key] = u.id;
        await prisma.tenantMembership.create({ data: { tenantId: T, userId: u.id, role } });
        ctx[key] = makeRequestContext(role, { tenantId: T, tenantSlug: T, userId: u.id });
    }

    /** A draft the lead asks of one company person; `over` adds what the test needs. */
    const draft = (title: string, over: Partial<Parameters<typeof createEvidenceRequest>[1]> = {}) =>
        createEvidenceRequest(ctx.lead, { auditId, title, requesteeIds: [people.asked], ...over });

    const open = (id: string) => openEvidenceRequests(ctx.lead, { requestIds: [id], notifyByEmail: false });

    /** A bell choice made while the switch was on offer here. */
    const storeBell = (requestId: string, key: string, bellOn: boolean) =>
        prisma.auditEvidenceRequestBell.create({ data: { tenantId: T, requestId, userId: people[key], bellOn } });

    /** A release date set while dates were on offer here. */
    const storeRelease = (requestId: string, on: string, by: string) =>
        prisma.auditEvidenceRequest.update({
            where: { id: requestId },
            data: {
                releaseOn: dayAsDate(on),
                releaseNotifyByEmail: false,
                releaseScheduledByUserId: people[by],
                releaseScheduledAt: new Date(),
            },
        });

    /** The bells a person holds about a request, by its stock title. */
    async function bellsFor(key: string, requestId: string): Promise<string[]> {
        const rows = await prisma.notification.findMany({
            where: { tenantId: T, userId: people[key], linkUrl: { contains: requestId } },
            select: { title: true },
            orderBy: { createdAt: 'asc' },
        });
        return rows.map((r) => r.title);
    }

    /** The request and everything on it, as stored. */
    const stored = () =>
        prisma.auditEvidenceRequest.findUniqueOrThrow({
            where: { id: storedId },
            include: {
                requesters: { orderBy: { id: 'asc' } },
                requestees: { orderBy: { id: 'asc' } },
                notes: true,
                tags: true,
                templates: true,
                bells: { orderBy: { id: 'asc' } },
            },
        });

    beforeAll(async () => {
        await clear();
        if (edition) await prisma.organization.create({ data: { id: ORG, name: 'Company', slug: ORG, productEdition: edition } });
        await prisma.tenant.create({ data: { id: T, name: T, slug: T, ...(edition ? { organizationId: ORG } : {}) } });
        await member('lead', Role.AUDITOR);
        await member('second', Role.AUDITOR);
        await member('reader', Role.READER);
        await member('asked', Role.EDITOR);
        await member('asked2', Role.EDITOR);
        await member('left', Role.AUDITOR);
        auditId = (await prisma.audit.create({ data: { tenantId: T, title: 'ISO audit', status: 'IN_PROGRESS' } })).id;

        const r = await draft('Leaver list', { requesterIds: [people.lead, people.second], requesteeIds: [people.asked, people.asked2] });
        storedId = r.id;
        // The second person of each side is its primary.
        await prisma.$transaction([
            prisma.auditEvidenceRequestRequester.updateMany({ where: { requestId: storedId, userId: people.lead }, data: { isPrimary: false } }),
            prisma.auditEvidenceRequestRequester.updateMany({ where: { requestId: storedId, userId: people.second }, data: { isPrimary: true } }),
            prisma.auditEvidenceRequestRequestee.updateMany({ where: { requestId: storedId, userId: people.asked }, data: { isPrimary: false } }),
            prisma.auditEvidenceRequestRequestee.updateMany({ where: { requestId: storedId, userId: people.asked2 }, data: { isPrimary: true } }),
        ]);
        noteId = (await prisma.auditEvidenceRequestNote.create({
            data: { tenantId: T, requestId: storedId, authorUserId: people.lead, noteText: 'Ask HR first.' },
        })).id;
        tagId = (await prisma.auditEvidenceRequestTag.create({
            data: { tenantId: T, requestId: storedId, tagLabel: 'Payroll', tagKey: 'payroll', addedByUserId: people.lead },
        })).id;
        const file = await prisma.fileRecord.create({
            data: {
                tenantId: T,
                pathKey: `tenants/${T}/template.xlsx`,
                originalName: 'template.xlsx',
                mimeType: 'application/pdf',
                sizeBytes: 10,
                sha256: T.padEnd(64, '0').slice(0, 64),
                status: 'STORED',
                scanStatus: 'CLEAN',
                uploadedByUserId: people.lead,
            },
        });
        templateId = (await prisma.auditEvidenceRequestTemplate.create({
            data: { tenantId: T, requestId: storedId, fileRecordId: file.id, addedByUserId: people.lead },
        })).id;
        await storeBell(storedId, 'lead', false);
        await storeRelease(storedId, addDays(releaseToday(), 30), 'lead');
    }, 60_000);

    afterAll(async () => {
        await clear();
    });

    describe('what a request answers', () => {
        it('the list row and the page carry nothing of the audit edition, and the people in the order added', async () => {
            const { requests } = await listEvidenceRequests(ctx.lead, { auditId });
            const row = requests.find((r) => r.id === storedId)!;
            const page = await getEvidenceRequest(ctx.lead, storedId);
            expect(keysOf(row)).toEqual(ROW_KEYS);
            expect(keysOf(page)).toEqual(VIEW_KEYS);
            for (const view of [row, page]) {
                expect(view.notesVisible).toBe(false);
                expect(view.requesters.map((p) => p.name)).toEqual(['lead', 'second']);
                expect(view.requestees.map((p) => p.name)).toEqual(['asked', 'asked2']);
                for (const p of [...view.requesters, ...view.requestees]) expect(keysOf(p)).toEqual(PERSON_KEYS);
            }
            expect(JSON.stringify([row, page])).not.toMatch(/Payroll|template\.xlsx|Ask HR first/);
        });

        it('names who sent it after they have left the request', async () => {
            const made = await draft('Sent, then handed over', { requesterIds: [people.second] });
            await open(made.id);
            await updateEvidenceRequest(ctx.second, made.id, { requesterIds: [people.second] });
            const view = await getEvidenceRequest(ctx.second, made.id);
            expect(view.requesters.map((p) => p.name)).toEqual(['second']);
            expect(view.openedByUserId).toBe(people.lead);
            expect(view.stampedBy).toEqual([{ id: people.lead, name: 'lead' }]);
        });

        it('creating, editing, opening and submitting answer the same request', async () => {
            const created = await draft('Joiner list', { requesterIds: [people.lead, people.second] });
            const edited = await updateEvidenceRequest(ctx.lead, created.id, {
                title: 'Joiner list, May',
                requesteeIds: [people.asked, people.asked2],
            });
            const opened = (await open(created.id)).opened[0];
            const submitted = await transitionEvidenceRequest(ctx.asked, created.id, { transition: 'SUBMIT', responseNote: 'Attached in HR.' });
            for (const view of [created, edited, opened, submitted]) {
                expect(keysOf(view)).toEqual(VIEW_KEYS);
                for (const p of [...view.requesters, ...view.requestees]) expect(keysOf(p)).toEqual(PERSON_KEYS);
            }
            expect(edited.requestees.map((p) => p.name)).toEqual(['asked', 'asked2']);
            expect([created, edited, opened, submitted].map((v) => v.status)).toEqual(['DRAFT', 'DRAFT', 'OPEN', 'SUBMITTED']);
        });
    });

    describe('what only an audit firm has (decision 168)', () => {
        const day = () => addDays(releaseToday(), 1);
        const file = () => new File(['x'], 'blank.pdf', { type: 'application/pdf' });
        const replace = () => ({ auditId, find: 'Leaver', replacement: 'Joiner', matchCase: false, fields: ['title' as const, 'description' as const] });
        const exportQuery = { state: {}, search: '', view: 'TEAM' as const, showFinished: false };

        const acts: Array<[string, () => Promise<unknown>]> = [
            ['reading the notes', () => listRequestNotes(ctx.lead, storedId)],
            ['adding a note', () => addRequestNote(ctx.lead, storedId, 'Another')],
            ['editing a note', () => editRequestNote(ctx.lead, storedId, noteId, 'Changed')],
            ['deleting a note', () => deleteRequestNote(ctx.lead, storedId, noteId)],
            ['reading the template files', () => listRequestTemplates(ctx.lead, storedId)],
            ['downloading a template file', () => downloadRequestTemplate(ctx.lead, storedId, templateId)],
            ['adding a template file', () => addRequestTemplate(ctx.lead, storedId, file())],
            ['removing a template file', () => removeRequestTemplate(ctx.lead, storedId, templateId)],
            ['putting a tag on', () => addRequestTag(ctx.lead, storedId, 'Second')],
            ['taking a tag off', () => removeRequestTag(ctx.lead, storedId, tagId)],
            ['reading the tags in use', () => listWorkspaceRequestTags(ctx.lead)],
            ['narrowing the list by a tag', () => listEvidenceRequests(ctx.lead, { tag: 'payroll' })],
            ['reading a bell', () => getEvidenceRequestBell(ctx.lead, storedId)],
            ['setting a bell', () => setEvidenceRequestBell(ctx.lead, storedId, 'ON')],
            ['My Day', () => getMyDay(ctx.lead)],
            ['the Excel export', () => exportEvidenceRequestsWorkbook(ctx.lead, exportQuery, 'en')],
            ['setting a release date', () => setEvidenceRequestRelease(ctx.lead, { requestIds: [storedId], release: { on: day(), notifyByEmail: false } })],
            ['taking a release date off', () => setEvidenceRequestRelease(ctx.lead, { requestIds: [storedId], release: null })],
            ['a release date through the edit', () => updateEvidenceRequest(ctx.lead, storedId, { release: { on: day(), notifyByEmail: false } })],
            ['clearing a release date through the edit', () => updateEvidenceRequest(ctx.lead, storedId, { release: null })],
            ['a primary owner through the edit', () => updateEvidenceRequest(ctx.lead, storedId, { primaryRequesterId: people.lead })],
            ['a primary requestee through the edit', () => updateEvidenceRequest(ctx.lead, storedId, { primaryRequesteeId: people.asked })],
            ['reading the related requests', () => listRelatedRequests(ctx.lead, storedId)],
            ['relating a request', () => linkRelatedRequest(ctx.lead, storedId, 'another')],
            ['unlinking a request', () => unlinkRelatedRequest(ctx.lead, storedId, 'another')],
            ['previewing a find and replace', () => previewEvidenceRequestReplace(ctx.lead, replace())],
            ['applying a find and replace', () => replaceInEvidenceRequests(ctx.lead, { ...replace(), requests: [{ id: storedId, fingerprint: 'x' }] })],
            ['copying requests forward', () => copyEvidenceRequestsForward(ctx.lead, { fromAuditId: auditId, toAuditId: auditId, requestIds: [storedId] })],
            ['restricting the client', () => setEvidenceRequestRestrictions(ctx.lead, storedId, { visibility: true })],
            ['restricting the client through the edit', () => updateEvidenceRequest(ctx.lead, storedId, { restrictions: { downloads: true } })],
        ];

        it.each(acts)('%s is refused by name, and the request stays as stored', async (_name, act) => {
            const before = await stored();
            expect(await reasonOf(act())).toBe('NOT_IN_EDITION');
            expect(await stored()).toEqual(before);
        });

        it.each<[string, Partial<Parameters<typeof createEvidenceRequest>[1]>]>([
            ['a release date', { release: { on: addDays(releaseToday(), 1), notifyByEmail: false } }],
            ['a tag', { tags: ['Payroll'] }],
            ['a restriction', { restrictions: { colleagues: true } }],
        ])('a new request with %s is refused, and none is made', async (_name, over) => {
            const count = await prisma.auditEvidenceRequest.count({ where: { tenantId: T } });
            expect(await reasonOf(draft('Not made', over))).toBe('NOT_IN_EDITION');
            expect(await prisma.auditEvidenceRequest.count({ where: { tenantId: T } })).toBe(count);
        });

        it('a new request naming a primary is refused, and one naming none of these is made', async () => {
            const two = { requesterIds: [people.second], requesteeIds: [people.asked, people.asked2] };
            expect(await reasonOf(draft('Not made', { ...two, primaryRequesterId: people.second }))).toBe('NOT_IN_EDITION');
            expect(await reasonOf(draft('Not made', { ...two, primaryRequesteeId: people.asked2 }))).toBe('NOT_IN_EDITION');
            const made = await draft('Plain', { release: null, tags: [], restrictions: { visibility: false } });
            expect(made.status).toBe('DRAFT');
        });

        it('a form opened before this change, which names the first person of each side, still saves', async () => {
            const made = await draft('From an old form', { primaryRequesterId: people.lead, primaryRequesteeId: people.asked });
            expect(keysOf(made)).toEqual(VIEW_KEYS);
            const edited = await updateEvidenceRequest(ctx.lead, made.id, {
                requesteeIds: [people.asked2, people.asked],
                primaryRequesteeId: people.asked2,
            });
            expect(edited.requestees.map((p) => p.name).sort()).toEqual(['asked', 'asked2']);
            // Naming anybody but the first is a choice, and refused beside a list too.
            const choice = { requesteeIds: [people.asked2, people.asked], primaryRequesteeId: people.asked };
            expect(await reasonOf(updateEvidenceRequest(ctx.lead, made.id, choice))).toBe('NOT_IN_EDITION');
        });

        it('somebody without the permission hears about the permission, and nobody hears about the request', async () => {
            for (const act of [() => listRequestNotes(ctx.reader, storedId), () => addRequestTag(ctx.reader, storedId, 'x')]) {
                expect(await reasonOf(act())).toBe('NOT_FIELDWORK');
            }
            for (const act of [
                () => listRequestNotes(ctx.lead, 'no-such-request'),
                () => listRequestTemplates(ctx.lead, 'no-such-request'),
                () => addRequestTag(ctx.lead, 'no-such-request', ''),
                () => getEvidenceRequestBell(ctx.lead, 'no-such-request'),
                () => setEvidenceRequestRestrictions(ctx.lead, 'no-such-request', { visibility: true }),
            ]) {
                expect(await reasonOf(act())).toBe('NOT_IN_EDITION');
            }
        });
    });

    describe('bells', () => {
        it('an open, a submit and a comment ring the people on it, whatever choice is stored', async () => {
            const { id } = await draft('Bank confirmations');
            await storeBell(id, 'asked', false);
            await storeBell(id, 'lead', false);
            await storeBell(id, 'second', true);

            await open(id);
            expect(await bellsFor('asked', id)).toEqual([BELL.opened]);

            await addComment(ctx.lead, { targetType: 'EVIDENCE_REQUEST', targetId: id, body: 'All banks, please.' });
            // A comment's bell opens the request it is on, as every other bell of a request does (4UH).
            expect(await bellsFor('asked', id)).toEqual([BELL.opened, BELL.comment]);

            await addComment(ctx.asked, { targetType: 'EVIDENCE_REQUEST', targetId: id, body: 'Two are still to come.' });
            expect(await bellsFor('lead', id)).toEqual([BELL.comment]);

            await transitionEvidenceRequest(ctx.asked, id, { transition: 'SUBMIT', responseNote: 'Sent.' });
            expect(await bellsFor('lead', id)).toEqual([BELL.comment, BELL.submitted]);

            // An ON brings in nobody who is not on the request.
            expect(await bellsFor('second', id)).toEqual([]);
        });

        it('a due reminder rings both sides, whatever choice is stored', async () => {
            const today = new Date();
            const { id } = await draft('Due today', { dueDate: today.toISOString() });
            await storeBell(id, 'asked', false);
            await storeBell(id, 'lead', false);
            await open(id);
            await processEvidenceRequestDueNotifications(prisma, { tenantId: T, now: today });
            expect(await bellsFor('asked', id)).toEqual([BELL.opened, BELL.dueToday]);
            expect(await bellsFor('lead', id)).toEqual([BELL.dueToday]);
        });
    });

    describe('a release date stored before the decision', () => {
        const runToday = () =>
            processEvidenceRequestReleases(prisma, {
                tenantId: T,
                tz: 'UTC',
                now: new Date(dayAsDate(releaseToday()).getTime() + 9 * 3600_000),
            });

        it('still opens the request on its day, as the person who set it', async () => {
            const { id } = await draft('Released on its day');
            await storeRelease(id, releaseToday(), 'lead');
            expect(await runToday()).toMatchObject({ released: 1, failed: 0, left: 0 });
            const row = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id } });
            expect(row).toMatchObject({ status: 'OPEN', openedByUserId: people.lead, releaseOn: null });
            expect(await bellsFor('asked', id)).toEqual([BELL.opened]);
            // The one a month away waits.
            expect((await stored()).status).toBe('DRAFT');
        });

        it('one that cannot be done rings its owners, a stored bell choice ignored', async () => {
            const { id } = await draft('Set by somebody who left', { requesterIds: [people.lead, people.second] });
            await storeRelease(id, releaseToday(), 'left');
            await storeBell(id, 'lead', false);
            await prisma.tenantMembership.updateMany({ where: { tenantId: T, userId: people.left }, data: { status: 'DEACTIVATED' } });
            expect(await runToday()).toMatchObject({ released: 0, failed: 1 });
            expect(await bellsFor('lead', id)).toEqual([BELL.releaseFailed]);
            expect(await bellsFor('second', id)).toEqual([BELL.releaseFailed]);
            // The page here shows no reason (its keys below), so the bell says what to do and promises none.
            const { message } = await prisma.notification.findFirstOrThrow({
                where: { tenantId: T, userId: people.lead, linkUrl: { contains: id } },
                select: { message: true },
            });
            expect(message).toContain('send it yourself');
            expect(message).not.toContain('to see why');
            expect(keysOf(await getEvidenceRequest(ctx.lead, id))).toEqual(VIEW_KEYS);
        });
    });

    describe('the CSV, both products’', () => {
        it('imports and exports as before, naming people in the order added', async () => {
            const result = await importEvidenceRequests(ctx.lead, {
                auditId,
                mode: 'OPEN',
                notifyByEmail: true,
                rows: [
                    { title: 'Firewall rules', dueDate: '2027-05-20', requesteeEmails: [`asked${EMAIL}`, `asked2${EMAIL}`] },
                    { title: 'firewall RULES', requesteeEmails: [`asked${EMAIL}`] },
                    { title: 'Nobody', requesteeEmails: [] },
                ],
            });
            expect(result.created).toBe(1);
            expect(result.skipped.map((s) => s.reason)).toEqual(['DUPLICATE_TITLE']);
            expect(result.errors.map((e) => e.reason)).toEqual(['NO_REQUESTEE']);
            expect(await prisma.notificationOutbox.count({ where: { tenantId: T, type: 'EVIDENCE_REQUESTS_OPENED' } })).toBe(2);

            const { rows } = await exportEvidenceRequests(ctx.lead, auditId);
            expect(rows[0]).toEqual([...EVIDENCE_REQUEST_EXPORT_COLUMNS]);
            const cell = (title: string, column: (typeof EVIDENCE_REQUEST_EXPORT_COLUMNS)[number]) =>
                rows.find((r) => r[1] === title)?.[EVIDENCE_REQUEST_EXPORT_COLUMNS.indexOf(column)];
            const [requesters, requestees] = EVIDENCE_REQUEST_EXPORT_COLUMNS.slice(7, 9);
            expect(cell('Leaver list', requesters)).toBe('lead; second');
            expect(cell('Leaver list', requestees)).toBe('asked; asked2');
            expect(cell('Firewall rules', requestees)).toBe('asked; asked2');
            expect(rows.flat().some((c) => c.includes(EMAIL) || c.includes('Payroll'))).toBe(false);
        });
    });
});

afterAll(async () => {
    await prisma.$disconnect();
});
