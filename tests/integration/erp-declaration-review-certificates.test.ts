/**
 * What goes wrong between a sick note and НОИ, and how it is put right
 * (Inflect Business P24.H): leave that moves at every step, a number НОИ does
 * not know, two people at once, one's own record found out late, and rows
 * changed behind the usecases by either database role.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { payrollBrakes } from '../helpers/erp-declaration-brakes';
import { writeAs } from '../helpers/erp-declaration-review';
import { at, LIVES, NOW, openBenefitShop, sickNote, type BenefitShop } from '../helpers/erp-benefits-fixtures';
import { reasonOf } from '../helpers/erp-payroll-fixtures';
import { runInTenantContext } from '@/lib/db-context';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import type { SickNoteDetails } from '@/lib/erp/benefits/contract';
import type { Annex9 } from '@/lib/erp/benefits/certificates';
import { cancelAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { discardNoiCertificate, readNoiCertificateContent } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { saveBenefitDetails } from '@/app-layer/usecases/erp/hr/benefits/details';
import { changeBenefitDocument, holdBenefitDocument, readBenefitDocument, withdrawBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { handOffAttempts, prepareCertificateAttempt } from '@/app-layer/usecases/erp/hr/declarations/attempts';
import { recordDecision, recordNotSent, recordReceipt } from '@/app-layer/usecases/erp/hr/declarations/outcomes';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
let s: BenefitShop;
beforeAll(async () => { s = await openBenefitShop(prisma, 'fr-noi'); });
afterAll(async () => { await s.close(); await prisma.$disconnect(); });
afterEach(() => { payrollBrakes.dispatch = true; });

const cmd = () => randomUUID();
const ready = async (certificateId: string, now = NOW) => (await prepareCertificateAttempt(s.signer, { certificateId, mandateId: s.mandateId, commandId: cmd() }, now)).attempts[0];
const send = (a: { id: string; version: number }, by = s.signer, now = NOW, commandId = cmd()) => handOffAttempts(by, { attempts: [{ attemptId: a.id, expectedVersion: a.version }], commandId }, now);
const said = (now: Date) => ({ receivedAt: now.toISOString(), decidedAt: now.toISOString(), acquisition: 'PORTAL', noticeSha256: '3'.repeat(64) });
const absenceOf = async (documentId: string) => (await prisma.erpSickDocument.findUniqueOrThrow({ where: { id: documentId } })).absenceId as string;

/** The leave as it was granted in the end, in place of the first one. */
async function amend(person: { id: string } & Parameters<BenefitShop['sick']>[0], d: { id: string }, endsOn: string) {
    const old = await prisma.erpAbsence.findUniqueOrThrow({ where: { id: await absenceOf(d.id) } });
    await cancelAbsence(s.preparer, old.id, { expectedVersion: old.version }, NOW);
    const absenceId = await s.sick(person, '2026-07-27', endsOn);
    const { version } = await prisma.erpSickDocument.findUniqueOrThrow({ where: { id: d.id } });
    return changeBenefitDocument(s.preparer, d.id, { expectedVersion: version, absenceId }, NOW);
}

describe('leave that moves', () => {
    it('stops a filing that is ready, and the certificate is put aside once nothing was sent', async () => {
        const person = await s.person('Synthetic Leave Ready');
        const d = await s.paper(person);
        const c = await s.approved(d);
        const a = await ready(c.id);
        const moved = await amend(person, d, '2026-08-10');
        expect(await reasonOf(send(a))).toBe('ERP_BENEFIT_SOURCE_CHANGED');
        expect(await reasonOf(discardNoiCertificate(s.approver, c.id, { expectedVersion: c.version, code: 'SOURCE_CHANGED' }, NOW))).toBe('ERP_BENEFIT_ATTEMPT_OPEN');
        await recordNotSent(s.signer, a.id, { expectedVersion: a.version, code: 'CANCELLED_BEFORE_HANDOFF', commandId: cmd() }, NOW);
        // A second try carries the old leave as little as the first.
        expect(await reasonOf(ready(c.id))).toBe('ERP_BENEFIT_SOURCE_CHANGED');
        await discardNoiCertificate(s.approver, c.id, { expectedVersion: c.version, code: 'SOURCE_CHANGED' }, NOW);
        const anew = await s.approved(moved);
        expect(anew).toMatchObject({ recordCode: 'PRESENT', sequence: 2 });
        expect(await s.file(anew, { outcome: 'ACCEPTED' })).toMatchObject({ result: 'ACCEPTED' });
    });

    it('takes the answer to what was sent, and then asks for the correction', async () => {
        const person = await s.person('Synthetic Leave Sent');
        const d = await s.paper(person);
        const c = await s.approved(d);
        const { attempts: [a] } = await send(await ready(c.id));
        await amend(person, d, '2026-08-05');
        const got = await recordReceipt(s.signer, a.id, { ...said(NOW), expectedVersion: a.version, incomingNumber: 'SYN-SENT-1', commandId: cmd() }, NOW);
        await recordDecision(s.signer, a.id, { ...said(NOW), expectedVersion: got.version, outcome: 'ACCEPTED', codes: [], commandId: cmd() }, NOW);
        // The absence in the employer's own books moved, the note did not: what НОИ holds of it still stands, and the difference is said.
        const now = await readBenefitDocument(s.preparer, d.id, NOW);
        expect(now).toMatchObject({ next: { code: null, why: 'NOTHING_CHANGED' }, problems: ['ABSENCE_DOES_NOT_COVER'] });
        // Once the note itself is shorter, a whole new form goes.
        const details = { ...(now.details as SickNoteDetails), leaveTo: '2026-08-05' };
        const shorter = await changeBenefitDocument(s.preparer, d.id, { expectedVersion: now.version, details }, NOW);
        expect((await readBenefitDocument(s.preparer, d.id, NOW)).next).toEqual({ code: 'CORRECT', why: 'CONTENT_CHANGED' });
        expect(await s.approved(shorter)).toMatchObject({ recordCode: 'CORRECT', sequence: 2, warnings: [] });
        expect(await prisma.erpNoiCertificate.count({ where: { documentId: d.id, certificateResult: 'ACCEPTED' } })).toBe(1);
    });
});

