/**
 * The monitoring panel's SOC 1 report-coverage row (#6017, ISA 402).
 *
 * The verdict is the server's (`reportCoverage` on the posture read); the
 * panel words it and decides nothing.
 *
 *   - A vendor the check does not apply to shows no row at all.
 *   - Not measured says where to set the financial year end.
 *   - A gap shows its grade, the covered date, the days short and the year end.
 *   - Reports with no period are counted, never silently ignored.
 */
import { render, screen } from '@testing-library/react';
import { VendorMonitoringPanel } from '@/app/t/[tenantSlug]/(app)/vendors/[vendorId]/_components/VendorMonitoringPanel';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json');
    const lookup = (ns: string, key: string) =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    return {
        useTranslations: (ns: string) => (key: string, values?: Record<string, string>) => {
            const v = lookup(ns, key);
            if (typeof v !== 'string') return key;
            return v.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? `{${name}}`));
        },
    };
});

const EN_MONITORING = (jest.requireActual('../../messages/en.json') as {
    vendors: { monitoring: { enabled: string; coverage: { grade: Record<string, string>; notMeasured: string } } };
}).vendors.monitoring;
const EN = EN_MONITORING.coverage;

const monitor = {
    enabled: true,
    checkAttestation: true,
    checkBreach: false,
    checkTls: false,
    materializeFindings: false,
    lastRunAt: '2026-03-15T02:00:00.000Z',
    lastRunStatus: 'OK',
    breachLastSeenAt: null,
    breachCount: 0,
    tlsGrade: null,
    tlsCheckedAt: null,
    attestationExpiresAt: null,
};

const realFetch = global.fetch;
afterAll(() => {
    global.fetch = realFetch;
});

function serve(reportCoverage: unknown) {
    global.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ monitor, events: [], tlsGradeStale: false, reportCoverage }),
    })) as unknown as typeof fetch;
}

const base = { yearStart: null, yearEnd: null, coveredUntil: null, gapDays: null, reportsWithoutPeriod: 0 };
const renderPanel = () => render(<VendorMonitoringPanel tenantSlug="acme" vendorId="v1" canWrite={false} />);

describe('VendorMonitoringPanel — SOC 1 report coverage', () => {
    it('shows no row for a vendor the check does not apply to', async () => {
        serve({ ...base, grade: 'NOT_APPLICABLE' });
        const { container } = renderPanel();
        // The posture has loaded once the monitor's status shows.
        expect(await screen.findByText(EN_MONITORING.enabled)).toBeInTheDocument();
        expect(container.querySelector('#vendor-report-coverage')).toBeNull();
    });

    it('says where to set the year end when the gap cannot be measured', async () => {
        serve({ ...base, grade: 'NOT_MEASURED' });
        renderPanel();
        expect(await screen.findByText(EN.grade.NOT_MEASURED)).toBeInTheDocument();
        expect(screen.getByText(EN.notMeasured)).toBeInTheDocument();
    });

    it('shows a gap with its days short of the year end, and counts reports with no period', async () => {
        serve({
            grade: 'GAP_OVER_THREE_MONTHS',
            yearStart: '2025-01-01',
            yearEnd: '2025-12-31',
            coveredUntil: '2025-06-30',
            gapDays: 184,
            reportsWithoutPeriod: 2,
        });
        const { container } = renderPanel();
        expect(await screen.findByText(EN.grade.GAP_OVER_THREE_MONTHS)).toBeInTheDocument();
        const row = container.querySelector('#vendor-report-coverage')!;
        expect(row).toHaveTextContent(/184 days short of the financial year end/);
        expect(container.querySelector('#vendor-report-coverage-no-period')).toHaveTextContent(/^2 SOC 1/);
    });

    it('shows a covered year as covered, with no gap sentence', async () => {
        serve({ ...base, grade: 'COVERED', yearEnd: '2025-12-31', coveredUntil: '2025-12-31' });
        const { container } = renderPanel();
        expect(await screen.findByText(EN.grade.COVERED)).toBeInTheDocument();
        expect(container.querySelector('#vendor-report-coverage')).not.toHaveTextContent(/days short/);
        expect(container.querySelector('#vendor-report-coverage-no-period')).toBeNull();
    });
});
