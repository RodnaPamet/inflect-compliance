/**
 * The CSP violation store at its limits: the ring buffer drops the oldest
 * report past 500, the per-IP limiter sweeps expired IPs once it tracks more
 * than 10,000 without resetting a live window, and both report formats read
 * `report` disposition and the Reporting API's alternative field names.
 */
jest.mock('@/lib/observability/logger', () => ({
    logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import {
    checkReportRateLimit,
    storeViolation,
    getViolationSummary,
    parseLegacyReport,
    parseModernReports,
    _resetForTesting,
    type CspViolation,
} from '@/lib/security/csp-violations';

function violation(n: number): CspViolation {
    return {
        id: `v-${n}`,
        documentUri: 'https://app.example.com/page',
        violatedDirective: 'script-src',
        blockedUri: 'inline',
        originalPolicy: "script-src 'self'",
        sourceFile: '',
        lineNumber: 0,
        columnNumber: 0,
        userAgent: 'test-agent',
        clientIp: '198.51.100.7',
        disposition: 'enforce',
        createdAt: `2026-12-01T00:00:${String(n % 60).padStart(2, '0')}.${String(n).padStart(3, '0')}Z`,
    };
}

beforeEach(() => {
    _resetForTesting();
});

afterEach(() => {
    jest.useRealTimers();
});

describe('the ring buffer', () => {
    it('keeps the newest 500 reports and still counts every one received', () => {
        for (let n = 0; n < 501; n++) storeViolation(violation(n));
        const summary = getViolationSummary(1);
        expect(summary.totalReceived).toBe(501);
        expect(summary.bufferSize).toBe(500);
        expect(summary.oldestEntry).toBe(violation(1).createdAt);
        expect(summary.newestEntry).toBe(violation(500).createdAt);
        expect(summary.byDirective).toEqual({ 'script-src': 500 });
    });
});

describe('the per-IP limiter past 10,000 tracked IPs', () => {
    it('sweeps the expired IPs and keeps counting the live window', () => {
        jest.useFakeTimers({ now: new Date('2026-12-01T00:00:00.000Z') });
        for (let n = 0; n < 10_000; n++) expect(checkReportRateLimit(`10.0.${n >> 8}.${n & 255}`)).toBe(true);

        jest.advanceTimersByTime(61_000);
        const hot = '203.0.113.9';
        const answers = Array.from({ length: 31 }, () => checkReportRateLimit(hot));
        expect(answers.slice(0, 30).every(Boolean)).toBe(true);
        expect(answers[30]).toBe(false);

        // The sweep ran on the first of those calls; an IP from the first
        // window starts a fresh window of its own.
        expect(checkReportRateLimit('10.0.0.0')).toBe(true);
    });

    it('keeps an IP whose window is still open through the sweep', () => {
        jest.useFakeTimers({ now: new Date('2026-12-01T00:00:00.000Z') });
        const busy = '203.0.113.20';
        for (let i = 0; i < 30; i++) checkReportRateLimit(busy);
        for (let n = 0; n < 10_001; n++) checkReportRateLimit(`10.1.${n >> 8}.${n & 255}`);
        expect(checkReportRateLimit(busy)).toBe(false);
    });
});

describe('report-only disposition and the Reporting API field names', () => {
    it('reads a legacy report sent in report-only mode', () => {
        const v = parseLegacyReport(
            { 'csp-report': { 'document-uri': 'https://app.example.com/a', 'violated-directive': 'img-src', disposition: 'report' } },
            '198.51.100.7',
            'test-agent',
        );
        expect(v).toMatchObject({ documentUri: 'https://app.example.com/a', violatedDirective: 'img-src', disposition: 'report' });
    });

    it('reads documentUri, violatedDirective and blockedUri when the URL-style names are absent', () => {
        const [v] = parseModernReports(
            [
                {
                    type: 'csp-violation',
                    body: {
                        documentUri: 'https://app.example.com/b',
                        violatedDirective: 'style-src',
                        blockedUri: 'https://cdn.example.test/x.css',
                        disposition: 'report',
                    },
                },
            ],
            '198.51.100.7',
            'test-agent',
        );
        expect(v).toMatchObject({
            documentUri: 'https://app.example.com/b',
            violatedDirective: 'style-src',
            blockedUri: 'https://cdn.example.test/x.css',
            disposition: 'report',
        });
    });
});
