/* eslint-disable @typescript-eslint/no-explicit-any -- fake Prisma delegates */
/**
 * The modules that answer for a one-person export (F4 step 4), and what CRM's
 * exporter searches with: the contact's own keyed hashes, never a caller's.
 */
const collect = jest.fn(async () => ({ tables: [], notRead: [] }));
jest.mock('@/lib/dsar-person-export/collect', () => ({ collectPersonSection: (...a: unknown[]) => (collect as any)(...a) }));

import { personExportHooks } from '@/app-layer/usecases/person-export-hooks';
import { crmPersonExporter } from '@/app-layer/usecases/crm/person-export';
import type { ModulePersonExporter } from '@/app-layer/usecases/person-export-types';
import { CRM_PERSON_EXPORT_MANIFEST } from '@/lib/modules/crm/person-export-manifest';

beforeEach(() => collect.mockClear());

it('names CRM by its declared exporter', () => {
    const hooks: Partial<Record<string, ModulePersonExporter>> = personExportHooks();
    expect(hooks.CRM).toBe(crmPersonExporter);
});

it("searches CRM with the contact's own address and number hashes", async () => {
    const db: any = { crmPerson: { findFirst: jest.fn(async () => ({ emailHash: 'e1', phoneHash: null })) } };
    await crmPersonExporter.read(db, 't1', { CRM_CONTACT: 'p1' });
    expect(db.crmPerson.findFirst.mock.calls[0][0].where).toEqual({ id: 'p1', tenantId: 't1' });
    expect(collect).toHaveBeenCalledWith(db, CRM_PERSON_EXPORT_MANIFEST, { CRM_CONTACT: 'p1' }, { tenantId: 't1', keyValues: ['e1'] });
});

it('searches no hash for a person who is not a CRM contact', async () => {
    const db: any = { crmPerson: { findFirst: jest.fn() } };
    await crmPersonExporter.read(db, 't1', { ACCOUNT: 'u1' });
    expect(db.crmPerson.findFirst).not.toHaveBeenCalled();
    expect(collect).toHaveBeenCalledWith(db, CRM_PERSON_EXPORT_MANIFEST, { ACCOUNT: 'u1' }, { tenantId: 't1', keyValues: [] });
});
