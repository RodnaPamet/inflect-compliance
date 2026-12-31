/**
 * Every act on an evidence request, refused to whom it is not for (Infleqt
 * Audit 4UH, #6460), against a real database.
 *
 *   - what the audit firm does is refused to a client manager and a client
 *     contributor, both asked of the request, so only their role refuses them;
 *   - and to an auditor, and a partner of both workspaces, acting from a
 *     SIBLING client workspace of the same firm: they are told what they are
 *     told about an id that does not exist;
 *   - an act that filters rather than refuses shows nothing of the other
 *     workspace, also when both workspaces' ids are named together;
 *   - what a client does is refused to a client of the sibling workspace, to
 *     the firm's auditors, and to a contributor the request is not asked of;
 *   - a note, a file, a tag or a comment is reached through its own request
 *     only, also within one workspace;
 *   - whoever belongs to both workspaces sees in each only that workspace's
 *     requests;
 *   - no refused act changes a row of either workspace, in any request table;
 *   - the right person, with the same input, is not refused.
 *
 * A row names the act itself, not its title, so the last test can tell which
 * exported acts no row proves.
 */
import path from 'path';
import { Readable } from 'stream';
import { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { repoRelativeFiles } from '../helpers/repo-files';
import {
    evidenceRequestWorld,
    ghostOf,
    inDays,
    shown,
    textFile,
    type Scene,
    type SceneStatus,
    type Who,
} from '../helpers/evidence-request-world';
import * as requests from '@/app-layer/usecases/audit-evidence-requests';
import * as bells from '@/app-layer/usecases/evidence-request-bells';
import * as exports_ from '@/app-layer/usecases/evidence-request-export';
import * as myDay from '@/app-layer/usecases/evidence-request-my-day';
import * as notes from '@/app-layer/usecases/evidence-request-notes';
import * as relations from '@/app-layer/usecases/evidence-request-relations';
import * as tags from '@/app-layer/usecases/evidence-request-tags';
import * as templates from '@/app-layer/usecases/evidence-request-templates';
import * as comments from '@/app-layer/usecases/comments';
import * as client from '@/app-layer/usecases/client-evidence-requests';
import * as uploads from '@/app-layer/usecases/stored-uploads';
import * as clientBells from '@/app-layer/usecases/client-notifications';
import { getClientDashboard } from '@/app-layer/usecases/client-dashboard';
import type { RequestContext } from '@/app-layer/types';

jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: jest.fn(async () => ({ id: 'job' })) }));

const prisma: PrismaClient = prismaTestClient();
const world = evidenceRequestWorld(prisma);
jest.setTimeout(60_000);

// ─── What a row says ────────────────────────────────────────────────

interface Refusal {
    status: number;
    reason: string | null;
}
const refused = (status: number, reason: string | null = null): Refusal => ({ status, reason });
/** The answer about a record that is not there. */
const MISSING = refused(404);
/** Resolves, showing nothing. */
const NOTHING = () => null;
/** Refused, or resolves showing what of the caller's OWN the text names. */
type Outcome = Refusal | ((own: Scene) => string | null);

/** Curried, act first, so that what a row passes is checked against the act it names. */
type Act<A extends unknown[]> = (ctx: RequestContext, ...args: A) => Promise<unknown>;

interface Row {
    title: string;
    act: unknown;
    call: (ctx: RequestContext, own: Scene, theirs: Scene) => Promise<unknown>;
    /** The request's status when the act is allowed. */
    on: SceneStatus;
    /** The right person. */
    by: Who;
    /** A read, and what the right person is shown; null for an act that writes. */
    shows: ((s: Scene) => string) | null;
}

interface Options {
    as?: string;
    on?: SceneStatus;
    by?: Who;
    shows?: (s: Scene) => string;
}

const row =
    <A extends unknown[]>(by: Who, act: Act<A>) =>
    (args: (own: Scene, theirs: Scene) => A, o: Options = {}): Row => ({
        title: `${act.name}${o.as ? ` (${o.as})` : ''}`,
        act,
        call: (ctx, own, theirs) => act(ctx, ...args(own, theirs)),
        on: o.on ?? 'OPEN',
        by: o.by ?? by,
        shows: o.shows ?? null,
    });

const leavers = (s: Scene) => s.leavers;
const firmField = () => 'Engagement area';
const READS = { shows: leavers };
const team = { search: '', view: 'TEAM', showFinished: true } as const;
const findLeavers = { find: 'leavers', replacement: 'joiners', matchCase: false, fields: ['title'] as Array<'title'> };
const release = { on: inDays(20), notifyByEmail: true };
const answered = (transition: 'RETURN' | 'REOPEN') => ({ transition, reason: 'Wrong month' });
const copying = (fromAuditId: string, toAuditId: string, ...requestIds: string[]) => ({ fromAuditId, toAuditId, requestIds });
/** The client's export is given its rows by a callback; this one keeps them. */
const asRead = <R>(rows: R): R => rows;
const audits = (...scenes: Scene[]) => scenes.map((s) => s.audit);
const onRequest = (s: Scene) => ({ targetType: 'EVIDENCE_REQUEST' as const, targetId: s.request });

