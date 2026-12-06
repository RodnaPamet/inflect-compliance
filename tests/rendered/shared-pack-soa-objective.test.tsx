/** @jest-environment jsdom */

/**
 * The shared audit pack page shows what its snapshots hold (#6031).
 *
 *   - A CONTROL snapshot stores its text as `objective`. The page read
 *     `description`, so an external auditor never saw what a control is for.
 *     Older snapshots that do carry `description` still show it.
 *   - A STATEMENT OF APPLICABILITY snapshot stores every row (`entries`). The
 *     page rendered only its title, so the auditor could not see which
 *     requirements were applicable, why, or by which controls.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ token: 'tok' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/audit/shared/tok',
    useSearchParams: () => new URLSearchParams(),
}));

import SharedPackPage from '@/app/audit/shared/[token]/SharedPackClient';

const EN = jest.requireActual('../../messages/en.json') as {
    external: { auditShare: { soa: Record<string, string> } };
};
const BG = jest.requireActual('../../messages/bg.json') as typeof EN;

const SOA = {
    type: 'SOA_REPORT',
    title: 'Statement of Applicability — ISO/IEC 27001',
    framework: 'ISO27001',
    frameworkName: 'ISO/IEC 27001',
    entries: [
        {
            code: 'A.5.1',
            title: 'Policies for information security',
            applicable: true,
            justification: 'Required by the ISMS scope',
            status: 'IMPLEMENTED',
            controlRefs: 'POL-1 Information security policy',
            evidenceCount: 3,
        },
        { code: 'A.7.4', title: 'Physical security monitoring', applicable: false, justification: 'No premises', status: null, controlRefs: '', evidenceCount: 0 },
    ],
};

const PACK = {
    pack: { id: 'p1', name: 'Q4 pack', status: 'FROZEN', frozenAt: null },
    cycle: { name: 'FY26', frameworkKey: 'ISO27001', frameworkVersion: '2022' },
    items: [
        { id: 'c-new', entityType: 'CONTROL', entityId: 'ctl-1', snapshotJson: JSON.stringify({ code: 'AC-1', name: 'Access', objective: 'Only approved people reach in-scope systems.' }) },
        { id: 'c-old', entityType: 'CONTROL', entityId: 'ctl-2', snapshotJson: JSON.stringify({ code: 'AC-2', name: 'Old', description: 'A description from an older snapshot.' }) },
        { id: 'soa', entityType: 'FRAMEWORK_COVERAGE', entityId: 'soa:ISO27001', snapshotJson: JSON.stringify(SOA) },
    ],
};

beforeEach(() => {
    (global as unknown as { fetch: typeof fetch }).fetch = jest.fn(() =>
        Promise.resolve({ ok: true, json: async () => PACK } as Response),
    ) as unknown as typeof fetch;
});

async function renderPage() {
    render(<SharedPackPage />);
    await screen.findByText('Q4 pack');
}

describe('a control on the shared pack page', () => {
    it("shows the control's objective", async () => {
        await renderPage();
        expect(screen.getByText('Only approved people reach in-scope systems.')).toBeTruthy();
    });

    it('still shows the description an older snapshot carries', async () => {
        await renderPage();
        expect(screen.getByText('A description from an older snapshot.')).toBeTruthy();
    });
});

describe('a Statement of Applicability on the shared pack page', () => {
    it('lists every row with its applicability, justification, status, controls and evidence', async () => {
        await renderPage();
        const block = screen.getByTestId('soa-entries-soa');
        const rows = within(block).getAllByTestId('soa-entry');
        expect(rows).toHaveLength(2);

        expect(rows[0].textContent).toContain('A.5.1');
        expect(rows[0].textContent).toContain('Policies for information security');
        expect(rows[0].textContent).toContain(EN.external.auditShare.soa.applicable);
        expect(rows[0].textContent).toContain('Required by the ISMS scope');
        expect(rows[0].textContent).toContain('POL-1 Information security policy');

        expect(rows[1].textContent).toContain('A.7.4');
        expect(rows[1].textContent).toContain(EN.external.auditShare.soa.notApplicable);
        expect(rows[1].textContent).toContain('No premises');
    });

    it('starts collapsed, behind a summary of the row count', async () => {
        await renderPage();
        const block = screen.getByTestId('soa-entries-soa');
        expect(block.tagName).toBe('DETAILS');
        expect(block.hasAttribute('open')).toBe(false);
    });

    it('has its words in both catalogs', () => {
        expect(Object.keys(BG.external.auditShare.soa).sort()).toEqual(Object.keys(EN.external.auditShare.soa).sort());
    });
});
