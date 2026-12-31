/**
 * What a person at the audited company is SENT about an evidence request
 * (Infleqt Audit 4UH), against a real database.
 *
 * One request carries everything the firm can put on it: a value of its own
 * field, a tag, a note, a template file, two related requests, a primary on
 * each side, a control and linked evidence, a restriction, a release that
 * failed, a bell choice, a due date, colleagues, client files and links with
 * descriptions, comments, a return and an acceptance. A draft with a release
 * date sits beside it.
 *
 *   KEYS      every answer the Client namespace gives about it, held to an
 *             exact list of keys at every depth, for a manager and for a
 *             contributor. A field added to a view is a decision made here,
 *             never something a client starts receiving by accident.
 *   VALUES    what the firm keeps for itself is searched for by its planted
 *             VALUE in every one of those answers and in the client's Excel
 *             file. Each value is first found in the firm's own read, so a
 *             search that finds nothing has been shown able to find it.
 *   SCOPE     a manager NOT asked never meets a request kept to the people
 *             asked, on any screen or by any act, and does once it is not; and
 *             one person at two client companies reads each apart.
 */
import { randomUUID } from 'crypto';
import JSZip from 'jszip';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getOrgPermissions } from '@/lib/permissions';
import { addDays, dayAsDate } from '@/lib/audit-evidence-requests/release';
import { requestExportWording } from '@/lib/audit-evidence-requests/export-wording';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';
import {
    createEvidenceRequest,
    getEvidenceRequest,
    openEvidenceRequests,
    releaseToday,
    setEvidenceRequestRestrictions,
    transitionEvidenceRequest,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import {
    addClientRequestColleagues,
    addClientRequestLink,
    CLIENT_UPLOADS,
    describeClientRequestItem,
    downloadClientRequestFile,
    downloadClientRequestTemplate,
    getClientEvidenceRequest,
    listClientColleagues,
    listClientEvidenceRequests,
    recallClientEvidenceRequest,
    removeClientRequestItem,
    submitClientEvidenceRequest,
    uploadClientRequestFile,
} from '@/app-layer/usecases/client-evidence-requests';
import { getClientDashboard, type ClientDashboardView } from '@/app-layer/usecases/client-dashboard';
import { getClientMyDay } from '@/app-layer/usecases/evidence-request-my-day';
import { listClientNotifications } from '@/app-layer/usecases/client-notifications';
import { addClientRequestComment, addComment, listClientRequestComments } from '@/app-layer/usecases/comments';
import { getEvidenceRequestBell, setEvidenceRequestBell } from '@/app-layer/usecases/evidence-request-bells';
import {
    exportClientEvidenceRequestsWorkbook,
    exportEvidenceRequestsWorkbook,
} from '@/app-layer/usecases/evidence-request-export';
import { addRequestNote, listRequestNotes } from '@/app-layer/usecases/evidence-request-notes';
import { linkRelatedRequest, listRelatedRequests } from '@/app-layer/usecases/evidence-request-relations';
import { addRequestTemplate } from '@/app-layer/usecases/evidence-request-templates';
import { addFirmRequestFieldValue, nameFirmRequestField } from '@/app-layer/usecases/firm-request-fields';
import {
    addressUploadParts,
    cancelStoredUpload,
    getStoredUpload,
    listStoredUploads,
    startStoredUpload,
} from '@/app-layer/usecases/stored-uploads';
import { listAssignableUsers } from '@/app-layer/usecases/tenant-admin';
import { processClientRequestDigest } from '@/app-layer/jobs/client-request-digest';
import { processEvidenceRequestReleases } from '@/app-layer/jobs/evidence-request-release';

const prisma: PrismaClient = prismaTestClient();
const RUN = randomUUID().slice(0, 8);
const ORG = `client-payloads-org-${RUN}`;
const A = `client-payloads-a-${RUN}`;
const B = `client-payloads-b-${RUN}`;
const EMAIL = `@client-payloads-${RUN}.test`;

/** Today, once: every due date and screen below is read against it, whatever the clock does meanwhile. */
const TODAY = releaseToday();
const NOW = new Date(dayAsDate(TODAY).getTime() + 10 * 3600_000);
const due = (days: number) => `${addDays(TODAY, days)}T00:00:00.000Z`;
/** Days nothing else here falls on, so that finding one is finding a release. */
const FAILED_ON = addDays(TODAY, 20);
const RELEASE_ON = addDays(TODAY, 40);

const TITLE = {
    full: 'Bank statements for March',
    draft: 'Unannounced stock count',
    sibling: 'Loan agreements',
    late: 'Payroll register',
    today: 'Board minutes',
    returned: 'Fixed asset list',
    kept: 'Directors remuneration',
    omars: 'Supplier contracts',
    locked: 'Litigation letters',
    other: 'Second company ledger',
} as const;
type RequestKey = keyof typeof TITLE;

/** What the firm keeps for itself, as planted. */
const FIRM = {
    note: 'Partner suspects the March statement was altered',
    tag: 'Fraud watch',
    control: 'Bank confirmations are independent',
    controlCode: `BC-${RUN}`,
    evidence: 'Confirmation letter from the bank',
} as const;

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
const ids = {} as Record<RequestKey, string>;
/** The firm's own reads of the full request: where each planted value is found. */
const firm: Record<string, unknown> = {};
/** Every answer each client user was given, by name. */
const received: Record<'mona' | 'cora', Record<string, unknown>> = { mona: {}, cora: {} };
/** Items and files the acts below name. */
const item = { mona: '', cora: '', locked: '', lockedFile: '', lockedTemplate: '', template: '' };

/** Each leaf of a JSON answer as a path, `[]` for "of each", `{}` for an object of nothing: sorted, once each. */
function keysOf(value: unknown): string[] {
    const paths = new Set<string>();
    const walk = (v: unknown, at: string) => {
        if (Array.isArray(v)) {
            if (v.length === 0) paths.add(`${at}[]`);
            for (const each of v) walk(each, `${at}[]`);
        } else if (v !== null && typeof v === 'object') {
            if (Object.keys(v).length === 0) paths.add(`${at}{}`);
            for (const [k, each] of Object.entries(v)) walk(each, at ? `${at}.${k}` : k);
        } else {
            paths.add(at);
        }
    };
    walk(JSON.parse(JSON.stringify(value)), '');
    return [...paths].sort();
}

/** `prefix.key` for each key. */
const under = (prefix: string, keys: readonly string[]) => keys.map((k) => `${prefix}.${k}`);

const ROW_KEYS = [
    'askedOfMe',
    'auditId',
    'auditTitle',
    'description',
    'dueDate',
    'firmFields[].name',
    'firmFields[].slot',
    'firmFields[].value.id',
    'firmFields[].value.label',
    'id',
    'label',
    'number',
    'overdue',
    'status',
    'title',
];
const ITEM_KEYS = [
    'accepted',
    'addedBy.id',
    'addedBy.name',
    'addedByMe',
    'canDownload',
    'canEditDescription',
    'canRemove',
    'createdAt',
    'description',
    // That the firm no longer keeps the file, never when it was deleted.
    'fileDeleted',
    'fileName',
    'id',
    'kind',
    'safety',
    'sizeBytes',
    'title',
    'url',
];
const PERSON_KEYS = ['id', 'name', 'primary'];
const PAGE_KEYS = [
    ...ROW_KEYS,
    ...under('actions', ['COMMENT', 'LINK', 'REASSIGN', 'RECALL', 'SUBMIT']),
    ...under('history[]', ['at', 'byName', 'byUserId', 'note', 'step']),
    ...under('items[]', ITEM_KEYS),
    ...under('requestees[]', PERSON_KEYS),
    ...under('requesters[]', PERSON_KEYS),
    ...under('restrictions', ['colleagues', 'downloads', 'visibility']),
    ...under('templates[]', ['fileName', 'id', 'safety', 'sizeBytes']),
    'responseNote',
    'returnReason',
    'submittedAt',
    'uploadLimits.acceptedTypes[]',
].sort();
const COMMENT_KEYS = [
    'author.id',
    'author.name',
    'body',
    'canEdit',
    'canRemove',
    'createdAt',
    'editedAt',
    'id',
    'parentId',
    'removed',
];
const DASHBOARD_ITEM_KEYS = ['auditTitle', 'dueDate', 'id', 'label', 'overdue', 'title'];
const DASHBOARD_KEYS = [
    'canChooseView',
    'figures.accepted',
    'figures.overdue',
    'figures.returned.count',
    ...under('figures.returned.items[]', DASHBOARD_ITEM_KEYS),
    'figures.upcoming.count',
    'figures.upcoming.days',
    ...under('figures.upcoming.items[]', DASHBOARD_ITEM_KEYS),
    'figures.waiting',
    'figures.withAuditor',
    'view',
].sort();
const MY_DAY_ITEM_KEYS = ['auditTitle', 'due', 'id', 'label', 'status', 'title', 'workingDays'];
const MY_DAY_KEYS = [
    ...['dueToday', 'overdue', 'upcoming'].flatMap((g) => [`${g}.count`, ...under(`${g}.items[]`, MY_DAY_ITEM_KEYS)]),
    'horizonDays',
    'timeZone',
    'toDecide',
    'today',
].sort();
const NOTIFICATION_KEYS = ['createdAt', 'id', 'linkUrl', 'message', 'read', 'title', 'type'];

/** Every text of a workbook: all the XML in the file, not only the two sheets. */
async function textOf(bytes: Uint8Array): Promise<string> {
    const zip = await JSZip.loadAsync(bytes);
    const parts = Object.values(zip.files).filter((f) => !f.dir);
    return (await Promise.all(parts.map((f) => f.async('string')))).join('\n');
}

/** The headings of a workbook's two sheets, in order. */
async function headingsOf(bytes: Uint8Array): Promise<string[][]> {
    const zip = await JSZip.loadAsync(bytes);
    return Promise.all(
        [1, 2].map(async (n) => {
            const sheet = await zip.files[`xl/worksheets/sheet${n}.xml`].async('string');
            const [first] = sheet.split('</row>');
            return [...first.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]);
        }),
    );
}

