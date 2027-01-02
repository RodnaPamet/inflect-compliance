/**
 * An approved register record as НАП's own file (Inflect Business P32.2). A
 * person takes it to НАП's portal, signs and files it there; nothing is sent,
 * and a file is no proof that anything was received.
 *
 * A record past its term is entered only on a labour inspectorate's
 * prescription in force (чл. 62, ал. 4 КТ), so its file waits for the
 * prescription's number and day.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { RegisterRecord } from '@/lib/erp/hr/register-record';
import type { RegisterFileState } from '@/lib/erp/hr/wire';
import { checkEmploymentRecord, employmentFileName, writeEmploymentRecord } from '@/lib/erp/official/nap-employment';
import { keepOfficialFileInTx, missingForFile, type OfficialFileView } from './official-files';
import { assertNotOwnRecord, ownEmployeeIdsInTx } from './own';
import { assertErpHr, assertPayrollView, holdsHrKey } from './policy';
import { todayIn } from './records';
import { assertUpToDate, readEvent, readRow, type EventRow, type Row } from './register-build';

/** Raise it when the file states the same record another way. */
const WRITER = 'nap-etz/1';
/** Approved and not yet answered by the register. A later status has its file already, or needs none. */
const FILED_FROM: readonly Row['status'][] = ['APPROVED', 'READY'];

const OBSTACLES: Readonly<Record<NonNullable<RegisterFileState['obstacle']>, () => ConflictError>> = {
    RECORD_OLD: () =>
        new ConflictError('This record was prepared before files could be written. File it by hand, or cancel it and prepare another.', { reason: 'ERP_REGISTER_RECORD_OLD' }),
    PRIOR_UNKNOWN: () =>
        new ConflictError('The record this one corrects was filed without these codes, so what the register holds is not known here. File the correction by hand.', {
            reason: 'ERP_REGISTER_PRIOR_UNKNOWN',
        }),
    LATER_RECORDS_STAND: () =>
        new ConflictError('The register deletes a contract only after the records of its changes and of its end. Delete those at the register first.', {
            reason: 'ERP_REGISTER_LATER_RECORDS_STAND',
        }),
};

/**
 * A correction of a mistake has no term in the rules; every other record does,
 * one about something new included. But a filed contract is deleted, and the
 * day it was signed changed, after the contract's own term only once an
 * inspectorate established the mistake (чл. 13, ал. 2 и 3 of the ordinance).
 */
function isLate(e: EventRow, s: Row, record: Partial<RegisterRecord>, replaces: boolean, now: Date): boolean {
    const today = todayIn(e.employment.timeZone, now);
    const hasTerm = s.submissionKind !== 'CORRECTION' || Boolean(record.facts?.details.because);
    return (hasTerm && today > dateAsDay(s.submitBy)) || (replaces && e.eventKind === 'HIRE' && today > e.submitBy);
}

/** Where a record stands against its file. The caller may read the record. */
export async function registerFileStateInTx(db: PrismaTx, ctx: RequestContext, e: EventRow, s: Row): Promise<RegisterFileState> {
    const record = JSON.parse(s.registerPayload) as RegisterRecord;
    const { obstacle, missing, problems, replaces } = checkEmploymentRecord(record);
    const later = obstacle === null && replaces && e.eventKind === 'HIRE'
        && (await db.erpEmploymentSubmission.count({ where: { tenantId: ctx.tenantId, employmentId: s.employmentId, status: 'ACCEPTED', eventId: { not: e.id } } })) > 0;
    const named = { RECORD_WITHOUT_FACTS: 'RECORD_OLD', FILED_RECORD_UNKNOWN: 'PRIOR_UNKNOWN' } as const;
    return {
        missing, problems, replaces,
        obstacle: obstacle ? named[obstacle] : later ? 'LATER_RECORDS_STAND' : null,
        late: isLate(e, s, record, replaces, new Date()),
        prescribed: e.prescriptionNumber !== null,
        canWrite: FILED_FROM.includes(s.status) && holdsHrKey(ctx, 'manage') && !(await ownEmployeeIdsInTx(db, ctx)).has(e.employment.employeeId),
    };
}

/** Write the file of an approved record, or find the one it gave before. */
export async function writeRegisterFile(ctx: RequestContext, submissionId: string): Promise<OfficialFileView> {
    await assertErpHr(ctx, 'manage', 'ErpEmploymentSubmission', submissionId);
    await assertPayrollView(ctx, 'ErpEmploymentSubmission', submissionId);
    await assertNotOwnRecord(ctx, 'submission', submissionId);
    return runInTenantContext(ctx, async (db) => {
        const s = await readRow(db, ctx, submissionId);
        const e = await readEvent(db, ctx, s.eventId);
        if (!FILED_FROM.includes(s.status)) {
            throw new ConflictError('A file is written only from an approved record the register has not answered yet.', { reason: 'ERP_REGISTER_RECORD_NOT_APPROVED' });
        }
        await assertUpToDate(db, ctx.tenantId, e, s);
        const state = await registerFileStateInTx(db, ctx, e, s);
        if (state.obstacle) throw OBSTACLES[state.obstacle]();
        if (state.missing.length > 0) throw missingForFile(state.missing);
        if (state.late && !state.prescribed) {
            throw new ConflictError('The term has passed. The register enters this record only on a prescription of the labour inspectorate in force: record its number and day first.', {
                reason: 'ERP_REGISTER_PRESCRIPTION_REQUIRED',
            });
        }
        const record = JSON.parse(s.registerPayload) as RegisterRecord;
        return keepOfficialFileInTx(db, ctx, {
            bookId: e.employment.bookId, subject: 'EMPLOYMENT_RECORD', subjectId: s.id, layout: 'NAP_EMPLOYMENT_RECORD', writerCode: WRITER,
            name: employmentFileName(record.employer.taxpayerId), content: { record: s.payloadHash },
            write: () => (state.problems.length > 0 ? { problems: state.problems } : { xml: writeEmploymentRecord(record) }),
        });
    });
}
