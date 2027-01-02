/**
 * The official files of people's filings (Inflect Business P32): written from
 * approved content by a pinned layout, checked against it, and kept.
 *
 * The same content gives the same bytes again, whoever asks and whenever, so a
 * filed file is never made anew in its place. A layout that is not the one the
 * authority published writes nothing. Our own check passing is not the
 * authority's: no layout says it was accepted until somebody shows that.
 *
 * Nothing is sent. A person takes the file to the authority's own program.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { canonicalJson } from '@/lib/canonical-json';
import { ConflictError, notFound } from '@/lib/errors/types';
import { assertTableLayout, checkOfficialXml, LayoutNotPinned, openSchemaLayout, sha256Hex } from '@/lib/erp/official/open.server';
import { LAYOUT_PINS, SCHEMA_LAYOUT_CODES, type OfficialLayoutCode, type SchemaLayoutCode } from '@/lib/erp/official/pins';
import { encodeCp1251, unencodable } from '@/lib/erp/vat/cp1251';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { assertErpEffectsOpenInTx } from '../cutover/authority';
import { isErpRecordId } from '../policy';
import { assertReadsCertificate } from './benefits/signer';
import { assertPayrollRead } from './payroll/gate';
import { assertErpHr, assertPayrollView } from './policy';
import { actorId, memberNamesInTx } from './records';

export const OFFICIAL_FILE_SUBJECTS = ['DECLARATION', 'NOI_CERTIFICATE', 'EMPLOYMENT_RECORD', 'YEAR_STATEMENT'] as const;
export type OfficialFileSubject = (typeof OFFICIAL_FILE_SUBJECTS)[number];

/** One kept file, without what it says. */
export interface OfficialFileView {
    readonly id: string;
    readonly layout: OfficialLayoutCode;
    readonly name: string;
    readonly sha256: string;
    readonly byteLength: number;
    readonly producedAt: string;
    readonly producedByName: string | null;
    /** The authority's own program took a file of this layout. */
    readonly layoutAccepted: boolean;
}

/** A value that does not fit: which field of the official form, and about whom when it is somebody. */
export interface OfficialFileProblem {
    readonly field: string;
    readonly code: string;
    readonly about?: string;
}

export interface OfficialFileRequest {
    readonly bookId: string;
    readonly subject: OfficialFileSubject;
    readonly subjectId: string;
    readonly layout: OfficialLayoutCode;
    /** Raise it when the writer says the same content another way. */
    readonly writerCode: string;
    readonly name: string;
    /** Everything the file depends on. Its keyed digest decides whether the file exists already. */
    readonly content: unknown;
    /** XML for a schema layout, bytes for a text file; or what does not fit. */
    readonly write: () => { readonly xml: string } | { readonly bytes: Uint8Array } | { readonly problems: readonly OfficialFileProblem[] };
}

const fileSelect = {
    id: true, fileSubject: true, subjectId: true, layoutCode: true, officialName: true, fileSha256: true, byteLength: true, producedAt: true, producedByUserId: true, bookId: true,
} as const;

export function missingForFile(fields: readonly string[]): ConflictError {
    return new ConflictError('The file needs details that are not recorded yet.', { reason: 'ERP_OFFICIAL_DETAILS_MISSING', fields: [...fields] });
}
const unfit = (problems: readonly OfficialFileProblem[]) =>
    new ConflictError('The file cannot be written: some values do not fit the official form.', { reason: 'ERP_OFFICIAL_FILE_INVALID', problems: problems.slice(0, 50) });
const isSchemaLayout = (code: OfficialLayoutCode): code is SchemaLayoutCode => (SCHEMA_LAYOUT_CODES as readonly string[]).includes(code);

/** Refuses a layout whose stored form is not the one that was published. */
function assertPinned(layout: OfficialLayoutCode): void {
    try {
        if (isSchemaLayout(layout)) openSchemaLayout(layout);
        else assertTableLayout(layout);
    } catch (err) {
        if (!(err instanceof LayoutNotPinned)) throw err;
        throw new ConflictError('The layout of this file is not the one the authority published. No file is written from it.', { reason: 'ERP_OFFICIAL_LAYOUT_NOT_PINNED', layout });
    }
}

function bytesOf(r: OfficialFileRequest): Uint8Array {
    const made = r.write();
    if ('problems' in made) throw unfit(made.problems);
    if ('bytes' in made) return made.bytes;
    if (!isSchemaLayout(r.layout)) throw new TypeError(`${r.layout} is not an XML layout`);
    const findings = checkOfficialXml(r.layout, made.xml);
    if (findings.length > 0) throw unfit(findings.map((f) => ({ field: f.path, code: f.code })));
    if (LAYOUT_PINS[r.layout].encoding === 'utf-8') return Buffer.from(made.xml, 'utf8');
    // `unencodable` counts a line end, which the encoder takes.
    if (unencodable(made.xml.replace(/[\r\n]/g, '')).length > 0) throw unfit([{ field: r.layout, code: 'LETTERS_NOT_ALLOWED' }]);
    return encodeCp1251(made.xml);
}

/**
 * Write the file, or find the one this content gave before. The caller has
 * asked its own keys. Nothing new is written where ERP is not the one that
 * files: a restored copy, or payroll kept in the old program. What was written
 * before is evidence, and is still found and downloaded.
 */
