/**
 * The Integrations tab's read over stored rows it must tolerate: a scanner
 * with two scans (the latest wins), unreadable or incomplete sources, grants
 * without high permissions, an unknown product kind, findings whose reference
 * names no code, and an item read past its cap. Also the list clamp and two
 * ingest refusals' metric reasons. Prisma is a mock.
 */
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock('@/lib/observability/integration-metrics', () => ({ recordThirdPartyAppScanOutcome: jest.fn() }));

const mockDb = {
    thirdPartyAppScan: { findMany: jest.fn(), findFirst: jest.fn() },
    agentHarnessScannerKey: { findMany: jest.fn() },
    registeredAgent: { findMany: jest.fn() },
    thirdPartyAppScanItem: { findMany: jest.fn() },
    finding: { findMany: jest.fn() },
};

import {
    getThirdPartyAppInventory,
    ingestThirdPartyAppReport,
    listThirdPartyAppScans,
} from '@/app-layer/usecases/third-party-app-scans';
import { recordThirdPartyAppScanOutcome } from '@/lib/observability/integration-metrics';
import { makeRequestContext } from '../helpers/make-context';
import { createFakeScanner } from '../helpers/agent-harness-fake-scanner';
import { integrationsBody } from '../helpers/third-party-app-fake-report';

const admin = () => makeRequestContext('ADMIN');
const ENTRA_SOURCE = { kind: 'entra-integrations', status: 'COMPLETE', rows: 3, signInActivity: { status: 'COMPLETE', rows: 1 } };

function scan(id: string, scannerAgentId: string, over: Record<string, unknown> = {}) {
    return {
        id,
        scanRef: `ref-${id}`,
        scannerAgentId,
        scannerVersion: '0.29.0',
        asOf: new Date('2026-12-01T00:00:00.000Z'),
        complete: true,
        applicationCount: 3,
        unusedDays: 90,
        sourcesJson: [ENTRA_SOURCE],
        createdAt: new Date('2026-12-01T01:00:00.000Z'),
        ...over,
    };
}

function item(scanId: string, applicationId: string, over: Record<string, unknown> = {}, appOver: Record<string, unknown> = {}) {
    return {
        scanId,
        appId: `app-${applicationId}`,
        privilege: 'NOT_HIGH',
        usage: 'NOT_CONCLUDED',
        daysSinceSignIn: null,
        classes: [],
        grantsJson: null,
        publisherVerified: null,
        ownerCount: null,
        app: {
            applicationId,
            sourceKind: 'entra-integrations',
            displayName: `App ${applicationId}`,
            publisherAppId: null,
            publisherAppSlug: null,
            ...appOver,
        },
        ...over,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.thirdPartyAppScan.findMany.mockResolvedValue([]);
    mockDb.agentHarnessScannerKey.findMany.mockResolvedValue([]);
    mockDb.registeredAgent.findMany.mockResolvedValue([]);
    mockDb.thirdPartyAppScanItem.findMany.mockResolvedValue([]);
    mockDb.finding.findMany.mockResolvedValue([]);
});

describe('listThirdPartyAppScans', () => {
    it('clamps the page to between 1 and 200 scans', async () => {
        await listThirdPartyAppScans(admin(), { take: -3 });
        await listThirdPartyAppScans(admin(), { take: 999 });
        expect(mockDb.thirdPartyAppScan.findMany.mock.calls.map((c) => c[0].take)).toEqual([1, 200]);
    });
});

