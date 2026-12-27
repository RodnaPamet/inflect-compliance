/**
 * Two client workspaces of ONE audit firm, for tests of who is refused what on
 * an evidence request (`tests/integration/evidence-request-refusals.test.ts`).
 *
 *   - `ctx(side, who)`: the same people in each workspace, as the context
 *     builders make them. The partner and the group client belong to both.
 *   - `scene(side, status)`: the workspace's one scene, a request with a row in
 *     every request table, made through the real usecases. `leavers` is written
 *     into everything on that request; `bank` names another request, asked of
 *     the bystander alone; `mark` is in everything of the scene. The last scene
 *     is given again while its rows are still as it was made, so a suite of
 *     refusals does not make one for each.
 *   - `ghostOf(scene)`: the same scene with every id made up.
 *   - `rows()`: every column of every request table, and of the tables an act
 *     on a request writes beside them, by workspace. The request tables are
 *     read from the database, so a new one is compared from its first day.
 */
import { randomUUID } from 'crypto';
import type { Readable } from 'stream';
import JSZip from 'jszip';
import { Role, type PrismaClient } from '@prisma/client';

import { makeRequestContext } from './make-context';
import { deleteAuditRowsForTenants } from './audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getStorageProvider } from '@/lib/storage';
import {
    createEvidenceRequest,
    linkEvidenceToRequest,
    previewEvidenceRequestReplace,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { CLIENT_UPLOADS, submitClientEvidenceRequest, uploadClientRequestFile } from '@/app-layer/usecases/client-evidence-requests';
import { addComment } from '@/app-layer/usecases/comments';
import { setEvidenceRequestBell } from '@/app-layer/usecases/evidence-request-bells';
import { addRequestNote } from '@/app-layer/usecases/evidence-request-notes';
import { linkRelatedRequest } from '@/app-layer/usecases/evidence-request-relations';
import { addRequestTag } from '@/app-layer/usecases/evidence-request-tags';
import { addRequestTemplate, REQUEST_TEMPLATE_UPLOADS } from '@/app-layer/usecases/evidence-request-templates';
import { sendParts, start } from './pieces-fixture';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

export const SIDES = ['home', 'sibling'] as const;
export type Side = (typeof SIDES)[number];
export type SceneStatus = 'OPEN' | 'SUBMITTED' | 'RETURNED' | 'ACCEPTED';

/** Who is in each workspace. The last two are one person in both. */
const PEOPLE = {
    /** The staff auditor asking: a requester, and who wrote the note, the tag and the comment. */
    auditor: { role: Role.AUDITOR },
    /** A firm member asked to answer before the firm took the audit edition: links evidence and submits. */
    answerer: { role: Role.ADMIN },
    /** Client users asked the request; the manager added the file. */
    manager: { role: Role.CLIENT, level: 'MANAGER' },
    contributor: { role: Role.CLIENT, level: 'CONTRIBUTOR' },
    /** A client user the request is not asked of. */
    bystander: { role: Role.CLIENT, level: 'CONTRIBUTOR' },
    partner: { role: Role.OWNER, both: true },
    groupClient: { role: Role.CLIENT, level: 'MANAGER', both: true },
} as const satisfies Record<string, { role: Role; level?: ClientLevel; both?: true }>;
export type Who = keyof typeof PEOPLE;

/** What a scene made, as ids unless said otherwise. */
export interface Scene {
    /** Text: in everything the scene made. */
    mark: string;
    /** Text: in everything on `request`. */
    leavers: string;
    /** Text: the title of `unrelated`. */
    bank: string;
    audit: string;
    nextAudit: string;
    /** In the scene's status, asked of the manager, the contributor, the group client and the answerer. */
    request: string;
    /** A draft with a release date, naming the manager and the contributor. */
    draft: string;
    /** Linked to `request` as related. */
    related: string;
    /** Linked to nothing, asked of the bystander alone. */
    unrelated: string;
    control: string;
    controlCode: string;
    checklistItem: string;
    linkedEvidence: string;
    looseEvidence: string;
    item: string;
    template: string;
    note: string;
    tag: string;
    comment: string;
    /** The contributor's file on its way to `request`, all sent and not yet sealed. */
    clientUpload: string;
    /** The auditor's template file on its way to `request`, the same. */
    templateUpload: string;
    /** The manager's own bell row about the request. */
    notification: string;
    auditor: string;
    manager: string;
    bystander: string;
    bystanderEmail: string;
    /** Names `request`'s text for a find and replace. */
    fingerprint: string;
    /** When the response now on `request` was submitted, which a decision on it names. */
    submittedAt: string | undefined;
}

export const inDays = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
export const textFile = (name: string): File => new File([`${name} contents`], `${name}.txt`, { type: 'text/plain' });

/** Another scene's ids, none of which exist. What names no record stays. */
export function ghostOf(scene: Scene): Scene {
    const madeUp = Object.keys(scene).map((k) => [k, `c${randomUUID()}`]);
    return { ...(Object.fromEntries(madeUp) as unknown as Scene), fingerprint: scene.fingerprint, submittedAt: scene.submittedAt };
}

/** Everything a caller was shown, as text: an answer, an Excel file's cells, or a file's name. */
export async function shown(result: unknown): Promise<string> {
    if (result && typeof result === 'object' && 'bytes' in result) {
        const zip = await JSZip.loadAsync(result.bytes as Uint8Array);
        const sheets = Object.keys(zip.files).filter((f) => f.startsWith('xl/worksheets/sheet'));
        return (await Promise.all(sheets.map((f) => zip.files[f].async('string')))).join('\n');
    }
    if (result && typeof result === 'object' && 'stream' in result) {
        (result.stream as Readable).destroy();
        return String((result as { originalName?: unknown }).originalName);
    }
    return String(JSON.stringify(result));
}

/** What an act on a request writes beside the request's own tables. */
const BESIDE = ['Comment', 'Evidence', 'FileRecord', 'Notification', 'NotificationOutbox', 'StoredUpload'];

export function evidenceRequestWorld(prisma: PrismaClient) {
    const run = randomUUID().slice(0, 8);
    const org = `req-refusals-${run}`;
    const tenantOf = (side: Side) => `req-refusals-${side}-${run}`;
    const tenants = SIDES.map(tenantOf);
    const userIds: Record<string, string> = {};
    let tables: string[] = [];
    const kept = new Map<Side, { scene: Scene; status: SceneStatus; rows: string }>();

    const keyOf = (side: Side, who: Who) => ('both' in PEOPLE[who] ? who : `${side}-${who}`);
    const emailOf = (side: Side, who: Who) => `${keyOf(side, who)}.${run}@req-refusals.test`;
    const idOf = (side: Side, who: Who) => userIds[keyOf(side, who)];

    function ctx(side: Side, who: Who): RequestContext {
        const person: { role: Role; level?: ClientLevel } = PEOPLE[who];
        return makeRequestContext(person.role, {
            tenantId: tenantOf(side),
            tenantSlug: tenantOf(side),
            userId: idOf(side, who),
            ...(person.level ? { client: { level: person.level } } : {}),
        });
    }

    async function open(): Promise<void> {
        process.env.STORAGE_PROVIDER = 'local';
        process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/inflect-test-uploads';
        const { resetStorageProvider } = await import('@/lib/storage');
        resetStorageProvider();
        await prisma.organization.create({ data: { id: org, name: 'Audit firm', slug: org, productEdition: 'AUDIT' } });
        await prisma.auditFirmRequestField.create({ data: { organizationId: org, slot: 1, fieldName: 'Engagement area' } });
        for (const side of SIDES) {
            const tenantId = tenantOf(side);
            await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: org } });
            for (const who of Object.keys(PEOPLE) as Who[]) {
                const person: { role: Role; level?: ClientLevel } = PEOPLE[who];
                const email = emailOf(side, who);
                userIds[keyOf(side, who)] ??= (
                    await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Person ${keyOf(side, who)}` } })
                ).id;
                await prisma.tenantMembership.create({
                    data: { tenantId, userId: idOf(side, who), role: person.role, ...(person.level ? { clientLevel: person.level } : {}) },
                });
            }
        }
        const found = await prisma.$queryRaw<Array<{ name: string }>>`
            SELECT table_name AS name FROM information_schema.columns
            WHERE table_schema = 'public' AND column_name = 'tenantId' AND table_name LIKE 'AuditEvidenceRequest%'
            ORDER BY 1`;
        tables = [...found.map((t) => t.name), ...BESIDE];
    }

    /** A workspace's rows by table, each as the database holds it. */
    async function rowsOf(side: Side): Promise<Record<string, string[]>> {
        const each = tables.map((t) => `SELECT '${t}' AS name, to_jsonb(t)::text AS row FROM "${t}" t WHERE "tenantId" = $1`);
        const all = await prisma.$queryRawUnsafe<Array<{ name: string; row: string }>>(
            `${each.join(' UNION ALL ')} ORDER BY 1, 2`,
            tenantOf(side),
        );
        return Object.fromEntries(tables.map((t) => [t, all.filter((r) => r.name === t).map((r) => r.row)]));
    }

    const rows = async () => ({ home: await rowsOf('home'), sibling: await rowsOf('sibling') });

    async function records(side: Side, mark: string) {
        const tenantId = tenantOf(side);
        const audit = await prisma.audit.create({ data: { tenantId, title: `FY2026 ${mark}`, status: 'IN_PROGRESS' } });
        const nextAudit = await prisma.audit.create({ data: { tenantId, title: `FY2027 ${mark}`, status: 'PLANNED' } });
        const control = await prisma.control.create({ data: { tenantId, name: `Leaver access ${mark}`, code: `AC-${mark}` } });
        const checklistItem = await prisma.auditChecklistItem.create({ data: { tenantId, auditId: audit.id, prompt: `Removed? ${mark}` } });
        const evidence = (title: string) => prisma.evidence.create({ data: { tenantId, type: 'TEXT', title: `${title} ${mark}` } });
        return {
            audit: audit.id,
            nextAudit: nextAudit.id,
            control: control.id,
            controlCode: `AC-${mark}`,
            checklistItem: checklistItem.id,
            linkedEvidence: (await evidence('Leaver export')).id,
            looseEvidence: (await evidence('Joiner export')).id,
        };
    }

    async function moveTo(side: Side, request: string, status: SceneStatus): Promise<void> {
        if (status === 'OPEN') return;
        await submitClientEvidenceRequest(ctx(side, 'manager'), request, { responseNote: 'Attached.' });
        const read = { expectedSubmittedAt: await submissionOn(request) };
        if (status === 'ACCEPTED') await transitionEvidenceRequest(ctx(side, 'auditor'), request, { transition: 'ACCEPT', ...read });
        if (status === 'RETURNED') await transitionEvidenceRequest(ctx(side, 'auditor'), request, { transition: 'RETURN', reason: 'Wrong month', ...read });
    }

    /** The submission now on a request, which a decision names; none before the client submits. */
    async function submissionOn(request: string): Promise<string | undefined> {
        const { submittedAt } = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: request }, select: { submittedAt: true } });
        return submittedAt?.toISOString();
    }

    async function make(side: Side, status: SceneStatus): Promise<Scene> {
        const tenantId = tenantOf(side);
        const auditor = ctx(side, 'auditor');
        const mark = `${side}${randomUUID().slice(0, 8)}`;
        const leavers = `leavers-${mark}`;
        const bank = `bank-${mark}`;
        const made = await records(side, mark);
        const ask = async (title: string, asked: Who[], over: Partial<Parameters<typeof createEvidenceRequest>[1]> = { open: true }) =>
            (
                await createEvidenceRequest(auditor, {
                    auditId: made.audit,
                    title,
                    // Coming up, for My Day and the client's dashboard alike.
                    dueDate: inDays(3),
                    requesterIds: [idOf(side, 'partner')],
                    requesteeIds: asked.map((who) => idOf(side, who)),
                    ...over,
                })
            ).id;
        const request = await ask(leavers, ['manager', 'contributor', 'groupClient']);
        const draft = await ask(`draft-${mark}`, ['manager', 'contributor'], { release: { on: inDays(10), notifyByEmail: false } });
        const related = await ask(`related-${mark}`, ['manager']);
        const unrelated = await ask(bank, ['bystander']);
        // Written as the request held it before the firm took the edition: no act asks a firm member there now.
        await prisma.auditEvidenceRequestRequestee.create({ data: { tenantId, requestId: request, userId: idOf(side, 'answerer') } });
        await linkEvidenceToRequest(ctx(side, 'answerer'), request, made.linkedEvidence);

        const item = await uploadClientRequestFile(ctx(side, 'manager'), request, textFile(`item-${leavers}`), { description: leavers });
        const template = await addRequestTemplate(auditor, request, textFile(`template-${leavers}`));
        const note = await addRequestNote(auditor, request, leavers);
        const tag = await addRequestTag(auditor, request, leavers);
        await linkRelatedRequest(auditor, request, related);
        const comment = await addComment(auditor, { targetType: 'EVIDENCE_REQUEST', targetId: request, body: leavers });
        await setEvidenceRequestBell(auditor, request, 'ON');
        const bytes = Buffer.from(leavers);
        const contributor = ctx(side, 'contributor');
        const named = { targetId: request, fileName: `upload-${leavers}.txt`, mimeType: 'text/plain' };
        const clientUpload = await start(contributor, bytes, { ...named, purpose: 'CLIENT_REQUEST_FILE' }, CLIENT_UPLOADS);
        await sendParts(contributor, clientUpload, bytes, undefined, CLIENT_UPLOADS);
        const templateUpload = await start(auditor, bytes, { ...named, purpose: 'REQUEST_TEMPLATE_FILE' }, REQUEST_TEMPLATE_UPLOADS);
        await sendParts(auditor, templateUpload, bytes, undefined, REQUEST_TEMPLATE_UPLOADS);
        await moveTo(side, request, status);

        const preview = await previewEvidenceRequestReplace(auditor, {
            auditId: made.audit, find: leavers, replacement: 'x', matchCase: true, fields: ['title'],
        });
        const bell = await prisma.notification.findFirstOrThrow({ where: { tenantId, userId: idOf(side, 'manager') }, select: { id: true } });
        // Nobody has been emailed yet, so an email an act sends is a new row.
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        return {
            ...made, mark, leavers, bank, request, draft, related, unrelated,
            item: item.id, template: template.id, note: note.id, tag: tag.id, comment: comment.id,
            clientUpload: clientUpload.id, templateUpload: templateUpload.id, notification: bell.id,
            auditor: idOf(side, 'auditor'), manager: idOf(side, 'manager'), bystander: idOf(side, 'bystander'),
            bystanderEmail: emailOf(side, 'bystander'), fingerprint: preview.matches[0].fingerprint,
            submittedAt: await submissionOn(request),
        };
    }

    async function scene(side: Side, status: SceneStatus): Promise<Scene> {
        const last = kept.get(side);
        if (last?.status === status && last.rows === JSON.stringify(await rowsOf(side))) return last.scene;
        await clear(side);
        const made = await make(side, status);
        kept.set(side, { scene: made, status, rows: JSON.stringify(await rowsOf(side)) });
        return made;
    }

    /** Remove a workspace's scene; its people stay. */
    async function clear(side: Side): Promise<void> {
        const where = { tenantId: tenantOf(side) };
        await prisma.notificationOutbox.deleteMany({ where });
        await prisma.notification.deleteMany({ where });
        for (const { pathKey, storeUploadRef } of await prisma.storedUpload.findMany({ where })) {
            if (storeUploadRef) await getStorageProvider().dropParts({ pathKey, ref: storeUploadRef });
        }
        await prisma.storedUpload.deleteMany({ where });
        await prisma.auditEvidenceRequestClientItem.deleteMany({ where });
        await prisma.auditEvidenceRequestTemplate.deleteMany({ where });
        // The rest of a request's rows go with it.
        await prisma.auditEvidenceRequest.deleteMany({ where });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where });
        await prisma.evidence.deleteMany({ where });
        const files = await prisma.fileRecord.findMany({ where, select: { pathKey: true } });
        for (const { pathKey } of files) await getStorageProvider().delete(pathKey);
        await prisma.fileRecord.deleteMany({ where });
        await prisma.audit.deleteMany({ where });
        await prisma.control.deleteMany({ where });
    }

    async function close(): Promise<void> {
        for (const side of SIDES) await clear(side);
        await deleteAuditRowsForTenants(prisma, tenants);
        // The last owner's membership is guarded by a trigger; the whole workspace is going.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenants);
        });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.auditFirmRequestField.deleteMany({ where: { organizationId: org } });
        await prisma.organization.deleteMany({ where: { id: org } });
        const emails = SIDES.flatMap((side) => (Object.keys(PEOPLE) as Who[]).map((who) => emailOf(side, who)));
        await prisma.user.deleteMany({ where: { emailHash: { in: emails.map(hashForLookup) } } });
    }

    return { ctx, open, scene, rows, close };
}
