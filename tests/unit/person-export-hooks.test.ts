/* eslint-disable @typescript-eslint/no-explicit-any -- fake Prisma delegates */
/**
 * The modules that answer for a one-person export (F4 step 4), and what CRM's
 * exporter searches with: the contact's own keyed hashes, never a caller's.
 */
const collect = jest.fn(async (..._args: unknown[]) => ({ tables: [] as unknown[], notRead: [] as unknown[] }));
jest.mock('@/lib/dsar-person-export/collect', () => ({
    ...jest.requireActual('@/lib/dsar-person-export/collect'),
    collectPersonSection: (...a: unknown[]) => (collect as any)(...a),
}));

import { personExportHooks } from '@/app-layer/usecases/person-export/hooks';
import { crmPersonExporter } from '@/app-layer/usecases/crm/person-export';
import type { ModulePersonExporter } from '@/app-layer/usecases/person-export/types';
import { CRM_PERSON_EXPORT_MANIFEST } from '@/lib/modules/crm/person-export-manifest';
import { ERP_MEDICAL_TABLES, ERP_PAY_TABLES, ERP_TRADE_TABLES, erpPersonExporter } from '@/app-layer/usecases/erp/person-export';
import { pmPersonExporter } from '@/app-layer/usecases/pm/person-export';
import { ERP_PERSON_EXPORT_MANIFEST } from '@/lib/modules/erp/person-export-manifest';

beforeEach(() => collect.mockClear());

it('names CRM by its declared exporter', () => {
    const hooks: Partial<Record<string, ModulePersonExporter>> = personExportHooks();
    expect(hooks.CRM).toBe(crmPersonExporter);
    expect(hooks.ERP).toBe(erpPersonExporter);
    expect(hooks.PM).toBe(pmPersonExporter);
});

it('seals the pay and sickness tables of ERP with the key a reader needs', async () => {
    collect.mockResolvedValueOnce({
        tables: [
            { model: 'ErpEmployment', column: 'employeeId', use: 'SUBJECT', rows: [], truncated: false },
            { model: 'ErpPayslip', column: 'employmentId', use: 'SUBJECT', rows: [], truncated: false },
            { model: 'ErpSickDocument', column: 'employmentId', use: 'SUBJECT', rows: [], truncated: false },
        ],
        notRead: [],
    } as any);
    const out = await erpPersonExporter.read({} as any, 't1', { EMPLOYEE: 'e1' }, {});
    expect(collect).toHaveBeenCalledWith({}, ERP_PERSON_EXPORT_MANIFEST, { EMPLOYEE: 'e1' }, { tenantId: 't1' });
    expect(out.tables.map((t) => [t.model, t.sealedBy])).toEqual([
        ['ErpEmployment', undefined],
        ['ErpPayslip', 'erp.payroll_view'],
        ['ErpSickDocument', 'erp.medical_view'],
    ]);
});

it('names only tables ERP\'s manifest reads', () => {
    for (const m of [...ERP_PAY_TABLES, ...ERP_MEDICAL_TABLES, ...ERP_TRADE_TABLES]) expect(ERP_PERSON_EXPORT_MANIFEST).toHaveProperty(m);
});

it("searches CRM with the contact's own address and number hashes", async () => {
    const db: any = { crmPerson: { findFirst: jest.fn(async () => ({ emailHash: 'e1', phoneHash: null })) } };
    await crmPersonExporter.read(db, 't1', { CRM_CONTACT: 'p1' }, {});
    expect(db.crmPerson.findFirst.mock.calls[0][0].where).toEqual({ id: 'p1', tenantId: 't1' });
    expect(collect).toHaveBeenCalledWith(db, CRM_PERSON_EXPORT_MANIFEST, { CRM_CONTACT: 'p1' }, { tenantId: 't1', keyValues: ['e1'] });
});

it('searches no hash for a person who is not a CRM contact', async () => {
    const db: any = { crmPerson: { findFirst: jest.fn() } };
    await crmPersonExporter.read(db, 't1', { ACCOUNT: 'u1' }, {});
    expect(db.crmPerson.findFirst).not.toHaveBeenCalled();
    expect(collect).toHaveBeenCalledWith(db, CRM_PERSON_EXPORT_MANIFEST, { ACCOUNT: 'u1' }, { tenantId: 't1', keyValues: [] });
});

it("finds an individual customer through the contact's CRM accounts, and seals the trade", async () => {
    const db: any = {
        erpCrmMapping: { findMany: jest.fn(async () => [{ customerId: 'c1' }, { customerId: 'c2' }]) },
        erpCustomer: { findMany: jest.fn(async () => [{ id: 'c1', legalName: 'Petar', partyKind: 'PERSON' }]) },
    };
    collect.mockResolvedValueOnce({ tables: [{ model: 'ErpSalesDocument', column: 'customerId', use: 'SUBJECT', rows: [], truncated: false }], notRead: [] } as any);
    const out = await erpPersonExporter.read(db, 't1', { CRM_CONTACT: 'p1' }, { crmAccountIds: ['a1'] });
    expect(db.erpCrmMapping.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 't1', crmEntity: 'CRM_ACCOUNT', crmRecordId: { in: ['a1'] }, state: 'EFFECTIVE' });
    expect(db.erpCustomer.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 't1', id: { in: ['c1', 'c2'] }, partyKind: 'PERSON' });
    expect(collect.mock.calls.at(-1)?.[3]).toEqual({ tenantId: 't1', throughIds: { ErpCustomer: ['c1'] } });
    expect(out.tables.map((t) => [t.model, t.sealedBy])).toEqual([
        ['ErpCustomer', 'erp_accounting.view'],
        ['ErpSalesDocument', 'erp_accounting.view'],
    ]);
});
