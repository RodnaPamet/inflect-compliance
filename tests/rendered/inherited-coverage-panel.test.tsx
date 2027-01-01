/**
 * The framework Coverage tab's "Coverage from your other frameworks" panel.
 *
 *   1. IT LISTS WHAT IS OPEN, AND HOW IT IS REACHED: each requirement with no
 *      control of its own, its inherited status, and every route in — the
 *      other framework's requirement, the mapping's strength, and the tenant's
 *      controls on it, each linked to the control.
 *   2. A REQUIREMENT WITH ITS OWN CONTROL IS LEFT OUT, even when routes reach
 *      it: the direct figures above already account for it.
 *   3. NOTHING REACHED IS SAID IN WORDS, not rendered as an empty list.
 *   4. A TRUNCATED REPORT SAYS ITS COUNTS ARE LOWER BOUNDS, AND NAMES ITS CUT:
 *      one banner per read that stopped (`truncatedBy`), each with that
 *      bound's own limit and sentence; a cut report naming no cause keeps the
 *      plain lower-bound notice, and a complete report shows neither.
 *   5. IT ASKS FOR THE RIGHT REPORT: the framework's own route, `inherited-coverage` action.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
afterEach(() => { mockLocale = 'en'; });
jest.mock('next-intl', () => {
    const catalogues = { en: require('../../messages/en.json'), bg: require('../../messages/bg.json') };
    const make = (ns: string) => {
        // A dotted namespace (`common.truncationBanner`) walks down, as next-intl does.
        const dict = ns.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            catalogues[mockLocale],
        ) ?? {};
        const t = (key: string, values?: Record<string, string | number>) => {
            const v = key.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                dict,
            );
            if (typeof v !== 'string') return key;
            return values ? v.replace(/\{(\w+)(?:, number)?\}/g, (m, name) => (name in values ? String(values[name]) : m)) : v;
        };
        t.rich = t;
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

let payload: Record<string, unknown> | undefined;
const requestedPaths: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string) => {
        requestedPaths.push(path);
        return { data: payload, error: undefined, isLoading: !payload, mutate: jest.fn() };
    },
}));

import { InheritedCoveragePanel } from '@/components/frameworks/InheritedCoveragePanel';
import { INHERITED_REACH_CUT_CAP } from '@/lib/inherited-reach-bounds';

const en = require('../../messages/en.json');
const cutHint = (cut: 'MAPPING_EDGES' | 'REQUIREMENTS'): string => en.frameworks.detail.inherited.truncatedBy[cut];

const control = (id: string, code: string | null, name: string) => ({ id, code, name, status: 'IMPLEMENTED' });

function report(over: Record<string, unknown> = {}) {
    return {
        framework: { key: 'AIUC-1', name: 'AIUC-1 AI Agent Standard' },
        total: 50,
        summary: { direct: 1, partiallyCovered: 1, reviewNeeded: 1, notCovered: 47 },
        sourceFrameworks: [{ key: 'ISO42001-2023', name: 'ISO/IEC 42001:2023', requirements: 3 }],
        requirements: [
            {
                code: 'E015',
                title: 'Log AI system activity',
                section: 'E. Accountability',
                status: 'PARTIALLY_COVERED',
                routes: [
                    {
                        frameworkKey: 'ISO42001-2023',
                        frameworkName: 'ISO/IEC 42001:2023',
                        requirementCode: 'A.6.2.8',
                        requirementTitle: 'Log events across the system life cycle',
                        strength: 'INTERSECT',
                        controls: [control('c-log', 'LOG-1', 'Event logging')],
                    },
                ],
            },
            {
                code: 'F001',
                title: 'Prevent AI cyber misuse',
                section: 'F. Society',
                status: 'REVIEW_NEEDED',
                routes: [
                    {
                        frameworkKey: 'ISO42001-2023',
                        frameworkName: 'ISO/IEC 42001:2023',
                        requirementCode: 'A.5.5',
                        requirementTitle: 'Assess broader societal impacts',
                        strength: 'RELATED',
                        controls: [control('c-soc', null, 'Societal impact review')],
                    },
                ],
            },
            {
                code: 'A001',
                title: 'Establish input data policy',
                section: 'A. Data & Privacy',
                status: 'DIRECT',
                routes: [
                    {
                        frameworkKey: 'ISO42001-2023',
                        frameworkName: 'ISO/IEC 42001:2023',
                        requirementCode: 'A.8.2',
                        requirementTitle: 'Provide user-facing system documentation',
                        strength: 'RELATED',
                        controls: [control('c-doc', 'DOC-1', 'User documentation')],
                    },
                ],
            },
        ],
        truncated: false,
        ...over,
    };
}

beforeEach(() => {
    payload = undefined;
    requestedPaths.length = 0;
});

describe('InheritedCoveragePanel', () => {
    it('lists each open requirement with its status, its routes in and the controls behind them', () => {
        payload = report();
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

        const logging = screen.getByTestId('inherited-requirement-E015');
        expect(within(logging).getByText('Log AI system activity')).toBeTruthy();
        expect(within(logging).getByText('Partially covered')).toBeTruthy();
        expect(within(logging).getByText('A.6.2.8')).toBeTruthy();
        expect(within(logging).getByText('Overlapping')).toBeTruthy();
        const link = within(logging).getByRole('link', { name: 'LOG-1 · Event logging' });
        expect(link.getAttribute('href')).toBe('/t/acme/controls/c-log');

        const misuse = screen.getByTestId('inherited-requirement-F001');
        expect(within(misuse).getByText('Review needed')).toBeTruthy();
        expect(within(misuse).getByText('Related')).toBeTruthy();
        // A control with no code falls back to its name.
        expect(within(misuse).getByRole('link', { name: 'Societal impact review' })).toBeTruthy();
    });

    it('leaves out a requirement that has its own control, even when routes reach it', () => {
        payload = report();
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

        expect(screen.queryByTestId('inherited-requirement-A001')).toBeNull();
        expect(screen.getByTestId('inherited-coverage-list').querySelectorAll(':scope > li')).toHaveLength(2);
    });

    it('says in words when no other framework reaches this one', () => {
        payload = report({
            summary: { direct: 1, partiallyCovered: 0, reviewNeeded: 0, notCovered: 49 },
            sourceFrameworks: [],
            requirements: [],
        });
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

        expect(screen.getByText('No other framework reaches this one yet')).toBeTruthy();
        expect(screen.queryByTestId('inherited-coverage-list')).toBeNull();
    });

    it('says so when everything other frameworks reach already has its own control', () => {
        const all = report();
        payload = {
            ...all,
            requirements: (all.requirements as Array<{ status: string }>).filter((r) => r.status === 'DIRECT'),
        };
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

        expect(
            screen.getByText('Every requirement your other frameworks reach already has a control of its own.'),
        ).toBeTruthy();
        expect(screen.queryByText('No other framework reaches this one yet')).toBeNull();
    });

    it.each(['MAPPING_EDGES', 'REQUIREMENTS'] as const)(
        'names a report cut at %s, with that bound\'s own limit and sentence',
        (cut) => {
            payload = report({ truncated: true, truncatedBy: [cut] });
            render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

            const banner = screen.getByTestId(`inherited-coverage-cut-${cut}`);
            expect(within(banner).getByText(`Reading stopped at its limit of ${INHERITED_REACH_CUT_CAP[cut]}.`)).toBeTruthy();
            // The number is of mappings or requirements read, not of anything listed here.
            expect(banner.textContent).not.toMatch(/Showing the first/);
            expect(within(banner).getByText(cutHint(cut))).toBeTruthy();
            // The named cut replaces the generic notice; it does not sit beside it.
            expect(screen.queryByTestId('inherited-coverage-truncated')).toBeNull();
            expect(screen.getAllByTestId('list-truncation-banner')).toHaveLength(1);
        },
    );

    it('says nothing reaches the framework when nothing does', () => {
        payload = report({ requirements: [], sourceFrameworks: [], summary: { direct: 0, partiallyCovered: 0, reviewNeeded: 0, notCovered: 1 } });
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="NIS2" />);
        expect(screen.getByText('No other framework reaches this one yet')).toBeTruthy();
    });

    it.each(['en', 'bg'] as const)('says in %s which articles the controls are linked to, when the mapping names another code', (locale) => {
        mockLocale = locale;
        const route = (requirementCode: string, linkedCodes?: string[]) => ({
            frameworkKey: 'NIS2', frameworkName: 'NIS2', requirementCode, requirementTitle: 't', strength: 'INTERSECT',
            controls: [control('c-log', 'LOG-1', 'Event logging')], ...(linkedCodes ? { linkedCodes } : {}),
        });
        const requirement = { code: '5.24', title: 'Incident planning', section: null, status: 'PARTIALLY_COVERED', routes: [route('NIS2-RE', ['Art.23(1)', 'Art.23(2)']), route('NIS2-SC')] };
        payload = report({ requirements: [requirement] });
        const { container } = render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="ISO27001" />);
        const said = { en: 'Your controls are linked to Art.23(1), Art.23(2).', bg: 'Контролите ви са свързани с Art.23(1), Art.23(2).' }[locale];
        // Once: a route whose controls hang off the named requirement itself says nothing more.
        expect(container.textContent!.split(said)).toHaveLength(2);
    });

    it('says "Not reached" may be too high when mappings were cut, and never calls it a lower bound', () => {
        // An unread mapping can only move a requirement OUT of "Not reached".
        payload = report({ truncated: true, truncatedBy: ['MAPPING_EDGES'] });
        const { unmount } = render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);
        const banner = screen.getByTestId('inherited-coverage-cut-MAPPING_EDGES');
        expect(banner.textContent).toContain('“Not reached” may be too high');
        expect(banner.textContent).not.toMatch(/lower bound/);
        unmount();

        // The unnamed cut could be that one, so it says no more.
        payload = report({ truncated: true, truncatedBy: [] });
        const unnamed = render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);
        expect(screen.getByTestId('inherited-coverage-truncated').textContent).not.toMatch(/lower bound/);
        unnamed.unmount();

        // Fewer requirements read makes every count a lower bound, that one included.
        payload = report({ truncated: true, truncatedBy: ['REQUIREMENTS'] });
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);
        expect(screen.getByTestId('inherited-coverage-cut-REQUIREMENTS').textContent).toMatch(/lower bound/);
    });

    it('shows one banner per cut when both reads stopped, in the bounds\' order', () => {
        payload = report({ truncated: true, truncatedBy: ['REQUIREMENTS', 'MAPPING_EDGES'] });
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

        const banners = screen.getAllByTestId(/^inherited-coverage-cut-/);
        expect(banners.map((b) => b.getAttribute('data-testid'))).toEqual([
            'inherited-coverage-cut-MAPPING_EDGES',
            'inherited-coverage-cut-REQUIREMENTS',
        ]);
        expect(within(banners[0]).getByText(cutHint('MAPPING_EDGES'))).toBeTruthy();
        expect(within(banners[1]).getByText(cutHint('REQUIREMENTS'))).toBeTruthy();
        expect(screen.queryByTestId('inherited-coverage-truncated')).toBeNull();
    });

    it('keeps the plain notice when a cut report names no cause', () => {
        // An older response: `truncated` and no `truncatedBy`, or an empty one.
        // Which read was cut is unknown, so it claims no more than MAPPING_EDGES does.
        for (const over of [{ truncated: true }, { truncated: true, truncatedBy: [] }]) {
            payload = report(over);
            const { unmount } = render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

            expect(screen.getByTestId('inherited-coverage-truncated')).toBeTruthy();
            expect(screen.getByText(en.frameworks.detail.inherited.truncated)).toBeTruthy();
            // No limit is claimed when the cause is unknown.
            expect(screen.queryByTestId('list-truncation-banner')).toBeNull();
            unmount();
        }
    });

    it('shows no truncation notice or banner on a complete report', () => {
        payload = report({ truncatedBy: [] });
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

        expect(screen.queryByTestId('inherited-coverage-truncated')).toBeNull();
        expect(screen.queryByTestId('list-truncation-banner')).toBeNull();
        expect(screen.queryAllByTestId(/^inherited-coverage-cut-/)).toHaveLength(0);
    });

    it('asks the framework route for its inherited-coverage report', () => {
        payload = report();
        render(<InheritedCoveragePanel tenantSlug="acme" frameworkKey="AIUC-1" />);

        expect(requestedPaths[0]).toBe('/frameworks/AIUC-1?action=inherited-coverage');
    });
});