/** A file one request cannot carry, as each door takes it. */
const largeFile = (s: Scene) => ({ targetId: s.request, fileName: 'march.txt', mimeType: 'text/plain', sizeBytes: 40 * 1024 * 1024 });
const part = (s: Scene) => Readable.from([Buffer.from(s.leavers)]);

// ─── The firm's acts ────────────────────────────────────────────────

interface FirmRow extends Row {
    /** What both kinds of client are answered. */
    toClient: Refusal;
    /** What the sibling workspace is answered. */
    toSibling: Outcome;
}

const NO_AUDIT_VIEW = refused(403, 'NO_AUDIT_VIEW');
const NO_TARGET_VIEW = refused(403, 'NO_TARGET_VIEW');

type FirmOptions = Options & Partial<Pick<FirmRow, 'toClient' | 'toSibling'>>;
const firm =
    <A extends unknown[]>(act: Act<A>) =>
    (args: (s: Scene) => A, { toClient = NO_AUDIT_VIEW, toSibling = MISSING, ...o }: FirmOptions = {}): FirmRow => ({
        ...row('auditor', act)((_own, theirs) => args(theirs), o),
        toClient,
        toSibling,
    });

const FIRM: FirmRow[] = [
    // Reading
    firm(requests.getEvidenceRequest)((s) => [s.request], READS),
    firm(requests.listEvidenceRequests)((s) => [{ auditId: s.audit }], { ...READS, toSibling: NOTHING }),
    firm(requests.exportEvidenceRequests)((s) => [s.audit], { ...READS, toSibling: NOTHING }),
    firm(exports_.exportEvidenceRequestsWorkbook)((s) => [{ ...team, state: { audit: [s.audit] } }, 'en'], {
        ...READS,
        toSibling: refused(409, 'NOTHING_TO_EXPORT'),
    }),
    firm(myDay.getMyDay)(() => [], { ...READS, toSibling: leavers }),
    // The firm names its fields once for all its clients, so a sibling reads the same ones.
    firm(requests.listFirmRequestFields)(() => [], { shows: firmField, toSibling: firmField }),
    firm(requests.downloadRequestClientFile)((s) => [s.request, s.item], READS),
    // Writing requests
    firm(requests.createEvidenceRequest)((s) => [{ auditId: s.audit, title: 'Joiners' }]),
    firm(requests.importEvidenceRequests)((s) => [{ auditId: s.audit, mode: 'DRAFT', notifyByEmail: false, rows: [{ title: 'Joiners' }] }]),
    firm(requests.copyEvidenceRequestsForward)((s) => [copying(s.audit, s.nextAudit, s.request)]),
    firm(requests.updateEvidenceRequest)((s) => [s.request, { title: 'Joiners' }]),
    firm(requests.previewEvidenceRequestReplace)((s) => [{ auditId: s.audit, ...findLeavers }], READS),
    firm(requests.replaceInEvidenceRequests)((s) => [
        { auditId: s.audit, ...findLeavers, requests: [{ id: s.request, fingerprint: s.fingerprint }] },
    ]),
    firm(requests.setEvidenceRequestRestrictions)((s) => [s.request, { visibility: true }]),
    firm(requests.openEvidenceRequests)((s) => [{ requestIds: [s.draft], notifyByEmail: true }]),
    firm(requests.setEvidenceRequestRelease)((s) => [{ requestIds: [s.draft], release }], { as: 'set' }),
    firm(requests.setEvidenceRequestRelease)((s) => [{ requestIds: [s.draft], release: null }], { as: 'take off' }),
    // Moving
    firm(requests.transitionEvidenceRequest)((s) => [s.request, { transition: 'SUBMIT' }], { as: 'SUBMIT', by: 'answerer' }),
    firm(requests.transitionEvidenceRequest)((s) => [s.request, { transition: 'ACCEPT', expectedSubmittedAt: s.submittedAt }], { as: 'ACCEPT', on: 'SUBMITTED' }),
    firm(requests.transitionEvidenceRequest)((s) => [s.request, answered('RETURN')], { as: 'RETURN', on: 'SUBMITTED' }),
    firm(requests.transitionEvidenceRequest)((s) => [s.request, answered('REOPEN')], { as: 'REOPEN', on: 'ACCEPTED' }),
    firm(requests.transitionEvidenceRequest)((s) => [s.request, { transition: 'CANCEL' }], { as: 'CANCEL' }),
    // Evidence
    firm(requests.linkEvidenceToRequest)((s) => [s.request, s.looseEvidence], { by: 'answerer' }),
    firm(requests.unlinkEvidenceFromRequest)((s) => [s.request, s.linkedEvidence], { by: 'answerer' }),
    // Notes, templates, tags, the bell, related requests
    firm(notes.listRequestNotes)((s) => [s.request], READS),
    firm(notes.addRequestNote)((s) => [s.request, 'Ask again']),
    firm(notes.editRequestNote)((s) => [s.request, s.note, 'Ask again']),
    firm(notes.deleteRequestNote)((s) => [s.request, s.note]),
    firm(templates.listRequestTemplates)((s) => [s.request], READS),
    firm(templates.downloadRequestTemplate)((s) => [s.request, s.template], READS),
    firm(templates.addRequestTemplate)((s) => [s.request, textFile('sheet')]),
    firm(templates.removeRequestTemplate)((s) => [s.request, s.template]),
    // A template file sent in pieces
    firm(uploads.startStoredUpload)((s) => [templates.REQUEST_TEMPLATE_UPLOADS, { purpose: 'REQUEST_TEMPLATE_FILE', ...largeFile(s) }]),
    firm(uploads.listStoredUploads)(() => [templates.REQUEST_TEMPLATE_UPLOADS], { ...READS, toSibling: NOTHING }),
    firm(uploads.getStoredUpload)((s) => [templates.REQUEST_TEMPLATE_UPLOADS, s.templateUpload], READS),
    firm(uploads.addressUploadParts)((s) => [templates.REQUEST_TEMPLATE_UPLOADS, s.templateUpload, [1]], { shows: (s) => s.templateUpload }),
    firm(uploads.receiveUploadPart)((s) => [templates.REQUEST_TEMPLATE_UPLOADS, s.templateUpload, 1, part(s)]),
    firm(uploads.completeStoredUpload)((s) => [templates.REQUEST_TEMPLATE_UPLOADS, s.templateUpload]),
    firm(uploads.cancelStoredUpload)((s) => [templates.REQUEST_TEMPLATE_UPLOADS, s.templateUpload]),
    firm(tags.listWorkspaceRequestTags)(() => [], { ...READS, toSibling: leavers }),
    firm(tags.addRequestTag)((s) => [s.request, 'Stock']),
    firm(tags.removeRequestTag)((s) => [s.request, s.tag]),
    firm(bells.getEvidenceRequestBell)((s) => [s.request], { shows: () => '"ON"' }),
    firm(bells.setEvidenceRequestBell)((s) => [s.request, 'OFF']),
    firm(relations.listRelatedRequests)((s) => [s.related], READS),
    firm(relations.linkRelatedRequest)((s) => [s.request, s.unrelated]),
    firm(relations.unlinkRelatedRequest)((s) => [s.request, s.related]),
    // The discussion
    firm(comments.listComments)((s) => [{ type: 'EVIDENCE_REQUEST', id: s.request }], { ...READS, toClient: NO_TARGET_VIEW }),
    firm(comments.addComment)((s) => [{ ...onRequest(s), body: 'Which month?' }], { toClient: NO_TARGET_VIEW }),
    firm(comments.editComment)((s) => [s.comment, { body: 'Which month?' }], { toClient: NO_TARGET_VIEW }),
    firm(comments.removeComment)((s) => [s.comment], { toClient: NO_TARGET_VIEW }),
];