describe('getThirdPartyAppInventory', () => {
    it('reads nothing more with no scan and no key holder, and clamps the window and row cap', async () => {
        const view = await getThirdPartyAppInventory(admin(), { scanWindow: 0, rowCap: 0 });
        expect(view).toEqual({
            sections: [],
            scannersNotShown: 0,
            scannersWithoutScan: { rows: [], truncated: false },
            scanWindow: 1,
            scansTruncated: false,
            findingsTruncated: false,
        });
        expect(mockDb.thirdPartyAppScan.findMany.mock.calls[0][0].take).toBe(2);
        expect(mockDb.registeredAgent.findMany).not.toHaveBeenCalled();
        expect(mockDb.thirdPartyAppScanItem.findMany).not.toHaveBeenCalled();
    });

    it("shows each scanner's latest scan only, and names a deleted or unknown scanner as null", async () => {
        mockDb.thirdPartyAppScan.findMany.mockResolvedValue([scan('s-new', 'scanner-a'), scan('s-old', 'scanner-a')]);
        mockDb.agentHarnessScannerKey.findMany.mockResolvedValue([{ agentId: 'scanner-a' }, { agentId: 'scanner-idle' }]);
        mockDb.registeredAgent.findMany.mockResolvedValue([{ id: 'scanner-a', name: 'Georgi scanner', deletedAt: new Date() }]);
        const view = await getThirdPartyAppInventory(admin());
        expect(view.sections.map((s) => s.scan.id)).toEqual(['s-new']);
        expect(view.sections[0].scan.scannerName).toBeNull();
        expect(view.scannersWithoutScan.rows).toEqual([{ agentId: 'scanner-idle', name: null }]);
    });

    it('reads unparseable sources as null and the scan as INCOMPLETE; an incomplete source keeps its reasons', async () => {
        mockDb.thirdPartyAppScan.findMany.mockResolvedValue([
            scan('s-bad', 'scanner-a', { sourcesJson: { not: 'a list' } }),
            scan('s-part', 'scanner-b', {
                complete: false,
                sourcesJson: [
                    {
                        kind: 'entra-integrations',
                        status: 'INCOMPLETE',
                        reason: 'RATE_LIMITED',
                        rows: 2,
                        signInActivity: { status: 'INCOMPLETE', reason: 'TIME_BOX', rows: 0 },
                    },
                ],
            }),
        ]);
        mockDb.registeredAgent.findMany.mockResolvedValue([{ id: 'scanner-b', name: 'Elena scanner', deletedAt: null }]);
        mockDb.finding.findMany.mockResolvedValue([
            { id: 'f-src', sourceRef: 'INTEGRATION_EMPTY_INVENTORY:entra-integrations@scanner-b', severity: 'MEDIUM' },
            { id: 'f-null', sourceRef: null, severity: 'LOW' },
            { id: 'f-nocode', sourceRef: ':no-code', severity: 'LOW' },
        ]);
        const view = await getThirdPartyAppInventory(admin());
        const [bad, part] = view.sections;
        expect(bad.sources).toBeNull();
        expect(bad.scan.completeness).toBe('INCOMPLETE');
        expect(part.scan.scannerName).toBe('Elena scanner');
        expect(part.sources).toEqual([
            {
                kind: 'entra-integrations',
                product: expect.any(String),
                status: 'INCOMPLETE',
                reason: 'RATE_LIMITED',
                rows: 2,
                signIn: 'INCOMPLETE',
                signInReason: 'TIME_BOX',
                openFindings: [{ code: 'INTEGRATION_EMPTY_INVENTORY', findingId: 'f-src', severity: 'MEDIUM' }],
            },
        ]);
    });

    it('marks every section unread, with no rows, when the items read past their cap', async () => {
        mockDb.thirdPartyAppScan.findMany.mockResolvedValue([scan('s1', 'scanner-a')]);
        mockDb.thirdPartyAppScanItem.findMany.mockResolvedValue(
            Array.from({ length: 15_001 }, (_v, n) => item('s1', `id-${n}`)),
        );
        const view = await getThirdPartyAppInventory(admin());
        expect(view.sections[0]).toMatchObject({ rows: [], rowsTruncated: false, rowsUnread: true });
    });

    it('orders rows by findings, then privilege (unknown last), then application id, and reads grants defensively', async () => {
        mockDb.thirdPartyAppScan.findMany.mockResolvedValue([scan('s1', 'scanner-a')]);
        mockDb.thirdPartyAppScanItem.findMany.mockResolvedValue([
            item('s1', 'zeta', { privilege: 'NOT_HIGH' }),
            item('s1', 'alpha', { privilege: 'NOT_HIGH' }),
            item('s1', 'mid', { privilege: 'NOT_HIGH' }),
            item('s1', 'odd', { privilege: 'SOMETHING_NEW' }),
            item(
                's1',
                'granted',
                {
                    privilege: 'HIGH',
                    grantsJson: { high: [{ name: 'Mail.ReadWrite' }, 'loose-string', null, { name: 42 }], unknown: ['x', 'y'] },
                },
                { sourceKind: 'future-integrations' },
            ),
        ]);
        mockDb.finding.findMany.mockResolvedValue([{ id: 'f1', sourceRef: 'INTEGRATION_NO_OWNER:mid', severity: 'HIGH' }]);
        const view = await getThirdPartyAppInventory(admin(), { rowCap: 3 });
        const [section] = view.sections;
        expect(section.rows.map((r) => r.applicationId)).toEqual(['mid', 'granted', 'alpha']);
        expect(section.rowsTruncated).toBe(true);
        const granted = section.rows[1];
        expect(granted.product).toBe('future-integrations');
        expect(granted.highPermissions).toEqual(['Mail.ReadWrite']);
        expect(granted.highPermissionCount).toBe(1);
        expect(granted.unknownPermissionCount).toBe(2);
        expect(granted.publisher.state).toBe('NOT_KNOWN');
        const alpha = section.rows[2];
        expect(alpha.highPermissions).toEqual([]);
        expect(alpha.unknownPermissionCount).toBe(0);
    });

    it('lists an application with an unrecognised privilege after every known one', async () => {
        mockDb.thirdPartyAppScan.findMany.mockResolvedValue([scan('s1', 'scanner-a')]);
        mockDb.thirdPartyAppScanItem.findMany.mockResolvedValue([
            item('s1', 'b-odd', { privilege: 'SOMETHING_NEW' }),
            item('s1', 'a-odd', { privilege: 'SOMETHING_NEW' }),
            item('s1', 'c-high', { privilege: 'HIGH' }),
        ]);
        const view = await getThirdPartyAppInventory(admin());
        expect(view.sections[0].rows.map((r) => r.applicationId)).toEqual(['c-high', 'a-odd', 'b-odd']);
    });
});

describe('ingest refusals counted by reason', () => {
    it('refuses a signer whose registered fingerprint does not match its key', async () => {
        const scanner = createFakeScanner();
        mockDb.agentHarnessScannerKey.findMany.mockResolvedValue([
            { id: 'k1', agentId: 'scanner-a', publicKey: scanner.publicKeyHex, publicKeyMlDsa: null, keyFingerprint: 'other' },
        ]);
        const raw = scanner.serialise(integrationsBody('scanner-a', 'scan-0001'));
        await expect(ingestThirdPartyAppReport(admin(), raw)).rejects.toThrow('third_party_app_report_refused: UNTRUSTED_SIGNER');
        expect(recordThirdPartyAppScanOutcome).toHaveBeenCalledWith({ outcome: 'refused', reason: 'UNTRUSTED_SIGNER' });
    });

    it('counts a bare thrown value as ERROR and rethrows it', async () => {
        mockDb.agentHarnessScannerKey.findMany.mockRejectedValue('connection lost');
        await expect(ingestThirdPartyAppReport(admin(), '{}')).rejects.toBe('connection lost');
        expect(recordThirdPartyAppScanOutcome).toHaveBeenCalledWith({ outcome: 'refused', reason: 'ERROR' });
    });
});
