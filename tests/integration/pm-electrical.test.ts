/**
 * Electrical design on the server (Islestone module A34b; Islestone's
 * `tests/integration/electrical-design-settings.test.ts` and
 * `electrical-equipment.test.ts`, sub-phases 4.6a and 4.6b, same licensor; its
 * owner decisions 411, 413, 565, 567 and 568), against a real database, as
 * `app_user`.
 *
 *   - The setting: off without a row, turned on and off under the version read,
 *     each change audited, one row whoever saves first.
 *   - The library: added, changed on the version read and deleted by an admin,
 *     each audited without its names, values or remark; read by whoever reads
 *     pages; names unique in their kind whatever the case; a remark encrypted;
 *     a CSV imported all or nothing, under the cap.
 *   - The catalogue holds the shape of a row, and nothing of one workspace's is
 *     read or written from another.
 */
import type { PrismaClient } from '@prisma/client';

import { getElectricalDesignSettings, setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { createEquipment, deleteEquipment, getEquipment, importEquipment, listEquipment, updateEquipment } from '@/app-layer/usecases/pm/electrical-equipment';
import { runInPmContext } from '@/lib/pm/db-context';
import { EQUIPMENT_LIBRARY_MAX, EQUIPMENT_REMARK_MAX } from '@/lib/pm/electrical/equipment';

import { prismaTestClient } from '../helpers/db';
import { makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

describeFn('electrical design on the server (PM)', () => {
    let w: ChecklistWorld;
    let began = new Date();
    beforeAll(async () => {
        w = await makeChecklistWorld(prisma, 'elec');
    });
    beforeEach(() => {
        began = new Date();
    });
    afterAll(() => w.end());
    afterEach(async () => {
        const tenantId = { in: [w.a, w.b] };
        await prisma.electricalEquipment.deleteMany({ where: { tenantId } });
        await prisma.tenantElectricalDesignSettings.deleteMany({ where: { tenantId } });
    });
    /** What this test's own writes recorded. */
    const audited = (action: string) => prisma.auditLog.findMany({ where: { tenantId: w.a, action: { startsWith: action }, createdAt: { gte: began } }, orderBy: { createdAt: 'asc' } });

    it('reads off with no row; an admin turns it on and off under the version read, each change audited; a member is refused', async () => {
        expect(await getElectricalDesignSettings(w.owner())).toEqual({ enabled: false, version: 0 });

        await expect(setElectricalDesignSettings(w.member(), { enabled: true })).rejects.toMatchObject({ status: 403 });
        await expect(setElectricalDesignSettings(w.owner(), { enabled: true }, 3)).rejects.toMatchObject({ details: { reason: 'VERSION_CONFLICT' } });

        expect(await setElectricalDesignSettings(w.owner(), { enabled: true }, 0)).toEqual({ enabled: true, version: 1 });
        await expect(setElectricalDesignSettings(w.owner(), { enabled: false }, 0)).rejects.toMatchObject({ details: { reason: 'VERSION_CONFLICT', current: { enabled: true, version: 1 } } });
        expect(await setElectricalDesignSettings(w.owner(), { enabled: false }, 1)).toEqual({ enabled: false, version: 2 });
        expect(await setElectricalDesignSettings(w.owner(), { enabled: true })).toEqual({ enabled: true, version: 3 });

        const entries = await audited('ELECTRICAL_DESIGN_SETTINGS_CHANGED');
        expect(entries.map((e) => (e.detailsJson as { after: { enabled: boolean } }).after.enabled)).toEqual([true, false, true]);
        expect(entries.every((e) => e.userId === w.users.owner)).toBe(true);
    });

    it('two first saves at once make one row, the second a conflict or a second version', async () => {
        const { a: tenantId } = w;
        const results = await Promise.allSettled([setElectricalDesignSettings(w.owner(), { enabled: true }, 0), setElectricalDesignSettings(w.owner(), { enabled: true }, 0)]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect(refused.reason).toMatchObject({ details: { reason: 'VERSION_CONFLICT' } });
        expect(await prisma.tenantElectricalDesignSettings.count({ where: { tenantId } })).toBe(1);
    });

    it('an outsider workspace neither reads, changes nor plants TenantElectricalDesignSettings rows', async () => {
        await setElectricalDesignSettings(w.owner(), { enabled: true });
        expect(await getElectricalDesignSettings(w.outsider())).toEqual({ enabled: false, version: 0 });
        await runInPmContext(w.outsider(), async (db) => {
            expect(await db.tenantElectricalDesignSettings.count({ where: { tenantId: w.a } })).toBe(0);
            expect(await db.tenantElectricalDesignSettings.findUnique({ where: { tenantId: w.a } })).toBeNull();
            expect((await db.tenantElectricalDesignSettings.updateMany({ where: { tenantId: w.a }, data: { enabled: false } })).count).toBe(0);
        });
        await expect(runInPmContext(w.outsider(), (db) => db.tenantElectricalDesignSettings.create({ data: { tenantId: w.a, enabled: false } }))).rejects.toThrow();
        // B's own change writes B's row alone.
        await setElectricalDesignSettings(w.outsider(), { enabled: true });
        await setElectricalDesignSettings(w.outsider(), { enabled: false });
        expect((await prisma.tenantElectricalDesignSettings.findUniqueOrThrow({ where: { tenantId: w.a } })).enabled).toBe(true);
        expect((await prisma.tenantElectricalDesignSettings.findUniqueOrThrow({ where: { tenantId: w.a } })).version).toBe(1);
    });

    it('an admin adds, changes on the version read and deletes an entry, each audited without its values; members and viewers read it and change nothing', async () => {
        const pvModule = await createEquipment(w.owner(), {
            kind: 'pv-module',
            manufacturer: 'Example <b>Solar</b>',
            model: 'ES-440',
            values: { pmaxWp: 440, vocV: 49.5, iscA: 11.2 },
        });
        expect(pvModule).toMatchObject({ kind: 'pv-module', manufacturer: 'Example Solar', model: 'ES-440', version: 1, values: { pmaxWp: 440, vocV: 49.5, iscA: 11.2 } });
        await createEquipment(w.owner(), { kind: 'inverter', manufacturer: 'Acme', model: 'INV-5', values: { ratedAcPowerKw: 5, mpptInputs: 2, certificates: 'EN 50549-1 <script>x</script>' } });

        // Reads: a member and a viewer (pm_pages.view), the list without values, by kind and names, a kind filter.
        const listed = await listEquipment(w.viewer());
        expect(listed.entries.map((e) => [e.kind, e.manufacturer, e.model])).toEqual([
            ['inverter', 'Acme', 'INV-5'],
            ['pv-module', 'Example Solar', 'ES-440'],
        ]);
        expect(listed.entries[0]).not.toHaveProperty('values');
        expect((await listEquipment(w.member(), ['pv-module'])).entries.map((e) => e.id)).toEqual([pvModule.id]);
        const inverter = (await listEquipment(w.member(), ['inverter'])).entries[0]!;
        expect((await getEquipment(w.member(), inverter.id)).values).toEqual({ ratedAcPowerKw: 5, mpptInputs: 2, certificates: 'EN 50549-1' });

        // A member writes nothing.
        await expect(createEquipment(w.member(), { kind: 'battery', manufacturer: 'A', model: 'B', values: {} })).rejects.toMatchObject({ status: 403 });
        await expect(updateEquipment(w.member(), pvModule.id, { manufacturer: 'X', model: 'Y', values: {} }, 1)).rejects.toMatchObject({ status: 403 });
        await expect(deleteEquipment(w.member(), pvModule.id)).rejects.toMatchObject({ status: 403 });
        await expect(importEquipment(w.member(), { kind: 'battery', csv: 'manufacturer,model\nA,B' })).rejects.toMatchObject({ status: 403 });

        // Names unique in their kind; values within their bounds, of the kind's own fields.
        await expect(createEquipment(w.owner(), { kind: 'pv-module', manufacturer: 'Example Solar', model: 'ES-440', values: {} })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'EQUIPMENT_EXISTS' },
        });
        await createEquipment(w.owner(), { kind: 'inverter', manufacturer: 'Example Solar', model: 'ES-440', values: {} });
        await expect(updateEquipment(w.owner(), pvModule.id, { manufacturer: 'Example Solar', model: 'ES-440', values: { pmaxWp: 99_999 } }, 1)).rejects.toMatchObject({
            status: 400,
            details: { reason: 'EQUIPMENT_VALUE', field: 'pmaxWp' },
        });
        await expect(updateEquipment(w.owner(), pvModule.id, { manufacturer: 'Example Solar', model: 'ES-440', values: { ratedAcPowerKw: 5 } }, 1)).rejects.toMatchObject({ status: 400 });

        // A change names the version read.
        await expect(updateEquipment(w.owner(), pvModule.id, { manufacturer: 'Example Solar', model: 'ES-440', values: {} }, undefined)).rejects.toMatchObject({ status: 428 });
        await expect(updateEquipment(w.owner(), pvModule.id, { manufacturer: 'Example Solar', model: 'ES-440', values: {} }, 7)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'VERSION_CONFLICT', current: { version: 1 } },
        });
        const changed = await updateEquipment(w.owner(), pvModule.id, { manufacturer: 'Example Solar', model: 'ES-440', values: { pmaxWp: 445, vocV: 49.5 } }, 1);
        expect(changed).toMatchObject({ version: 2, values: { pmaxWp: 445, vocV: 49.5 } });
        expect(changed.values).not.toHaveProperty('iscA');
        // The same content writes nothing.
        expect((await updateEquipment(w.owner(), pvModule.id, { manufacturer: 'Example Solar', model: 'ES-440', values: { pmaxWp: 445, vocV: 49.5 } }, 2)).version).toBe(2);

        await deleteEquipment(w.owner(), pvModule.id);
        await expect(getEquipment(w.member(), pvModule.id)).rejects.toMatchObject({ status: 404, details: { reason: 'EQUIPMENT_NOT_FOUND' } });
        await expect(deleteEquipment(w.owner(), pvModule.id)).rejects.toMatchObject({ status: 404 });

        const entries = await audited('ELECTRICAL_EQUIPMENT_');
        expect(entries.map((e) => e.action)).toEqual([
            'ELECTRICAL_EQUIPMENT_CREATED',
            'ELECTRICAL_EQUIPMENT_CREATED',
            'ELECTRICAL_EQUIPMENT_CREATED',
            'ELECTRICAL_EQUIPMENT_UPDATED',
            'ELECTRICAL_EQUIPMENT_DELETED',
        ]);
        expect((entries[3]!.detailsJson as { changedFields: string[] }).changedFields).toEqual(['pmaxWp', 'iscA']);
        // Ids and the kind only: never a name or a value.
        expect(JSON.stringify(entries.map((e) => [e.details, e.detailsJson]))).not.toMatch(/445|49\.5|11\.2|Example|Solar|ES-440|Acme|INV-5/);
        expect(entries[0]!.detailsJson).toMatchObject({ after: { kind: 'pv-module' } });
    });

    it('keeps a remark encrypted and sanitised, read back with the entry alone and never audited; names are unique in their kind without regard to case', async () => {
        const entry = await createEquipment(w.owner(), {
            kind: 'battery',
            manufacturer: 'Acme',
            model: 'B-10',
            values: { usableEnergyKwh: 10 },
            remark: 'Order through <script>x</script>Ivan Petrov, depot 3',
        });
        expect(entry.remark).toBe('Order through Ivan Petrov, depot 3');
        expect((await getEquipment(w.viewer(), entry.id)).remark).toBe('Order through Ivan Petrov, depot 3');
        expect((await listEquipment(w.viewer())).entries[0]).not.toHaveProperty('remark');
        // At rest: ciphertext under the workspace's key, never the words.
        const [stored] = await prisma.$queryRaw<Array<{ remark: string }>>`SELECT "remark" FROM "pm"."ElectricalEquipment" WHERE "id" = ${entry.id}`;
        expect(stored!.remark).toMatch(/^v[12]:/);
        expect(stored!.remark).not.toMatch(/Ivan|depot/);

        // A change that names no remark keeps it; one naming null clears it; too long is refused.
        const kept = await updateEquipment(w.owner(), entry.id, { manufacturer: 'Acme', model: 'B-10', values: { usableEnergyKwh: 9.5 } }, 1);
        expect(kept.remark).toBe('Order through Ivan Petrov, depot 3');
        const changed = await updateEquipment(w.owner(), entry.id, { manufacturer: 'Acme', model: 'B-10', values: { usableEnergyKwh: 9.5 }, remark: 'Second supplier' }, 2);
        expect(changed).toMatchObject({ version: 3, remark: 'Second supplier' });
        await expect(
            updateEquipment(w.owner(), entry.id, { manufacturer: 'Acme', model: 'B-10', values: {}, remark: 'x'.repeat(EQUIPMENT_REMARK_MAX + 1) }, 3),
        ).rejects.toMatchObject({ status: 400, details: { reason: 'EQUIPMENT_REMARK' } });
        const cleared = await updateEquipment(w.owner(), entry.id, { manufacturer: 'Acme', model: 'B-10', values: { usableEnergyKwh: 9.5 }, remark: null }, 3);
        expect(cleared).toMatchObject({ version: 4, remark: null });

        // Names: an exact match and one differing only by case are each a 409, its own reason naming the entry met.
        await expect(createEquipment(w.owner(), { kind: 'battery', manufacturer: 'Acme', model: 'B-10', values: {} })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'EQUIPMENT_EXISTS' },
        });
        await expect(createEquipment(w.owner(), { kind: 'battery', manufacturer: 'ACME', model: 'b-10', values: {} })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'EQUIPMENT_EXISTS_IGNORING_CASE', existing: { id: entry.id, manufacturer: 'Acme', model: 'B-10' } },
        });
        // Another kind may hold the same names; an entry may change the case of its own names.
        await createEquipment(w.owner(), { kind: 'inverter', manufacturer: 'acme', model: 'b-10', values: {} });
        const other = await createEquipment(w.owner(), { kind: 'battery', manufacturer: 'Acme', model: 'B-20', values: {} });
        await expect(updateEquipment(w.owner(), other.id, { manufacturer: 'acme', model: 'B-10', values: {} }, 1)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'EQUIPMENT_EXISTS_IGNORING_CASE' },
        });
        expect(await updateEquipment(w.owner(), entry.id, { manufacturer: 'ACME', model: 'B-10', values: { usableEnergyKwh: 9.5 } }, 4)).toMatchObject({ manufacturer: 'ACME', version: 5 });

        // Never audited: no remark, no name, and a change of the remark named by its field alone.
        const entries = await audited('ELECTRICAL_EQUIPMENT_');
        expect(JSON.stringify(entries.map((e) => [e.details, e.detailsJson]))).not.toMatch(/Ivan|depot|Second supplier|Acme|ACME|B-10/);
        expect(entries.map((e) => (e.detailsJson as { changedFields?: string[] }).changedFields).filter(Boolean)).toEqual([
            ['usableEnergyKwh'],
            ['remark'],
            ['remark'],
            ['manufacturer'],
        ]);
    });

    it('imports a CSV all or nothing: every refusal named, a named entry replaced, the rest added, under the cap', async () => {
        const { a: tenantId } = w;
        const existing = await createEquipment(w.owner(), { kind: 'pv-module', manufacturer: 'Acme', model: 'A1', values: { pmaxWp: 400, iscA: 10 } });

        await expect(importEquipment(w.owner(), { kind: 'pv-module', csv: 'manufacturer,model,pmaxWp\nAcme,A2,9999\nAcme,A3,abc' })).rejects.toMatchObject({
            status: 400,
            details: {
                reason: 'EQUIPMENT_CSV_INVALID',
                problems: [
                    { line: 2, column: 'pmaxWp', problem: 'range' },
                    { line: 3, column: 'pmaxWp', problem: 'number' },
                ],
            },
        });
        // A name that is nothing once sanitised is refused, and nothing is written.
        await expect(importEquipment(w.owner(), { kind: 'pv-module', csv: 'manufacturer,model\nAcme,A9\n<b></b>,A8' })).rejects.toMatchObject({
            details: { reason: 'EQUIPMENT_CSV_INVALID', problems: [{ line: 3, column: 'manufacturer', problem: 'required' }] },
        });
        expect(await prisma.electricalEquipment.count({ where: { tenantId } })).toBe(1);

        expect(await importEquipment(w.owner(), { kind: 'pv-module', csv: 'manufacturer;model;pmaxWp;vocV\nAcme;A1;410;48,9\nAcme;A2;420;\nOther;B1;;50' })).toEqual({ created: 2, updated: 1 });
        const replaced = await getEquipment(w.owner(), existing.id);
        expect(replaced).toMatchObject({ version: 2, values: { pmaxWp: 410, vocV: 48.9 } });
        expect(replaced.values).not.toHaveProperty('iscA');
        expect((await listEquipment(w.owner(), ['pv-module'])).entries.map((e) => `${e.manufacturer} ${e.model}`)).toEqual(['Acme A1', 'Acme A2', 'Other B1']);
        const [imported] = await audited('ELECTRICAL_EQUIPMENT_IMPORTED');
        expect(imported!.detailsJson).toMatchObject({ category: 'custom', kind: 'pv-module', created: 2, updated: 1 });

        // Without regard to case: a row naming an entry in other capitals replaces it in place, with the file's spelling;
        // a remark column writes each row's remark (an empty cell clears it), a file without one keeps them.
        await expect(importEquipment(w.owner(), { kind: 'pv-module', csv: 'manufacturer,model\nAcme,C1\nACME,c1' })).rejects.toMatchObject({
            details: { reason: 'EQUIPMENT_CSV_INVALID', problems: [{ line: 3, problem: 'duplicateRow' }] },
        });
        expect(await importEquipment(w.owner(), { kind: 'pv-module', csv: 'manufacturer,model,pmaxWp,remark\nACME,a1,415,Spare stock <i>only</i>\nAcme,A2,420,' })).toEqual({
            created: 0,
            updated: 2,
        });
        expect(await getEquipment(w.owner(), existing.id)).toMatchObject({ manufacturer: 'ACME', model: 'a1', version: 3, values: { pmaxWp: 415 }, remark: 'Spare stock only' });
        expect(await importEquipment(w.owner(), { kind: 'pv-module', csv: 'manufacturer,model,pmaxWp\nacme,A1,416' })).toEqual({ created: 0, updated: 1 });
        expect(await getEquipment(w.owner(), existing.id)).toMatchObject({ manufacturer: 'acme', model: 'A1', values: { pmaxWp: 416 }, remark: 'Spare stock only' });
        expect(await prisma.electricalEquipment.count({ where: { tenantId } })).toBe(3);
        const lastImport = await audited('ELECTRICAL_EQUIPMENT_IMPORTED');
        expect(JSON.stringify(lastImport.map((e) => [e.details, e.detailsJson]))).not.toMatch(/Spare|Acme|ACME|acme/);

        // The cap: a library one short of full takes one more entry and no import that would pass it.
        await prisma.electricalEquipment.createMany({
            data: Array.from({ length: EQUIPMENT_LIBRARY_MAX - 4 }, (_, i) => ({ tenantId, kind: 'battery', manufacturer: 'Bulk', model: `M${i}`, valuesJson: {} })),
        });
        await expect(importEquipment(w.owner(), { kind: 'meter', csv: 'manufacturer,model\nM,1\nM,2' })).rejects.toMatchObject({ status: 409, details: { reason: 'EQUIPMENT_LIBRARY_FULL' } });
        await createEquipment(w.owner(), { kind: 'meter', manufacturer: 'M', model: '1', values: {} });
        await expect(createEquipment(w.owner(), { kind: 'meter', manufacturer: 'M', model: '2', values: {} })).rejects.toMatchObject({ status: 409, details: { reason: 'EQUIPMENT_LIBRARY_FULL' } });
        // A replacement adds nothing, so it passes at the cap.
        expect(await importEquipment(w.owner(), { kind: 'meter', csv: 'manufacturer,model,acSystem\nM,1,AC3' })).toEqual({ created: 0, updated: 1 });
        expect((await listEquipment(w.owner())).entries).toHaveLength(EQUIPMENT_LIBRARY_MAX);
    });

    it('holds the kind, the names and the values to their shape in the database', async () => {
        const { a: tenantId } = w;
        const row = (over: Record<string, unknown>) => ({ tenantId, kind: 'inverter', manufacturer: 'A', model: 'B', valuesJson: {}, ...over });
        await expect(prisma.electricalEquipment.create({ data: row({ kind: 'fuse' }) as never })).rejects.toThrow(/ElectricalEquipment_kind_known/);
        await expect(prisma.electricalEquipment.create({ data: row({ manufacturer: '' }) as never })).rejects.toThrow(/ElectricalEquipment_names_length/);
        await expect(prisma.electricalEquipment.create({ data: row({ model: 'x'.repeat(121) }) as never })).rejects.toThrow(/ElectricalEquipment_names_length/);
        await expect(prisma.electricalEquipment.create({ data: row({ valuesJson: [1] }) as never })).rejects.toThrow(/ElectricalEquipment_values_object/);
        // A remark is stored only as a ciphertext (the manifest's extension writes it; a plaintext writer is refused).
        await expect(prisma.electricalEquipment.create({ data: row({ remark: 'plain words' }) as never })).rejects.toThrow(/ElectricalEquipment_remark_ciphertext/);
        await prisma.electricalEquipment.create({ data: row({}) as never });
        await expect(prisma.electricalEquipment.create({ data: row({}) as never })).rejects.toThrow();
        // The names are unique per kind without regard to case, whoever writes them.
        await expect(prisma.electricalEquipment.create({ data: row({ manufacturer: 'a', model: 'b' }) as never })).rejects.toThrow(/ElectricalEquipment_names_unique|Unique constraint/);
        await prisma.electricalEquipment.create({ data: row({ kind: 'battery', manufacturer: 'a', model: 'b' }) as never });
        const indexes = await prisma.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE indexname = 'ElectricalEquipment_names_unique'`;
        expect(indexes[0]!.indexdef).toMatch(/UNIQUE INDEX .* \("tenantId", kind, lower\(manufacturer\), lower\(model\)\)/);
    });

    it('an outsider workspace neither reads, changes, deletes nor plants ElectricalEquipment rows', async () => {
        const entry = await createEquipment(w.owner(), { kind: 'battery', manufacturer: 'Acme', model: 'B5', values: { usableEnergyKwh: 4.8 }, remark: 'Supplier A only' });
        expect((await listEquipment(w.outsider())).entries).toEqual([]);
        // A's remark is read by A alone: B's read is a 404, and A's ciphertext is under A's key.
        expect((await getEquipment(w.owner(), entry.id)).remark).toBe('Supplier A only');
        await expect(getEquipment(w.outsider(), entry.id)).rejects.toMatchObject({ status: 404 });
        await expect(updateEquipment(w.outsider(), entry.id, { manufacturer: 'X', model: 'Y', values: {} }, 1)).rejects.toMatchObject({ status: 404 });
        await expect(deleteEquipment(w.outsider(), entry.id)).rejects.toMatchObject({ status: 404 });
        await runInPmContext(w.outsider(), async (db) => {
            expect(await db.electricalEquipment.count({ where: { tenantId: w.a } })).toBe(0);
            expect(await db.electricalEquipment.findFirst({ where: { id: entry.id } })).toBeNull();
            expect((await db.electricalEquipment.updateMany({ where: { id: entry.id }, data: { model: 'Z' } })).count).toBe(0);
            expect((await db.electricalEquipment.deleteMany({ where: { id: entry.id } })).count).toBe(0);
        });
        await expect(
            runInPmContext(w.outsider(), (db) => db.electricalEquipment.create({ data: { tenantId: w.a, kind: 'battery', manufacturer: 'P', model: 'Q', valuesJson: {} } })),
        ).rejects.toThrow();
        // B's own import writes B's rows alone, and its names do not collide with A's.
        expect(await importEquipment(w.outsider(), { kind: 'battery', csv: 'manufacturer,model\nAcme,B5' })).toEqual({ created: 1, updated: 0 });
        expect(await prisma.electricalEquipment.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ model: 'B5', version: 1, valuesJson: { usableEnergyKwh: 4.8 } });
        expect(await prisma.electricalEquipment.count({ where: { tenantId: w.a } })).toBe(1);
    });
});