/** What follows a step once it has committed: told or emailed to the people on the requests named. */
const NOTICES: Row[] = [
    row('auditor', requests.notifyEvidenceRequestStep)((_, s) => [[s.request], 'EVIDENCE_REQUEST_OPENED', { actAt: new Date() }]),
    row('auditor', requests.emailOpenedRequests)((_, s) => [[s.request]]),
    row('auditor', requests.emailReturnedRequest)((_, s) => [s.request], { on: 'RETURNED' }),
];

// ─── A client's acts ────────────────────────────────────────────────

interface ClientRow extends Row {
    /** A client manager of the sibling workspace. */
    toSibling: Outcome;
    /** A contributor of the workspace the request is not asked of. */
    toBystander: Outcome;
}

type ClientOptions = Options & Partial<Pick<ClientRow, 'toSibling' | 'toBystander'>>;
const clientAct =
    <A extends unknown[]>(act: Act<A>) =>
    (args: (s: Scene) => A, { toSibling = MISSING, toBystander = MISSING, ...o }: ClientOptions = {}): ClientRow => ({
        ...row('manager', act)((_own, theirs) => args(theirs), o),
        toSibling,
        toBystander,
    });

/** Each sees their own requests: the sibling its workspace's, the bystander the one asked of them. */
const OWN_ONLY = { ...READS, toSibling: leavers, toBystander: (s: Scene) => s.bank };

const UPLOADER = { by: 'contributor' } as const;