export async function keepOfficialFileInTx(db: PrismaTx, ctx: RequestContext, r: OfficialFileRequest): Promise<OfficialFileView> {
    assertPinned(r.layout);
    const layoutSha256 = LAYOUT_PINS[r.layout].tableSha256 ?? LAYOUT_PINS[r.layout].sha256;
    const key = {
        tenantId: ctx.tenantId, subjectId: r.subjectId, layoutCode: r.layout, layoutSha256, writerCode: r.writerCode,
        contentHash: keyedChangeDigest('erp-official-file', canonicalJson(r.content)),
    };
    const where = { tenantId_subjectId_layoutCode_layoutSha256_writerCode_contentHash: key };
    let row = await db.erpOfficialFile.findUnique({ where, select: fileSelect });
    if (!row) {
        const { rehearsal } = await assertErpEffectsOpenInTx(db, ctx, { bookId: r.bookId, domain: 'PAYROLL', act: 'ISSUE' });
        const bytes = bytesOf(r);
        // A name НАП's program opens is the real one's alone.
        const officialName = rehearsal ? `TEST_${r.name}` : r.name;
        await db.erpOfficialFile.createMany({
            data: [{
                ...key, bookId: r.bookId, fileSubject: r.subject, officialName, fileSha256: sha256Hex(bytes), byteLength: bytes.length,
                officialFileBase64: Buffer.from(bytes).toString('base64'), producedByUserId: actorId(ctx),
            }],
            skipDuplicates: true,
        });
        row = await db.erpOfficialFile.findUniqueOrThrow({ where, select: fileSelect });
        await logEvent(db, ctx, {
            action: 'ERP_OFFICIAL_FILE_WRITTEN', entityType: 'ErpOfficialFile', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_official_file_written', bookId: r.bookId, subject: r.subject, subjectId: r.subjectId, layout: r.layout, writer: r.writerCode, sha256: row.fileSha256,
            },
        });
    }
    return (await viewsInTx(db, ctx.tenantId, [row]))[0];
}

type FileRow = { id: string; layoutCode: string; officialName: string; fileSha256: string; byteLength: number; producedAt: Date; producedByUserId: string };
async function viewsInTx(db: PrismaTx, tenantId: string, rows: readonly FileRow[]): Promise<OfficialFileView[]> {
    const names = await memberNamesInTx(db, tenantId, rows.map((r) => r.producedByUserId));
    return rows.map((r) => {
        const layout = r.layoutCode as OfficialLayoutCode;
        return {
            id: r.id, layout, name: r.officialName, sha256: r.fileSha256, byteLength: r.byteLength, producedAt: r.producedAt.toISOString(),
            producedByName: names.get(r.producedByUserId) ?? null, layoutAccepted: LAYOUT_PINS[layout].acceptedBy !== null,
        };
    });
}

/** The newest files written from one record. */
export async function officialFilesInTx(db: PrismaTx, tenantId: string, subject: OfficialFileSubject, subjectId: string): Promise<OfficialFileView[]> {
    const rows = await db.erpOfficialFile.findMany({ where: { tenantId, fileSubject: subject, subjectId }, orderBy: [{ producedAt: 'desc' }, { id: 'desc' }], take: 20, select: fileSelect });
    return viewsInTx(db, tenantId, rows);
}

/** Who may take a kept file away: whoever may read what it was written from. */
async function assertMayRead(ctx: RequestContext, subject: OfficialFileSubject, subjectId: string): Promise<void> {
    switch (subject) {
        case 'DECLARATION': return assertPayrollRead(ctx, 'ErpDeclaration', subjectId);
        case 'EMPLOYMENT_RECORD': return assertPayrollView(ctx, 'ErpEmploymentSubmission', subjectId);
        case 'YEAR_STATEMENT': return assertPayrollRead(ctx, 'ErpYearStatement', subjectId);
        // It says what somebody is ill with: the signer's alone, as the certificate is.
        case 'NOI_CERTIFICATE': return assertReadsCertificate(ctx, subjectId);
    }
}

/** The kept bytes, exactly as they were written. Every download goes on record. */
export async function downloadOfficialFile(ctx: RequestContext, fileId: string): Promise<{ readonly name: string; readonly bytes: Buffer }> {
    await assertErpHr(ctx, 'view', 'ErpOfficialFile', fileId);
    const row = isErpRecordId(fileId)
        ? await runInTenantContext(ctx, (db) => db.erpOfficialFile.findFirst({ where: { id: fileId, tenantId: ctx.tenantId }, select: fileSelect }))
        : null;
    if (!row) throw notFound('File not found.', { reason: 'ERP_HR_NOT_FOUND' });
    await assertMayRead(ctx, row.fileSubject as OfficialFileSubject, row.subjectId);
    return runInTenantContext(ctx, async (db) => {
        const { officialFileBase64 } = await db.erpOfficialFile.findFirstOrThrow({ where: { id: row.id, tenantId: ctx.tenantId }, select: { officialFileBase64: true } });
        const bytes = Buffer.from(officialFileBase64, 'base64');
        if (sha256Hex(bytes) !== row.fileSha256) throw new ConflictError('The kept file is not the one that was written. Do not file it.', { reason: 'ERP_OFFICIAL_FILE_ALTERED' });
        await logEvent(db, ctx, {
            action: 'ERP_OFFICIAL_FILE_DOWNLOADED', entityType: 'ErpOfficialFile', entityId: row.id,
            detailsJson: { category: 'access', event: 'erp_official_file_downloaded', bookId: row.bookId, subject: row.fileSubject, subjectId: row.subjectId, layout: row.layoutCode, sha256: row.fileSha256 },
        });
        return { name: row.officialName, bytes };
    });
}
