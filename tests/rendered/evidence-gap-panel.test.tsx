/**
 * The framework Coverage tab's EVIDENCE-GAP panel (F2, owner decisions
 * 2026-12-18).
 *
 *   1. ADMINS ONLY, DECIDED BEFORE ANY REQUEST: a viewer without `admin.view`
 *      sees nothing and the panel asks for nothing, so no `AUTHZ_DENIED` row is
 *      written by an ordinary visit to the tab.
 *   2. SWITCHED OFF IS NOTHING: `{ enabled: false }` renders no panel.
 *   3. GAPS ARE LISTED WITH THEIR WITNESSES: each requirement, how it is reached
 *      (directly, or through a mapping with its strength), each control linked,
 *      and the evidence that lapses with its date.
 *   4. A CUT READ SHOWS THE TRUNCATION BANNER and no list.
 *   5. ZERO IS NEVER COMPLETE: NOT_ASSESSED says so, in words, distinct from
 *      "no evidence gap".
 *   6. IT IS LABELLED AN EVIDENCE GAP, NEVER COVERAGE.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => {
        const dict = ns.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
        const t = (key: string, values?: Record<string, string | number>) => {
            const v = key.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                dict,
            );
            if (typeof v !== 'string') return key;
            return values
                ? v.replace(/\{(\w+)(?:, number)?\}/g, (m, name) => (name in values ? String(values[name]) : m))
                : v;
        };
        t.rich = t;
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('@/lib/content-i18n/use-content-text', () => ({ useContentText: () => (s: string) => s }));

let adminView = true;
jest.mock('@/lib/tenant-context-provider', () => ({
    usePermissions: () => ({ admin: { view: adminView } }),
}));

let payload: Record<string, unknown> | undefined;
const requestedPaths: (string | null)[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        requestedPaths.push(path);
        if (path === null) return { data: undefined, error: undefined, isLoading: false, mutate: jest.fn() };
        return { data: payload, error: undefined, isLoading: !payload, mutate: jest.fn() };
    },
}));

import { EvidenceGapPanel } from '@/components/frameworks/EvidenceGapPanel';

const base = {
    enabled: true,
    framework: { key: 'ISO27001', name: 'ISO/IEC 27001' },
    horizonDays: 30,
    now: '2027-01-15T12:00:00.000Z',
    horizon: '2027-02-14T12:00:00.000Z',
};

const gaps = {
    ...base,
    status: 'GAPS',
    truncated: false,
    controls: [
        {
            controlId: 'c-1',
            code: 'AC-1',
            name: 'Access reviews',
            supportNow: 1,
            evidence: [
                {
                    evidenceId: 'e-1',
                    linkId: 'l-1',
                    title: 'Q4 access export',
                    retentionUntil: '2027-01-25T00:00:00.000Z',
                    expiredAt: null,
                    cause: 'RETENTION_SWEEP',
                },
            ],
        },
        {
            controlId: 'c-2',
            code: null,
            name: 'Logging',
            supportNow: 1,
            evidence: [
                {
                    evidenceId: 'e-2',
                    linkId: 'l-2',
                    title: null,
                    retentionUntil: null,
                    expiredAt: '2027-02-01T00:00:00.000Z',
                    cause: 'EXPIRY',
                },
            ],
        },
    ],
    requirements: [
        {
            requirementId: 'r-1',
            frameworkKey: 'ISO27001',
            code: 'A.5.18',
            title: 'Access rights',
            section: null,
            via: 'DIRECT',
            controlIds: ['c-1'],
            witness: { controlId: 'c-1', linkId: 'l-x', linkedRequirementId: 'r-1' },
        },
        {
            requirementId: 'r-2',
            frameworkKey: 'ISO27001',
            code: 'A.8.15',
            title: 'Logging',
            section: null,
            via: 'INHERITED',
            controlIds: ['c-2'],
            witness: {
                controlId: 'c-2',
                linkId: 'l-y',
                linkedRequirementId: 'r-s',
                mapping: { id: 'm-1', strength: 'INTERSECT' },
                linkedRequirement: { frameworkKey: 'SOC2', code: 'CC7.2' },
            },
        },
    ],
};

function renderPanel() {
    return render(<EvidenceGapPanel tenantSlug="acme" frameworkKey="ISO27001" />);
}

beforeEach(() => {
    adminView = true;
    payload = undefined;
    requestedPaths.length = 0;
});

describe('EvidenceGapPanel', () => {
    it('a viewer without admin.view sees nothing and nothing is requested', () => {
        adminView = false;
        payload = gaps;
        const { container } = renderPanel();
        expect(container).toBeEmptyDOMElement();
        expect(requestedPaths.every((p) => p === null)).toBe(true);
    });

    it('an admin asks for the framework’s own evidence-gap route', () => {
        payload = gaps;
        renderPanel();
        expect(requestedPaths).toContain('/frameworks/ISO27001/evidence-gaps');
    });

    it('switched off, the panel renders nothing', () => {
        payload = { enabled: false };
        const { container } = renderPanel();
        expect(container).toBeEmptyDOMElement();
    });

    it('lists each gap with how it is reached, its controls, and the evidence that lapses', () => {
        payload = gaps;
        renderPanel();
        const panel = screen.getByTestId('evidence-gap-panel');
        expect(within(panel).getByText('Evidence gaps in the next 30 days')).toBeInTheDocument();
        expect(within(panel).getByText(/This is an evidence gap, not coverage/)).toBeInTheDocument();

        const direct = screen.getByTestId('evidence-gap-requirement-A.5.18');
        expect(within(direct).getByText('Linked directly')).toBeInTheDocument();
        expect(within(direct).getByRole('link', { name: 'AC-1 · Access reviews' })).toHaveAttribute(
            'href',
            '/t/acme/controls/c-1',
        );

        const inherited = screen.getByTestId('evidence-gap-requirement-A.8.15');
        expect(within(inherited).getByText('Through a mapping (intersect)')).toBeInTheDocument();
        expect(within(inherited).getByText('Reached from SOC2 CC7.2')).toBeInTheDocument();
        expect(within(inherited).getByRole('link', { name: 'Logging' })).toHaveAttribute('href', '/t/acme/controls/c-2');

        const c1 = screen.getByTestId('evidence-gap-control-c-1');
        expect(within(c1).getByText('Q4 access export')).toBeInTheDocument();
        expect(within(c1).getByText(/archived after its retention date/)).toBeInTheDocument();
        const c2 = screen.getByTestId('evidence-gap-control-c-2');
        // An untitled item still names itself, by id.
        expect(within(c2).getByText('e-2')).toBeInTheDocument();
        expect(within(c2).getByText(/^expires on /)).toBeInTheDocument();

        expect(screen.queryByTestId('list-truncation-banner')).not.toBeInTheDocument();
        expect(panel.textContent).not.toMatch(/\bcovered\b/i);
    });

    it('a cut read shows the truncation banner, with its limit, and no list', () => {
        payload = { ...base, status: 'INCOMPLETE', truncated: true, truncatedReads: ['evidence'], cap: 5000 };
        renderPanel();
        const banner = screen.getByTestId('list-truncation-banner');
        expect(banner).toHaveTextContent('5000');
        expect(banner).toHaveTextContent(/no evidence gap is claimed/);
        expect(screen.queryByTestId('evidence-gap-requirements')).not.toBeInTheDocument();
        expect(screen.queryByTestId('evidence-gap-none')).not.toBeInTheDocument();
    });

    it.each([
        ['NO_QUALIFYING_EVIDENCE', /This workspace holds no current, approved evidence/],
        ['NO_CURRENT_EVIDENCE_ON_FRAMEWORK', /No control linked to this framework holds current, approved evidence/],
    ])('NOT_ASSESSED (%s) says so in words, and never reads as "no evidence gap"', (reason, words) => {
        payload = { ...base, status: 'NOT_ASSESSED', truncated: false, reason };
        renderPanel();
        const notAssessed = screen.getByTestId('evidence-gap-not-assessed');
        expect(within(notAssessed).getByText('Not assessed')).toBeInTheDocument();
        expect(within(notAssessed).getByText(words)).toBeInTheDocument();
        expect(screen.queryByTestId('evidence-gap-none')).not.toBeInTheDocument();
    });

    it('NO_GAPS is its own state', () => {
        payload = { ...base, status: 'NO_GAPS', truncated: false, controls: [], requirements: [] };
        renderPanel();
        expect(within(screen.getByTestId('evidence-gap-none')).getByText('No evidence gap in the next 30 days')).toBeInTheDocument();
        expect(screen.queryByTestId('evidence-gap-not-assessed')).not.toBeInTheDocument();
    });
});