const CLIENT: ClientRow[] = [
    clientAct(client.getClientEvidenceRequest)((s) => [s.request], READS),
    clientAct(client.listClientEvidenceRequests)((s) => [{ auditId: s.audit }], { ...OWN_ONLY, toSibling: NOTHING }),
    clientAct(client.readClientRequestsForExport)((s) => [{ auditIds: [s.audit] }, asRead], { ...OWN_ONLY, toSibling: NOTHING }),
    clientAct(exports_.exportClientEvidenceRequestsWorkbook)((s) => [{ ...team, state: { audit: [s.audit] } }, 'en'], {
        ...OWN_ONLY,
        toSibling: refused(409, 'NOTHING_TO_EXPORT'),
    }),
    clientAct(getClientDashboard)(() => [{ view: 'COMPANY' }], OWN_ONLY),
    clientAct(myDay.getClientMyDay)(() => [], OWN_ONLY),
    clientAct(client.uploadClientRequestFile)((s) => [s.request, textFile('march'), {}]),
    // A file sent in pieces: the contributor's own, which the manager beside them does not reach either.
    clientAct(uploads.startStoredUpload)((s) => [client.CLIENT_UPLOADS, { purpose: 'CLIENT_REQUEST_FILE', ...largeFile(s) }]),
    clientAct(uploads.listStoredUploads)(() => [client.CLIENT_UPLOADS], { ...UPLOADER, ...READS, toSibling: NOTHING, toBystander: NOTHING }),
    clientAct(uploads.getStoredUpload)((s) => [client.CLIENT_UPLOADS, s.clientUpload], { ...UPLOADER, ...READS }),
    clientAct(uploads.addressUploadParts)((s) => [client.CLIENT_UPLOADS, s.clientUpload, [1]], { ...UPLOADER, shows: (s) => s.clientUpload }),
    clientAct(uploads.receiveUploadPart)((s) => [client.CLIENT_UPLOADS, s.clientUpload, 1, part(s)], UPLOADER),
    clientAct(uploads.completeStoredUpload)((s) => [client.CLIENT_UPLOADS, s.clientUpload], UPLOADER),
    clientAct(uploads.cancelStoredUpload)((s) => [client.CLIENT_UPLOADS, s.clientUpload], UPLOADER),
    clientAct(client.addClientRequestLink)((s) => [s.request, { url: 'https://example.test/march' }]),
    clientAct(client.describeClientRequestItem)((s) => [s.request, s.item, { description: 'March' }]),
    clientAct(client.removeClientRequestItem)((s) => [s.request, s.item]),
    clientAct(client.downloadClientRequestFile)((s) => [s.request, s.item], READS),
    clientAct(client.downloadClientRequestTemplate)((s) => [s.request, s.template], READS),
    clientAct(client.submitClientEvidenceRequest)((s) => [s.request, { responseNote: 'Attached' }]),
    clientAct(client.recallClientEvidenceRequest)((s) => [s.request], { on: 'SUBMITTED' }),
    clientAct(client.listClientColleagues)(() => [], { shows: (s) => s.bystander, toSibling: (s) => s.bystander }),
    clientAct(client.addClientRequestColleagues)((s) => [s.request, { userIds: [s.bystander] }]),
    clientAct(comments.listClientRequestComments)((s) => [s.request], READS),
    clientAct(comments.addClientRequestComment)((s) => [s.request, { body: 'March?' }]),
    // The bell's rows are each person's own; marking somebody else's does nothing.
    clientAct(clientBells.listClientNotifications)(() => [], OWN_ONLY),
    clientAct(clientBells.markClientNotificationRead)((s) => [s.notification], { toSibling: NOTHING, toBystander: NOTHING }),
];

// ─── One id of the sibling workspace's among one's own ──────────────

interface MixedRow extends Row {
    told: Outcome;
}

const mixed =
    <A extends unknown[]>(by: Who, act: Act<A>) =>
    (args: (own: Scene, theirs: Scene) => A, { told = MISSING, ...o }: Options & Partial<Pick<MixedRow, 'told'>> = {}): MixedRow => ({
        ...row(by, act)(args, o),
        told,
    });

const OWN_ROWS = { ...READS, told: leavers };
const ASKED = { as: 'a person asked', told: refused(400, 'REQUESTEE_NOT_ELIGIBLE') };
const ASKING = { as: 'a requester', told: refused(400, 'REQUESTER_NOT_ELIGIBLE') };
const NOT_A_COLLEAGUE = { told: refused(400, 'CLIENT_REASSIGN_NOT_A_COLLEAGUE') };
const joiners = (s: Scene, over: Partial<Parameters<typeof requests.createEvidenceRequest>[1]>) => ({ auditId: s.audit, title: 'Joiners', ...over });

