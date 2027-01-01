/**
 * THE ONLY WRITER of the cut-off tests (Infleqt Audit 7e, part 2):
 * `AuditInventoryCutoffTest` and what the auditor read of each document
 * (`tests/guards/audit-dataset-single-write-seam.test.ts`). A test is added with
 * everything that was in scope, and set aside once; a check is only added, and a
 * correction is the next ordinal. Nothing is deleted.
 *
 * What the client's file holds is read by `AuditInventoryReadRepository`, never here.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { CUTOFF_CHECKS_MAX, CUTOFF_CHECKS_PER_DOCUMENT, CUTOFF_TESTS_PER_AUDIT, type CutoffFlow } from '@/lib/audit-inventory/cutoff';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
type Actor = Pick<RequestContext, 'tenantId' | 'userId'>;

export type StoredCutoffTest = Prisma.AuditInventoryCutoffTestGetPayload<object>;
export type StoredCutoffCheck = Prisma.AuditInventoryCutoffCheckGetPayload<object>;

/** Tests of an audit read at once, those set aside included. */
export const CUTOFF_TESTS_READ = CUTOFF_TESTS_PER_AUDIT * 5;

export interface CutoffTestToAdd {
    auditId: string;
    number: number;
    formulaVersion: number;
    datasetId: string;
    datasetHash: string;
    currency: string | null;
    /** `YYYY-MM-DD`. */
    periodEndOn: string;
    fromOn: string;
    toOn: string;
    countId: string | null;
    inScope: object;
    linesWithoutNumber: number;
    linesWithoutNumberValue: string | null;
    lastDayInFile: string | null;
    warnings: readonly string[];
    commandKey: string;
}

export interface CutoffCheckToAdd {
    testId: string;
    ordinal: number;
    docNo: string;
    flow: CutoffFlow;
    bookedOn: string | null;
    lineCount: number | null;
    bookedValue: string | null;
    wrongValue: string | null;
    severalDocuments: boolean;
    movedOn: string | null;
    notProduced: boolean;
    cutoffNote: string | null;
    commandKey: string;
}

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const dayOrNull = (iso: string | null) => (iso === null ? null : day(iso));

export class AuditInventoryCutoffRepository {
    static async add(db: PrismaTx, ctx: Actor, test: CutoffTestToAdd): Promise<StoredCutoffTest> {
        return db.auditInventoryCutoffTest.create({
            data: {
                tenantId: ctx.tenantId,
                auditId: test.auditId,
                number: test.number,
                formulaVersion: test.formulaVersion,
                datasetId: test.datasetId,
                datasetHash: test.datasetHash,
                currency: test.currency,
                periodEndOn: day(test.periodEndOn),
                fromOn: day(test.fromOn),
                toOn: day(test.toOn),
                countId: test.countId,
                inScope: test.inScope as Prisma.InputJsonObject,
                linesWithoutNumber: test.linesWithoutNumber,
                linesWithoutNumberValue: test.linesWithoutNumberValue,
                lastDayInFile: dayOrNull(test.lastDayInFile),
                warnings: [...test.warnings],
                commandKey: test.commandKey,
                createdByUserId: ctx.userId,
            },
        });
    }

