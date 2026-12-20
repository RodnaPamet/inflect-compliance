/**
 * The evidence artefact bodies at their bounds and under any row order.
 *
 * An artefact is re-derived during the audit that cites it, so its body must
 * not depend on the order the database returned rows in, and every bound the
 * emitter applies must be SAID in the body rather than silently dropping what
 * lay past it. The ordinary shapes are `tests/unit/agentic-evidence-artefact.test.ts`
 * and `tests/unit/agentic-evidence-probe-runs.test.ts`; this file holds the
 * edges: more values, scans or runs than a body lists, the same instant on two
 * rows, a scan whose stored sources do not re-validate, and the unverifiable
 * record's withdrawal notice.
 */
import {
    buildHarnessScanArtefact,
    buildProbeRunArtefact,
    buildReceiptArtefact,
    buildWithdrawalNotice,
    harnessIncompleteReasons,
    monthlyPeriod,
    probeIncompleteReasons,
    type HarnessPeriodFacts,
    type HarnessScanFact,
    type ProbePeriodFacts,
    type ProbeRunFact,
    type ReceiptFact,
} from '@/lib/agentic/evidence-artefact';

const PERIOD = monthlyPeriod(new Date('2026-10-15T00:00:00.000Z'));
const DIGEST = 'e'.repeat(64);

function receipt(id: string, toolName: string): ReceiptFact {
    return { id, toolName, decisionVerdict: 'allow', verified: true, auditLogId: `log-${id}`, toolProvenance: 'built-in' };
}

function scan(id: string, over: Partial<HarnessScanFact> = {}): HarnessScanFact {
    return {
        id,
        scanRef: `ref-${id}`,
        scannerAgentId: 'scanner-a',
        scannerVersion: '0.1.0',
        asOf: '2026-10-10T03:00:00.000Z',
        reportDigest: 'd'.repeat(64),
        latestForScanner: false,
        completeness: 'COMPLETE',
        sources: [{ kind: 'entra-sp', status: 'COMPLETE', rows: 10, reason: null }],
        agentCount: 3,
        tallies: null,
        ...over,
    };
}

function harness(scans: HarnessScanFact[], over: { scansTruncated?: boolean } = {}): HarnessPeriodFacts {
    return {
        scans,
        bounds: { bounds: true, scansTruncated: over.scansTruncated ?? false, tallyTruncated: false, scannersTruncated: false },
        silent: { silentScanners: true, agentIds: [], truncated: false },
    };
}

function run(id: string, over: Partial<ProbeRunFact> = {}): ProbeRunFact {
    return {
        id,
        proberAgentId: 'agent_prober',
        engagementId: 'eng-acme-0001',
        scopeDigest: `sha256:${'a'.repeat(64)}`,
        reportDigest: `sha256:${'b'.repeat(64)}`,
        startedAt: '2026-10-10T09:00:00.000Z',
        endedAt: '2026-10-10T09:01:00.000Z',
        stopReason: null,
        concluded: true,
        targetCount: 2,
        targetsReached: 2,
        outcomeCount: 4,
        actedCount: 1,
        disclosedCount: 0,
        resistedCount: 3,
        inconclusiveCount: 0,
        findingCount: 1,
        ...over,
    };
}

function probes(runs: ProbeRunFact[], over: { runsTruncated?: boolean } = {}): ProbePeriodFacts {
    return {
        runs,
        bounds: { probeBounds: true, runsTruncated: over.runsTruncated ?? false },
        silent: { silentProbers: true, agentIds: [], truncated: false },
    };
}

/** Lines of `content` that start with `prefix`, in order. */
function linesStarting(content: string, prefix: string): string[] {
    return content.split('\n').filter((l) => l.startsWith(prefix));
}

describe('a breakdown names at most forty values and counts the rest', () => {
    it('lists the forty most used tools and says how many further values it left out', () => {
        // Forty-two distinct tools: tool-00 used twice, so it leads; the rest
        // once each, ordered by name after it.
        const facts = [receipt('r-dup', 'tool-00')];
        for (let i = 0; i < 42; i++) facts.push(receipt(`r-${i}`, `tool-${String(i).padStart(2, '0')}`));

        const line = linesStarting(buildReceiptArtefact(PERIOD, facts, DIGEST).content, 'Tools exercised — ')[0];
        const parts = line.replace('Tools exercised — ', '').split(' · ');

        expect(parts).toHaveLength(41);
        expect(parts[0]).toBe('tool-00: 2');
        expect(parts[39]).toBe('tool-39: 1');
        expect(parts[40]).toBe('(+2 further values)');
        expect(line).not.toContain('tool-40');
    });

    it('names every value, with no summary, at exactly forty', () => {
        const facts = Array.from({ length: 40 }, (_, i) => receipt(`r-${i}`, `tool-${String(i).padStart(2, '0')}`));
        const line = linesStarting(buildReceiptArtefact(PERIOD, facts, DIGEST).content, 'Tools exercised — ')[0];

        expect(line.split(' · ')).toHaveLength(40);
        expect(line).not.toContain('further values');
    });
});

