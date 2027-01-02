/**
 * P27 — WHAT IS FILED ASKS WHO THE WRITER IS (Inflect Business), against the
 * real database with row-level security live: tax packages, filing packets,
 * their hand-offs, the official files and the publication package.
 *
 * Each act is refused while the former system still files for the company and
 * while its filings are frozen, and what leaves is refused in a rehearsal too.
 * What was already handed off answers the same after the area went back, and
 * recording what the tax office said is never refused. Nothing here is sent: the
 * packet's content is a stand-in tested with its own service.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { effectGate, refusalOf } from '../helpers/erp-cutover-guard';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { duringRawRow } from '../helpers/erp-raw-rows';
import { command, sha, statementsFixture } from '../helpers/erp-statements-fixture';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { activateNapAuthority, createErpFiling, handOffErpFiling, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import type { FilingPacketService } from '@/app-layer/usecases/erp/filing/packet-service';
import { approveErpFilingPacket, readErpFilingFile, submitErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { prepareErpPublicationPackage, recordErpPublicationFiled } from '@/app-layer/usecases/erp/statements/publication';
import { recordErpStatementSignature } from '@/app-layer/usecases/erp/statements/signatures';
import { approveErpTaxPackage, readErpTaxFile, submitErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';
import type { ErpPacketService } from '@/lib/erp/filing/contract';

const mockServiceOf = (service: ErpPacketService): FilingPacketService => ({
    service,
    rulesOf: () => ({ version: 'stand-in/1', hash: 'c'.repeat(64) }),
    readSourceHash: async () => 'b'.repeat(64),
    buildStep: async (_db, _ctx, _book, { periodLabel }) => ({
        done: true, parts: [{ partKind: 'SAFT_XML', partNo: 1, bytes: Buffer.from(periodLabel), recordCount: 1 }], content: { periodLabel }, findings: [], contributorUserIds: [],
    }),
    correctionBasis: () => 'STATUTORY_CORRECTION',
    handoffRefusal: () => null,
    fileOf: (book, periodLabel) => ({ fileName: `${book.taxpayerId}_${periodLabel}.xml`, contentType: 'application/xml' }),
});
jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: (s: ErpPacketService) => mockServiceOf(s) }));
jest.mock('@/app-layer/usecases/erp/filing/transport', () => ({ approvedTransportFor: () => null }));
jest.mock('@/lib/erp/filing/brake', () => ({ ...jest.requireActual('@/lib/erp/filing/brake'), ERP_FILING_DISPATCH_ACTIVE: true }));
jest.mock('@/lib/erp/statements/publication-brake', () => ({ ERP_PUBLICATION_ACTIVE: true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcgf', { explicitT1: true });
const t = taxWorld(prisma, w);
const f = filingWorld(prisma, w, t);
const s = statementsFixture(prisma, w);
const PERIOD = '2026-01';

let book: TaxBook;
let gate: ReturnType<typeof effectGate>;
const gateOf = (bookId: string) => effectGate(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
const dayFromNow = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function authorityFor(services: string[]) {
    const { authority, activationCode } = await requestNapAuthority(await t.as('owner'), {
        taxpayerId: book.taxpayerId, representativeRef: 'REP-1', services, credentialKind: 'KEP', secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: dayFromNow(-1), validTo: dayFromNow(30),
    } as Parameters<typeof requestNapAuthority>[1]);
    return activateNapAuthority(await t.as('controller'), authority.id, { activationCode, expectedVersion: 1 });
}

beforeAll(async () => {
    await w.setUp();
    book = await t.openTaxBook('CGF', '200000919', [PERIOD]);
    gate = gateOf(book.bookId);
});
afterAll(async () => {
    const q = { where: { tenantId: { in: w.tenants } } };
    await prisma.erpPublicationPackage.deleteMany(q);
    await prisma.erpStatementSignature.deleteMany(q);
    await prisma.erpStatementSet.deleteMany(q);
    await prisma.erpReportingProfile.deleteMany(q);
    await prisma.erpCloseRun.deleteMany(q);
    await w.tearDown(f.tables());
    await prisma.$disconnect();
});

it('approves a tax package, serves its files and hands its filing off only where ERP files', async () => {
    const [clerk, controller, owner] = [await t.as('clerk'), await t.as('controller'), await t.as('owner')];
    const draft = await t.generate(book, 'VAT_RETURN', PERIOD);
    const sent = await submitErpTaxPackage(clerk, draft.id, { expectedVersion: draft.version });
    const approval = { expectedVersion: sent.version };
    const done = await gate.refusesUntilNative('FILINGS', 'ISSUE', () => approveErpTaxPackage(controller, draft.id, approval));
    expect(done.packageStatus).toBe('APPROVED');

    const kind = done.files[0].fileKind;
    const file = await gate.refusesUntilNative('FILINGS', 'SEND', () => readErpTaxFile(controller, draft.id, kind));
    expect(file.sha256).toBe(done.files[0].fileSha256);

    const authority = await authorityFor(['VAT_RETURN']);
    const filing = await createErpFiling(owner, { bookId: book.bookId, service: 'VAT_RETURN', periodLabel: PERIOD, deadline: '2026-02-14' });
    const handOff = () => handOffErpFiling(owner, filing.id, { authorityId: authority.id, expectedVersion: filing.version });
    expect(await gate.refusesUntilNative('FILINGS', 'SEND', handOff)).toMatchObject({ status: 'HANDED_OFF', replayed: false });

    await gate.returned('FILINGS');
    expect(await handOff()).toMatchObject({ status: 'HANDED_OFF', replayed: true });
    expect(await refusalOf(readErpTaxFile(controller, draft.id, kind))).toMatchObject({ reason: 'ERP_AUTHORITY_EXTERNAL' });
    await gate.frozen('FILINGS');
    await gate.native('FILINGS');
});

it('hands a social insurance filing off where ERP does the payroll, whoever files the taxes', async () => {
    const owner = await t.as('owner');
    const authority = await authorityFor(['SOCIAL_INSURANCE_DECLARATION']);
    const filing = await createErpFiling(owner, { bookId: book.bookId, service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: PERIOD, deadline: '2026-02-25' });
    await gate.returned('FILINGS');
    expect(await gate.refusesUntilNative('PAYROLL', 'SEND', () => handOffErpFiling(owner, filing.id, { authorityId: authority.id, expectedVersion: filing.version }))).toMatchObject({ status: 'HANDED_OFF' });

    // A filing a restore lost and somebody settled outside ERP is only recorded here, by naming it.
    const next = await createErpFiling(owner, { bookId: book.bookId, service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: '2026-02', deadline: '2026-03-25' });
    const lost = {
        id: 'lost-filing-1', tenantId: w.T1, bookId: book.bookId, holdId: 'hold-1', effectKind: 'FILING', effectReference: next.id, sourceReference: next.id, happenedOn: new Date(),
        effectState: 'SETTLED', settledCode: 'SETTLED_OUTSIDE', evidenceReference: 'PORTAL-1', settledByUserId: w.user.owner, settledAt: new Date(),
    };
    await duringRawRow(prisma, 'ErpLostEffect', lost, async () => {
        const handOff = (more: { recordsLostEffectId?: string } = {}) => handOffErpFiling(owner, next.id, { authorityId: authority.id, expectedVersion: next.version, ...more });
        expect(await refusalOf(handOff())).toMatchObject({ reason: 'ERP_HAND_OFF_SETTLED_OUTSIDE' });
        expect(await handOff({ recordsLostEffectId: lost.id })).toMatchObject({ status: 'HANDED_OFF' });
        expect((await prisma.erpLostEffect.findUniqueOrThrow({ where: { id: lost.id } })).recordedTargetId).toBe(next.id);
    });
    await gate.frozen('FILINGS');
    await gate.native('FILINGS');
});

it('approves a packet, serves its file and hands an attempt off only where ERP files, and keeps recording the answer', async () => {
    const [clerk, controller, owner] = [await t.as('clerk'), await t.as('controller'), await t.as('owner')];
    await f.approveScope(book.bookId, 'SAF_T');
    await f.approveRules(book.bookId, 'SAF_T', PERIOD);
    const draft = await f.draft(book.bookId, 'SAF_T', PERIOD);
    const sent = await submitErpFilingPacket(clerk, draft.id, { expectedVersion: draft.version });
    const approval = { expectedVersion: sent.version, contentHash: sent.contentHash as string, acceptedWarnings: sent.warningCodes };
    const packet = await gate.refusesUntilNative('FILINGS', 'ISSUE', () => approveErpFilingPacket(controller, draft.id, approval));
    expect(packet.packetStatus).toBe('APPROVED');

    const file = await gate.refusesUntilNative('FILINGS', 'SEND', () => readErpFilingFile(controller, packet.id, 'SAFT_XML'));
    expect(file.fileName).toBe(`${book.taxpayerId}_${PERIOD}.xml`);

    const authority = await authorityFor(['SAF_T']);
    const attempt = await prepareErpFilingAttempt(owner, { packetId: packet.id, authorityId: authority.id, ownerUserId: owner.userId as string, commandId: t.cmd() });
    const command = { expectedVersion: attempt.version, commandId: t.cmd() };
    const handOff = () => handOffErpFilingAttempt(owner, attempt.id, command);
    const handed = await gate.refusesUntilNative('FILINGS', 'SEND', handOff);
    expect(handed).toMatchObject({ status: 'DISPATCHING', replayed: false });

    // The company went back to its former system with one filing out: ERP still says what became of it.
    await gate.returned('FILINGS');
    expect(await handOff()).toMatchObject({ status: 'DISPATCHING', replayed: true });
    const received = await recordErpFilingReceipt(owner, attempt.id, {
        expectedVersion: handed.version, incomingNumber: '1600-1', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
    });
    expect(received.status).toBe('RECEIVED');
    await gate.frozen('FILINGS');
    await gate.native('FILINGS');
});

it('prepares the publication of the annual statements only where ERP files', async () => {
    const c = await s.companyYear();
    await s.closeYear(c);
    await s.profile(c);
    const set = await s.approved(c);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
    for (const signerRole of ['PREPARER', 'MANAGER'] as const) {
        await recordErpStatementSignature(c.owner, c.bookId, set.id, { signerRole, contentHash: set.contentHash, signedOn: today, evidenceReference: `DMS-SIGN-${signerRole}`, evidenceSha256: sha(signerRole) });
    }
    const input = {
        commandId: command(), setId: set.id, route: 'ATTACHED' as const, adoption: { evidenceReference: 'DMS-ADOPT-1', sha256: sha('adoption'), adoptedOn: today },
        representative: { evidenceReference: 'DMS-POWER-1', sha256: sha('power') },
        attachments: [
            { component: 'NOTES' as const, evidenceReference: 'DMS-NOTES-1', sha256: sha('notes') },
            { component: 'ACTIVITY_REPORT' as const, evidenceReference: 'DMS-REPORT-1', sha256: sha('report') },
        ],
    };
    const mine = gateOf(c.bookId);
    const prepare = () => prepareErpPublicationPackage(c.owner, c.bookId, input);
    const pack = await mine.refusesUntilNative('FILINGS', 'SEND', prepare);
    expect(pack).toMatchObject({ packageNo: 1, packageStatus: 'PREPARED', replayed: false });

    await mine.returned('FILINGS');
    expect(await prepare()).toMatchObject({ id: pack.id, replayed: true });
    expect(await recordErpPublicationFiled(c.owner, c.bookId, pack.id, { expectedVersion: 1, externalReference: '20270315100000', filedOn: today })).toMatchObject({ packageStatus: 'FILED' });
});