    /** The number of each in its audit, for the way back from a finding or a request (7f). */
    static async numbersOf(db: PrismaTx, ctx: Ctx, testIds: readonly string[]): Promise<Array<{ id: string; number: number }>> {
        if (testIds.length === 0) return [];
        return db.auditInventoryCutoffTest.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...testIds] } }, select: { id: true, number: true }, take: testIds.length });
    }

    static async get(db: PrismaTx, ctx: Ctx, testId: string): Promise<StoredCutoffTest | null> {
        return db.auditInventoryCutoffTest.findFirst({ where: { id: testId, tenantId: ctx.tenantId, audit: { deletedAt: null } } });
    }

    static async findByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredCutoffTest | null> {
        return db.auditInventoryCutoffTest.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } } });
    }

    /** The newest first. */
    static async listForAudit(db: PrismaTx, ctx: Ctx, auditId: string): Promise<StoredCutoffTest[]> {
        return db.auditInventoryCutoffTest.findMany({ where: { tenantId: ctx.tenantId, auditId }, orderBy: { number: 'desc' }, take: CUTOFF_TESTS_READ });
    }

    /** What stands on a dataset: the tests that read it and were not set aside. */
    static async standingOn(db: PrismaTx, ctx: Ctx, datasetId: string): Promise<Array<{ id: string; number: number }>> {
        return db.auditInventoryCutoffTest.findMany({ where: { tenantId: ctx.tenantId, datasetId, setAsideAt: null }, orderBy: { number: 'asc' }, take: CUTOFF_TESTS_READ, select: { id: true, number: true } });
    }

    /** False: somebody set it aside meanwhile. */
    static async setAside(db: PrismaTx, ctx: Actor, testId: string, why: { code: string; note: string | null }): Promise<boolean> {
        const { count } = await db.auditInventoryCutoffTest.updateMany({
            where: { id: testId, tenantId: ctx.tenantId, setAsideAt: null },
            data: { setAsideAt: new Date(), setAsideByUserId: ctx.userId, setAsideCode: why.code, setAsideNote: why.note },
        });
        return count === 1;
    }

    // ─── What the auditor read ───

    /** Every check of a test, in the order recorded: the last of a document counts. One more than the most says there are too many. */
    static async checks(db: PrismaTx, ctx: Ctx, testId: string): Promise<StoredCutoffCheck[]> {
        return db.auditInventoryCutoffCheck.findMany({ where: { tenantId: ctx.tenantId, testId }, orderBy: [{ recordedAt: 'asc' }, { ordinal: 'asc' }, { id: 'asc' }], take: CUTOFF_CHECKS_MAX + 1 });
    }

    /** The checks of one document, oldest first. */
    static async checksOf(db: PrismaTx, ctx: Ctx, testId: string, document: { docNo: string; flow: CutoffFlow; bookedOn: string | null }): Promise<StoredCutoffCheck[]> {
        return db.auditInventoryCutoffCheck.findMany({
            where: { tenantId: ctx.tenantId, testId, docNo: document.docNo, flow: document.flow, bookedOn: dayOrNull(document.bookedOn) },
            orderBy: { ordinal: 'asc' },
            take: CUTOFF_CHECKS_PER_DOCUMENT + 1,
        });
    }

    /** The checks of these documents of a page, oldest first. */
    static async checksOfNumbers(db: PrismaTx, ctx: Ctx, testId: string, docNos: readonly string[]): Promise<StoredCutoffCheck[]> {
        if (docNos.length === 0) return [];
        return db.auditInventoryCutoffCheck.findMany({
            where: { tenantId: ctx.tenantId, testId, docNo: { in: [...docNos] } },
            orderBy: [{ recordedAt: 'asc' }, { ordinal: 'asc' }, { id: 'asc' }],
            take: docNos.length * 2 * CUTOFF_CHECKS_PER_DOCUMENT,
        });
    }

    static async checkByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredCutoffCheck | null> {
        return db.auditInventoryCutoffCheck.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } } });
    }

    static async addCheck(db: PrismaTx, ctx: Actor, check: CutoffCheckToAdd): Promise<StoredCutoffCheck> {
        return db.auditInventoryCutoffCheck.create({
            data: {
                tenantId: ctx.tenantId,
                testId: check.testId,
                ordinal: check.ordinal,
                docNo: check.docNo,
                flow: check.flow,
                bookedOn: dayOrNull(check.bookedOn),
                lineCount: check.lineCount,
                bookedValue: check.bookedValue,
                wrongValue: check.wrongValue,
                severalDocuments: check.severalDocuments,
                movedOn: dayOrNull(check.movedOn),
                notProduced: check.notProduced,
                cutoffNote: check.cutoffNote,
                commandKey: check.commandKey,
                recordedByUserId: ctx.userId,
            },
        });
    }
}