const MIXED: MixedRow[] = [
    // The firm: many requests at once
    mixed('auditor', requests.openEvidenceRequests)((o, t) => [{ requestIds: [o.draft, t.draft], notifyByEmail: true }]),
    mixed('auditor', requests.setEvidenceRequestRelease)((o, t) => [{ requestIds: [o.draft, t.draft], release }], { as: 'set' }),
    mixed('auditor', requests.setEvidenceRequestRelease)((o, t) => [{ requestIds: [o.draft, t.draft], release: null }], { as: 'take off' }),
    mixed('auditor', requests.replaceInEvidenceRequests)((o, t) => [
        { auditId: o.audit, ...findLeavers, requests: [o, t].map((s) => ({ id: s.request, fingerprint: s.fingerprint })) },
    ]),
    mixed('auditor', requests.previewEvidenceRequestReplace)((o) => [{ auditId: o.audit, ...findLeavers }], OWN_ROWS),
    mixed('auditor', requests.copyEvidenceRequestsForward)((o, t) => [copying(o.audit, o.nextAudit, o.request, t.unrelated)], { as: 'a request' }),
    mixed('auditor', requests.copyEvidenceRequestsForward)((o, t) => [copying(t.audit, o.nextAudit, t.request)], { as: 'from an audit' }),
    mixed('auditor', requests.copyEvidenceRequestsForward)((o, t) => [copying(o.audit, t.nextAudit, o.request)], { as: 'into an audit' }),
    mixed('auditor', requests.listEvidenceRequests)((o, t) => [{ auditIds: audits(o, t) }], OWN_ROWS),
    mixed('auditor', exports_.exportEvidenceRequestsWorkbook)((o, t) => [{ ...team, state: { audit: audits(o, t) } }, 'en'], OWN_ROWS),
    // The firm: what a request points at, and who is on it
    mixed('auditor', requests.createEvidenceRequest)((o, t) => [joiners(o, { controlId: t.control })], { as: 'a control' }),
    mixed('auditor', requests.createEvidenceRequest)((o, t) => [joiners(o, { auditChecklistItemId: t.checklistItem })], { as: 'a checklist item' }),
    mixed('auditor', requests.createEvidenceRequest)((o, t) => [joiners(o, { requesteeIds: [t.manager] })], ASKED),
    mixed('auditor', requests.createEvidenceRequest)((o, t) => [joiners(o, { requesterIds: [t.auditor] })], ASKING),
    mixed('auditor', requests.updateEvidenceRequest)((o, t) => [o.request, { controlId: t.control }], { as: 'a control' }),
    mixed('auditor', requests.updateEvidenceRequest)((o, t) => [o.request, { auditChecklistItemId: t.checklistItem }], { as: 'a checklist item' }),
    mixed('auditor', requests.updateEvidenceRequest)((o, t) => [o.related, { requesteeIds: [t.bystander] }], ASKED),
    mixed('auditor', requests.updateEvidenceRequest)((o, t) => [o.unrelated, { requesterIds: [t.auditor] }], ASKING),
    // The firm: what is on a request
    mixed('answerer', requests.linkEvidenceToRequest)((o, t) => [o.request, t.looseEvidence]),
    mixed('answerer', requests.unlinkEvidenceFromRequest)((o, t) => [o.request, t.linkedEvidence]),
    mixed('auditor', requests.downloadRequestClientFile)((o, t) => [o.request, t.item], READS),
    mixed('auditor', notes.editRequestNote)((o, t) => [o.request, t.note, 'Ask again']),
    mixed('auditor', notes.deleteRequestNote)((o, t) => [o.request, t.note]),
    mixed('auditor', templates.downloadRequestTemplate)((o, t) => [o.request, t.template], READS),
    mixed('auditor', templates.removeRequestTemplate)((o, t) => [o.request, t.template]),
    mixed('auditor', tags.removeRequestTag)((o, t) => [o.request, t.tag]),
    mixed('auditor', relations.linkRelatedRequest)((o, t) => [o.request, t.unrelated]),
    mixed('auditor', relations.unlinkRelatedRequest)((o, t) => [o.request, t.related]),
    mixed('auditor', comments.addComment)((o, t) => [{ ...onRequest(o), body: 'Yes', parentId: t.comment }]),
    // A client
    mixed('manager', client.listClientEvidenceRequests)((o, t) => [{ auditIds: audits(o, t) }], OWN_ROWS),
    mixed('manager', client.readClientRequestsForExport)((o, t) => [{ auditIds: audits(o, t) }, asRead], OWN_ROWS),
    mixed('manager', exports_.exportClientEvidenceRequestsWorkbook)((o, t) => [{ ...team, state: { audit: audits(o, t) } }, 'en'], OWN_ROWS),
    mixed('manager', client.describeClientRequestItem)((o, t) => [o.request, t.item, { description: 'March' }]),
    mixed('manager', client.removeClientRequestItem)((o, t) => [o.request, t.item]),
    mixed('manager', client.downloadClientRequestFile)((o, t) => [o.request, t.item], READS),
    mixed('manager', client.downloadClientRequestTemplate)((o, t) => [o.request, t.template], READS),
    mixed('manager', client.addClientRequestColleagues)((o, t) => [o.request, { userIds: [t.bystander] }], NOT_A_COLLEAGUE),
    mixed('manager', comments.addClientRequestComment)((o, t) => [o.request, { body: 'Yes', parentId: t.comment }]),
];

