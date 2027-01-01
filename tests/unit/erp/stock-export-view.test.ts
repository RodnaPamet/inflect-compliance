/**
 * What a stock export's read offers each reader, and the references its files name (P26.3).
 */
import { makeRequestContext } from '../../helpers/make-context';
import { exportAltered, exportView, worksOnExports, type ExportProgress, type ExportRow } from '@/app-layer/usecases/erp/costing/exports-records';
import { EXPORT_START, journalRef, supplierRef } from '@/app-layer/usecases/erp/costing/exports-rows';
import type { RequestContext } from '@/app-layer/types';
import { STOCK_EXPORT_KINDS } from '@/lib/erp/costing/export/contract';

const reader = (keys: Partial<RequestContext['appPermissions']['erp_accounting']>, over: Partial<RequestContext> = {}): RequestContext => {
    const ctx = makeRequestContext('OWNER', over);
    const none = { ...ctx.appPermissions.erp_accounting, accounting_manage: false, accounting_approve: false };
    return { ...ctx, appPermissions: { ...ctx.appPermissions, erp_accounting: { ...none, ...keys } } };
};
const keeper = () => reader({ accounting_manage: true });
const approver = () => reader({ accounting_approve: true });

const parts = Object.fromEntries(STOCK_EXPORT_KINDS.map((kind) => [kind, 2])) as ExportProgress['parts'];
const progress: Pick<ExportProgress, 'pins' | 'file' | 'cursor' | 'parts' | 'tallies'> = {
    pins: {
        exportCode: 'BGE-EXP-0001', company: 'Test company', timeZone: 'Europe/Sofia', warehouses: [{ id: 'w1', code: 'SOF', label: 'Sofia' }], costPolicy: 'weighted_average',
        costPolicies: [], outside: { booked_after_period: { entries: 0, value_change: '0.00' }, held_after_period: { movements: 0 }, in_transit: { transfer_lines: 0, value: '0.00' } },
    },
    file: 5, cursor: EXPORT_START, parts, tallies: {},
};
const row = (exportStatus: ExportRow['exportStatus']): ExportRow => ({
    id: 'e1', exportStatus, startsOn: new Date('2026-11-01T00:00:00.000Z'), endsOn: new Date('2026-11-30T00:00:00.000Z'), progressJson: progress, manifestText: 'text',
    changesJson: null, commandHash: 'hash', files: [],
} as unknown as ExportRow);
const offered = (status: ExportRow['exportStatus'], ctx: RequestContext): string[] =>
    Object.entries(exportView(row(status), ctx).can).filter(([, may]) => may).map(([step]) => step);

describe('the steps a read offers', () => {
    it('follow the export and the key', () => {
        expect(offered('BUILDING', keeper())).toEqual(['build', 'reject']);
        expect(offered('PREPARED', keeper())).toEqual(['reject', 'download']);
        expect(offered('PREPARED', approver())).toEqual(['approve', 'download']);
        expect(offered('APPROVED', approver())).toEqual(['withdraw', 'download']);
        expect(offered('APPROVED', keeper())).toEqual(['revise', 'download']);
        expect(offered('WITHDRAWN', approver())).toEqual([]);
    });

    it('are none for a reader before the release, and none ever for a key', () => {
        expect(offered('PREPARED', reader({}))).toEqual([]);
        expect(offered('APPROVED', reader({}))).toEqual(['download']);
        const machine = reader({ accounting_manage: true, accounting_approve: true }, { apiKeyId: 'k1' });
        expect(worksOnExports(machine)).toBe(false);
        expect(offered('PREPARED', machine)).toEqual([]);
    });

    it('never carry the stored text or the working notes', () => {
        const view = exportView(row('PREPARED'), keeper());
        expect(Object.keys(view)).not.toEqual(expect.arrayContaining(['progressJson']));
        expect(Object.keys(view)).not.toEqual(expect.arrayContaining(['manifestText']));
        expect(view.build).toEqual({ filesRead: 5, parts: 10, rows: 0 });
    });
});

it('names a supplier and a journal by number', () => {
    expect([supplierRef(7), supplierRef(12345), journalRef(31)]).toEqual(['SUP-0007', 'SUP-12345', 'J-31']);
});

it('says which check a stored file failed', () => {
    expect(exportAltered('FILE_HASH', 'stock').details).toEqual({ reason: 'ERP_EXPORT_ALTERED', code: 'FILE_HASH', kind: 'stock' });
});
