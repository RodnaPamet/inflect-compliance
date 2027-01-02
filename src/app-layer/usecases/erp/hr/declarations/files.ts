/**
 * Declarations 1 and 6 as files НАП's own program reads (Inflect Business
 * P32.2). Only what two people approved is written, and nothing is sent: a
 * person loads the file into НАП's program, signs there and uploads it.
 */
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import type { D1Record, RecordCode } from '@/lib/erp/declarations/contract';
import { SOFTWARE_MAKER_ID } from '@/lib/erp/official/maker';
import { D1_FILE_NAME, D6_FILE_NAME, writeDeclaration1, writeDeclaration6 } from '@/lib/erp/official/nap-declarations';
import { keepOfficialFileInTx, missingForFile, type OfficialFileView } from '../official-files';
import { assertPayrollPrepare } from '../payroll/gate';
import { PAY_RUN_TX } from '../payroll/runs';
import { assertContentIntactInTx, readDeclarationInTx } from './declarations';
import { employerDetailInTx } from './details';
import { columnOf } from './views';

export type DeclarationForm = 'D1' | 'D6';
const WRITER = { D1: 'nap-d1/1', D6: 'nap-d6/1' } as const;
const nothingToWrite = () => new ConflictError('This declaration holds nothing for that form.', { reason: 'ERP_DECLARATION_FORM_EMPTY' });

export async function writeDeclarationFile(ctx: RequestContext, declarationId: string, form: DeclarationForm): Promise<OfficialFileView> {
    await assertPayrollPrepare(ctx, 'ErpDeclaration', declarationId);
    return runInTenantContext(ctx, async (db) => {
        const d = await readDeclarationInTx(db, ctx, declarationId);
        if (d.declarationStatus !== 'APPROVED') throw new ConflictError('Only an approved declaration is filed.', { reason: 'ERP_DECLARATION_NOT_APPROVED' });
        if (d.settledOutcome !== null) {
            throw new ConflictError('The authority has answered this declaration. Its file stays as it was; a change is a new declaration.', { reason: 'ERP_DECLARATION_ANSWERED' });
        }
        await assertContentIntactInTx(db, ctx.tenantId, { id: d.id });
        const where = { tenantId: ctx.tenantId, declarationId: d.id };
        const file = { bookId: d.bookId, subject: 'DECLARATION' as const, subjectId: d.id, writerCode: WRITER[form] };
        if (form === 'D1') {
            const rows = await db.erpDeclarationRecord.findMany({ where, orderBy: { recordPosition: 'asc' }, take: 20_000, select: { employmentId: true, recordCode: true, recordPayload: true } });
            if (rows.length === 0) throw nothingToWrite();
            const entries = rows.map((r) => ({ recordCode: r.recordCode as RecordCode, record: JSON.parse(r.recordPayload) as D1Record }));
            const numbers = new Map((await db.erpEmployment.findMany({
                where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.employmentId) } }, select: { id: true, employmentNumber: true }, take: rows.length,
            })).map((e) => [e.id, e.employmentNumber]));
            return keepOfficialFileInTx(db, ctx, {
                ...file, layout: 'NAP_D1', name: D1_FILE_NAME, content: { declaration: d.contentHash, maker: SOFTWARE_MAKER_ID },
                write: () => {
                    const made = writeDeclaration1(entries, SOFTWARE_MAKER_ID);
                    return made.ok ? made : { problems: made.problems.map((p) => ({ field: String(p.item), code: p.code, about: numbers.get(rows[p.record - 1].employmentId) })) };
                },
            });
        }
        const columns = (await db.erpDeclarationColumn.findMany({ where, orderBy: { columnPosition: 'asc' }, take: 4 })).map(columnOf);
        if (columns.length === 0) throw nothingToWrite();
        const book = await db.erpBook.findFirstOrThrow({ where: { id: d.bookId, tenantId: ctx.tenantId }, select: { taxpayerId: true, entityLabel: true } });
        if (!book.taxpayerId) throw missingForFile(['taxpayerId']);
        const { filing } = await employerDetailInTx(db, ctx.tenantId, d.bookId);
        const filer = { employerId: book.taxpayerId, title: book.entityLabel, email: filing?.email || null, phone: filing?.phone || null };
        return keepOfficialFileInTx(db, ctx, {
            ...file, layout: 'NAP_D6', name: D6_FILE_NAME, content: { declaration: d.contentHash, filer },
            write: () => {
                const made = writeDeclaration6(filer, columns);
                return made.ok ? made : { problems: made.problems.map((p) => ({ field: String(p.item), code: p.code })) };
            },
        });
    }, PAY_RUN_TX);
}