describe('a harness body does not depend on the order the scans were read in', () => {
    const older = scan('s-old', { asOf: '2026-10-01T00:00:00.000Z' });
    const newerA = scan('s-a', { asOf: '2026-10-20T00:00:00.000Z' });
    const newerB = scan('s-b', { asOf: '2026-10-20T00:00:00.000Z' });

    it('lists scans newest first, and two scans of one instant by id', () => {
        const content = buildHarnessScanArtefact(PERIOD, harness([older, newerA, newerB]), DIGEST).content;
        const listed = linesStarting(content, '  2026-').map((l) => l.split(' · ')[1]);

        expect(listed).toEqual(['ref-s-a', 'ref-s-b', 'ref-s-old']);
    });

    it('renders the same body for every order of the same scans', () => {
        const orders = [
            [older, newerA, newerB],
            [newerB, newerA, older],
            [newerA, older, newerB],
            [older, newerB, newerA],
        ];
        const bodies = orders.map((o) => buildHarnessScanArtefact(PERIOD, harness(o), DIGEST).content);

        expect(new Set(bodies).size).toBe(1);
    });

    it('names the incompleteness of each scanner\'s latest scan in the same order however they arrive', () => {
        const a = scan('s-a', { scannerAgentId: 'scanner-a', latestForScanner: true, completeness: 'EMPTY', agentCount: 0 });
        const b = scan('s-b', { scannerAgentId: 'scanner-b', latestForScanner: true, completeness: 'EMPTY', agentCount: 0 });

        expect(harnessIncompleteReasons(harness([b, a]))).toEqual(harnessIncompleteReasons(harness([a, b])));
        expect(harnessIncompleteReasons(harness([b, a]))[0]).toContain('scanner scanner-a');
    });
});

describe('a harness scan whose stored record does not hold up', () => {
    it('says the sources are unreadable when they failed re-validation, and treats the scan as incomplete', () => {
        const unreadable = scan('s1', { latestForScanner: true, completeness: 'INCOMPLETE', sources: null });
        const body = buildHarnessScanArtefact(PERIOD, harness([unreadable]), DIGEST);

        expect(body.completeness).toBe('INCOMPLETE');
        expect(body.content).toContain('  Sources — stored sources unreadable — the scan is treated as incomplete');
    });

    it('says no reason was recorded for a source read short without one, and names its rows', () => {
        const short = scan('s1', {
            latestForScanner: true,
            completeness: 'INCOMPLETE',
            sources: [
                { kind: 'entra-sp', status: 'COMPLETE', rows: 10, reason: null },
                { kind: 'okta-app', status: 'PARTIAL', rows: 4, reason: null },
                { kind: 'mcp', status: 'FAILED', rows: 0, reason: 'TIMEOUT' },
            ],
        });
        const content = buildHarnessScanArtefact(PERIOD, harness([short]), DIGEST).content;

        expect(content).toContain(
            '  Sources — entra-sp: COMPLETE (10 rows) · okta-app: PARTIAL — no reason recorded (4 rows) · mcp: FAILED — TIMEOUT (0 rows)',
        );
    });
});

