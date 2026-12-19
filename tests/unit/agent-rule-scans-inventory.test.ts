/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */
/**
 * The Agent surface tab's reads (`getAgentRuleInventory`, `listAgentRuleScans`)
 * and the ingest's refusal accounting, against a database whose every answer
 * the test chooses. The in-memory store of `agent-rule-scans.test.ts` writes
 * only well-formed rows; here the stored JSON, references and names are the
 * shapes the read must survive:
 *
 *   1. THE WINDOWS: the scan window and the row cap default and are clamped.
 *   2. THE SECTIONS: at most MAX_AGENT_RULE_SECTIONS scanners, the rest
 *      counted; a retired scanner and a key holder with no agent row are
 *      unnamed, never dropped.
 *   3. THE FINDINGS: a reference with no scanner, and one with no item, is
 *      left out; the rest are most severe first, then by locator; a cap is
 *      reported as truncated.
 *   4. THE STORED JSON: origins and population that do not read are shown as
 *      nothing, never as a clean read; an outcome the tab does not know is
 *      NOT_CONCLUDED.
 *   5. THE INGEST'S REFUSALS: a key row whose stored fingerprint is not its
 *      key's is untrusted, and a failure that carries no refusal code is
 *      counted as ERROR.
 */
const mockRun = jest.fn();
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (...a: unknown[]) => mockRun(...a),
}));
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: jest.fn(async () => undefined),
}));
const mockRecordOutcome = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordAgentRuleScanOutcome: (...a: unknown[]) => mockRecordOutcome(...a),
}));

import {
    AGENT_RULE_FINDING_SOURCE_KIND,
    AGENT_RULE_ROW_CAP,
    AGENT_RULE_SCAN_WINDOW,
    MAX_AGENT_RULE_SECTIONS,
    getAgentRuleInventory,
    ingestAgentRuleReport,
    listAgentRuleScans,
} from '@/app-layer/usecases/agent-rule-scans';

import { makeRequestContext } from '../helpers/make-context';
import { createFakeScanner } from '../helpers/agent-harness-fake-scanner';
import { agentRulesBody } from '../helpers/agent-rule-fake-report';

const TENANT = 'tenant-1';
const ctx = () => makeRequestContext('OWNER', { tenantId: TENANT });

function makeDb() {
    return {
        agentRuleScan: { findMany: jest.fn(async () => [] as any[]), findFirst: jest.fn(async () => null) },
        agentHarnessScannerKey: { findMany: jest.fn(async () => [] as any[]) },
        registeredAgent: { findMany: jest.fn(async () => [] as any[]) },
        finding: { findMany: jest.fn(async () => [] as any[]) },
        agentRuleScanItem: { groupBy: jest.fn(async () => [] as any[]) },
    };
}

let db = makeDb();

beforeEach(() => {
    jest.clearAllMocks();
    db = makeDb();
    mockRun.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
});

let seq = 0;
function scan(scannerAgentId: string, over: Record<string, unknown> = {}) {
    seq += 1;
    return {
        id: `scan_${seq}`,
        scanRef: `s${seq}`,
        scannerAgentId,
        scannerVersion: '1.0.0',
        asOf: new Date(Date.UTC(2026, 11, 1, 0, 0, seq)),
        complete: true,
        outcome: 'FINDINGS',
        subjects: 3,
        flagged: 1,
        findingCount: 1,
        populationJson: [{ source: 'mcp', status: 'COMPLETE' }],
        originsJson: [{ ref: 'mcp:a', status: 'COMPLETE', subjects: 3 }],
        ...over,
    };
}

const item = (sourceRef: string, locator: string, over: Record<string, unknown> = {}) => ({
    sourceRef,
    originRef: 'mcp:a',
    code: 'MCP_PROMPT_INJECTION',
    ruleId: 'cisco-mcp:instruction-override',
    subjectRef: 'mcp:a:tool:t',
    locator,
    ...over,
});