const CLIENT_LIST = { state: {}, search: '', view: 'TEAM' as const, showFinished: true };
const exportTextOf = async (who: string) => textOf((await exportClientEvidenceRequestsWorkbook(ctx[who], CLIENT_LIST, 'en')).bytes);
/** Which of the requests' titles a text names. */
const titlesIn = (text: string) => (Object.keys(TITLE) as RequestKey[]).filter((k) => text.includes(TITLE[k])).sort();

const upload = (name: string) => new File(['figures'], name, { type: 'text/plain' });

/** The status and the reason code of a refusal; a resolved act is neither. */
async function refusalOf(act: Promise<unknown>): Promise<{ status?: number; reason?: unknown } | 'RESOLVED'> {
    try {
        await act;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: unknown } };
        return { status: e.status, reason: e.details?.reason };
    }
    return 'RESOLVED';
}
/** Not visible: the 404 a made-up id gets, with nothing said about why. */
const NOT_VISIBLE = { status: 404, reason: undefined };

async function clear() {
    for (const t of [A, B]) {
        const where = { tenantId: t };
        await prisma.notificationOutbox.deleteMany({ where });
        await prisma.notification.deleteMany({ where });
        await prisma.comment.deleteMany({ where });
        await prisma.auditEvidenceRequestRelation.deleteMany({ where });
        await prisma.auditEvidenceRequestNote.deleteMany({ where });
        await prisma.auditEvidenceRequestTag.deleteMany({ where });
        await prisma.auditEvidenceRequestBell.deleteMany({ where });
        await prisma.auditEvidenceRequestTemplate.deleteMany({ where });
        await prisma.auditEvidenceRequestClientItem.deleteMany({ where });
        await prisma.auditEvidenceRequest.deleteMany({ where });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where });
        await prisma.evidence.deleteMany({ where });
        await prisma.fileRecord.deleteMany({ where });
        await prisma.control.deleteMany({ where });
        await prisma.audit.deleteMany({ where });
        await prisma.tenantMembership.deleteMany({ where });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.user.deleteMany({ where: { id: { in: [`sys_${A}`, `sys_${B}`] } } });
    await deleteOrgAuditRowsForOrganizations(prisma, [ORG]);
    await prisma.auditFirmRequestFieldValue.deleteMany({ where: { organizationId: ORG } });
    await prisma.auditFirmRequestField.deleteMany({ where: { organizationId: ORG } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: Object.keys(people).map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

/** A person of the workspace; `key` is them there, `person` them anywhere. */
async function member(key: string, tenantId: string, role: Role, clientLevel?: ClientLevel, person = key) {
    if (!people[person]) {
        const email = `${person}${EMAIL}`;
        people[person] = (
            await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Person ${person}` } })
        ).id;
    }
    const userId = people[person];
    await prisma.tenantMembership.create({ data: { tenantId, userId, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/inflect-test-uploads';
    const { resetStorageProvider } = await import('@/lib/storage');
    resetStorageProvider();

    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: ORG } });
    await member('lead', A, Role.AUDITOR);
    await member('senior', A, Role.AUDITOR);
    await member('mona', A, Role.CLIENT, 'MANAGER');
    await member('cora', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('omar', A, Role.CLIENT, 'MANAGER');
    await member('carl', A, Role.CLIENT, 'CONTRIBUTOR');
    // The same people at the firm's other client, and one who is only there.
    await member('leadB', B, Role.AUDITOR, undefined, 'lead');
    await member('monaB', B, Role.CLIENT, 'MANAGER', 'mona');
    await member('coraB', B, Role.CLIENT, 'CONTRIBUTOR', 'cora');
    await member('bea', B, Role.CLIENT, 'MANAGER');

    const auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    const auditB = (await prisma.audit.create({ data: { tenantId: B, title: 'FY2026 at the second company', status: 'IN_PROGRESS' } })).id;
    const controlId = (await prisma.control.create({ data: { tenantId: A, name: FIRM.control, code: FIRM.controlCode } })).id;
    const evidenceId = (await prisma.evidence.create({ data: { tenantId: A, title: FIRM.evidence, type: 'TEXT' } })).id;
    const firmOwner = {
        requestId: `req-${RUN}`,
        userId: people.lead,
        organizationId: ORG,
        orgSlug: ORG,
        orgRole: 'ORG_OWNER' as const,
        permissions: getOrgPermissions('ORG_OWNER', 'AUDIT'),
        edition: 'AUDIT' as const,
    };
    await nameFirmRequestField(firmOwner, 1, 'Audit area');
    const named = await addFirmRequestFieldValue(firmOwner, 1, 'Cash and banks');
    const valueId = named.fields.flatMap((f) => f.values)[0].id;

    // ── The request that carries everything, first as a draft whose release failed. ──
    const both = [people.mona, people.cora];
    const full = await createEvidenceRequest(ctx.lead, {
        auditId,
        title: TITLE.full,
        description: 'Every account, as the bank issued them',
        dueDate: due(3),
        controlId,
        requesterIds: [people.senior],
        requesteeIds: both,
        primaryRequesterId: people.senior,
        primaryRequesteeId: people.mona,
        firmFields: { '1': valueId },
        tags: [FIRM.tag],
        release: { on: FAILED_ON, notifyByEmail: false },
        restrictions: { downloads: true },
    });
    ids.full = full.id;
    await updateEvidenceRequest(ctx.lead, ids.full, { requesteeIds: [] });
    const failedDay = new Date(dayAsDate(FAILED_ON).getTime() + 9 * 3600_000);
    const run = await processEvidenceRequestReleases(prisma, { tenantId: A, tz: 'UTC', now: failedDay });
    expect(run.byFailure).toEqual({ NO_REQUESTEE: 1 });
    firm.failedDraft = await getEvidenceRequest(ctx.senior, ids.full);
    await updateEvidenceRequest(ctx.lead, ids.full, { requesteeIds: both, primaryRequesteeId: people.mona });

    /** A request of A's, open. */
    const opened = async (key: RequestKey, input: Partial<Parameters<typeof createEvidenceRequest>[1]>) => {
        ids[key] = (await createEvidenceRequest(ctx.lead, { auditId, title: TITLE[key], ...input, open: true })).id;
    };
    ids.draft = (
        await createEvidenceRequest(ctx.lead, {
            auditId,
            title: TITLE.draft,
            requesteeIds: both,
            release: { on: RELEASE_ON, notifyByEmail: true },
        })
    ).id;
    await opened('sibling', { requesteeIds: both });
    await opened('late', { requesteeIds: both, dueDate: due(-3) });
    await opened('today', { requesteeIds: both, dueDate: due(0) });
    await opened('returned', { requesteeIds: both, dueDate: due(2) });
    await opened('kept', { requesteeIds: [people.cora], dueDate: due(5), restrictions: { visibility: true } });
    await opened('omars', { requesteeIds: [people.omar], dueDate: due(6) });
    await opened('locked', { requesteeIds: both, restrictions: { visibility: true } });
    ids.other = (
        await createEvidenceRequest(ctx.leadB, {
            auditId: auditB,
            title: TITLE.other,
            requesteeIds: [people.mona, people.cora, people.bea],
            dueDate: due(-1),
            open: true,
        })
    ).id;

    await addRequestNote(ctx.senior, ids.full, FIRM.note);
    item.template = (await addRequestTemplate(ctx.lead, ids.full, upload('reconciliation-template.txt'))).id;
    await linkRelatedRequest(ctx.lead, ids.full, ids.draft);
    await linkRelatedRequest(ctx.lead, ids.full, ids.sibling);
    await setEvidenceRequestBell(ctx.senior, ids.full, 'OFF');
    // Linked from the firm's register: in an audit firm nobody of the firm is
    // asked, so only a request from before it became one carries such a link.
    await prisma.auditEvidenceRequestEvidence.create({
        data: { tenantId: A, requestId: ids.full, evidenceId, linkedByUserId: people.lead },
    });
    await openEvidenceRequests(ctx.lead, { requestIds: [ids.full], notifyByEmail: false });
    await addComment(ctx.lead, { targetType: 'EVIDENCE_REQUEST', targetId: ids.full, body: 'One file per account, please.' });

    // ── What the company does with it, each answer kept. ──
    const acts = async (who: 'mona' | 'cora') => {
        const me = ctx[who];
        const answers = received[who];
        const link = await addClientRequestLink(me, ids.full, {
            url: 'https://files.example.com/statements',
            title: `Folder from ${who}`,
            description: 'Scanned copies',
        });
        const file = await uploadClientRequestFile(me, ids.full, upload(`${who}-march.txt`), { description: 'First draft' });
        answers.link = link;
        answers.upload = file;
        item[who] = file.id;
        answers.describe = await describeClientRequestItem(me, ids.full, file.id, { description: 'The March statement' });
        answers.comment = await addClientRequestComment(me, ids.full, { body: `A question from ${who}` });
    };
    await acts('mona');
    await acts('cora');
    received.mona.addColleagues = await addClientRequestColleagues(ctx.mona, ids.full, { userIds: [people.carl] });
    received.mona.colleagues = await listClientColleagues(ctx.mona);
    for (const who of ['mona', 'cora'] as const) {
        received[who].submit = await submitClientEvidenceRequest(ctx[who], ids.full, { responseNote: 'March is complete.' });
        received[who].recall = await recallClientEvidenceRequest(ctx[who], ids.full);
    }
    await submitClientEvidenceRequest(ctx.cora, ids.full, { responseNote: 'March is complete.' });
    await transitionEvidenceRequest(ctx.lead, ids.full, { transition: 'RETURN', reason: 'April is missing.' });
    await submitClientEvidenceRequest(ctx.cora, ids.returned, { responseNote: 'See the register.' });
    await transitionEvidenceRequest(ctx.lead, ids.returned, { transition: 'RETURN', reason: 'Add the disposals.' });

    // ── Every screen while the company still has work to do on it. ──
    const screens = async (who: 'mona' | 'cora') => {
        const me = ctx[who];
        const answers = received[who];
        answers.list = await listClientEvidenceRequests(me, {});
        answers.page = await getClientEvidenceRequest(me, ids.full);
        answers.comments = await listClientRequestComments(me, ids.full);
        answers.myDay = await getClientMyDay(me, { now: NOW });
        answers.dashboard = await getClientDashboard(me, { view: 'COMPANY', now: NOW });
        answers.ownDashboard = await getClientDashboard(me, { view: 'MINE', now: NOW });
        answers.notifications = await listClientNotifications(me);
    };
    await screens('mona');
    await screens('cora');

    // ── And once it is accepted. ──
    await submitClientEvidenceRequest(ctx.cora, ids.full, { responseNote: 'April added.' });
    // The auditor decides on what they read: an acceptance names the submission.
    const { submittedAt } = await getEvidenceRequest(ctx.lead, ids.full);
    await transitionEvidenceRequest(ctx.lead, ids.full, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt! });
    for (const who of ['mona', 'cora'] as const) {
        received[who].acceptedPage = await getClientEvidenceRequest(ctx[who], ids.full);
        received[who].acceptedList = await listClientEvidenceRequests(ctx[who], {});
        received[who].acceptedNotifications = await listClientNotifications(ctx[who]);
    }

    // ── The firm's own reads of the same request. ──
    firm.view = await getEvidenceRequest(ctx.lead, ids.full);
    firm.draft = await getEvidenceRequest(ctx.lead, ids.draft);
    firm.notes = await listRequestNotes(ctx.lead, ids.full);
    firm.related = await listRelatedRequests(ctx.lead, ids.full);
    firm.bell = await getEvidenceRequestBell(ctx.senior, ids.full);
    firm.people = await listAssignableUsers(ctx.lead, { evidenceRequesteesOnly: true });
    firm.bells = await prisma.notification.findMany({ where: { tenantId: A, userId: people.senior } });
}, 120_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
}, 60_000);

const rowOf = (list: unknown, id: string) => (list as { requests: Array<{ id: string }> }).requests.find((r) => r.id === id);

// ─── KEYS ──────────────────────────────────────────────────────────

describe.each(['mona', 'cora'] as const)('what %s is sent, key by key', (who) => {
    it('a row of the list', () => {
        for (const list of [received[who].list, received[who].acceptedList]) {
            expect(keysOf(rowOf(list, ids.full))).toEqual(ROW_KEYS);
            expect(Object.keys(list as object).sort()).toEqual(['requests', 'truncated']);
        }
        expect(rowOf(received[who].acceptedList, ids.full)).toMatchObject({ status: 'ACCEPTED' });
    });

    it.each(['page', 'acceptedPage', 'submit', 'recall'])('the request: %s', (answer) => {
        expect(keysOf(received[who][answer])).toEqual(PAGE_KEYS);
    });

    it('the page is of a request that carries it all, so no key above was held by an empty list', () => {
        const page = received[who].acceptedPage as Awaited<ReturnType<typeof getClientEvidenceRequest>>;
        expect(page).toMatchObject({
            status: 'ACCEPTED',
            restrictions: { visibility: false, downloads: true, colleagues: false },
            responseNote: 'April added.',
        });
        expect(page.requesters.map((p) => [p.id, p.primary])).toEqual([
            [people.senior, true],
            [people.lead, false],
        ]);
        expect(page.requestees[0]).toMatchObject({ id: people.mona, primary: true });
        expect(page.requestees.map((p) => p.id).sort()).toEqual([people.mona, people.cora, people.carl].sort());
        expect(page.items.map((i) => i.kind).sort()).toEqual(['FILE', 'FILE', 'LINK', 'LINK']);
        expect(page.items.every((i) => i.accepted && i.description !== null)).toBe(true);
        expect(page.templates).toHaveLength(1);
        // From the day it was sent: who drafted it, and when, is the firm's.
        expect(page.history.map((h) => h.step)).toEqual(['OPENED', 'SUBMITTED', 'ACCEPTED']);
    });

    it.each(['link', 'upload', 'describe'])('an item: %s', (answer) => {
        expect(keysOf(received[who][answer])).toEqual(ITEM_KEYS);
    });

    it('a comment, and the discussion', () => {
        expect(keysOf(received[who].comment)).toEqual(COMMENT_KEYS);
        expect(keysOf(received[who].comments)).toEqual(
            ['canComment', 'truncated', 'threads[].replies[]', ...under('threads[]', COMMENT_KEYS)].sort(),
        );
    });

    it('My Day, with something in each of its groups', () => {
        expect(keysOf(received[who].myDay)).toEqual(MY_DAY_KEYS);
    });

    it('the dashboard, with something returned and something coming up', () => {
        expect(keysOf(received[who].dashboard)).toEqual(DASHBOARD_KEYS);
        expect(keysOf(received[who].ownDashboard)).toEqual(DASHBOARD_KEYS);
    });

    it('the notification list', () => {
        const rows = received[who].acceptedNotifications as Array<{ type: string }>;
        expect([...new Set(rows.flatMap(keysOf))].sort()).toEqual(NOTIFICATION_KEYS);
        expect([...new Set(rows.map((r) => r.type))].sort()).toEqual(['COMMENT_ADDED', 'EVIDENCE_REQUEST_UPDATE']);
    });
});

describe('what only a manager is sent, key by key', () => {
    it('the colleagues picker names people, never their addresses', async () => {
        expect(keysOf(received.mona.colleagues)).toEqual(['colleagues[].id', 'colleagues[].name', 'truncated']);
        expect(await refusalOf(listClientColleagues(ctx.cora))).toEqual(NOT_VISIBLE);
    });

    it('the request, after adding a colleague', () => {
        expect(keysOf(received.mona.addColleagues)).toEqual(PAGE_KEYS);
    });
});

// ─── VALUES ────────────────────────────────────────────────────────

/** What the firm was told when the release failed, in the words it was told in. */
const failureBell = () => {
    const rows = firm.bells as Array<{ dedupeKey: string | null; message: string }>;
    const row = rows.find((r) => r.dedupeKey?.includes('EVIDENCE_REQUEST_RELEASE_FAILED'));
    if (!row) throw new Error('no bell about the failed release');
    return JSON.stringify(row.message).slice(1, -1);
};

/** What the firm keeps for itself: the value, and the firm's own read that has it. */
const kept = (): Array<{ what: string; value: string; heldIn: string }> => [
    { what: 'a note', value: FIRM.note, heldIn: 'notes' },
    { what: 'a tag', value: FIRM.tag, heldIn: 'view' },
    { what: 'a related draft', value: TITLE.draft, heldIn: 'related' },
    { what: 'a related draft’s id', value: ids.draft, heldIn: 'related' },
    { what: 'a bell choice', value: '"OFF"', heldIn: 'bell' },
    { what: 'the day a release failed', value: FAILED_ON, heldIn: 'failedDraft' },
    { what: 'why a release failed', value: 'NO_REQUESTEE', heldIn: 'failedDraft' },
    { what: 'the bell about it', value: failureBell(), heldIn: 'bells' },
    { what: 'a release date', value: RELEASE_ON, heldIn: 'draft' },
    { what: 'the control behind it', value: FIRM.control, heldIn: 'view' },
    { what: 'the control’s code', value: FIRM.controlCode, heldIn: 'view' },
    { what: 'evidence the firm linked', value: FIRM.evidence, heldIn: 'view' },
    { what: 'an email address', value: EMAIL, heldIn: 'people' },
];

describe('what the firm keeps for itself', () => {
    it('is found in the firm’s own reads of the request, so the search below can find it', () => {
        for (const { what, value, heldIn } of kept()) {
            expect({ what, held: JSON.stringify(firm[heldIn]).includes(value) }).toEqual({ what, held: true });
        }
    });

    it.each(['mona', 'cora'] as const)('is in nothing %s was sent', (who) => {
        const answers = Object.entries(received[who]);
        expect(answers.length).toBeGreaterThan(15);
        const found = answers.flatMap(([answer, body]) =>
            kept()
                .filter(({ value }) => JSON.stringify(body).includes(value))
                .map(({ what }) => `${answer}: ${what}`),
        );
        expect(found).toEqual([]);
    });

    it('a related request the client CAN see is not named as related', () => {
        for (const who of ['mona', 'cora'] as const) {
            // They hold it in their list, as a request of its own.
            expect(rowOf(received[who].acceptedList, ids.sibling)).toMatchObject({ title: TITLE.sibling });
            for (const body of [received[who].acceptedPage, received[who].page, rowOf(received[who].list, ids.full)]) {
                expect(JSON.stringify(body)).not.toContain(ids.sibling);
                expect(JSON.stringify(body)).not.toContain(TITLE.sibling);
            }
        }
        expect(JSON.stringify(firm.related)).toContain(ids.sibling);
    });

    it('is not in the client’s Excel file; the firm’s own file names the tag', async () => {
        const firmFile = await textOf(
            (await exportEvidenceRequestsWorkbook(ctx.lead, { state: {}, search: '', view: 'TEAM', showFinished: true }, 'en')).bytes,
        );
        for (const value of [FIRM.tag, FIRM.controlCode, FIRM.evidence, TITLE.draft, RELEASE_ON]) {
            expect({ value, firm: firmFile.includes(value) }).toEqual({ value, firm: true });
        }
        for (const who of ['mona', 'cora']) {
            const file = await exportTextOf(who);
            // It is the file with the request in it, its client items included.
            expect(file).toContain(TITLE.full);
            expect(file).toContain('mona-march.txt');
            // A state of the bell is never a cell of either file, so it is not looked for here.
            const found = kept().filter(({ value }) => value !== '"OFF"' && file.includes(value));
            expect(found.map(({ what }) => `${who}: ${what}`)).toEqual([]);
        }
    });
});

describe('the client’s Excel file, column by column', () => {
    it.each(['mona', 'cora'])('for %s', async (who) => {
        const c = requestExportWording('en').columns;
        const { bytes } = await exportClientEvidenceRequestsWorkbook(ctx[who], CLIENT_LIST, 'en');
        expect(await headingsOf(bytes)).toEqual([
            [
                c.audit,
                c.number,
                c.title,
                c.description,
                c.status,
                c.dueDate,
                c.overdue,
                c.askedOfMe,
                c.primaryOwner,
                c.requesters,
                c.primaryRequestee,
                c.requestees,
                'Audit area',
                c.clientDocuments,
                c.templateFiles,
                c.restrictVisibility,
                c.restrictDownloads,
                c.restrictColleagues,
                c.submittedAt,
                c.returnReason,
            ],
            [
                c.audit,
                c.requestNumber,
                c.requestTitle,
                c.kind,
                c.name,
                c.webAddress,
                c.sizeBytes,
                c.addedBy,
                c.addedAt,
                c.itemDescription,
                c.accepted,
            ],
        ]);
        // A template file is the firm's: the file says it is there, never who put it there.
        const text = await textOf(bytes);
        const row = text.split('</row>').find((r) => r.includes('reconciliation-template.txt'));
        expect(row).toBeDefined();
        expect(row).not.toContain('Person ');
        expect(text.split('</row>').find((r) => r.includes('mona-march.txt'))).toContain('Person mona');
    });
});

// ─── The acts on a file ────────────────────────────────────────────

describe('files and descriptions', () => {
    it('with downloads restricted, the firm’s template still downloads and a colleague’s file does not', async () => {
        for (const [who, colleague] of [
            ['cora', 'mona'],
            ['mona', 'cora'],
        ] as const) {
            expect(await downloadClientRequestTemplate(ctx[who], ids.full, item.template)).toMatchObject({
                originalName: 'reconciliation-template.txt',
            });
            expect(await downloadClientRequestFile(ctx[who], ids.full, item[who])).toMatchObject({ originalName: `${who}-march.txt` });
            expect(await refusalOf(downloadClientRequestFile(ctx[who], ids.full, item[colleague]))).toEqual({
                status: 403,
                reason: 'CLIENT_ITEM_DOWNLOAD_RESTRICTED',
            });
        }
    });

    it('an item is described only through the request that holds it', async () => {
        const added = await addClientRequestLink(ctx.cora, ids.sibling, {
            url: 'https://files.example.com/loans',
            title: 'Loan folder',
            description: 'As signed',
        });
        const stored = async () =>
            (await getClientEvidenceRequest(ctx.cora, ids.sibling)).items.find((i) => i.id === added.id)?.description;
        // Another request of hers, open, which she may add to and describe on.
        expect(await refusalOf(describeClientRequestItem(ctx.cora, ids.today, added.id, { description: 'Moved' }))).toEqual(NOT_VISIBLE);
        expect(await stored()).toBe('As signed');
        await describeClientRequestItem(ctx.cora, ids.sibling, added.id, { description: 'Moved' });
        expect(await stored()).toBe('Moved');
    });
});

// ─── A file sent in pieces ─────────────────────────────────────────

describe('a large file on its way, key by key', () => {
    const UPLOAD_KEYS = [
        'expiresAt', 'failure', 'fileModifiedAt', 'fileName', 'id', 'mimeType', 'partCount', 'partSizeBytes', 'purpose', 'result',
        'sizeBytes', 'status', 'targetId',
    ];

    it('the client is sent the file’s own figures, and nothing of where it is kept', async () => {
        const begun = await startStoredUpload(ctx.cora, CLIENT_UPLOADS, {
            purpose: 'CLIENT_REQUEST_FILE', targetId: ids.today, fileName: 'ledger.csv', mimeType: 'text/csv', sizeBytes: 30 * 1024 * 1024, details: {},
        });
        const stored = await prisma.storedUpload.findUniqueOrThrow({ where: { id: begun.id } });
        const parts = await addressUploadParts(ctx.cora, CLIENT_UPLOADS, begun.id, [1]);
        const answers = {
            begun,
            looked: await getStoredUpload(ctx.cora, CLIENT_UPLOADS, begun.id),
            listed: await listStoredUploads(ctx.cora, CLIENT_UPLOADS),
            parts,
        };
        expect(keysOf(answers.begun)).toEqual(UPLOAD_KEYS);
        expect(keysOf(answers.looked)).toEqual([...UPLOAD_KEYS, 'sentParts[]'].sort());
        expect(keysOf(answers.listed)).toEqual(under('[]', UPLOAD_KEYS));
        expect(keysOf(parts)).toEqual(under('[]', ['method', 'partNumber', 'sizeBytes', 'url']));
        // The address is one of the Client namespace's own.
        expect(parts[0].url).toBe(`/api/t/${ctx.cora.tenantSlug}/client/uploads/${begun.id}/parts/1`);
        expect(stored.pathKey).toBeTruthy();
        for (const secret of [stored.pathKey, stored.storeUploadRef!, people.cora]) expect(JSON.stringify(answers)).not.toContain(secret);
        // A colleague, a manager included, is sent nothing of it.
        expect(await listStoredUploads(ctx.mona, CLIENT_UPLOADS)).toEqual([]);
        await cancelStoredUpload(ctx.cora, CLIENT_UPLOADS, begun.id);
    });
});

// ─── SCOPE: a request kept to the people asked ─────────────────────

describe('a request kept to the people asked, for a manager who was not', () => {
    /** Everything omar could meet a request on, as the titles it names. */
    const seenByOmar = async (digestDay: string) => {
        const dashboard = async (view: ClientDashboardView) => (await getClientDashboard(ctx.omar, { view, now: NOW })).figures;
        const company = await dashboard('COMPANY');
        await processClientRequestDigest(prisma, { tenantId: A, tz: 'UTC', now: new Date(`${digestDay}T08:10:00.000Z`) });
        const mails = await prisma.notificationOutbox.findMany({
            where: { tenantId: A, type: 'CLIENT_REQUEST_DIGEST', toEmail: `omar${EMAIL}` },
            orderBy: { createdAt: 'desc' },
        });
        return {
            page: await refusalOf(getClientEvidenceRequest(ctx.omar, ids.kept)),
            list: (await listClientEvidenceRequests(ctx.omar, {})).requests.filter((r) => r.id === ids.kept).length,
            waiting: company?.waiting ?? null,
            upcoming: company?.upcoming.count ?? null,
            upcomingHasIt: company?.upcoming.items.some((i) => i.id === ids.kept) ?? null,
            exported: (await exportTextOf('omar')).includes(TITLE.kept),
            myDay: titlesIn(JSON.stringify(await getClientMyDay(ctx.omar, { now: NOW }))),
            digest: titlesIn(mails[0].bodyText),
            digests: mails.length,
        };
    };

    it('is on no screen while it is; on the company’s once it is not; on his own once he is asked', async () => {
        const restricted = await seenByOmar('2027-01-04');
        expect(restricted).toMatchObject({
            page: NOT_VISIBLE,
            list: 0,
            upcomingHasIt: false,
            exported: false,
            myDay: ['omars'],
            digest: ['omars'],
            digests: 1,
        });

        await setEvidenceRequestRestrictions(ctx.lead, ids.kept, { visibility: false });
        const shared = await seenByOmar('2027-01-11');
        expect(shared).toMatchObject({
            page: 'RESOLVED',
            list: 1,
            waiting: (restricted.waiting ?? NaN) + 1,
            upcoming: (restricted.upcoming ?? NaN) + 1,
            upcomingHasIt: true,
            exported: true,
            // His own day and his own email are what is asked of HIM.
            myDay: ['omars'],
            digest: ['omars'],
            digests: 2,
        });

        await setEvidenceRequestRestrictions(ctx.lead, ids.kept, { visibility: true });
        await updateEvidenceRequest(ctx.lead, ids.kept, { requesteeIds: [people.cora, people.omar] });
        const asked = await seenByOmar('2027-01-18');
        expect(asked).toMatchObject({
            page: 'RESOLVED',
            list: 1,
            waiting: shared.waiting,
            upcoming: shared.upcoming,
            exported: true,
            myDay: ['kept', 'omars'],
            digest: ['kept', 'omars'],
            digests: 3,
        });
    });
});

describe('every act on a request kept to the people asked', () => {
    /** In the order the right people do them below; `by` is who may. */
    const ACTS: Array<{ act: string; by: 'cora' | 'mona'; run: (c: RequestContext) => Promise<unknown> }> = [
        // First: a manager not asked MAY recall a submitted request he can see.
        { act: 'recall', by: 'cora', run: (c) => recallClientEvidenceRequest(c, ids.locked) },
        { act: 'open the page', by: 'cora', run: (c) => getClientEvidenceRequest(c, ids.locked) },
        { act: 'read the discussion', by: 'cora', run: (c) => listClientRequestComments(c, ids.locked) },
        { act: 'comment', by: 'cora', run: (c) => addClientRequestComment(c, ids.locked, { body: 'A question' }) },
        {
            act: 'add a link',
            by: 'cora',
            run: (c) => addClientRequestLink(c, ids.locked, { url: 'https://files.example.com/x', title: 'More', description: null }),
        },
        { act: 'upload', by: 'cora', run: (c) => uploadClientRequestFile(c, ids.locked, upload('more.txt'), { description: null }) },
        { act: 'describe an item', by: 'cora', run: (c) => describeClientRequestItem(c, ids.locked, item.locked, { description: 'x' }) },
        { act: 'download a file', by: 'cora', run: (c) => downloadClientRequestFile(c, ids.locked, item.lockedFile) },
        { act: 'download a template', by: 'cora', run: (c) => downloadClientRequestTemplate(c, ids.locked, item.lockedTemplate) },
        { act: 'add a colleague', by: 'mona', run: (c) => addClientRequestColleagues(c, ids.locked, { userIds: [people.carl] }) },
        { act: 'remove an item', by: 'cora', run: (c) => removeClientRequestItem(c, ids.locked, item.locked) },
        { act: 'submit', by: 'cora', run: (c) => submitClientEvidenceRequest(c, ids.locked, { responseNote: 'All of them.' }) },
    ];

    /** The request and everything a client can put on it, as stored. */
    const stored = async () => ({
        request: await prisma.auditEvidenceRequest.findUniqueOrThrow({
            where: { id: ids.locked },
            include: { requestees: { orderBy: { userId: 'asc' } }, clientItems: { orderBy: { id: 'asc' } } },
        }),
        comments: await prisma.comment.count({ where: { tenantId: A, evidenceRequestId: ids.locked } }),
        files: await prisma.fileRecord.count({ where: { tenantId: { in: [A, B] } } }),
        read: await prisma.auditLog.count({ where: { tenantId: A, action: 'EVIDENCE_REQUEST_CLIENT_FILE_DOWNLOADED' } }),
    });

    beforeAll(async () => {
        item.lockedTemplate = (await addRequestTemplate(ctx.lead, ids.locked, upload('letter-template.txt'))).id;
        item.locked = (
            await addClientRequestLink(ctx.cora, ids.locked, { url: 'https://files.example.com/letters', title: 'Letters', description: 'Two' })
        ).id;
        item.lockedFile = (await uploadClientRequestFile(ctx.cora, ids.locked, upload('letters.txt'), { description: null })).id;
        await submitClientEvidenceRequest(ctx.cora, ids.locked, { responseNote: null });
    });

    it.each(ACTS)('$act: not found for a manager not asked, nor for a client of another company', async ({ run }) => {
        const before = await stored();
        expect(before.request.status).toBe('SUBMITTED');
        for (const who of ['omar', 'bea', 'coraB']) {
            expect({ who, got: await refusalOf(run(ctx[who])) }).toEqual({ who, got: NOT_VISIBLE });
        }
        expect(await stored()).toEqual(before);
    });

    it('the people it is asked of do each of them, with the same input', async () => {
        for (const { act, by, run } of ACTS) {
            expect({ act, got: await refusalOf(run(ctx[by])) }).toEqual({ act, got: 'RESOLVED' });
        }
        const after = await stored();
        expect(after.request.status).toBe('SUBMITTED');
        expect(after.request.requestees.map((p) => p.userId)).toContain(people.carl);
        expect(after.request.clientItems.map((i) => i.id)).not.toContain(item.locked);
    });

    it('the restriction was the reason: without it the manager recalls the same request', async () => {
        await setEvidenceRequestRestrictions(ctx.lead, ids.locked, { visibility: false });
        expect(await recallClientEvidenceRequest(ctx.omar, ids.locked)).toMatchObject({ id: ids.locked, status: 'OPEN' });
        expect(await refusalOf(getClientEvidenceRequest(ctx.bea, ids.locked))).toEqual(NOT_VISIBLE);
    });
});

// ─── SCOPE: seen, and not theirs to answer ─────────────────────────

describe('a request a person sees and may not act on', () => {
    const link = { url: 'https://files.example.com/loan-letters', title: 'Letters', description: null };
    const NOT_ASKED = { status: 403, reason: 'CLIENT_REQUEST_NOT_ASKED_OF_YOU' };
    const NOT_THEIRS = { status: 403, reason: 'CLIENT_ITEM_NOT_YOURS' };
    let theirs = '';

    const removeTheirs = (c: RequestContext) => removeClientRequestItem(c, ids.sibling, theirs);

    /** Who may not, what they are told, and who may. In the order the right people do them. */
    const ACTS: Array<{
        act: string;
        who: 'omar' | 'mona' | 'cora';
        told: { status: number; reason: string };
        by: 'cora' | 'mona';
        run: (c: RequestContext) => Promise<unknown>;
    }> = [
        { act: 'add a link', who: 'omar', told: NOT_ASKED, by: 'cora', run: (c) => addClientRequestLink(c, ids.sibling, link) },
        { act: 'upload', who: 'omar', told: NOT_ASKED, by: 'cora', run: (c) => uploadClientRequestFile(c, ids.sibling, upload('letter.txt'), {}) },
        { act: 'comment', who: 'omar', told: NOT_ASKED, by: 'cora', run: (c) => addClientRequestComment(c, ids.sibling, { body: 'Which bank?' }) },
        { act: 'describe an item', who: 'omar', told: NOT_ASKED, by: 'cora', run: (c) => describeClientRequestItem(c, ids.sibling, theirs, { description: 'x' }) },
        { act: 'describe a colleague’s item', who: 'mona', told: NOT_THEIRS, by: 'cora', run: (c) => describeClientRequestItem(c, ids.sibling, theirs, { description: 'y' }) },
        { act: 'remove a colleague’s item', who: 'mona', told: NOT_THEIRS, by: 'cora', run: removeTheirs },
        {
            act: 'add a colleague',
            who: 'cora',
            told: { status: 403, reason: 'CLIENT_NOT_A_MANAGER' },
            by: 'mona',
            run: (c) => addClientRequestColleagues(c, ids.sibling, { userIds: [people.carl] }),
        },
        { act: 'submit', who: 'omar', told: NOT_ASKED, by: 'cora', run: (c) => submitClientEvidenceRequest(c, ids.sibling, { responseNote: 'Both.' }) },
    ];

    const stored = async () => ({
        request: await prisma.auditEvidenceRequest.findUniqueOrThrow({
            where: { id: ids.sibling },
            include: { requestees: { orderBy: { userId: 'asc' } }, clientItems: { orderBy: { id: 'asc' } } },
        }),
        comments: await prisma.comment.count({ where: { tenantId: A, evidenceRequestId: ids.sibling } }),
        files: await prisma.fileRecord.count({ where: { tenantId: A } }),
    });
    const denials = () => prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: ids.sibling } });

    beforeAll(async () => {
        theirs = (await addClientRequestLink(ctx.cora, ids.sibling, { ...link, title: 'Folder' })).id;
    });

    it('is offered to them as a page to read, with none of what they may not do', async () => {
        expect(await getClientEvidenceRequest(ctx.omar, ids.sibling)).toMatchObject({
            askedOfMe: false,
            actions: { LINK: false, SUBMIT: false, COMMENT: false, REASSIGN: true },
        });
        expect((await getClientEvidenceRequest(ctx.cora, ids.sibling)).actions).toMatchObject({ LINK: true, SUBMIT: true, COMMENT: true, REASSIGN: false });
    });

    it.each(ACTS)('$act: refused to $who by name, on the record, and nothing changes', async ({ who, told, run }) => {
        const [before, recorded] = [await stored(), await denials()];
        expect(await refusalOf(run(ctx[who]))).toEqual(told);
        expect(await stored()).toEqual(before);
        expect(await denials()).toBe(recorded + 1);
    });

    // Its item is gone once it is done, so the second person refused it is asked here.
    it('remove an item: refused to a manager it is not asked of as well', async () => {
        const before = await stored();
        expect(await refusalOf(removeTheirs(ctx.omar))).toEqual(NOT_ASKED);
        expect(await stored()).toEqual(before);
    });

    it('the people who may do each of them, with the same input', async () => {
        for (const { act, by, run } of ACTS) {
            expect({ act, got: await refusalOf(run(ctx[by])) }).toEqual({ act, got: 'RESOLVED' });
        }
        const after = await stored();
        expect(after.request.status).toBe('SUBMITTED');
        expect(after.request.requestees.map((p) => p.userId)).toContain(people.carl);
        expect(after.request.clientItems.map((i) => i.id)).not.toContain(theirs);
    });
});

// ─── SCOPE: one person, two companies ──────────────────────────────

describe('a person at two of the firm’s clients', () => {
    it.each([
        ['cora', 'coraB'],
        ['mona', 'monaB'],
    ] as const)('%s reads each company apart', async (here, there) => {
        const read = async (c: RequestContext) =>
            titlesIn(
                JSON.stringify([
                    await listClientEvidenceRequests(c, {}),
                    await getClientMyDay(c, { now: NOW }),
                    await getClientDashboard(c, { view: 'COMPANY', now: NOW }),
                    await listClientNotifications(c),
                ]),
            );
        const atHome = await read(ctx[here]);
        expect(atHome).toEqual(expect.arrayContaining(['full', 'late', 'today']));
        expect(atHome).not.toContain('other');
        expect(await read(ctx[there])).toEqual(['other']);

        // The overdue one is in the day and the figures of its own company only.
        expect(titlesIn(JSON.stringify((await getClientMyDay(ctx[here], { now: NOW })).overdue))).toEqual(['late']);
        expect(titlesIn(JSON.stringify((await getClientMyDay(ctx[there], { now: NOW })).overdue))).toEqual(['other']);
        expect((await getClientDashboard(ctx[there], { view: 'COMPANY', now: NOW })).figures).toMatchObject({ waiting: 1, overdue: 1 });

        // And so are the files.
        const file = titlesIn(await exportTextOf(here));
        expect(file).toContain('full');
        expect(file).not.toContain('other');
        expect(titlesIn(await exportTextOf(there))).toEqual(['other']);
    });

    it('a client of one company opens nothing of the other', async () => {
        expect(await refusalOf(getClientEvidenceRequest(ctx.cora, ids.other))).toEqual(NOT_VISIBLE);
        expect(await getClientEvidenceRequest(ctx.coraB, ids.other)).toMatchObject({ title: TITLE.other });
        expect(titlesIn(await exportTextOf('bea'))).toEqual(['other']);
    });
});