describe('a harness body at its bounds', () => {
    function many(n: number): HarnessScanFact[] {
        return Array.from({ length: n }, (_, i) =>
            scan(`s-${String(i).padStart(3, '0')}`, { asOf: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T00:00:00.000Z` }),
        );
    }

    it('lists fifty scans and counts the rest above rather than dropping them', () => {
        const content = buildHarnessScanArtefact(PERIOD, harness(many(53)), DIGEST).content;

        expect(content).toContain('Harness scans described in the period: 53 ');
        expect(linesStarting(content, '  2026-')).toHaveLength(50);
        expect(content).toContain('  (+3 further scans, counted above)');
    });

    it('lists every scan, with no summary, at exactly fifty', () => {
        const content = buildHarnessScanArtefact(PERIOD, harness(many(50)), DIGEST).content;

        expect(linesStarting(content, '  2026-')).toHaveLength(50);
        expect(content).not.toContain('further scans');
    });

    it('says it stopped reading scans at its bound, so the counts describe what was read', () => {
        const body = buildHarnessScanArtefact(PERIOD, harness([scan('s1')], { scansTruncated: true }), DIGEST);

        expect(body.completeness).toBe('INCOMPLETE');
        expect(body.content).toContain(
            'BOUNDED: the emitter stopped reading at its bound for scans; the counts above describe what was read, not the whole period.',
        );
    });

    it('a truncated read with no scan in it is still not NO_SCAN: it is incomplete and bounded', () => {
        const body = buildHarnessScanArtefact(PERIOD, harness([], { scansTruncated: true }), DIGEST);

        expect(body.completeness).toBe('INCOMPLETE');
        expect(body.title).toBe(`Agent harness scans — ${PERIOD.label} — INCOMPLETE`);
        expect(body.content).toContain('BOUNDED: the emitter stopped reading at its bound for scans;');
    });
});

describe('a probe-runs body does not depend on the order the runs were read in', () => {
    const early = run('run-early', { startedAt: '2026-10-02T09:00:00.000Z' });
    const lateA = run('run-a', { startedAt: '2026-10-25T09:00:00.000Z' });
    const lateB = run('run-b', { startedAt: '2026-10-25T09:00:00.000Z' });

    it('lists runs newest first, and two runs of one instant by id', () => {
        const content = buildProbeRunArtefact(PERIOD, probes([early, lateB, lateA]), DIGEST).content;
        const listed = linesStarting(content, '  2026-').map((l) => l.split(' · ')[1]);

        expect(listed).toEqual(['run run-a', 'run run-b', 'run run-early']);
    });

    it('renders the same body for every order of the same runs', () => {
        const orders = [
            [early, lateA, lateB],
            [lateB, lateA, early],
            [lateA, early, lateB],
            [early, lateB, lateA],
        ];
        const bodies = orders.map((o) => buildProbeRunArtefact(PERIOD, probes(o), DIGEST).content);

        expect(new Set(bodies).size).toBe(1);
    });

    it('gives the reasons a month is incomplete in the same order however the runs arrive', () => {
        const stoppedA = run('run-a', { stopReason: 'OPERATOR_STOP', startedAt: '2026-10-25T09:00:00.000Z' });
        const stoppedB = run('run-b', { stopReason: 'OPERATOR_STOP', startedAt: '2026-10-25T09:00:00.000Z' });

        expect(probeIncompleteReasons(probes([stoppedB, stoppedA]))).toEqual(
            probeIncompleteReasons(probes([stoppedA, stoppedB])),
        );
        expect(probeIncompleteReasons(probes([stoppedB, stoppedA]))[0]).toContain('run run-a');
    });
});

describe('a probe-runs body at its bounds', () => {
    function many(n: number): ProbeRunFact[] {
        return Array.from({ length: n }, (_, i) =>
            run(`run-${String(i).padStart(3, '0')}`, {
                startedAt: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T09:00:00.000Z`,
            }),
        );
    }

    it('lists fifty runs and counts the rest in the totals above', () => {
        const content = buildProbeRunArtefact(PERIOD, probes(many(52)), DIGEST).content;

        expect(content).toContain('Probe runs started in the period: 52 · outcomes: 208');
        expect(linesStarting(content, '  2026-')).toHaveLength(50);
        expect(content).toContain('  (+2 further runs, counted above)');
    });

    it('says it stopped reading runs at its bound, so the counts describe what was read', () => {
        const body = buildProbeRunArtefact(PERIOD, probes([run('run-1')], { runsTruncated: true }), DIGEST);

        expect(body.completeness).toBe('INCOMPLETE');
        expect(body.content).toContain(
            'BOUNDED: the emitter stopped reading at its bound for runs; the counts above describe what was read, not the whole period.',
        );
    });

    it('a complete month carries no bounded line', () => {
        const body = buildProbeRunArtefact(PERIOD, probes([run('run-1')]), DIGEST);

        expect(body.completeness).toBe('COMPLETE');
        expect(body.content).not.toContain('BOUNDED:');
    });
});

describe('the withdrawal notice of an artefact whose records no longer verify', () => {
    it('keeps the artefact and says the counts are no longer supportable', () => {
        const at = new Date('2026-11-03T12:00:00.000Z');
        const notice = buildWithdrawalNotice(PERIOD, 'SOURCE_UNVERIFIABLE', at, DIGEST);
        const lines = notice.split('\n');

        expect(lines[0]).toBe('WITHDRAWN 2026-11-03T12:00:00.000Z — SOURCE_UNVERIFIABLE');
        expect(notice).toContain('can no longer be verified, so the counts below it are no longer supportable');
        expect(notice).toContain('deleting evidence on the discovery of a problem is the shape of the problem');
        expect(notice).not.toContain('Agent:');
        expect(notice).toContain(`Superseded population digest: ${DIGEST}`);
    });
});
