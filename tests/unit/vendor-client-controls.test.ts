/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */

/**
 * Unit tests for `src/app-layer/usecases/vendor-client-controls.ts` (#6017).
 *
 * The rules under test: the text is sanitised and never reaches an audit row;
 * the source report must be this vendor's SOC 1 / SOC 2 report; the control
 * must be a live control of the workspace; a vendor holds at most 200; a
 * deleted control reads as not linked; and an empty list is not "covered".
 */

const mockDb = {
    vendor: { findFirst: jest.fn() },
    vendorDocument: { findFirst: jest.fn() },
    control: { findFirst: jest.fn() },
} as any;

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: any, fn: (db: any) => any) => fn(mockDb)),
}));

jest.mock('@/app-layer/repositories/VendorRepository', () => ({
    MAX_CLIENT_CONTROLS_PER_VENDOR: 200,
    VendorClientControlRepository: {
        listByVendor: jest.fn(),
        countByVendor: jest.fn(),
        findOwned: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        deleteOwned: jest.fn(),
    },
}));

jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));

jest.mock('@/lib/cache/list-cache', () => ({ bumpEntityCacheVersion: jest.fn() }));

jest.mock('@/lib/security/sanitize', () => ({
    sanitizePlainText: jest.fn((s: string) => `SAN::${s}`),
}));

import { VendorClientControlRepository } from '@/app-layer/repositories/VendorRepository';
import { logEvent } from '@/app-layer/events/audit';
import { sanitizePlainText } from '@/lib/security/sanitize';
import {
    listVendorClientControls,
    addVendorClientControl,
    updateVendorClientControl,
    removeVendorClientControl,
} from '@/app-layer/usecases/vendor-client-controls';
import { makeRequestContext } from '../helpers/make-context';

const repo = VendorClientControlRepository as unknown as Record<string, jest.Mock>;
const mockLog = logEvent as jest.Mock;

function stored(over: Partial<Record<string, unknown>> = {}) {
    return {
        id: 'cc-1',
        vendorId: 'v-1',
        reference: 'CUEC 4',
        description: 'Review user access each quarter',
        documentId: null,
        controlId: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        document: null,
        control: null,
        ...over,
    };
}

const liveControl = { id: 'c-1', code: 'AC-1', name: 'Access review', status: 'IMPLEMENTED', deletedAt: null };

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.vendor.findFirst.mockResolvedValue({ id: 'v-1' });
    mockDb.vendorDocument.findFirst.mockResolvedValue({ type: 'SOC1_TYPE2' });
    mockDb.control.findFirst.mockResolvedValue({ id: 'c-1' });
    repo.countByVendor.mockResolvedValue(0);
    repo.create.mockImplementation(async (_db: any, _ctx: any, vendorId: string, data: any) =>
        stored({ vendorId, ...data, id: 'cc-new' }),
    );
});

const editor = () => makeRequestContext('EDITOR');
const reader = () => makeRequestContext('READER');

describe('listVendorClientControls', () => {
    it('counts only rows linked to a live control, and reports a deleted one as not linked', async () => {
        repo.listByVendor.mockResolvedValue([
            stored({ id: 'a', controlId: 'c-1', control: liveControl }),
            stored({ id: 'b', controlId: 'c-2', control: { ...liveControl, id: 'c-2', deletedAt: new Date() } }),
            stored({ id: 'c' }),
        ]);
        const out = await listVendorClientControls(reader(), 'v-1');
        expect(out.summary).toEqual({ total: 3, linked: 1, truncated: false });
        const deleted = out.rows.find((r) => r.id === 'b')!;
        expect(deleted.control).toBeNull();
        expect(deleted.controlDeleted).toBe(true);
        expect(out.rows.find((r) => r.id === 'c')!.controlDeleted).toBe(false);
    });

    it('reports an empty list as zero of zero, not as covered', async () => {
        repo.listByVendor.mockResolvedValue([]);
        const out = await listVendorClientControls(reader(), 'v-1');
        expect(out.summary).toEqual({ total: 0, linked: 0, truncated: false });
    });

    it('marks a read past the cap as truncated and returns no more than the cap', async () => {
        repo.listByVendor.mockResolvedValue(Array.from({ length: 201 }, (_, i) => stored({ id: `r${i}` })));
        const out = await listVendorClientControls(reader(), 'v-1');
        expect(out.rows).toHaveLength(200);
        expect(out.summary.truncated).toBe(true);
    });

    it('refuses a vendor that is not live in the workspace', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(null);
        await expect(listVendorClientControls(reader(), 'v-x')).rejects.toThrow(/Vendor not found/);
        expect(repo.listByVendor).not.toHaveBeenCalled();
    });
});

