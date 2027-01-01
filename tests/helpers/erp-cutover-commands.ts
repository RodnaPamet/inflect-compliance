/**
 * Everything P27 lets somebody ask, in one table (Inflect Business P27.H), for
 * a review that puts the same question to all of it: another workspace's ids,
 * a caller who is no person, a workspace without ERP. `erp-cutover-review`
 * holds the table against the source, so a new command is a new line here.
 */
import type { PrismaClient } from '@prisma/client';
import { cutoverCommand, RESTORE_SIGN_OFF } from './erp-cutover-path';
import { rawRows } from './erp-raw-rows';
import type { RequestContext } from '@/app-layer/types';
import { activateErpArea, returnErpArea } from '@/app-layer/usecases/erp/cutover/activation';
import { getErpAuthorityCheck } from '@/app-layer/usecases/erp/cutover/authority-check';
import { answerErpCutoverItem, refreshErpCutoverChecklist } from '@/app-layer/usecases/erp/cutover/checklist';
import { abandonErpCutover, abandonErpCutoverArea, closeErpCutover, planErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';
import { listErpDrills, recordErpDrill, reviewErpDrill } from '@/app-layer/usecases/erp/cutover/drills';
import { freezeErpCutover, unfreezeErpCutover } from '@/app-layer/usecases/erp/cutover/freeze';
import { listErpLostEffects, recordErpLostEffect, settleErpLostEffect } from '@/app-layer/usecases/erp/cutover/lost-effects';
import { readErpLostDocument } from '@/app-layer/usecases/erp/cutover/lost-document';
import { listErpSettleChoices } from '@/app-layer/usecases/erp/cutover/settle-choices';
import { acceptErpMigrationPack, readErpMigrationReading } from '@/app-layer/usecases/erp/cutover/migration-accept';
import { loadErpMigrationPart, prepareErpMigrationStockCosts, setAsideErpMigrationRow } from '@/app-layer/usecases/erp/cutover/migration-load';
import {
    createErpMigrationPack, getErpMigrationPack, listErpMigrationPacks, listErpMigrationRows, previewErpMigrationManifest, signErpMigrationPack, stageErpMigrationRows, withdrawErpMigrationPack,
} from '@/app-layer/usecases/erp/cutover/migration-packs';
import { refreshErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-refresh';
import { getErpParallelCertificate, listErpParallelCertificates, signOffErpParallelRun, takeErpParallelCertificate } from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import { explainErpParallelVariance, recordErpParallelCheck } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import { abandonErpParallelRun, getErpParallelRun, listErpParallelRuns, openErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { recoverErpSalesDocument, voidErpNumberTakenAfterRestore } from '@/app-layer/usecases/erp/cutover/recover-document';
import { markErpRehearsal, readErpRehearsal } from '@/app-layer/usecases/erp/cutover/rehearsal';
import { signErpCutover } from '@/app-layer/usecases/erp/cutover/signatures';
import { listUnsettledErpEffects } from '@/app-layer/usecases/erp/cutover/unsettled-effects';
import { getErpCutover, listErpCutovers } from '@/app-layer/usecases/erp/cutover/views';
import { releaseErpRestoreHold, runErpRestoreChecks } from '@/app-layer/usecases/erp/restore-checks';
import { readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';
import { PARALLEL_CERTIFICATE_CONTRACT, PARALLEL_CHECK_KINDS, parallelScope } from '@/lib/erp/cutover/parallel';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { canonicalJson } from '@/lib/canonical-json';
import { keyedChangeDigest } from '@/lib/security/encryption';

const hash = 'a'.repeat(64);
const DAY = new Date('2026-06-01T00:00:00.000Z');

/** What a command is asked about: one record of each kind, of one book. */
export interface MoveIds {
    book: string; taxpayerId: string; pack: string; row: string; run: string; variance: string; drill: string; cutover: string; item: string; effect: string;
}

/** One record of every kind a move to ERP makes, as rows: who may reach them is the question, not how they came to be. */
export async function seedMove(prisma: PrismaClient, tenantId: string, userId: string, book: { id: string; taxpayerId: string }, cutoverNo = 1): Promise<MoveIds> {
    const T = { tenantId, bookId: book.id };
    const [pack] = await rawRows(prisma, [['ErpMigrationPack', { ...T, packNo: 900 + cutoverNo, contract: 'inflect-erp-migration/1', sourceCurrency: 'EUR', packStatus: 'STAGING' }]]);
    const [part] = await rawRows(prisma, [['ErpMigrationPart', { ...T, packId: pack, rowKind: 'CUSTOMERS' }]]);
    const [row] = await rawRows(prisma, [['ErpMigrationRow', { ...T, partId: part, rowKind: 'CUSTOMERS', rowHash: hash, sourceId: 'C1', migrationContent: '{"legalName":"Buyer","countryCode":"BG"}' }]]);
    const period = await prisma.erpFiscalPeriod.findFirst({ where: { ...T, periodCode: '2026-05' }, select: { id: true } });
    const [run] = await rawRows(prisma, [['ErpParallelRun', { ...T, ...(period ? { periodId: period.id } : {}), periodCode: '2026-05', formerSystemLabel: 'Former', openedByUserId: userId }]]);
    const [check] = await rawRows(prisma, [['ErpParallelCheck', { ...T, runId: run, checkKind: 'SALES', checkResult: 'DIFFERS', contentHash: hash, recordedByUserId: userId }]]);
    const [variance] = await rawRows(prisma, [['ErpParallelVariance', { tenantId, runId: run, checkId: check, lineCode: 'NET', formerAmount: '100', erpAmount: '101', differenceAmount: '1' }]]);
    const [drill, cutover] = await rawRows(prisma, [
        ['ErpCutoverDrill', { ...T, drillKind: 'RESTORE', drillOutcome: 'PASSED', recordedByUserId: userId, evidenceReference: 'DRILL-1' }],
        ['ErpCutover', { ...T, cutoverNo: 900 + cutoverNo, cutoverDay: DAY, createdByUserId: userId }],
    ]);
    const [, item, effect] = await rawRows(prisma, [
        ['ErpCutoverDomain', { ...T, cutoverId: cutover, domain: 'SALES' }],
        ['ErpCutoverItem', { ...T, cutoverId: cutover, itemCode: 'BACKUP_RUNNING' }],
        ['ErpLostEffect', { ...T, holdId: `hold-${tenantId}`, effectKind: 'SALES_DOCUMENT', effectReference: `doc-${book.id}`, documentNumber: 41, happenedOn: DAY }],
    ]);
    return { book: book.id, taxpayerId: book.taxpayerId, pack, row, run, variance, drill, cutover, item, effect };
}

/** A certificate that checks out, of the company with this number. */
function certificateOf(taxpayerId: string) {
    const scope = parallelScope({ payroll: false, stock: false, vat: false });
    const certificate = {
        contract: PARALLEL_CERTIFICATE_CONTRACT, runId: 'reviewrun01', periodCode: '2026-05', taxpayerDigest: keyedChangeDigest('erp-parallel-taxpayer/1', taxpayerId), scope,
        notInScope: PARALLEL_CHECK_KINDS.filter((k) => !scope.includes(k)), checks: scope.map((checkKind) => ({ checkKind, revision: 1, checkResult: 'MATCHES', linesCompared: 1, contentHash: hash, causes: {} })),
        closeRevision: 1, closeFrozenHash: hash, approvedAlone: false, signedAt: '2026-06-01T08:00:00.000Z',
    };
    return { certificate, certificateHash: contentHashOf(certificate), seal: keyedChangeDigest('erp-parallel-certificate/1', canonicalJson(certificate)) };
}

type Ask = (ctx: RequestContext, i: MoveIds) => Promise<unknown>;
const v1 = { expectedVersion: 1 };

/** What a person does: each names a record, and everybody else is refused. */
export const MOVE_ACTS: Record<string, Ask> = {
    createErpMigrationPack: (ctx, i) => createErpMigrationPack(ctx, i.book, { commandId: cutoverCommand(), sourceLabel: 'Former', sourceExportedAt: '2026-05-31T18:00:00.000Z', cutoverDay: '2026-06-01', sourceCurrency: 'EUR' }),
    stageErpMigrationRows: (ctx, i) => stageErpMigrationRows(ctx, i.pack, { rowKind: 'CUSTOMERS', fromLine: 1, rows: [{ sourceId: 'C9', content: { legalName: 'Buyer', countryCode: 'BG' } }] }),
    signErpMigrationPack: (ctx, i) => signErpMigrationPack(ctx, i.pack, { ...v1, manifestHash: hash }),
    withdrawErpMigrationPack: (ctx, i) => withdrawErpMigrationPack(ctx, i.pack, { ...v1, withdrawnCode: 'ROWS_WRONG' }),
    loadErpMigrationPart: (ctx, i) => loadErpMigrationPart(ctx, i.pack, { rowKind: 'CUSTOMERS' }),
    prepareErpMigrationStockCosts: (ctx, i) => prepareErpMigrationStockCosts(ctx, i.pack),
    setAsideErpMigrationRow: (ctx, i) => setAsideErpMigrationRow(ctx, i.pack, i.row, { code: 'NOT_NEEDED' }),
    refreshErpMigrationPack: (ctx, i) => refreshErpMigrationPack(ctx, i.pack),
    acceptErpMigrationPack: (ctx, i) => acceptErpMigrationPack(ctx, i.pack, v1),
    openErpParallelRun: (ctx, i) => openErpParallelRun(ctx, { bookId: i.book, periodCode: '2026-05', formerSystemLabel: 'Former', commandId: cutoverCommand() }),
    recordErpParallelCheck: (ctx, i) => recordErpParallelCheck(ctx, i.run, { checkKind: 'CLOSE', former: ['CLOSING.DEBIT', 'CLOSING.CREDIT', 'RESULT_BEFORE_TAX'].map((lineCode) => ({ lineCode, figure: '1.00' })), evidenceReference: 'F-1' }),
    explainErpParallelVariance: (ctx, i) => explainErpParallelVariance(ctx, i.variance, { ...v1, causeCode: 'TIMING', evidenceReference: 'F-1' }),
    signOffErpParallelRun: (ctx, i) => signOffErpParallelRun(ctx, i.run, v1),
    abandonErpParallelRun: (ctx, i) => abandonErpParallelRun(ctx, i.run, { ...v1, abandonCode: 'WRONG_MONTH' }),
    takeErpParallelCertificate: (ctx, i) => takeErpParallelCertificate(ctx, i.book, certificateOf(i.taxpayerId)),
    recordErpDrill: (ctx, i) => recordErpDrill(ctx, { bookId: i.book, drillKind: 'RESTORE', outcome: 'PASSED', startedAt: '2026-06-01T08:00:00.000Z', finishedAt: '2026-06-01T09:00:00.000Z', measures: { ROWS: 1 }, evidenceReference: 'D-1', commandId: cutoverCommand() }),
    reviewErpDrill: (ctx, i) => reviewErpDrill(ctx, i.drill, { ...v1, decision: 'CONFIRMED' }),
    planErpCutover: (ctx, i) => planErpCutover(ctx, i.book, { cutoverDay: '2026-06-01', areas: ['STOCK'], formerSystemLabel: null, withCrm: false, commandId: cutoverCommand() }),
    refreshErpCutoverChecklist: (ctx, i) => refreshErpCutoverChecklist(ctx, i.cutover),
    answerErpCutoverItem: (ctx, i) => answerErpCutoverItem(ctx, i.cutover, i.item, { ...v1, answer: 'DONE', evidenceReference: 'A-1' }),
    freezeErpCutover: (ctx, i) => freezeErpCutover(ctx, i.cutover, v1),
    unfreezeErpCutover: (ctx, i) => unfreezeErpCutover(ctx, i.cutover, v1),
    signErpCutover: (ctx, i) => signErpCutover(ctx, i.cutover, { capacity: 'OWNER', freezeHash: hash }),
    activateErpArea: (ctx, i) => activateErpArea(ctx, i.cutover, { ...v1, area: 'SALES' }),
    returnErpArea: (ctx, i) => returnErpArea(ctx, i.cutover, { ...v1, area: 'SALES', returnedCode: 'FIGURES_WRONG' }),
    closeErpCutover: (ctx, i) => closeErpCutover(ctx, i.cutover, v1),
    abandonErpCutoverArea: (ctx, i) => abandonErpCutoverArea(ctx, i.cutover, { ...v1, area: 'SALES', abandonCode: 'POSTPONED' }),
    abandonErpCutover: (ctx, i) => abandonErpCutover(ctx, i.cutover, { ...v1, abandonCode: 'POSTPONED' }),
    settleErpLostEffect: (ctx, i) => settleErpLostEffect(ctx, i.effect, { ...v1, settlement: 'CONFIRMED_ABSENT', evidenceReference: 'E-1' }),
    recoverErpSalesDocument: (ctx, i) => recoverErpSalesDocument(ctx, i.effect, { ...v1, posting: { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' } }),
    voidErpNumberTakenAfterRestore: (ctx, i) => voidErpNumberTakenAfterRestore(ctx, i.effect, v1),
    recordErpLostEffect: (ctx, i) => recordErpLostEffect(ctx, { kind: 'FILING', bookId: i.book, reference: 'attempt-9', sourceReference: 'obligation-9', day: '2026-06-01' }),
};

/** What a person does to the whole workspace: no record is named, so only who asks matters. */
export const MOVE_WORKSPACE_ACTS: Record<string, Ask> = {
    markErpRehearsal: (ctx) => markErpRehearsal(ctx),
    runErpRestoreChecks: (ctx) => runErpRestoreChecks(ctx),
    releaseErpRestoreHold: (ctx) => releaseErpRestoreHold(ctx, { ...v1, ...RESTORE_SIGN_OFF }, { republish: async () => ({ queued: 0, failed: 0 }) }),
};

/** What is read of one record. */
export const MOVE_READS: Record<string, Ask> = {
    getErpMigrationPack: (ctx, i) => getErpMigrationPack(ctx, i.pack),
    previewErpMigrationManifest: (ctx, i) => previewErpMigrationManifest(ctx, i.pack),
    listErpMigrationRows: (ctx, i) => listErpMigrationRows(ctx, i.pack, { rowKind: 'CUSTOMERS' }),
    readErpMigrationReading: (ctx, i) => readErpMigrationReading(ctx, i.pack),
    getErpParallelRun: (ctx, i) => getErpParallelRun(ctx, i.run),
    getErpParallelCertificate: (ctx, i) => getErpParallelCertificate(ctx, i.run),
    getErpCutover: (ctx, i) => getErpCutover(ctx, i.cutover),
    getErpAuthorityCheck: (ctx, i) => getErpAuthorityCheck(ctx, i.book),
    readErpLostDocument: (ctx, i) => readErpLostDocument(ctx, i.effect),
    listErpSettleChoices: (ctx, i) => listErpSettleChoices(ctx, i.effect),
};
/** What is read of a book or the workspace, as a list or a standing. */
export const MOVE_LISTS: Record<string, Ask> = {
    listErpMigrationPacks: (ctx, i) => listErpMigrationPacks(ctx, i.book),
    listErpParallelRuns: (ctx, i) => listErpParallelRuns(ctx, { bookId: i.book }),
    listErpParallelCertificates: (ctx, i) => listErpParallelCertificates(ctx, { bookId: i.book }),
    listErpDrills: (ctx, i) => listErpDrills(ctx, { bookId: i.book }),
    listErpCutovers: (ctx, i) => listErpCutovers(ctx, { bookId: i.book }),
    listUnsettledErpEffects: (ctx, i) => listUnsettledErpEffects(ctx, { bookId: i.book }),
    listErpLostEffects: (ctx) => listErpLostEffects(ctx, {}),
    readErpRehearsal: (ctx) => readErpRehearsal(ctx),
    readErpRestoreStanding: (ctx) => readErpRestoreStanding(ctx),
};