/** The rows above naming something that is on a request: it is reached through that request only. */
const ON_A_REQUEST = new Set<unknown>([
    requests.downloadRequestClientFile,
    notes.editRequestNote,
    notes.deleteRequestNote,
    templates.downloadRequestTemplate,
    templates.removeRequestTemplate,
    tags.removeRequestTag,
    comments.addComment,
    client.describeClientRequestItem,
    client.removeClientRequestItem,
    client.downloadClientRequestFile,
    client.downloadClientRequestTemplate,
    comments.addClientRequestComment,
]);

// ─── Asking ─────────────────────────────────────────────────────────

type Answer = (Refusal & { message: string }) | { shown: string };

async function answerTo(act: Promise<unknown>): Promise<Answer> {
    try {
        return { shown: await shown(await act) };
    } catch (err) {
        const { status, details, message } = err as { status?: number; details?: { reason?: string }; message: string };
        // Anything without a status is a crash, not a refusal.
        if (status === undefined) throw err;
        return { status, reason: details?.reason ?? null, message };
    }
}

/** The answer is the outcome the row names, and says nothing of what is `hidden`. */
function expectOutcome(answer: Answer, outcome: Outcome, own: Scene, hidden: readonly string[]): void {
    if (typeof outcome === 'function') {
        const text = 'shown' in answer ? answer.shown : `refused: ${JSON.stringify(answer)}`;
        for (const secret of hidden) expect(text).not.toContain(secret);
        expect(text).not.toContain('refused:');
        const seen = outcome(own);
        if (seen !== null) expect(text).toContain(seen);
    } else {
        expect(answer).toEqual({ ...outcome, message: expect.any(String) });
        for (const secret of hidden) expect(JSON.stringify(answer)).not.toContain(secret);
    }
}

/** The right person, with the same input: a write writes, and a read shows what the others were not. */
async function expectAllowed(r: Row, ctx: RequestContext, own: Scene, theirs: Scene): Promise<void> {
    const before = await world.rows();
    const text = await shown(await r.call(ctx, own, theirs));
    if (r.shows) expect(text).toContain(r.shows(theirs));
    else expect(await world.rows()).not.toEqual(before);
}

/** What of a scene a caller in another workspace must not be shown. */
const secretsOf = (s: Scene) => [s.mark, s.audit, s.request, s.draft, s.manager];
/** What a colleague the request is not asked of must not be shown. */
const requestOf = (s: Scene) => [s.leavers, s.request, s.item, s.comment];

/** Who acts from the sibling workspace: the act's own person there, and whoever belongs to both. */
const siblingsLike: Partial<Record<Who, Who[]>> = {
    auditor: ['auditor', 'partner'],
    answerer: ['auditor', 'partner', 'answerer'],
    manager: ['manager', 'groupClient'],
};

/**
 * `who`, in the sibling workspace, does `r`: the outcome named, nothing of the
 * other scene, and the same answer as for ids that do not exist.
 */
async function expectFromSibling(r: Row, who: Who, outcome: Outcome, own: Scene, home: Scene): Promise<void> {
    const ctx = world.ctx('sibling', who);
    const answer = await answerTo(r.call(ctx, own, home));
    expectOutcome(answer, outcome, own, secretsOf(home));
    expect(answer).toEqual(await answerTo(r.call(ctx, own, ghostOf(home))));
}

beforeAll(() => world.open());
afterAll(async () => {
    await world.close();
    await prisma.$disconnect();
});

// ─── The proofs ─────────────────────────────────────────────────────

