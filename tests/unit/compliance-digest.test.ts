/**
 * Compliance Digest Job Tests
 *
 * Verifies:
 *   1. Digest email rendering (text + HTML)
 *   2. Job registration and scheduling
 *   3. Recipient targeting (ADMIN only)
 *   4. Data reuse (snapshot-based, not live queries)
 *   5. Empty/low-data tenant handling
 *   6. Trend delta computation
 *   7. End-to-end pipeline coherence
 */

import * as fs from 'fs';
import * as path from 'path';

// #2246 Class A — `codeOf` masks comments at the READ SEAM, so this guard can
// no longer be satisfied by a COMMENT naming the thing its assertion is about.
// String literals are KEPT, so assertions that harvest codes or ids from source
// still see them. Every path this file reads is a TypeScript-alike, re-derived
// per file rather than assumed from the directory.
import { codeOf } from '../helpers/source-blocks';
import { _renderDigestEmail, type DigestData } from '@/app-layer/jobs/compliance-digest';
import { emailWording } from '@/app-layer/notifications/email-wording';

const DIGEST_FILE = path.resolve(__dirname, '../../src/app-layer/jobs/compliance-digest.ts');
const TYPES_FILE = path.resolve(__dirname, '../../src/app-layer/jobs/types.ts');
const SCHEDULES_FILE = path.resolve(__dirname, '../../src/app-layer/jobs/schedules.ts');
const EXECUTOR_FILE = path.resolve(__dirname, '../../src/app-layer/jobs/executor-registry.ts');
const SNAPSHOT_FILE = path.resolve(__dirname, '../../src/app-layer/jobs/snapshot.ts');

function readFile(p: string): string {
    return codeOf(fs.readFileSync(p, 'utf-8'));
}

// ─── Job Registration ──────────────────────────────────────────────

describe('Compliance Digest — Job Registration', () => {
    test('ComplianceDigestPayload exists in types.ts', () => {
        const content = readFile(TYPES_FILE);
        expect(content).toContain('export interface ComplianceDigestPayload');
    });

    test('compliance-digest in JobPayloadMap', () => {
        const content = readFile(TYPES_FILE);
        expect(content).toContain("'compliance-digest': ComplianceDigestPayload");
    });

    test('JOB_DEFAULTS has compliance-digest entry', () => {
        const content = readFile(TYPES_FILE);
        expect(content).toContain("'compliance-digest':");
    });

    test('executor-registry registers compliance-digest', () => {
        const content = readFile(EXECUTOR_FILE);
        expect(content).toContain("'compliance-digest'");
        expect(content).toContain('runComplianceDigest');
    });

    test('schedules.ts has compliance-digest scheduled', () => {
        const content = readFile(SCHEDULES_FILE);
        expect(content).toContain("name: 'compliance-digest'");
    });
});

// ─── Schedule ──────────────────────────────────────────────────────

describe('Compliance Digest — Schedule', () => {
    test('runs weekly (Monday at 08:00 UTC)', () => {
        const content = readFile(SCHEDULES_FILE);
        // Cron pattern for Monday 08:00 UTC: 0 8 * * 1
        expect(content).toContain("'0 8 * * 1'");
    });

    test('runs after snapshot job (05:00 UTC)', () => {
        const content = readFile(SCHEDULES_FILE);
        // Snapshot runs at 05:00, digest at 08:00 — data is always fresh
        const snapshotIdx = content.indexOf("'0 5 * * *'");
        const digestIdx = content.indexOf("'0 8 * * 1'");
        expect(snapshotIdx).toBeLessThan(digestIdx);
    });
});

// ─── Data Reuse (Snapshot-Based) ────────────────────────────────────

describe('Compliance Digest — Data Reuse', () => {
    const content = readFile(DIGEST_FILE);

    test('reads from ComplianceSnapshot (not live queries)', () => {
        expect(content).toContain('complianceSnapshot.findFirst');
    });

    test('does NOT import DashboardRepository (uses snapshots instead)', () => {
        expect(content).not.toContain('DashboardRepository');
    });

    test('does NOT call getExecutiveDashboard (uses snapshots instead)', () => {
        expect(content).not.toContain('getExecutiveDashboard');
    });

    test('reads latest snapshot and prior snapshot for delta', () => {
        // Should compare latest vs N days ago
        expect(content).toContain('latestSnapshot');
        expect(content).toContain('priorSnapshot');
        expect(content).toContain('comparisonDate');
    });
});

