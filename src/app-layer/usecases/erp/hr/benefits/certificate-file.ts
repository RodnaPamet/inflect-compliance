/**
 * НОИ's own file of an approved certificate (Inflect Business P32.1), for the
 * one person a live mandate names: it says what somebody is ill with. They
 * take it to НОИ's portal, check it there without a signature when they want
 * to, sign it and file it. Nothing is sent from here.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import { dayAsDate } from '@/lib/erp/books';
import type { CertificateFileState } from '@/lib/erp/benefits/wire';
import { isPreparedAnew } from '@/lib/erp/benefits/certificates';
import { checkNoiCertificate, noiFileName, writeNoiCertificate } from '@/lib/erp/official/noi-certificates';
import { addCalendarDays } from '@/lib/working-days';
import { employerDetailInTx } from '../declarations/details';
import { keepOfficialFileInTx, missingForFile, officialFilesInTx, type OfficialFileView } from '../official-files';
import { todayIn } from '../records';
import type { CertificateRow } from './certificate-records';
import { readWhole, sourceMovedInTx } from './certificates';
import { assertPreparedAnew, type StoredCertificate } from './sources';

/** Raise it when the file states the same certificate another way. */
const WRITER = 'noi-pril/1';
/** НОИ counts files by the day in Bulgaria, wherever the work is done. */
const ZONE = 'Europe/Sofia';

const timeIn = (now: Date): string => new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(now);

/** The instant a day begins in Bulgaria: two or three hours before it does in UTC. */
function startOf(day: string): Date {
    const utc = dayAsDate(day);
    return [2, 3].map((h) => new Date(utc.getTime() - h * 3_600_000)).find((at) => todayIn(ZONE, at) === day && timeIn(at) === '00:00:00') ?? utc;
}

/** The layout's files of one day, for the number in the next one's name. */
async function nextNumberInTx(db: PrismaTx, tenantId: string, bookId: string, layoutCode: string, day: string): Promise<number> {
    const count = await db.erpOfficialFile.count({ where: { tenantId, bookId, layoutCode, producedAt: { gte: startOf(day), lt: startOf(addCalendarDays(day, 1)) } } });
    return count + 1;
}

const layoutOf = (c: CertificateRow) => (c.annex === 'ANNEX_9' ? 'NOI_ANNEX_9' : 'NOI_ANNEX_10');

/** What stands between this certificate and its file, with the files already written. Signer only, and on record. */
export async function readNoiCertificateFile(ctx: RequestContext, certificateId: string, now: Date = new Date()): Promise<CertificateFileState> {
    return readWhole(ctx, certificateId, 'ERP_NOI_CERTIFICATE_READ', now, async (c, { content }, db) => {
        const files = await officialFilesInTx(db, ctx.tenantId, 'NOI_CERTIFICATE', c.id);
        if (!isPreparedAnew(content)) return { files, missing: [], problems: [], preparedBefore: true };
        const { filing } = await employerDetailInTx(db, ctx.tenantId, c.bookId);
        return { files, ...checkNoiCertificate({ content, employer: filing }), preparedBefore: false };
    });
}

/** Write the file of an approved certificate, or find the one it gave before. */
export async function writeNoiCertificateFile(ctx: RequestContext, certificateId: string, now: Date = new Date()): Promise<OfficialFileView> {
    return readWhole(ctx, certificateId, 'ERP_NOI_CERTIFICATE_READ', now, (c, stored, db) => writeInTx(db, ctx, c, stored, now), 'WRITE');
}

async function writeInTx(db: PrismaTx, ctx: RequestContext, c: CertificateRow, { content }: StoredCertificate, now: Date): Promise<OfficialFileView> {
    if (c.certificateStatus !== 'APPROVED' || c.decidedAt === null) throw new ConflictError('Only an approved certificate is filed.', { reason: 'ERP_BENEFIT_NOT_APPROVED' });
    assertPreparedAnew(content);
    // What НОИ has answered is what was filed: its file is the one already kept.
    if (c.certificateResult !== 'PENDING') throw new ConflictError('НОИ has answered this certificate. No other file is written for it.', { reason: 'ERP_BENEFIT_ANSWERED' });
    if (await sourceMovedInTx(db, ctx, c)) {
        throw new ConflictError('The records behind this certificate changed after it was prepared. Discard it and prepare it again.', { reason: 'ERP_BENEFIT_SOURCE_CHANGED' });
    }
    const { filing } = await employerDetailInTx(db, ctx.tenantId, c.bookId);
    const { missing, problems } = checkNoiCertificate({ content, employer: filing });
    if (missing.length > 0) throw missingForFile(missing);
    const layout = layoutOf(c);
    const day = todayIn(ZONE, now);
    // One at a time for the book, so two files of one day never take one number.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`erp-noi-files:${c.bookId}`}))`;
    return keepOfficialFileInTx(db, ctx, {
        bookId: c.bookId, subject: 'NOI_CERTIFICATE', subjectId: c.id, layout, writerCode: WRITER,
        name: noiFileName(c.annex, day, await nextNumberInTx(db, ctx.tenantId, c.bookId, layout, day)), content: { certificate: c.contentHash, recordCode: c.recordCode, employer: filing },
        write: () => (problems.length > 0 ? { problems } : {
            xml: writeNoiCertificate({ content, recordCode: c.recordCode, employer: filing, certifiedOn: todayIn(ZONE, c.decidedAt as Date) }, { day, time: timeIn(now) }),
        }),
    });
}