describe('1. the windows', () => {
    it('with no option the window is AGENT_RULE_SCAN_WINDOW (read one past it) and an empty workspace reads nothing more', async () => {
        const view = await getAgentRuleInventory(ctx());
        expect(db.agentRuleScan.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: TENANT },
            take: AGENT_RULE_SCAN_WINDOW + 1,
        }));
        expect(view).toEqual({ sections: [], scannersWithoutScan: [], scannersNotShown: 0, scansTruncated: false });
        // No scanner to name, no section to fill: no agent, finding or item read.
        expect(db.registeredAgent.findMany).not.toHaveBeenCalled();
        expect(db.finding.findMany).not.toHaveBeenCalled();
        expect(db.agentRuleScanItem.groupBy).not.toHaveBeenCalled();
    });

    it.each([
        [0, 2],
        [-5, 2],
        [10, 11],
        [AGENT_RULE_SCAN_WINDOW * 10, AGENT_RULE_SCAN_WINDOW + 1],
    ])('a scan window of %p reads %p scans', async (scanWindow, take) => {
        await getAgentRuleInventory(ctx(), { scanWindow });
        expect(db.agentRuleScan.findMany).toHaveBeenCalledWith(expect.objectContaining({ take }));
    });

    it('more scans than the window is scansTruncated, and only the window is judged', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([scan('a1'), scan('a2'), scan('a3')]);
        const view = await getAgentRuleInventory(ctx(), { scanWindow: 2 });
        expect(view.scansTruncated).toBe(true);
        expect(view.sections.map((s) => s.scannerAgentId)).toEqual(['a1', 'a2']);
    });

    it('a row cap below one is one; above AGENT_RULE_ROW_CAP is the cap', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([scan('a1')]);
        db.finding.findMany.mockResolvedValue([
            { id: 'f1', sourceRef: 'r1@a1', severity: 'HIGH' },
            { id: 'f2', sourceRef: 'r2@a1', severity: 'HIGH' },
        ]);
        db.agentRuleScanItem.groupBy.mockResolvedValue([item('r1@a1', 'x#description'), item('r2@a1', 'y#description')]);

        const one = await getAgentRuleInventory(ctx(), { rowCap: 0 });
        expect(one.sections[0].findings.map((f) => f.findingId)).toEqual(['f1']);
        expect(one.sections[0].findingsTruncated).toBe(true);
        expect(db.agentRuleScanItem.groupBy).toHaveBeenLastCalledWith(expect.objectContaining({
            where: { tenantId: TENANT, sourceRef: { in: ['r1@a1'] } },
        }));

        const all = await getAgentRuleInventory(ctx(), { rowCap: AGENT_RULE_ROW_CAP * 2 });
        expect(all.sections[0].findings.map((f) => f.findingId)).toEqual(['f1', 'f2']);
        expect(all.sections[0].findingsTruncated).toBe(false);
    });
});