// ─── Recipient Targeting ────────────────────────────────────────────

describe('Compliance Digest — Recipient Targeting', () => {
    const content = readFile(DIGEST_FILE);

    test('queries TenantMembership for recipients', () => {
        expect(content).toContain('tenantMembership.findMany');
    });

    // #5203 — OWNERs too: a sign-up workspace has only its OWNER.
    test('targets OWNER and ADMIN roles', () => {
        expect(content).toContain("role: { in: ['OWNER', 'ADMIN'] }");
    });

    test('filters by ACTIVE status', () => {
        expect(content).toContain("status: 'ACTIVE'");
    });

    test('selects user email', () => {
        expect(content).toContain('user: { select: { email: true } }');
    });

    test('supports recipientOverrides to bypass member lookup', () => {
        expect(content).toContain('recipientOverrides');
    });
});

// ─── Email Rendering ────────────────────────────────────────────────

describe('Compliance Digest — Email Content', () => {
    // Rendered, not read as source: the wording lives in the message files
    // since every email follows the workspace's language (#5996).
    let rendered: { subject: string; text: string; html: string };
    let quiet: { subject: string; text: string; html: string };
    beforeAll(async () => {
        const en = await emailWording('en');
        const data: DigestData = {
            tenantName: 'Acme', snapshotDate: '2026-06-01', controlCoveragePercent: 75.3,
            controlsImplemented: 30, controlsApplicable: 40, risksTotal: 10, risksOpen: 6,
            risksCritical: 2, risksHigh: 3, evidenceOverdue: 4, evidenceDueSoon7d: 1,
            policiesOverdueReview: 2, tasksOpen: 9, tasksOverdue: 1, findingsOpen: 3,
            coverageDelta: 1.5, risksOpenDelta: -1, evidenceOverdueDelta: 0, findingsOpenDelta: 2,
        };
        rendered = _renderDigestEmail(data, 7, en);
        quiet = _renderDigestEmail(
            { ...data, risksCritical: 0, evidenceOverdue: 0, tasksOverdue: 0, policiesOverdueReview: 0, coverageDelta: null },
            7,
            en,
        );
    });

    test('includes subject with tenant name and date', () => {
        expect(rendered.subject).toBe('[Acme] Weekly Compliance Digest — 2026-06-01');
    });

    test('email covers control coverage', () => {
        expect(rendered.text).toContain('  Coverage: 75.3% (30/40)');
        expect(rendered.html).toContain('Control Coverage');
    });

    test('email covers risk posture', () => {
        expect(rendered.text).toContain('  Total: 10 | Open: 6');
        expect(rendered.text).toContain('  Critical: 2 | High: 3');
    });

    test('email covers evidence status', () => {
        expect(rendered.text).toContain('  Overdue: 4 | Due ≤7d: 1');
    });

    test('email covers tasks and findings', () => {
        expect(rendered.text).toContain('  Open tasks: 9 (1 overdue)');
        expect(rendered.text).toContain('  Open findings: 3');
    });

    test('email has attention required section', () => {
        expect(rendered.text).toContain('── Attention Required ──');
        expect(rendered.text).toContain('  2 critical risks');
    });

    test('email shows trend deltas', () => {
        expect(rendered.text).toContain('  7d change: +1.5pp');
        expect(rendered.text).toContain('  7d open change: -1.0');
        expect(rendered.text).toContain('  7d findings change: +2.0');
    });

    test('delta formatting handles null (no prior data)', () => {
        expect(quiet.text).toContain('  7d change: N/A');
    });

    test('email handles "no urgent items" state', () => {
        expect(quiet.text).toContain('  ✓ No urgent items.');
        expect(quiet.html).toContain('✓ No urgent items');
    });
});

// ─── Empty State Handling ──────────────────────────────────────────

describe('Compliance Digest — Empty States', () => {
    const content = readFile(DIGEST_FILE);

    test('skips tenants with no snapshots', () => {
        expect(content).toContain('no snapshots yet');
        expect(content).toContain('return false');
    });

    test('skips tenants with no eligible recipients', () => {
        expect(content).toContain('no eligible recipients');
    });

    test('handles errors per-tenant without aborting entire run', () => {
        expect(content).toContain('catch (err)');
        expect(content).toContain('skipped++');
    });
});

// ─── Trend Delta Computation ────────────────────────────────────────