describe('a number НОИ does not know', () => {
    it('files the right one as a first certificate, because the wrong one was never taken', async () => {
        const person = await s.person('Synthetic Number Wrong');
        const d = await s.paper(person);
        const wrong = await s.approved(d, {}, at('2026-08-04'));
        expect(await s.file(wrong, { outcome: 'REJECTED', codes: ['E-ID'] }, at('2026-08-05'))).toMatchObject({ result: 'RETURNED', refile: { recordCode: 'PRESENT' } });
        const personalIdentifier = '9001010000';
        const had = await prisma.erpEmployeeStatutoryRecord.findFirstOrThrow({ where: { tenantId: s.ws.tenantId, employeeId: person.employeeId } });
        await prisma.erpEmployeeStatutoryRecord.update({
            where: { id: had.id }, data: { personalIdentifier, personalIdentifierHash: hashForLookup(`${s.ws.tenantId}:${personalIdentifier}`), version: had.version + 1 },
        });
        const right = await s.approved(d, {}, at('2026-08-05'));
        expect(right).toMatchObject({ recordCode: 'PRESENT', sequence: 2 });
        const content = (await readNoiCertificateContent(s.signer, right.id, at('2026-08-05'))).content as Annex9;
        expect(JSON.stringify(content)).toContain(personalIdentifier);
        expect(JSON.stringify(content)).not.toContain(person.egn);
        // What went out first stays as it was.
        expect(JSON.stringify((await readNoiCertificateContent(s.signer, wrong.id, at('2026-08-05'))).content)).toContain(person.egn);
    });

    it('does not repeat, in a deletion, a certificate that was changed after НОИ took it', async () => {
        const person = await s.person('Synthetic Number Altered');
        const d = await s.paper(person);
        const c = await s.approved(d);
        await s.file(c, { outcome: 'ACCEPTED' });
        const read = await runInTenantContext(s.signer, (db) => db.erpNoiCertificate.findFirstOrThrow({ where: { id: c.id } }));
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            await tx.erpNoiCertificate.update({ where: { id: c.id }, data: { certificatePayload: encryptField(read.certificatePayload.replace(person.egn, '9001010001')) } });
        });
        await withdrawBenefitDocument(s.preparer, d.id, { expectedVersion: d.version, code: 'ISSUER_ANNULLED' }, NOW);
        const view = await readBenefitDocument(s.preparer, d.id, NOW);
        expect(await reasonOf(s.prepare(view))).toBe('ERP_BENEFIT_CONTENT_ALTERED');
    });
});

describe('two people at once', () => {
    const both = async (acts: ReadonlyArray<Promise<unknown>>) => {
        const all = await Promise.all(acts.map((a) => a.then(() => 'done', (e) => (e as { details?: { reason?: string } }).details?.reason ?? String(e))));
        return all.sort();
    };

    it('get one attempt ready, hand it off once, and record one answer', async () => {
        const d = await s.paper(await s.person('Synthetic Pair Alfa'));
        const c = await s.approved(d);
        const made = await both([ready(c.id), ready(c.id)]);
        expect(made.filter((m) => m === 'done')).toHaveLength(1);
        const a = await prisma.erpDeclarationAttempt.findFirstOrThrow({ where: { certificateId: c.id } });
        const sent = await both([send(a), send(a)]);
        expect(sent.filter((m) => m === 'done')).toHaveLength(1);
        const receipt = (n: string) => recordReceipt(s.signer, a.id, { ...said(NOW), expectedVersion: 2, incomingNumber: n, commandId: cmd() }, NOW);
        expect((await both([receipt('SYN-PAIR-1'), receipt('SYN-PAIR-2')])).filter((m) => m === 'done')).toHaveLength(1);
        // Handing off is stopped: what is out is still answered, and nothing else leaves.
        payrollBrakes.dispatch = false;
        const other = await s.approved(await s.paper(await s.person('Synthetic Pair Bravo')));
        await ready(other.id);
        const waits = await prisma.erpDeclarationAttempt.findFirstOrThrow({ where: { certificateId: other.id } });
        expect(await reasonOf(send(waits))).toBe('ERP_DECLARATION_DISPATCH_PAUSED');
        expect(await prisma.erpDeclarationAttempt.findUniqueOrThrow({ where: { id: waits.id } })).toEqual(waits);
        const answer = (outcome: 'ACCEPTED' | 'REJECTED') => recordDecision(s.signer, a.id, { ...said(NOW), expectedVersion: 3, outcome, codes: outcome === 'REJECTED' ? ['E-1'] : [], commandId: cmd() }, NOW);
        expect((await both([answer('ACCEPTED'), answer('REJECTED')])).filter((m) => m === 'done')).toHaveLength(1);
        const [row, certificate] = await Promise.all([
            prisma.erpDeclarationAttempt.findUniqueOrThrow({ where: { id: a.id } }), prisma.erpNoiCertificate.findUniqueOrThrow({ where: { id: c.id } }),
        ]);
        expect(certificate.certificateResult).toBe(row.attemptStatus === 'ACCEPTED' ? 'ACCEPTED' : 'RETURNED');
        expect(await prisma.erpDeclarationAttempt.count({ where: { certificateId: c.id } })).toBe(1);
        expect(await prisma.erpDeclarationAttemptEvent.count({ where: { attemptId: a.id } })).toBe(4);
    });
});