describe('2. the sections', () => {
    it('shows the latest scan of at most MAX_AGENT_RULE_SECTIONS scanners and counts the rest', async () => {
        const ids = Array.from({ length: MAX_AGENT_RULE_SECTIONS + 2 }, (_, i) => `agent_${i}`);
        const newest = ids.map((id) => scan(id));
        // An older scan by the first scanner never displaces its newest.
        db.agentRuleScan.findMany.mockResolvedValue([...newest, scan(ids[0], { scanRef: 'older' })]);
        const view = await getAgentRuleInventory(ctx());
        expect(view.sections.map((s) => s.scannerAgentId)).toEqual(ids.slice(0, MAX_AGENT_RULE_SECTIONS));
        expect(view.sections[0].scan.scanRef).toBe(newest[0].scanRef);
        expect(view.scannersNotShown).toBe(2);
    });

    it('a retired scanner and a key holder with no agent row are unnamed; a key holder with a scan is not listed without one', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([scan('retired'), scan('live')]);
        db.agentHarnessScannerKey.findMany.mockResolvedValue([{ agentId: 'live' }, { agentId: 'quiet' }, { agentId: 'ghost' }]);
        db.registeredAgent.findMany.mockResolvedValue([
            { id: 'retired', name: 'Old scanner', deletedAt: new Date('2026-11-01') },
            { id: 'live', name: 'Live scanner', deletedAt: null },
            { id: 'quiet', name: 'Quiet scanner', deletedAt: null },
        ]);
        const view = await getAgentRuleInventory(ctx());
        expect(view.sections.map((s) => [s.scannerAgentId, s.scannerName])).toEqual([['retired', null], ['live', 'Live scanner']]);
        expect(view.scannersWithoutScan).toEqual([{ agentId: 'quiet', name: 'Quiet scanner' }, { agentId: 'ghost', name: null }]);
        expect(db.registeredAgent.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: TENANT, id: { in: ['retired', 'live', 'quiet', 'ghost'] } },
            take: 4,
        }));
        // Only unrevoked keys name a trusted scanner.
        expect(db.agentHarnessScannerKey.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: TENANT, revokedAt: null },
            distinct: ['agentId'],
        }));
    });

    it('key holders with no scan are named even when no scan exists, and no finding is read', async () => {
        db.agentHarnessScannerKey.findMany.mockResolvedValue([{ agentId: 'quiet' }]);
        db.registeredAgent.findMany.mockResolvedValue([{ id: 'quiet', name: 'Quiet scanner', deletedAt: null }]);
        const view = await getAgentRuleInventory(ctx());
        expect(view.sections).toEqual([]);
        expect(view.scannersWithoutScan).toEqual([{ agentId: 'quiet', name: 'Quiet scanner' }]);
        expect(db.finding.findMany).not.toHaveBeenCalled();
    });
});