describe('Compliance Digest — Trend Deltas', () => {
    const content = readFile(DIGEST_FILE);

    test('computes coverage delta from BPS', () => {
        expect(content).toContain('controlCoverageBps - priorSnapshot.controlCoverageBps');
    });

    test('computes risks open delta', () => {
        expect(content).toContain('risksOpen - priorSnapshot.risksOpen');
    });

    test('computes evidence overdue delta', () => {
        expect(content).toContain('evidenceOverdue - priorSnapshot.evidenceOverdue');
    });

    test('computes findings open delta', () => {
        expect(content).toContain('findingsOpen - priorSnapshot.findingsOpen');
    });

    test('null deltas when no prior snapshot', () => {
        /*
            The needle names the TERNARY ARM, not the characters ": null".

            `toContain(': null')` matched four delta fallbacks and, once
            `compliance-digest` grew `where: { deletedAt: null }` filters
            (#3164), two query clauses as well — six positions for an assertion
            about one construct, which tipped the Class D 5+ ratchet. A needle
            at that multiplicity is a text search wearing an assertion's
            clothes: it would have stayed green with every delta fallback
            deleted, as long as one `deletedAt: null` survived.

            Anchored to a line whose whole content is the arm, so a `: null`
            appearing mid-line inside an object literal cannot satisfy it.
        */
        expect(content).toMatch(/^\s+: null,$/m);
    });

    test('supports configurable trend window (trendDays)', () => {
        expect(content).toContain('trendDays');
        expect(content).toContain('trendDays * 86400000');
    });
});

// ─── Pipeline Coherence ────────────────────────────────────────────

describe('Epic 22 Pipeline Coherence', () => {
    test('snapshot job writes to ComplianceSnapshot', () => {
        const content = readFile(SNAPSHOT_FILE);
        expect(content).toContain('complianceSnapshot');
        expect(content).toContain('upsert');
    });

    test('digest job reads from ComplianceSnapshot', () => {
        const content = readFile(DIGEST_FILE);
        expect(content).toContain('complianceSnapshot.findFirst');
    });

    test('digest and snapshot use same field names', () => {
        const snapshot = readFile(SNAPSHOT_FILE);
        const digest = readFile(DIGEST_FILE);

        // Key fields that must match between writer and reader
        for (const field of [
            'controlCoverageBps',
            'controlsImplemented',
            'controlsApplicable',
            'risksTotal',
            'risksOpen',
            'risksCritical',
            'risksHigh',
            'evidenceOverdue',
            'evidenceDueSoon7d',
            'policiesOverdueReview',
            'tasksOpen',
            'tasksOverdue',
            'findingsOpen',
        ]) {
            expect(snapshot).toContain(field);
            expect(digest).toContain(field);
        }
    });

    test('digest sends via sendEmail (mailer module)', () => {
        const content = readFile(DIGEST_FILE);
        expect(content).toContain("import { sendEmail");
        expect(content).toContain('await sendEmail({');
    });

    test('digest job returns JobRunResult shape', () => {
        const content = readFile(DIGEST_FILE);
        expect(content).toContain('const result: JobRunResult');
        expect(content).toContain('return { result }');
    });
});

// ─── Job Contract Completeness Guard ────────────────────────────────

describe('Job Contract Completeness', () => {
    test('every JobPayloadMap entry has a JOB_DEFAULTS entry', () => {
        const content = readFile(TYPES_FILE);

        // Extract job names from JobPayloadMap
        const mapRegex = /'([\w-]+)':/g;
        const mapSection = content.substring(
            content.indexOf('interface JobPayloadMap'),
            content.indexOf('type JobName'),
        );
        const mapNames = new Set<string>();
        let match: RegExpExecArray | null;
        while ((match = mapRegex.exec(mapSection)) !== null) {
            mapNames.add(match[1]);
        }

        // Extract job names from JOB_DEFAULTS
        const defaultsSection = content.substring(
            content.indexOf('JOB_DEFAULTS'),
            content.indexOf('QUEUE_NAME'),
        );
        const defaultsNames = new Set<string>();
        const defaultsRegex = /'([\w-]+)':/g;
        while ((match = defaultsRegex.exec(defaultsSection)) !== null) {
            defaultsNames.add(match[1]);
        }

        // Every map entry must have a defaults entry
        for (const name of mapNames) {
            expect(defaultsNames.has(name)).toBe(true);
        }
    });
});