describe('acts naming a request of another workspace, or not for the caller’s role', () => {
    const scenes = async (on: SceneStatus) => ({ own: await world.scene('sibling', 'OPEN'), home: await world.scene('home', on) });

    it('the compared rows cover every request table, each with a row to lose', async () => {
        await scenes('OPEN');
        const { home, sibling } = await world.rows();
        expect(Object.keys(home).filter((t) => t.startsWith('AuditEvidenceRequest')).length).toBeGreaterThanOrEqual(11);
        for (const rows of [home, sibling]) {
            expect(Object.keys(rows).filter((t) => rows[t].length === 0)).toEqual(['NotificationOutbox']);
        }
    });

    it.each(FIRM)('the firm’s $title: no client, and nobody in a sibling workspace', async (r) => {
        const { own, home } = await scenes(r.on);
        const before = await world.rows();
        for (const who of ['manager', 'contributor'] as const) {
            expectOutcome(await answerTo(r.call(world.ctx('home', who), home, home)), r.toClient, home, [home.mark]);
        }
        for (const who of siblingsLike[r.by]!) await expectFromSibling(r, who, r.toSibling, own, home);
        expect(await world.rows()).toEqual(before);
        await expectAllowed(r, world.ctx('home', r.by), home, home);
    });

    it.each(CLIENT)('a client’s $title: no sibling client, no auditor, and no colleague not asked', async (r) => {
        const { own, home } = await scenes(r.on);
        const before = await world.rows();
        for (const who of siblingsLike.manager!) await expectFromSibling(r, who, r.toSibling, own, home);
        for (const [who, outcome] of [['auditor', MISSING], ['bystander', r.toBystander]] as const) {
            expectOutcome(await answerTo(r.call(world.ctx('home', who), home, home)), outcome, home, requestOf(home));
        }
        expect(await world.rows()).toEqual(before);
        await expectAllowed(r, world.ctx('home', r.by), home, home);
    });

    it.each(NOTICES)('$title tells nobody of another workspace', async (r) => {
        const { own, home } = await scenes(r.on);
        const before = await world.rows();
        await r.call(world.ctx('sibling', 'auditor'), own, home);
        expect(await world.rows()).toEqual(before);
        await expectAllowed(r, world.ctx('home', 'auditor'), home, home);
    });
});

describe('one id of another workspace among one’s own', () => {
    const scenes = async () => ({ own: await world.scene('sibling', 'OPEN'), theirs: await world.scene('home', 'OPEN') });

    it.each(MIXED)('$title takes nothing from it, and leaves one’s own as it was', async (r) => {
        const { own, theirs } = await scenes();
        const before = await world.rows();
        for (const who of r.by === 'answerer' ? [r.by] : siblingsLike[r.by]!) await expectFromSibling(r, who, r.told, own, theirs);
        expect(await world.rows()).toEqual(before);
        await expectAllowed(r, world.ctx('sibling', r.by), own, own);
    });

    it.each(MIXED.filter((r) => ON_A_REQUEST.has(r.act)))('$title finds it on no other request of one’s own workspace either', async (r) => {
        const { own } = await scenes();
        const ctx = world.ctx('sibling', r.by);
        const elsewhere = { ...own, request: own.related };
        const before = await world.rows();
        const answer = await answerTo(r.call(ctx, elsewhere, own));
        expectOutcome(answer, MISSING, own, [own.leavers]);
        expect(answer).toEqual(await answerTo(r.call(ctx, elsewhere, ghostOf(own))));
        expect(await world.rows()).toEqual(before);
        await expectAllowed(r, ctx, own, own);
    });

    it('unlinkEvidenceFromRequest takes evidence off the request it is linked to, and off no other of one’s own', async () => {
        const { own } = await scenes();
        const ctx = world.ctx('sibling', 'answerer');
        // Asked of both, so only where the evidence is linked tells the two apart.
        await prisma.auditEvidenceRequestRequestee.create({ data: { tenantId: ctx.tenantId, requestId: own.related, userId: ctx.userId } });
        const before = await world.rows();
        expectOutcome(await answerTo(requests.unlinkEvidenceFromRequest(ctx, own.related, own.linkedEvidence)), MISSING, own, []);
        expect(await world.rows()).toEqual(before);
        await requests.unlinkEvidenceFromRequest(ctx, own.request, own.linkedEvidence);
        expect(await world.rows()).not.toEqual(before);
    });

    it('an import finds neither the people nor the controls of a sibling workspace', async () => {
        const { own, theirs } = await scenes();
        const importing = (s: Scene) =>
            requests.importEvidenceRequests(world.ctx('sibling', 'auditor'), {
                auditId: own.audit,
                mode: 'DRAFT',
                notifyByEmail: false,
                rows: [
                    { title: 'By person', requesteeEmails: [s.bystanderEmail] },
                    { title: 'By control', controlCode: s.controlCode },
                ],
            });
        const before = await world.rows();
        const result = await importing(theirs);
        expect(result).toMatchObject({ created: 0, errors: [{ reason: 'UNKNOWN_PERSON' }, { reason: 'CONTROL_NOT_FOUND' }] });
        expect(result).toEqual(await importing(ghostOf(theirs)));
        expect(await world.rows()).toEqual(before);
        expect(await importing(own)).toMatchObject({ created: 2, errors: [] });
    });
});