describe('addVendorClientControl', () => {
    it('sanitises both texts and writes an audit row carrying ids, never the text', async () => {
        await addVendorClientControl(editor(), 'v-1', {
            reference: 'CUEC 4',
            description: 'Review access',
            documentId: 'd-1',
            controlId: 'c-1',
        });
        expect(sanitizePlainText).toHaveBeenCalledWith('CUEC 4');
        expect(sanitizePlainText).toHaveBeenCalledWith('Review access');
        expect(repo.create).toHaveBeenCalledWith(mockDb, expect.anything(), 'v-1', {
            reference: 'SAN::CUEC 4',
            description: 'SAN::Review access',
            documentId: 'd-1',
            controlId: 'c-1',
        });
        expect(mockLog).toHaveBeenCalledTimes(1);
        const row = mockLog.mock.calls[0][2];
        expect(row.action).toBe('VENDOR_CLIENT_CONTROL_ADDED');
        expect(JSON.stringify(row)).not.toContain('Review access');
        expect(JSON.stringify(row)).not.toContain('CUEC 4');
    });

    it('refuses a caller without vendors.edit', async () => {
        await expect(
            addVendorClientControl(reader(), 'v-1', { description: 'x' }),
        ).rejects.toThrow();
        expect(repo.create).not.toHaveBeenCalled();
    });

    it('refuses a description that is empty once sanitised', async () => {
        (sanitizePlainText as jest.Mock).mockImplementationOnce(() => '   ');
        await expect(addVendorClientControl(editor(), 'v-1', { description: '<b></b>' })).rejects.toThrow(
            /Describe the client-side control/,
        );
        expect(repo.create).not.toHaveBeenCalled();
    });

    it("refuses a report that is not one of this vendor's documents", async () => {
        mockDb.vendorDocument.findFirst.mockResolvedValue(null);
        await expect(
            addVendorClientControl(editor(), 'v-1', { description: 'x', documentId: 'other-vendors-doc' }),
        ).rejects.toThrow(/not one of this vendor/);
        expect(mockDb.vendorDocument.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: 'other-vendors-doc', vendorId: 'v-1' }) }),
        );
        expect(repo.create).not.toHaveBeenCalled();
    });

    it('refuses a bridge letter as the source report', async () => {
        mockDb.vendorDocument.findFirst.mockResolvedValue({ type: 'BRIDGE_LETTER' });
        await expect(
            addVendorClientControl(editor(), 'v-1', { description: 'x', documentId: 'd-1' }),
        ).rejects.toThrow(/SOC 1 or SOC 2/);
        expect(repo.create).not.toHaveBeenCalled();
    });

    it('refuses a control that is not a live control of the workspace', async () => {
        mockDb.control.findFirst.mockResolvedValue(null);
        await expect(
            addVendorClientControl(editor(), 'v-1', { description: 'x', controlId: 'foreign' }),
        ).rejects.toThrow(/not one of this workspace/);
        expect(mockDb.control.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: 'foreign', deletedAt: null }) }),
        );
        expect(repo.create).not.toHaveBeenCalled();
    });

    it('refuses the 201st row', async () => {
        repo.countByVendor.mockResolvedValue(200);
        await expect(addVendorClientControl(editor(), 'v-1', { description: 'x' })).rejects.toThrow(/at most 200/);
        expect(repo.create).not.toHaveBeenCalled();
    });
});

describe('updateVendorClientControl', () => {
    it('writes and audits only the fields that changed, naming them without their text', async () => {
        repo.findOwned.mockResolvedValue(stored({ reference: 'SAN::CUEC 4' }));
        repo.update.mockImplementation(async (_db: any, _ctx: any, id: string, data: any) => stored({ id, ...data }));
        await updateVendorClientControl(editor(), 'v-1', 'cc-1', {
            reference: 'CUEC 4',
            controlId: 'c-1',
        });
        expect(repo.update).toHaveBeenCalledWith(mockDb, expect.anything(), 'cc-1', {
            reference: 'SAN::CUEC 4',
            controlId: 'c-1',
        });
        const row = mockLog.mock.calls[0][2];
        expect(row.action).toBe('VENDOR_CLIENT_CONTROL_UPDATED');
        expect(row.detailsJson.changedFields).toEqual(['controlId']);
        expect(JSON.stringify(row)).not.toContain('CUEC');
    });

    it('writes nothing when nothing changed', async () => {
        repo.findOwned.mockResolvedValue(stored({ reference: 'SAN::CUEC 4' }));
        await updateVendorClientControl(editor(), 'v-1', 'cc-1', { reference: 'CUEC 4' });
        expect(repo.update).not.toHaveBeenCalled();
        expect(mockLog).not.toHaveBeenCalled();
    });

    it("refuses a row that is not this vendor's", async () => {
        repo.findOwned.mockResolvedValue(null);
        await expect(
            updateVendorClientControl(editor(), 'v-1', 'cc-other', { description: 'x' }),
        ).rejects.toThrow(/not found/);
        expect(repo.update).not.toHaveBeenCalled();
    });
});

describe('removeVendorClientControl', () => {
    it('deletes the row and audits it by id', async () => {
        repo.deleteOwned.mockResolvedValue(1);
        await removeVendorClientControl(editor(), 'v-1', 'cc-1');
        expect(repo.deleteOwned).toHaveBeenCalledWith(mockDb, expect.anything(), 'v-1', 'cc-1');
        expect(mockLog.mock.calls[0][2]).toEqual(
            expect.objectContaining({ action: 'VENDOR_CLIENT_CONTROL_REMOVED', entityId: 'v-1' }),
        );
    });

    it("refuses a row that is not this vendor's", async () => {
        repo.deleteOwned.mockResolvedValue(0);
        await expect(removeVendorClientControl(editor(), 'v-1', 'cc-other')).rejects.toThrow(/not found/);
        expect(mockLog).not.toHaveBeenCalled();
    });

    it('refuses a caller without vendors.edit', async () => {
        await expect(removeVendorClientControl(reader(), 'v-1', 'cc-1')).rejects.toThrow();
        expect(repo.deleteOwned).not.toHaveBeenCalled();
    });
});