describe('3. the findings', () => {
    it('reads the open agent-rule findings once, and splits them by the scanner their reference names', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([scan('a1'), scan('a2')]);
        db.finding.findMany.mockResolvedValue([
            { id: 'mine', sourceRef: 'r1@a1', severity: 'HIGH' },
            { id: 'theirs', sourceRef: 'r2@a2', severity: 'LOW' },
            { id: 'stranger', sourceRef: 'r3@a9', severity: 'HIGH' },
            { id: 'no-ref', sourceRef: null, severity: 'HIGH' },
            { id: 'no-scanner', sourceRef: 'r4-without-a-scanner', severity: 'HIGH' },
        ]);
        db.agentRuleScanItem.groupBy.mockResolvedValue([item('r1@a1', 'x#description'), item('r2@a2', 'y#inputSchema')]);
        const view = await getAgentRuleInventory(ctx());
        expect(db.finding.findMany).toHaveBeenCalledTimes(1);
        expect(db.finding.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: TENANT, sourceKind: AGENT_RULE_FINDING_SOURCE_KIND, status: { not: 'CLOSED' }, deletedAt: null },
        }));
        expect(view.sections.map((s) => s.findings.map((f) => [f.findingId, f.field]))).toEqual([
            [['mine', 'description']],
            [['theirs', 'inputSchema']],
        ]);
        // Neither the unscoped reference nor another scanner's is looked up.
        expect(db.agentRuleScanItem.groupBy).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: TENANT, sourceRef: { in: ['r1@a1', 'r2@a2'] } },
        }));
    });

    it('a finding with no recorded item is left out, and a scanner with no open finding reads no items', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([scan('a1')]);
        db.finding.findMany.mockResolvedValue([{ id: 'orphan', sourceRef: 'r1@a1', severity: 'HIGH' }]);
        const view = await getAgentRuleInventory(ctx());
        expect(view.sections[0].findings).toEqual([]);

        db.finding.findMany.mockResolvedValue([]);
        db.agentRuleScanItem.groupBy.mockClear();
        const empty = await getAgentRuleInventory(ctx());
        expect(empty.sections[0].findings).toEqual([]);
        expect(db.agentRuleScanItem.groupBy).not.toHaveBeenCalled();
    });

    it('sorts most severe first, an unknown severity last, then by locator; a locator with no field names none', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([scan('a1')]);
        db.finding.findMany.mockResolvedValue([
            { id: 'low', sourceRef: 'low@a1', severity: 'LOW' },
            { id: 'odd', sourceRef: 'odd@a1', severity: 'UNHEARD_OF' },
            { id: 'high-b', sourceRef: 'hb@a1', severity: 'HIGH' },
            { id: 'medium', sourceRef: 'm@a1', severity: 'MEDIUM' },
            { id: 'high-a', sourceRef: 'ha@a1', severity: 'HIGH' },
            { id: 'high-a-again', sourceRef: 'ha2@a1', severity: 'HIGH' },
            { id: 'critical', sourceRef: 'c@a1', severity: 'CRITICAL' },
        ]);
        db.agentRuleScanItem.groupBy.mockResolvedValue([
            item('low@a1', 'z#description'),
            item('odd@a1', 'a#description'),
            item('hb@a1', 'b-tool#description'),
            item('m@a1', 'm#description'),
            item('ha@a1', 'a-tool#description'),
            item('ha2@a1', 'a-tool#description'),
            item('c@a1', 'no-field-here'),
        ]);
        const [section] = (await getAgentRuleInventory(ctx())).sections;
        expect(section.findings.map((f) => f.findingId)).toEqual(['critical', 'high-a', 'high-a-again', 'high-b', 'medium', 'low', 'odd']);
        expect(section.findings[0]).toMatchObject({ field: '', locator: 'no-field-here', code: 'MCP_PROMPT_INJECTION', originRef: 'mcp:a' });
    });

    it('more open findings than can be read is truncated in every section', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([scan('a1')]);
        const open = Array.from({ length: 20_001 }, (_, i) => ({ id: `f${i}`, sourceRef: i === 0 ? 'r0@a1' : `r${i}@elsewhere`, severity: 'LOW' }));
        db.finding.findMany.mockResolvedValue(open);
        db.agentRuleScanItem.groupBy.mockResolvedValue([item('r0@a1', 'x#description')]);
        const [section] = (await getAgentRuleInventory(ctx())).sections;
        expect(section.findings.map((f) => f.findingId)).toEqual(['f0']);
        expect(section.findingsTruncated).toBe(true);
    });
});

