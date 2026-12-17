/**
 * Infleqt Audit 4a (#6242; owner decisions 81-84) — the audit dashboard for
 * one client, as a firm member sees it.
 *
 *   - it names the audit it is about and offers the others in a picker that
 *     moves the URL;
 *   - each request tile links to the request list filtered to what it counted;
 *   - drafts a reader may not see are not shown as zero;
 *   - a workspace with no audit says so, and is never a dashboard of zeros;
 *   - a role that does not read findings is told so, not shown "no findings".
 */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

const push = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push, replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/dashboard',
    useSearchParams: () => new URLSearchParams(),
}));

import AuditDashboardClient from '@/app/t/[tenantSlug]/(app)/dashboard/AuditDashboardClient';
import type { AuditDashboard } from '@/app-layer/usecases/audit-dashboard';
import en from '../../messages/en.json';

const t = en.auditDashboard;

function data(overrides: Partial<AuditDashboard> = {}): AuditDashboard {
    const audit = { id: 'a-25', title: 'FY2025 audit', status: 'IN_PROGRESS' as const, createdAt: '2025-01-10T00:00:00.000Z' };
    return {
        audits: [{ id: 'a-26', title: 'FY2026 audit', status: 'COMPLETED', createdAt: '2026-01-10T00:00:00.000Z' }, audit],
        auditsTruncated: false,
        audit,
        requests: {
            byStatus: { DRAFT: 1, OPEN: 5, SUBMITTED: 2, RETURNED: 1, ACCEPTED: 1, CANCELLED: 1 },
            total: 11,
            overdue: 2,
            awaitingReview: 2,
            upcoming: {
                count: 12,
                days: 30,
                items: [{ id: 'r-4', number: 4, title: 'Bank letters', status: 'OPEN', dueDate: '2026-06-15T00:00:00.000Z' }],
            },
        },
        findings: { open: { CRITICAL: 1, HIGH: 2, MEDIUM: 1, LOW: 0 }, openTotal: 4, closed: 1 },
        ...overrides,
    };
}

beforeEach(() => push.mockReset());

describe('the audit dashboard', () => {
    it('names the audit it is about', () => {
        render(<AuditDashboardClient tenantSlug="acme" data={data()} />);
        expect(screen.getByTestId('page-header-description')).toHaveTextContent(`FY2025 audit · ${t.auditStatus.IN_PROGRESS}`);
    });

    it('links each request tile to the request list filtered to what it counted', () => {
        render(<AuditDashboardClient tenantSlug="acme" data={data()} />);
        fireEvent.click(screen.getByText(t.kpi.overdue));
        expect(push).toHaveBeenLastCalledWith('/t/acme/audits/requests?audit=a-25&overdue=OVERDUE');
        fireEvent.click(screen.getByText(t.kpi.awaitingReview));
        expect(push).toHaveBeenLastCalledWith('/t/acme/audits/requests?audit=a-25&status=SUBMITTED');
    });

    it('lists what is due soon, and says how many more there are', () => {
        render(<AuditDashboardClient tenantSlug="acme" data={data()} />);
        expect(screen.getByRole('link', { name: 'R-4 · Bank letters' })).toHaveAttribute('href', '/t/acme/audits/requests/r-4');
        expect(document.getElementById('audit-dashboard-upcoming-more')).toHaveTextContent('11 more due in this window.');
    });

    it('shows open findings by severity and counts the closed apart', () => {
        render(<AuditDashboardClient tenantSlug="acme" data={data()} />);
        const card = document.getElementById('audit-dashboard-findings')!;
        expect(card).toHaveTextContent(en.findings.severityOptions.CRITICAL);
        expect(document.getElementById('audit-dashboard-closed-findings')).toHaveTextContent('Closed findings: 1');
    });

    it('leaves drafts out for a reader who may not see them, rather than showing zero', () => {
        const d = data();
        d.requests!.byStatus.DRAFT = null;
        render(<AuditDashboardClient tenantSlug="acme" data={d} />);
        const card = document.getElementById('audit-dashboard-status')!;
        expect(card).not.toHaveTextContent(en.audits.evidenceRequests.status.DRAFT);
        expect(card).toHaveTextContent(en.audits.evidenceRequests.status.OPEN);
    });

    it('tells a reader who may not read findings so, never "no findings"', () => {
        render(<AuditDashboardClient tenantSlug="acme" data={data({ findings: null })} />);
        expect(document.getElementById('audit-dashboard-findings-hidden')).toHaveTextContent(t.findingsHidden);
        expect(document.getElementById('audit-dashboard-no-open-findings')).toBeNull();
    });

    it('says a workspace with no audit has none, with no figures at all', () => {
        render(
            <AuditDashboardClient
                tenantSlug="acme"
                data={{ audits: [], auditsTruncated: false, audit: null, requests: null, findings: null }}
            />,
        );
        expect(document.getElementById('audit-dashboard-no-audit')).toHaveTextContent(t.noAuditTitle);
        expect(document.getElementById('audit-dashboard-overdue')).toBeNull();
        expect(document.getElementById('audit-dashboard-status')).toBeNull();
    });
});