describe('who hands a certificate off', () => {
    it('is never the person it is about, also when that was found out after it was made ready', async () => {
        const person = await s.person('Synthetic Own Late');
        const c = await s.approved(await s.paper(person));
        const a = await ready(c.id);
        await prisma.erpEmployment.update({ where: { id: person.id }, data: { accountUserId: s.signer.userId, version: { increment: 1 } } });
        expect(await reasonOf(send(a))).toBe('ERP_HR_OWN_RECORD');
        expect((await prisma.erpDeclarationAttempt.findUniqueOrThrow({ where: { id: a.id } })).attemptStatus).toBe('READY');
    });

    it('learns nothing of which attempts there are without the keys', async () => {
        const c = await s.approved(await s.paper(await s.person('Synthetic Own Oracle')));
        const a = await ready(c.id);
        const codes = await Promise.all([a.id, 'cmaaaaaaaaaaaaaaaaaaaaaaa'].map((id) => send({ id, version: 1 }, s.hr).then(() => 'done', (e) => `${(e as { status?: number }).status}`)));
        expect(new Set(codes)).toEqual(new Set(['403']));
    });
});

describe('the text of a note, as either role', () => {
    it('is changed only with its version, and only the role that rotates keys re-wraps it', async () => {
        const { tenantId } = s.ws;
        const person = await s.person('Synthetic Text Swapped');
        const [held, other] = [await s.paper(person), await s.paper(await s.person('Synthetic Text Other'), { details: sickNote({ reason: 'QUARANTINE' }) })];
        await holdBenefitDocument(s.preparer, held.id, { expectedVersion: held.version, reference: 'SYN-HOLD-1' }, NOW);
        const columns = ['sickDocumentDetails', 'insuredServiceStatement', 'sickHoldReference'] as const;
        const theirs = await prisma.erpSickDocument.findUniqueOrThrow({ where: { id: other.id } });
        const swap = async (table: string, id: string, column: string, value: string, as: 'owner' | 'app_user') =>
            writeAs(prisma, tenantId, `UPDATE "${table}" SET "${column}" = '${value.replaceAll("'", "''")}' WHERE "id" = '${id}'`, as);
        const raw = async (table: string, id: string, column: string) =>
            (await prisma.$queryRawUnsafe<Array<{ v: string }>>(`SELECT "${column}" AS v FROM "${table}" WHERE "id" = '${id}'`))[0].v;
        for (const column of columns) {
            const foreign = await raw('ErpSickDocument', column === 'sickHoldReference' ? held.id : theirs.id, column);
            // Another person's text under this person's note, with nothing to show for it.
            expect([column, await swap('ErpSickDocument', held.id, column, foreign, 'app_user')]).toEqual([column, expect.not.stringMatching(/^changed [1-9]/)]);
            expect([column, await swap('ErpSickDocument', held.id, column, foreign, 'owner')]).toEqual([column, 'changed 1']);
        }
        await saveBenefitDetails(s.preparer, person.id, { ...LIVES, address: '2 Synthetic Street', expectedVersion: 1 });
        const detail = await prisma.erpInsuredPersonDetail.findFirstOrThrow({ where: { tenantId, employmentId: person.id } });
        const text = await raw('ErpInsuredPersonDetail', detail.id, 'insuredDetails');
        expect(await swap('ErpInsuredPersonDetail', detail.id, 'insuredDetails', text, 'app_user')).not.toMatch(/^changed [1-9]/);
        expect(await swap('ErpInsuredPersonDetail', detail.id, 'insuredDetails', text, 'owner')).toBe('changed 1');
        expect(await swap('ErpInsuredPersonDetail', detail.id, 'insuredDetails', '{"plain":1}', 'owner')).not.toMatch(/^changed [1-9]/);
    });
});