describe('a person of both workspaces', () => {
    const everything = { ...team, state: {} };
    const reads: Row[] = [
        row('partner', requests.listEvidenceRequests)(() => [{}], READS),
        row('partner', exports_.exportEvidenceRequestsWorkbook)(() => [everything, 'en'], READS),
        row('partner', myDay.getMyDay)(() => [], READS),
        row('partner', tags.listWorkspaceRequestTags)(() => [], READS),
        row('groupClient', client.listClientEvidenceRequests)(() => [{}], READS),
        row('groupClient', client.readClientRequestsForExport)(() => [{}, asRead], READS),
        row('groupClient', exports_.exportClientEvidenceRequestsWorkbook)(() => [everything, 'en'], READS),
        row('groupClient', getClientDashboard)(() => [{ view: 'COMPANY' }], { ...READS, as: 'the company’s' }),
        row('groupClient', getClientDashboard)(() => [{ view: 'MINE' }], { ...READS, as: 'their own' }),
        row('groupClient', myDay.getClientMyDay)(() => [], READS),
        row('groupClient', clientBells.listClientNotifications)(() => [], READS),
    ];

    it.each(reads)('$by, $title: only the requests of the workspace they are in', async (r) => {
        const scenes = { home: await world.scene('home', 'OPEN'), sibling: await world.scene('sibling', 'OPEN') };
        for (const [here, there] of [['home', 'sibling'], ['sibling', 'home']] as const) {
            const text = await shown(await r.call(world.ctx(here, r.by), scenes[here], scenes[here]));
            expect(text).toContain(scenes[here].leavers);
            expect(text).not.toContain(scenes[there].mark);
        }
    });
});

// ─── No act without a proof ─────────────────────────────────────────

const PURE = 'a pure function: it reads nothing and is given no context';
const IN_TX = 'takes its caller’s transaction, after the caller asked who may act';
const NO_REQUEST = 'reads and writes no evidence request';

/** Exported from these modules and not an act a person can be refused. */
const EXEMPT: Record<string, string> = {
    releaseToday: PURE,
    promotedEvidenceDescription: PURE,
    orderedPair: PURE,
    tagViewOf: PURE,
    cleanTag: PURE,
    templateViewOf: PURE,
    templateFileName: PURE,
    itemPastPeriod: PURE,
    templatePastPeriod: PURE,
    clientTemplateViewOf: PURE,
    isOverdue: PURE,
    cleanClientItemDescription: PURE,
    cleanClientLinkUrl: PURE,
    readVisibleEvidenceRequestPeople: IN_TX,
    createEvidenceRequestInTx: IN_TX,
    recordReleaseFailureInTx: IN_TX,
    countRequestNotes: IN_TX,
    addTagsInTx: IN_TX,
    copyTagsInTx: IN_TX,
    copyTemplatesInTx: IN_TX,
    acceptedFileRetentionInTx: IN_TX,
    replacedFileRetentionInTx: IN_TX,
    heldPeriodInTx: IN_TX,
    readPeriod: IN_TX,
    countChecklistItemThreads: IN_TX,
    commentRecipients: IN_TX,
    listClientPeople: `${NO_REQUEST}: the firm's Members page`,
    inviteClientPerson: `${NO_REQUEST}: the firm's Members page`,
    setClientLevel: `${NO_REQUEST}: the firm's Members page`,
    getClientFileRetention: `${NO_REQUEST}: the firm's Members page`,
    setClientFileRetention: `${NO_REQUEST}: the firm's Members page`,
    getClientWeeklySummary: `${NO_REQUEST}: a client user's own email switch`,
    setClientWeeklySummary: `${NO_REQUEST}: a client user's own email switch`,
};

describe('every act on a request is proved here', () => {
    const MODULE = /^src\/app-layer\/usecases\/(audit-evidence-requests|evidence-request-[a-z-]+|client-[a-z-]+|comments|stored-uploads)\.ts$/;

    async function exportedActs(): Promise<Array<{ file: string; name: string; act: unknown }>> {
        const files = repoRelativeFiles().filter((f) => MODULE.test(f));
        const modules = await Promise.all(
            files.map(async (file) => ({ file, exported: (await import(`@/app-layer/usecases/${path.basename(file, '.ts')}`)) as object })),
        );
        return modules.flatMap(({ file, exported }) =>
            Object.entries(exported).flatMap(([name, act]) => (typeof act === 'function' ? [{ file, name, act }] : [])),
        );
    }

    it('each exported function has a row above, or a written reason not to', async () => {
        const acts = await exportedActs();
        // A row naming one id among one's own says nothing about whose act it is, so it is not the proof looked for.
        const proved = new Set([...FIRM, ...CLIENT, ...NOTICES].map((r) => r.act));
        expect(acts.filter((a) => !proved.has(a.act) && !(a.name in EXEMPT)).map((a) => `${a.file}: ${a.name}`)).toEqual([]);
        // Nothing is exempt that is gone, or proved after all.
        expect(Object.keys(EXEMPT).filter((name) => !acts.some((a) => a.name === name && !proved.has(a.act)))).toEqual([]);
        // The scan found the modules the rows come from.
        expect([...proved, ...MIXED.map((r) => r.act)].filter((act) => !acts.some((a) => a.act === act))).toEqual([]);
    });
});
