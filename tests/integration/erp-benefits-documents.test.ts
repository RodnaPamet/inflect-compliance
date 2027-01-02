/**
 * THE REGISTER OF SICK NOTES AND APPLICATIONS (Inflect Business P24.2), and who
 * reaches benefits over HTTP: recorded once, changed at the version on screen,
 * held while appealed, withdrawn, and every handler on disk refused to a key,
 * to somebody without the medical key and in a workspace without ERP.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ACCOUNT, application, at, LIVES, NOW, openBenefitShop, sickNote, type BenefitShop } from '../helpers/erp-benefits-fixtures';
import { openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { ROOT, session } from '../helpers/erp-hr-routes';
import { IBAN, reasonOf } from '../helpers/erp-payroll-fixtures';
import { repoRelativeFiles } from '../helpers/repo-files';
import { readBenefitDetails, saveBenefitDetails } from '@/app-layer/usecases/erp/hr/benefits/details';
import {
    changeBenefitDocument, holdBenefitDocument, listBenefitDocuments, readBenefitDocument, recordBenefitDocument, releaseBenefitDocument, withdrawBenefitDocument,
} from '@/app-layer/usecases/erp/hr/benefits/documents';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import type { DocumentDetails } from '@/lib/erp/benefits/contract';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

let shop: BenefitShop;
let other: BenefitShop;
let off: HrWorkspace;
beforeAll(async () => {
    shop = await openBenefitShop(prisma, 'notes');
    other = await openBenefitShop(prisma, 'notes-other');
    off = await openHrWorkspace(prisma, 'notes-off', { erpOff: true });
});
afterAll(async () => {
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: shop.ws.tenantId } });
    await shop.close();
    await other.close();
    await off.cleanup();
    await prisma.$disconnect();
});

const paperOf = (employmentId: string, details: DocumentDetails = sickNote()) => ({ employmentId, presentedOn: '2026-08-03', details, commandId: randomUUID() });

describe('the register', () => {
    it('takes a note once, and says what it still needs', async () => {
        const person = await shop.person('Synthetic Worker Once');
        const input = paperOf(person.id);
        const [a, b] = await Promise.all([recordBenefitDocument(shop.preparer, input, NOW), recordBenefitDocument(shop.preparer, input, NOW)]);
        expect([a.id === b.id, [a.replayed, b.replayed].sort()]).toEqual([true, [false, true]]);
        expect(a).toMatchObject({ dueOn: '2026-09-10', needsAbsence: true, needsService: true, state: 'TO_PREPARE', certificate: null });
        expect(await reasonOf(recordBenefitDocument(shop.preparer, { ...input, presentedOn: '2026-08-02' }, NOW))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(recordBenefitDocument(shop.preparer, { ...input, commandId: randomUUID() }, NOW))).toBe('ERP_BENEFIT_NUMBER_TAKEN');
        // The same number typed with spaces and a Cyrillic letter is the same note.
        const typed = { ...sickNote(), number: ` \u0415 ${(input.details as { number: string }).number.slice(1)} ` };
        expect(await reasonOf(recordBenefitDocument(shop.preparer, paperOf(person.id, typed), NOW))).toBe('ERP_BENEFIT_NUMBER_TAKEN');
        const stranger = await shop.person('Synthetic Worker Another');
        expect(await reasonOf(recordBenefitDocument(shop.preparer, paperOf(stranger.id, input.details), NOW))).toBe('ERP_BENEFIT_NUMBER_TAKEN');

        // Two people apply for the same benefit from the same day; nobody does twice.
        await shop.paper(person, { details: application() });
        await shop.paper(stranger, { details: application() });
        expect(await reasonOf(shop.paper(person, { details: application() }))).toBe('ERP_BENEFIT_NUMBER_TAKEN');

        const read = await readBenefitDocument(shop.preparer, a.id, NOW);
        expect(read).toMatchObject({ details: input.details, keepUntil: '2031-12-31', lastCorrectionOn: '2027-06-30', absencesToLink: [] });
        const absenceId = await shop.sick(person);
        expect((await readBenefitDocument(shop.preparer, a.id, NOW)).absencesToLink).toEqual([{ id: absenceId, from: '2026-07-27', to: '2026-08-07' }]);
        // A row of the list, and an audit row, name nobody's illness.
        const listed = (await listBenefitDocuments(shop.preparer, { employmentId: person.id }, NOW)).rows;
        expect(listed).toHaveLength(2);
        expect(JSON.stringify(listed)).not.toContain('GENERAL_SICKNESS');
        const trail = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, entityId: a.id } }));
        expect(trail).toContain('ERP_BENEFIT_DOCUMENT_READ');
        expect(trail).not.toMatch(/2026-08-03|2026-09-10|2026-07-27|SICKNESS|E2026/);
    });

    it('refuses by name what ERP does not certify, and what no paper says', async () => {
        const person = await shop.person('Synthetic Worker Refused');
        const refused = (details: unknown, presentedOn = '2026-08-03') => reasonOf(recordBenefitDocument(shop.preparer, { ...paperOf(person.id, details as DocumentDetails), presentedOn }, NOW));
        expect(await refused(sickNote({ reason: 'MATERNITY' as never }))).toBe('ERP_BENEFIT_MATERNITY_NOT_OFFERED');
        expect(await refused(sickNote({ reason: 'REASSIGNMENT' as never }))).toBe('ERP_BENEFIT_REASSIGNMENT_NOT_OFFERED');
        expect(await refused(application({ form: 'ANNEX_11' as never }))).toBe('ERP_BENEFIT_SELF_INSURED_NOT_OFFERED');
        expect(await refused(application({ form: 'ANNEX_17' as never }))).toBe('ERP_BENEFIT_ANNEX_NOT_OFFERED');
        expect(await refused(sickNote({ number: 'A20260000001' }))).toBe('ERP_FIELD_INVALID');
        expect(await refused(sickNote({ leaveFrom: '2026-08-08' }))).toBe('ERP_FIELD_INVALID');
        expect(await refused(sickNote({ continuesNumber: 'E20260000001' }))).toBe('ERP_FIELD_INVALID');
        expect(await refused(sickNote(), '2026-07-30')).toBe('ERP_FIELD_INVALID');
        expect(await refused(sickNote(), '2026-08-04')).toBe('ERP_FIELD_INVALID');
        expect(await prisma.erpSickDocument.count({ where: { employmentId: person.id } })).toBe(0);
        const elsewhere = await shop.sick(await shop.person('Synthetic Worker Elsewhere'));
        for (const absenceId of [elsewhere, await shop.sick(person, '2026-07-01', '2026-07-03'), 'x']) {
            expect(await reasonOf(recordBenefitDocument(shop.preparer, { ...paperOf(person.id), absenceId }, NOW))).toBe('ERP_BENEFIT_ABSENCE');
        }
    });

    it('waits while a note is appealed, and counts again from the release', async () => {
        const person = await shop.person('Synthetic Worker Appealed');
        const d = await shop.paper(person);
        const held = await holdBenefitDocument(shop.preparer, d.id, { expectedVersion: 1, reference: 'SYN-APPEAL-1' }, NOW);
        expect(held).toMatchObject({ state: 'ON_HOLD', version: 2, overdue: false });
        expect(await holdBenefitDocument(shop.preparer, d.id, { expectedVersion: 1, reference: 'SYN-APPEAL-1' }, NOW)).toMatchObject({ version: 2, replayed: true });
        expect(await readBenefitDocument(shop.preparer, d.id, NOW)).toMatchObject({ next: { code: null, why: 'ON_HOLD' }, hold: { reference: 'SYN-APPEAL-1', releasedAt: null }, can: { prepare: false, release: true } });
        expect(await reasonOf(shop.prepare(held))).toBe('ERP_BENEFIT_NOTHING_TO_FILE');
        const free = await releaseBenefitDocument(shop.preparer, d.id, { expectedVersion: 2 }, at('2026-10-05'));
        expect(free).toMatchObject({ state: 'TO_PREPARE', dueOn: '2026-11-10', fileBy: '2026-11-10' });
        // A corrected day of handing over does not bring the due day back to September.
        expect(await changeBenefitDocument(shop.preparer, d.id, { expectedVersion: 3, presentedOn: '2026-08-02' }, at('2026-10-06'))).toMatchObject({ presentedOn: '2026-08-02', dueOn: '2026-11-10' });
        expect(await reasonOf(releaseBenefitDocument(shop.preparer, d.id, { expectedVersion: 4 }, NOW))).toBe('ERP_BENEFIT_STEP');
    });

    it('changes at the version on screen, and a withdrawn paper is final', async () => {
        const person = await shop.person('Synthetic Worker Withdrawn');
        const details = sickNote();
        const d = await shop.paper(person, { details, absenceId: null });
        const change = { expectedVersion: 1, details: { ...details, logNumber: '18' } };
        expect(await changeBenefitDocument(shop.preparer, d.id, change, NOW)).toMatchObject({ version: 2, replayed: false });
        expect(await changeBenefitDocument(shop.preparer, d.id, change, NOW)).toMatchObject({ version: 2, replayed: true });
        expect(await reasonOf(changeBenefitDocument(shop.preparer, d.id, { ...change, details: { ...details, logNumber: '19' } }, NOW))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(changeBenefitDocument(shop.preparer, d.id, { expectedVersion: 2, details: application() }, NOW))).toBe('ERP_FIELD_INVALID');
        const [a, b] = await Promise.all(['RECORDED_IN_ERROR', 'REISSUED'].map((code) => reasonOf(withdrawBenefitDocument(shop.preparer, d.id, { expectedVersion: 2, code: code as 'REISSUED' }, NOW))));
        expect([a, b].sort()).toEqual(['ERP_STALE_VERSION', 'accepted']);
        expect(await readBenefitDocument(shop.preparer, d.id, NOW)).toMatchObject({ state: 'CLOSED', can: { change: false, hold: false, release: false, withdraw: false, prepare: false } });
        expect(await reasonOf(changeBenefitDocument(shop.preparer, d.id, { expectedVersion: 3, details }, NOW))).toBe('ERP_BENEFIT_STEP');
        const open = await listBenefitDocuments(shop.preparer, { employmentId: person.id, openOnly: true }, NOW);
        expect(open).toEqual({ rows: [], nextCursor: null });
        // The database holds the same for every writer.
        const write = (data: Parameters<typeof prisma.erpSickDocument.update>[0]['data']) => prisma.erpSickDocument.update({ where: { id: d.id }, data });
        await expect(write({ documentStatus: 'RECORDED', version: 4 })).rejects.toThrow(/ERP_BENEFIT_|constraint/);
        await expect(write({ employmentId: 'another', version: 4 })).rejects.toThrow('ERP_BENEFIT_FIXED');
        await expect(write({ version: 9 })).rejects.toThrow('ERP_BENEFIT_VERSION');
    });

    it('pages through everybody once', async () => {
        const seen: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await listBenefitDocuments(shop.preparer, { limit: 2, cursor }, NOW);
            expect(page.rows.length).toBeLessThanOrEqual(2);
            seen.push(...page.rows.map((r) => r.id));
            cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined && seen.length < 50);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen.length).toBe(await prisma.erpSickDocument.count({ where: { tenantId: shop.ws.tenantId } }));
        expect(await reasonOf(listBenefitDocuments(shop.preparer, { cursor: 'nonsense' }, NOW))).toBe('ERP_FIELD_INVALID');
    });

    it('lets nobody keep the register about themselves', async () => {
        const mine = await shop.person('Synthetic Worker Self', { accountUserId: shop.approver.userId as string });
        const own = shop.approver;
        expect(await reasonOf(recordBenefitDocument(own, paperOf(mine.id), NOW))).toBe('ERP_HR_OWN_RECORD');
        const d = await shop.paper(mine);
        for (const act of [
            changeBenefitDocument(own, d.id, { expectedVersion: 1, absenceId: null }, NOW), holdBenefitDocument(own, d.id, { expectedVersion: 1, reference: 'SYN-MINE' }, NOW),
            releaseBenefitDocument(own, d.id, { expectedVersion: 1 }, NOW), withdrawBenefitDocument(own, d.id, { expectedVersion: 1, code: 'REISSUED' }, NOW),
            saveBenefitDetails(own, mine.id, { ...LIVES, expectedVersion: 1 }),
        ]) expect(await reasonOf(act)).toBe('ERP_HR_OWN_RECORD');
        expect(await readBenefitDocument(own, d.id, NOW)).toMatchObject({ can: { change: false, hold: false, release: false, withdraw: false, prepare: false } });
    });
});

describe('where a person lives and the account they named', () => {
    it('shows the account whole only to somebody who may see bank accounts', async () => {
        const person = await shop.person('Synthetic Worker Account', { details: false });
        expect(await readBenefitDetails(shop.preparer, person.id)).toMatchObject({ version: null, details: null, canChange: true });
        const said = { ...LIVES, expectedVersion: null, account: ACCOUNT };
        expect(await reasonOf(saveBenefitDetails(shop.approver, person.id, said))).toBe('ERP_BANK_VIEW_REQUIRED');
        expect(await saveBenefitDetails(shop.preparer, person.id, said)).toMatchObject({ version: 1, details: { account: { iban: IBAN } } });
        const masked = await readBenefitDetails(shop.approver, person.id);
        expect(masked.accountMasked).toBe(true);
        expect(JSON.stringify(masked)).not.toContain(IBAN);
        // Whoever cannot see it changes the address, and the account stays.
        expect(await saveBenefitDetails(shop.approver, person.id, { ...LIVES, address: 'Synthetic street 9', expectedVersion: 1 })).toMatchObject({ version: 2, accountMasked: true });
        expect((await readBenefitDetails(shop.preparer, person.id)).details).toMatchObject({ address: 'Synthetic street 9', account: { iban: IBAN } });
        expect(await reasonOf(saveBenefitDetails(shop.preparer, person.id, said))).toBe('ERP_STALE_VERSION');
        for (const [field, bad] of Object.entries({ postcode: '10', insuredCode: 'x1', address: '' })) {
            expect(await reasonOf(saveBenefitDetails(shop.preparer, person.id, { ...LIVES, expectedVersion: 2, [field]: bad }))).toBe('ERP_FIELD_INVALID');
        }
        expect(await reasonOf(saveBenefitDetails(shop.preparer, person.id, { ...LIVES, expectedVersion: 2, account: { ...ACCOUNT, iban: 'BG00' } }))).toBe('ERP_FIELD_INVALID');
    });
});

describe('over HTTP', () => {
    type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
    const handlers = new Map<string, Handler>();
    const AT = `${ROOT}benefits/`;
    beforeAll(async () => {
        for (const file of repoRelativeFiles().filter((f) => f.startsWith(AT) && f.endsWith('/route.ts'))) {
            const path = file.slice(AT.length, -'/route.ts'.length);
            const mod = (await import(`@/app/api/t/[tenantSlug]/erp/hr/benefits/${path}/route`)) as Record<string, unknown>;
            for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) if (typeof mod[method] === 'function') handlers.set(`${method} ${path}`, mod[method] as Handler);
        }
    });
    interface Asked { readonly ids?: Record<string, string>; readonly body?: unknown; readonly headers?: Record<string, string>; readonly query?: string }
    async function ask(as: string, slug: string, name: string, { ids = {}, body, headers = {}, query = '' }: Asked = {}) {
        Object.assign(session, { userId: as, tenantId: slug });
        const [method, path] = name.split(' ');
        const params: Record<string, string> = { tenantSlug: slug };
        const tail = path.replace(/\[(\w+)\]/g, (_, p: string) => (params[p] = ids[p] ?? `c${'0'.repeat(24)}`));
        const res = await handlers.get(name)!(new NextRequest(`http://localhost/api/t/${slug}/erp/hr/benefits/${tail}${query}`, {
            method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
        }), { params: Promise.resolve(params) });
        const text = await res.text();
        const json = (res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : {}) as Record<string, unknown> & { error?: { details?: { reason?: string } } };
        return { said: `${res.status} ${json.error?.details?.reason ?? ''}`.trim(), status: res.status, json, text, headers: res.headers };
    }
    const me = () => shop.preparer.userId as string;
    const mine = (name: string, over: Asked = {}, as = me()) => ask(as, shop.ws.tenantId, name, over);

    it('goes from a note to a control sheet', async () => {
        const person = await shop.person('Synthetic Worker Http');
        const details = sickNote();
        const { commandId, ...body } = { ...paperOf(person.id, details), absenceId: await shop.sick(person) };
        expect((await mine('POST documents', { body })).said).toBe('400 ERP_COMMAND_ID_REQUIRED');
        const headers = { 'Idempotency-Key': commandId };
        const made = await mine('POST documents', { body, headers });
        expect([made.status, (await mine('POST documents', { body, headers })).status]).toEqual([201, 200]);
        const ids = { documentId: made.json.id as string };
        for (const bad of [{ dueOn: '2027-01-01' }, { documentStatus: 'RECORDED' }, { recordedByUserId: 'x' }]) expect((await mine('POST documents', { body: { ...body, ...bad }, headers })).status).toBe(400);
        const service = { sixMonths: 'MET', sixMonthsReachedOn: null, twelveMonths: 'NOT_REQUIRED', twelveMonthsReachedOn: null, evidenceReference: 'SYN-BOOK' };
        expect((await mine('PATCH documents/[documentId]', { ids, body: { expectedVersion: 1, service } })).json).toMatchObject({ version: 2, needsService: false });
        const prepared = await mine('POST documents/[documentId]/certificates', { ids, body: { expectedVersion: 2, commandId: randomUUID() } });
        expect(prepared).toMatchObject({ status: 201, json: { annex: 'ANNEX_9', status: 'DRAFT' } });
        const cert = { certificateId: prepared.json.id as string };
        expect((await mine('POST certificates/[certificateId]/submit', { ids: cert, body: { expectedVersion: 1 } })).status).toBe(200);
        const approval = { expectedVersion: 2, contentHash: prepared.json.contentHash, acceptedWarnings: prepared.json.warnings };
        expect((await mine('POST certificates/[certificateId]/approve', { ids: cert, body: approval })).said).toBe('403 ERP_BENEFIT_SAME_PERSON');
        expect((await mine('POST certificates/[certificateId]/approve', { ids: cert, body: approval }, shop.approver.userId as string)).json).toMatchObject({ status: 'APPROVED' });
        const signer = shop.signer.userId as string;
        expect((await mine('GET certificates/[certificateId]/content', { ids: cert })).said).toBe('403 ERP_BENEFIT_NOT_THE_SIGNER');
        expect((await mine('GET certificates/[certificateId]/content', { ids: cert }, signer)).json).toMatchObject({ content: { person: { identifier: person.egn } } });
        const sheet = await mine('GET certificates/[certificateId]/control-sheet', { ids: cert }, signer);
        expect([sheet.status, sheet.headers.get('cache-control'), sheet.headers.get('content-type')]).toEqual([200, expect.stringContaining('no-store'), expect.stringContaining('text/csv')]);
        expect(sheet.text).toContain(details.number);
        // The employer's own details were never recorded, so the file says what it waits for.
        expect((await mine('GET certificates/[certificateId]/file', { ids: cert }, signer)).json).toMatchObject({ files: [], missing: expect.arrayContaining(['noiOffice']), preparedBefore: false });
        expect((await mine('POST certificates/[certificateId]/file', { ids: cert }, signer)).said).toBe('409 ERP_OFFICIAL_DETAILS_MISSING');
        expect((await mine('POST certificates/[certificateId]/file', { ids: cert })).said).toBe('403 ERP_BENEFIT_NOT_THE_SIGNER');
        expect((await mine('GET certificates', { query: `?documentId=${ids.documentId}` })).json).toMatchObject({ rows: [{ id: cert.certificateId }] });
        // Another workspace finds none of it.
        const them = (name: string, over: Asked) => ask(other.preparer.userId as string, other.ws.tenantId, name, over);
        expect((await them('GET documents/[documentId]', { ids })).said).toBe('404 ERP_HR_NOT_FOUND');
        expect((await them('GET certificates/[certificateId]', { ids: cert })).said).toBe('404 ERP_HR_NOT_FOUND');
        expect((await them('POST documents', { body, headers })).said).toBe('404 ERP_HR_NOT_FOUND');
    });

    it('refuses by its own name what is not offered, through the schema too', async () => {
        const body = { ...paperOf((await shop.person('Synthetic Worker Named')).id), details: { ...sickNote(), reason: 'MATERNITY' } };
        expect((await mine('POST documents', { body })).said).toBe('409 ERP_BENEFIT_MATERNITY_NOT_OFFERED');
        expect((await mine('POST documents', { body: { ...body, details: application({ form: 'ANNEX_11' as never }) } })).said).toBe('409 ERP_BENEFIT_SELF_INSURED_NOT_OFFERED');
    });

    describe('every handler', () => {
        const everywhere = async (as: string, slug: string, over: Asked = {}) => {
            const got = new Set<string>();
            for (const name of handlers.keys()) got.add((await ask(as, slug, name, over)).said);
            return [...got];
        };

        it('is not there in a workspace without ERP, for an owner holding every key', async () => {
            expect(handlers.size).toBe(30);
            expect(await everywhere(await off.addMember('boss', Role.OWNER, ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view']), off.tenantId)).toEqual(['404 MODULE_NOT_GRANTED']);
        });

        it('refuses an API key, an administrator without the medical key and a stranger', async () => {
            const key = generateApiKey();
            await prisma.tenantApiKey.create({ data: { tenantId: shop.ws.tenantId, name: 'synthetic', keyPrefix: key.keyPrefix, keyHash: key.keyHash, scopes: ['*'], createdById: me() } });
            expect((await everywhere('', shop.ws.tenantId, { headers: { authorization: `Bearer ${key.plaintext}` } })).filter((a) => !/^40[03]/.test(a))).toEqual([]);
            const reads = [...handlers.keys()].filter((n) => n.startsWith('GET'));
            const q = `?bookId=${shop.ws.bookId}`;
            for (const name of reads) {
                const query = name === 'GET mandates' ? q : name.startsWith('GET log') ? `${q}&year=2026` : '';
                expect([name, (await mine(name, { query, headers: { authorization: `Bearer ${key.plaintext}` } }, '')).said]).toEqual([name, '403 ERP_PERSON_REQUIRED']);
                expect([name, (await mine(name, { query }, shop.hr.userId as string)).said]).toEqual([name, '403 ERP_MEDICAL_VIEW_REQUIRED']);
            }
            const got = await everywhere(other.preparer.userId as string, shop.ws.tenantId);
            expect(got.filter((a) => !/^40[34]/.test(a))).toEqual([]);
        });
    });
});