describe('4. the stored JSON', () => {
    it('an outcome the tab does not know is NOT_CONCLUDED; each it knows is itself', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([
            scan('a1', { outcome: 'SOMETHING_NEW' }),
            scan('a2', { outcome: 'NOTHING_READ' }),
            scan('a3', { outcome: 'NO_FINDING_ON_A_COMPLETE_READ' }),
        ]);
        const view = await getAgentRuleInventory(ctx());
        expect(view.sections.map((s) => s.scan.outcome)).toEqual(['NOT_CONCLUDED', 'NOTHING_READ', 'NO_FINDING_ON_A_COMPLETE_READ']);
    });

    it('origins that are not a list read as none; entries that do not read are skipped, and a reason that is not text is none', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([
            scan('a1', { originsJson: { ref: 'mcp:a' } }),
            scan('a2', {
                originsJson: [
                    null,
                    7,
                    { ref: 42, status: 'COMPLETE', subjects: 1 },
                    { ref: 'mcp:b', status: 'DONE', subjects: 1 },
                    { ref: 'mcp:c', status: 'COMPLETE', subjects: '3' },
                    { ref: 'mcp:d', status: 'INCOMPLETE', reason: 99, subjects: 2 },
                    { ref: 'mcp:e', status: 'INCOMPLETE', reason: 'AUTH_FAILED', subjects: 0 },
                ],
            }),
        ]);
        const view = await getAgentRuleInventory(ctx());
        expect(view.sections[0].origins).toEqual([]);
        expect(view.sections[1].origins).toEqual([
            { ref: 'mcp:d', status: 'INCOMPLETE', reason: null, subjects: 2 },
            { ref: 'mcp:e', status: 'INCOMPLETE', reason: 'AUTH_FAILED', subjects: 0 },
        ]);
    });

    it('a population that is not a list, or holds no incomplete source, has no reason; an incomplete one without a reason says INCOMPLETE', async () => {
        db.agentRuleScan.findMany.mockResolvedValue([
            scan('a1', { populationJson: null }),
            scan('a2', { populationJson: [null, 'x', { status: 'COMPLETE' }] }),
            scan('a3', { populationJson: [{ status: 'COMPLETE' }, { status: 'INCOMPLETE', reason: 12 }], complete: false }),
        ]);
        const view = await getAgentRuleInventory(ctx());
        expect(view.sections.map((s) => s.scan.incompleteReason)).toEqual([null, null, 'INCOMPLETE']);
        expect(view.sections[2].scan).toMatchObject({ complete: false, asOf: expect.stringMatching(/^2026-12-01T/) });
    });

    it('reading needs the inventory key', async () => {
        await expect(getAgentRuleInventory(makeRequestContext('EDITOR', { tenantId: TENANT }))).rejects.toThrow('admin.agent_registry_view');
        await expect(listAgentRuleScans(makeRequestContext('EDITOR', { tenantId: TENANT }))).rejects.toThrow('admin.agent_registry_view');
        expect(mockRun).not.toHaveBeenCalled();
    });
});

describe('listAgentRuleScans', () => {
    it.each([
        [undefined, 50],
        [0, 1],
        [25, 25],
        [999, 200],
    ])('take %p reads %p scans, newest first', async (take, expected) => {
        db.agentRuleScan.findMany.mockResolvedValue([scan('a1')]);
        const rows = await listAgentRuleScans(ctx(), take === undefined ? undefined : { take });
        expect(rows).toHaveLength(1);
        expect(db.agentRuleScan.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: TENANT },
            take: expected,
            orderBy: [{ asOf: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        }));
    });
});

describe('5. the ingest\'s refusals', () => {
    const scanner = createFakeScanner();
    const ingestCtx = () => makeRequestContext('OWNER', { tenantId: TENANT });

    it('a key row whose stored fingerprint is not its key\'s fingerprint does not vouch for the report', async () => {
        db.agentHarnessScannerKey.findMany.mockResolvedValue([
            { id: 'key_1', agentId: 'agent_scanner', publicKey: scanner.publicKeyHex, publicKeyMlDsa: null, keyFingerprint: 'stale' },
        ]);
        await expect(ingestAgentRuleReport(ingestCtx(), scanner.serialise(agentRulesBody('agent_scanner', 's1'))))
            .rejects.toThrow('agent_rules_report_refused: UNTRUSTED_SIGNER');
        expect(db.agentRuleScan.findFirst).not.toHaveBeenCalled();
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'refused', reason: 'UNTRUSTED_SIGNER' });
    });

    it('a failure carrying no refusal code is counted as ERROR and still thrown', async () => {
        mockRun.mockRejectedValueOnce(new Error('connection reset'));
        await expect(ingestAgentRuleReport(ingestCtx(), '{}')).rejects.toThrow('connection reset');
        expect(mockRecordOutcome).toHaveBeenLastCalledWith({ outcome: 'refused', reason: 'ERROR' });
    });

    it('a thrown value that is not an Error is counted as ERROR and still thrown', async () => {
        mockRun.mockRejectedValueOnce('agent_rules_report_refused: lower-case is not a code');
        await expect(ingestAgentRuleReport(ingestCtx(), '{}')).rejects.toBe('agent_rules_report_refused: lower-case is not a code');
        expect(mockRecordOutcome).toHaveBeenLastCalledWith({ outcome: 'refused', reason: 'ERROR' });
    });
});
