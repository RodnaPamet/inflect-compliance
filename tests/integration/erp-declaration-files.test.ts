/**
 * Declarations 1 and 6 as НАП's own files (Inflect Business P32.2), against
 * the real database with synthetic people: written once from what was
 * approved, kept sealed, and never written again after НАП answered.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { openFilingShop, type FilingShop } from '../helpers/erp-declaration-review';
import { reasonOf } from '../helpers/erp-payroll-fixtures';
import type { PayoutShop } from '../helpers/erp-payroll-payments';
import { readDeclarationEmployer, saveDeclarationEmployer } from '@/app-layer/usecases/erp/hr/declarations/details';
import { writeDeclarationFile } from '@/app-layer/usecases/erp/hr/declarations/files';
import { readDeclaration } from '@/app-layer/usecases/erp/hr/declarations/views';
import { downloadOfficialFile } from '@/app-layer/usecases/erp/hr/official-files';
import { EMPTY_EMPLOYER_FILING } from '@/lib/erp/official/employer';
import { D1_TABLE } from '@/lib/erp/official/nap-tables';
import { sha256Hex } from '@/lib/erp/official/open.server';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

let s: FilingShop;
let w: PayoutShop;
beforeAll(async () => {
    s = await openFilingShop(prisma, 'decl-files', ['Синтетична Тестова Алфова', 'Синтетична Тестова Браво']);
    w = s.w;
});
afterAll(async () => {
    await prisma.erpOfficialFile.deleteMany({ where: { tenantId: w.tenantId } });
    await s.close();
    await prisma.$disconnect();
});

it('writes the file НАП reads from what was approved, once, and keeps it', async () => {
    const d = (await s.approved(await s.prepare())).id;
    const view = await readDeclaration(w.clerk, d);
    const wrote = await writeDeclarationFile(w.clerk, d, 'D1');
    expect(wrote).toMatchObject({ layout: 'NAP_D1', name: 'EMPL2021.TXT', layoutAccepted: false });
    const { bytes } = await downloadOfficialFile(w.clerk, wrote.id);
    expect(sha256Hex(bytes)).toBe(wrote.sha256);
    const lines = bytes.toString('latin1').replace('\x1a', '').split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(view.recordCount);
    expect(lines.every((l) => l.split(',').length === 53 && l.endsWith('"208694564"'))).toBe(true);
    const d6 = await writeDeclarationFile(w.clerk, d, 'D6');
    expect(d6.name).toBe('NRA62007.TXT');

    // Asked again, by two at once too, it is the same file.
    const again = await Promise.all([writeDeclarationFile(w.clerk, d, 'D1'), writeDeclarationFile(w.clerk, d, 'D1')]);
    expect(again.map((f) => f.id)).toEqual([wrote.id, wrote.id]);
    expect((await readDeclaration(w.clerk, d)).files.map((f) => f.id).sort()).toEqual([wrote.id, d6.id].sort());

    // New contact details make a new form 6, beside the one that may have been filed.
    const detail = await readDeclarationEmployer(w.clerk, w.bookId);
    const filing = { ...EMPTY_EMPLOYER_FILING, phone: '02 000 0000', email: 'pay@example.test' };
    expect(await reasonOf(saveDeclarationEmployer(w.clerk, w.bookId, { activityRow: '64', filing: { ...filing, city: 'Sofia' }, expectedVersion: detail.version }))).not.toBeNull();
    await saveDeclarationEmployer(w.clerk, w.bookId, { activityRow: '64', filing, expectedVersion: detail.version });
    expect((await writeDeclarationFile(w.clerk, d, 'D6')).id).not.toBe(d6.id);
    expect((await downloadOfficialFile(w.clerk, d6.id)).bytes.length).toBe(d6.byteLength);

    // It is stored sealed, never changed, and bytes that are not the ones written are not handed out.
    const [row] = await prisma.$queryRaw<Array<{ officialFileBase64: string }>>`SELECT "officialFileBase64" FROM "ErpOfficialFile" WHERE "id" = ${wrote.id}`;
    expect(row.officialFileBase64).toMatch(/^v[12]:/);
    await expect(prisma.$executeRaw`UPDATE "ErpOfficialFile" SET "officialName" = 'OTHER.TXT' WHERE "id" = ${wrote.id}`).rejects.toThrow(/ERP_DECLARATION_FIXED/);
    await expect(prisma.erpOfficialFile.update({ where: { id: wrote.id }, data: { fileSha256: '0'.repeat(64) } })).rejects.toThrow();
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpOfficialFile.update({ where: { id: d6.id }, data: { officialFileBase64: Buffer.from('altered').toString('base64') } });
    });
    expect(await reasonOf(downloadOfficialFile(w.clerk, d6.id))).toBe('ERP_OFFICIAL_FILE_ALTERED');

    // A layout somebody changed writes nothing, and the files written before stay.
    const field = D1_TABLE.find((f) => f.no === 53)!;
    const size = field.size;
    Object.assign(field, { size: '<=12' });
    try {
        expect(await reasonOf(writeDeclarationFile(w.clerk, d, 'D1'))).toBe('ERP_OFFICIAL_LAYOUT_NOT_PINNED');
    } finally {
        Object.assign(field, { size });
    }
    expect((await downloadOfficialFile(w.clerk, wrote.id)).bytes.equals(bytes)).toBe(true);
    expect(await reasonOf(downloadOfficialFile(w.blind, wrote.id))).not.toBeNull();
    const trail = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entity: 'ErpOfficialFile', entityId: wrote.id }, select: { action: true } });
    expect(trail.map((t) => t.action).sort()).toEqual(['ERP_OFFICIAL_FILE_DOWNLOADED', 'ERP_OFFICIAL_FILE_DOWNLOADED', 'ERP_OFFICIAL_FILE_WRITTEN']);

    // Once НАП has answered, what it took is what was written: no other file is made, and the old one is still there.
    await s.accepted(d, 'F1');
    expect((await readDeclaration(w.clerk, d)).can.writeFiles).toBe(false);
    expect(await reasonOf(writeDeclarationFile(w.clerk, d, 'D1'))).toBe('ERP_DECLARATION_ANSWERED');
    expect((await downloadOfficialFile(w.clerk, wrote.id)).bytes.equals(bytes)).toBe(true);
});
