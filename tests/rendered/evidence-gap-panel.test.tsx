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
 *   4. A CUT READ SAYS NOT ASSESSED, with its limit and no list, and never
 *      "Showing the first N results": nothing is shown.
 *   5. ZERO IS NEVER COMPLETE: NOT_ASSESSED says so, in words, distinct from
 *      "no evidence gap".
 *   6. IT IS LABELLED AN EVIDENCE GAP, NEVER COVERAGE.
 *   7. NOTHING IS DRAWN BEFORE THE SERVER ANSWERS: neither a placeholder nor an
 *      error, since the switch may be off. An answer already there stays when a
 *      refresh fails.
 *   8. EVIDENCE DUE FOR REVIEW IS A LIST OF ITS OWN, beside the gaps or alone,
 *      and names only remedies that work: new evidence or a new scan, never a
 *      review of the same evidence, in both languages.
 *   9. A REQUIREMENT SAYS HOW MUCH OF ITS SUPPORT GOES: all of it, or what other
 *      controls still hold or hold only until a review.
 *  10. IT SAYS WHEN IT WAS WORKED OUT, and which mappings it does not follow.
 *  11. EVERY WITNESS CAN BE OPENED, the evidence as well as the control.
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
let failure: Error | undefined;
const requestedPaths: (string | null)[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        requestedPaths.push(path);
        if (path === null) return { data: undefined, error: undefined, isLoading: false, mutate: jest.fn() };
        return { data: payload, error: failure, isLoading: !payload && !failure, mutate: jest.fn() };
    },
}));

import { EvidenceGapPanel } from '@/components/frameworks/EvidenceGapPanel';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import bg from '../../messages/bg.json';

const base = {
    enabled: true,
    framework: { key: 'ISO27001', name: 'ISO/IEC 27001' },
    horizonDays: 30,
    now: '2027-01-15T12:00:00.000Z',
    horizon: '2027-02-14T12:00:00.000Z',
};

const nothingDue = { controls: [], requirements: [] };

const gaps = {
    ...base,
    status: 'GAPS',
    truncated: false,
    reviewDue: nothingDue,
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
            impact: 'FULL',
            stillSupportedBy: 0,
            othersDueForReview: 0,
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
            impact: 'PARTIAL',
            stillSupportedBy: 0,
            othersDueForReview: 0,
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

const reviewDue = {
    controls: [
        {
            controlId: 'c-3',
            code: 'VM-1',
            name: 'Vulnerability scans',
            supportNow: 2,
            evidence: [
                {
                    evidenceId: 'e-3',
                    linkId: 'l-3',
                    title: 'Weekly scan',
                    retentionUntil: null,
                    expiredAt: null,
                    nextReviewDate: '2027-02-03T00:00:00.000Z',
                    cause: 'REVIEW_DUE',
                },
                {
                    evidenceId: 'e-4',
                    linkId: 'l-4',
                    title: 'Old report',
                    retentionUntil: '2027-01-25T00:00:00.000Z',
                    expiredAt: null,
                    nextReviewDate: null,
                    cause: 'RETENTION_SWEEP',
                },
            ],
        },
    ],
    requirements: [
        { requirementId: 'r-3', code: 'A.8.8', controlIds: ['c-3'] },
        { requirementId: 'r-4', code: 'A.8.9', controlIds: ['c-3'] },
        { requirementId: 'r-5', code: 'A.8.32', controlIds: ['c-9'] },
    ],
};

function renderPanel() {
    return render(<EvidenceGapPanel tenantSlug="acme" frameworkKey="ISO27001" />);
}

beforeEach(() => {
    adminView = true;
    payload = undefined;
    failure = undefined;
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
        expect(within(c1).getByRole('link', { name: 'Q4 access export' })).toHaveAttribute('href', '/t/acme/evidence?ev=e-1');
        expect(within(c2).getByText(/^expires on /)).toBeInTheDocument();

        expect(screen.queryByTestId('evidence-gap-review-due')).not.toBeInTheDocument();
        expect(panel.textContent).not.toMatch(/\bcovered\b/i);
    });

    it('says which requirement loses all its support, and what still supports the others', () => {
        const [full, mapped] = gaps.requirements;
        payload = {
            ...gaps,
            requirements: [
                full,
                { ...full, requirementId: 'r-9', code: 'A.5.19', impact: 'PARTIAL', stillSupportedBy: 1, othersDueForReview: 2 },
                mapped,
            ],
        };
        renderPanel();
        const row = (code: string) => within(screen.getByTestId(`evidence-gap-requirement-${code}`));
        expect(row('A.5.18').getByText('No other linked control keeps evidence')).toBeInTheDocument();
        expect(row('A.5.18').queryByText(/Still supported by/)).not.toBeInTheDocument();
        expect(row('A.5.19').queryByText('No other linked control keeps evidence')).not.toBeInTheDocument();
        expect(row('A.5.19').getByText(/Still supported by/)).toBeInTheDocument();
        expect(row('A.5.19').getByText(/rests? on evidence due for review/)).toBeInTheDocument();
        // A mapping only says two obligations overlap.
        expect(row('A.8.15').queryByText('No other linked control keeps evidence')).not.toBeInTheDocument();
    });

    it('never lets "Linked directly" speak for a control that only a mapping brings', () => {
        const [full] = gaps.requirements;
        const both = {
            ...full,
            controlIds: ['c-1', 'c-2'],
            routes: [
                { controlId: 'c-1', via: 'DIRECT' },
                {
                    controlId: 'c-2',
                    via: 'INHERITED',
                    mapping: { id: 'm-1', strength: 'INTERSECT' },
                    linkedRequirement: { frameworkKey: 'SOC2', code: 'CC7.2' },
                },
            ],
        };
        payload = { ...gaps, requirements: [both] };
        const { unmount } = renderPanel();
        const item = (name: string) => {
            const row = screen.getByTestId('evidence-gap-requirement-A.5.18');
            return within(row).getByRole('link', { name }).closest('li')!;
        };
        expect(item('Logging')).toHaveTextContent('Logging (through a mapping from SOC2 CC7.2, intersect)');
        expect(item('AC-1 · Access reviews').textContent).toBe('AC-1 · Access reviews');
        unmount();

        // An answer from a server that does not say, yet: the list is drawn without a claim.
        payload = { ...gaps, requirements: [{ ...both, routes: undefined }] };
        renderPanel();
        expect(item('Logging').textContent).toBe('Logging');
    });

    it('never lets one mapping speak for a control that another mapping brings', () => {
        const mapped = gaps.requirements[1];
        const via = (controlId: string, strength: string, code: string) => ({
            controlId,
            via: 'INHERITED',
            mapping: { id: `m-${strength}-${code}`, strength },
            linkedRequirement: { frameworkKey: 'SOC2', code },
        });
        const first = via('c-1', 'SUPERSET', 'CC7.2');
        const beside = (second: ReturnType<typeof via>) => {
            payload = {
                ...gaps,
                requirements: [{ ...mapped, controlIds: ['c-1', 'c-2'], routes: [first, second], witness: { ...mapped.witness, ...first } }],
            };
            const { unmount } = renderPanel();
            const row = within(screen.getByTestId('evidence-gap-requirement-A.8.15'));
            expect(row.getByText('Through a mapping (superset)')).toBeInTheDocument();
            expect(row.getByText('Reached from SOC2 CC7.2')).toBeInTheDocument();
            const said = ['AC-1 · Access reviews', 'Logging'].map((name) => row.getByRole('link', { name }).closest('li')!.textContent);
            unmount();
            return said;
        };
        const both = beside(via('c-2', 'RELATED', 'CC1.1'));
        expect(both).toEqual(['AC-1 · Access reviews', 'Logging (through a mapping from SOC2 CC1.1, related)']);
        // Either half alone is another way too.
        expect(beside(via('c-2', 'RELATED', 'CC7.2'))[1]).toBe('Logging (through a mapping from SOC2 CC7.2, related)');
        expect(beside(via('c-2', 'SUPERSET', 'CC1.1'))[1]).toBe('Logging (through a mapping from SOC2 CC1.1, superset)');
        // The way the badge and the line already name is not said twice.
        expect(beside(via('c-2', 'SUPERSET', 'CC7.2'))[1]).toBe('Logging');
    });

    it('says when it was worked out, whatever the answer', () => {
        for (const answer of [
            gaps,
            { ...base, status: 'NO_GAPS', truncated: false, controls: [], requirements: [], reviewDue: nothingDue },
            { ...base, status: 'INCOMPLETE', truncated: true, truncatedReads: ['evidence'], cap: 5000 },
        ]) {
            payload = answer;
            const { unmount } = renderPanel();
            expect(screen.getByTestId('evidence-gap-assessed-on')).toHaveTextContent(`Assessed on ${formatDateTime(base.now)}`);
            unmount();
        }
    });

    it('names the mappings it does not follow, also when nothing else could be assessed', () => {
        const unaligned = { thisFramework: false, sources: ['NIS2 Directive'] };
        payload = { ...base, status: 'NOT_ASSESSED', truncated: false, reason: 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK', unalignedMappings: unaligned };
        const { unmount } = renderPanel();
        expect(screen.getByTestId('unaligned-mappings')).toHaveTextContent('NIS2 Directive');
        unmount();

        payload = { ...gaps, unalignedMappings: { thisFramework: false, sources: [] } };
        renderPanel();
        expect(screen.queryByTestId('unaligned-mappings')).not.toBeInTheDocument();
    });

    it.each([
        ['while the first answer loads', undefined],
        ['when the first request fails', new Error('429')],
    ])('draws nothing %s: the switch may be off', (_when, error) => {
        failure = error;
        const { container } = renderPanel();
        expect(requestedPaths).toContain('/frameworks/ISO27001/evidence-gaps');
        expect(container).toBeEmptyDOMElement();
    });

    it('keeps the answer on screen when a refresh fails', () => {
        payload = gaps;
        failure = new Error('offline');
        renderPanel();
        expect(screen.getByTestId('evidence-gap-requirement-A.5.18')).toBeInTheDocument();
    });

    it('lists the controls whose evidence needs re-review apart from the gaps', () => {
        payload = { ...gaps, reviewDue };
        renderPanel();
        const due = screen.getByTestId('evidence-gap-review-due');
        expect(within(due).getByText('Needs re-review (1)')).toBeInTheDocument();
        expect(within(due).getByRole('link', { name: 'VM-1 · Vulnerability scans' })).toHaveAttribute('href', '/t/acme/controls/c-3');
        expect(within(due).getByText('Requirements reached: A.8.8, A.8.9')).toBeInTheDocument();
        expect(
            within(due).getByText(/^stops counting after its review date, .*2027, unless a new scan refreshes it$/),
        ).toBeInTheDocument();
        // A review of the same evidence moves no date (pinned against the real
        // usecases in tests/integration/framework-evidence-gap-panel.test.ts).
        expect(due).toHaveTextContent(/approving the same evidence again does not move that date/);
        expect(due).toHaveTextContent(/add new evidence and have it approved/);
        expect(due).not.toHaveTextContent(/reviewed again/);
        expect(within(due).getByText(/archived after its retention date/)).toBeInTheDocument();
        // Not among the losses, and not in their count.
        expect(within(screen.getByTestId('evidence-gap-controls')).queryByText(/Vulnerability scans/)).not.toBeInTheDocument();
    });

    it('shows the review date first when it passes before the evidence is archived or expires', () => {
        const [archived, expired] = gaps.controls;
        const withReview = (c: (typeof gaps.controls)[number], cause: string) => ({
            ...c,
            evidence: [{ ...c.evidence[0], cause, nextReviewDate: '2027-01-16T00:00:00.000Z', reviewFirst: true }],
        });
        payload = { ...gaps, controls: [withReview(archived, 'RETENTION_SWEEP'), withReview(expired, 'EXPIRY')] };
        renderPanel();
        const review = `stops counting after its review date, ${formatDate('2027-01-16T00:00:00.000Z')}, unless a new scan refreshes it`;
        expect(screen.getByTestId('evidence-gap-control-c-1')).toHaveTextContent(
            `${review}; archived after its retention date, ${formatDate('2027-01-25T00:00:00.000Z')}`,
        );
        expect(screen.getByTestId('evidence-gap-control-c-2')).toHaveTextContent(
            `${review}; expires on ${formatDate('2027-02-01T00:00:00.000Z')}`,
        );
    });

    it('offers no review of the same evidence as a remedy in Bulgarian either', () => {
        const gap = bg.frameworks.detail.evidenceGap;
        expect(gap.reviewDescription).toContain('повторното му одобряване не променя тази дата');
        expect(gap.reviewDescription).toContain('добавете нови доказателства');
        const offered = [gap.description, gap.noneDescription, gap.causeReview, gap.reviewDescription].join(' ');
        expect(offered).not.toMatch(/повторен преглед|нов преглед|прегледа(т|ни) отново/);
    });

    it('with nothing but reviews due, shows that list and never "no evidence gap"', () => {
        payload = { ...base, status: 'REVIEW_DUE', truncated: false, controls: [], requirements: [], reviewDue };
        renderPanel();
        expect(screen.getByTestId('evidence-gap-review-due')).toBeInTheDocument();
        expect(screen.queryByTestId('evidence-gap-none')).not.toBeInTheDocument();
        expect(screen.queryByTestId('evidence-gap-requirements')).not.toBeInTheDocument();
    });

    it('a cut read says Not assessed, with its limit, and never that results are shown', () => {
        payload = { ...base, status: 'INCOMPLETE', truncated: true, truncatedReads: ['evidence'], cap: 5000 };
        renderPanel();
        const incomplete = screen.getByTestId('evidence-gap-incomplete');
        expect(within(incomplete).getByText('Not assessed')).toBeInTheDocument();
        expect(incomplete).toHaveTextContent('stopped at its limit of 5000, so it cannot be said whether');
        expect(screen.queryByText(/Showing the first/)).not.toBeInTheDocument();
        expect(screen.queryByTestId('evidence-gap-requirements')).not.toBeInTheDocument();
        expect(screen.queryByTestId('evidence-gap-none')).not.toBeInTheDocument();
    });

    it.each([
        ['NO_QUALIFYING_EVIDENCE', /This workspace holds no current, approved evidence/],
        ['NO_CURRENT_EVIDENCE_ON_FRAMEWORK', /No applicable control linked to this framework's requirements in scope holds current, approved evidence/],
    ])('NOT_ASSESSED (%s) says so in words, and never reads as "no evidence gap"', (reason, words) => {
        payload = { ...base, status: 'NOT_ASSESSED', truncated: false, reason };
        renderPanel();
        const notAssessed = screen.getByTestId('evidence-gap-not-assessed');
        expect(within(notAssessed).getByText('Not assessed')).toBeInTheDocument();
        expect(within(notAssessed).getByText(words)).toBeInTheDocument();
        expect(screen.queryByTestId('evidence-gap-none')).not.toBeInTheDocument();
    });

    it('NO_GAPS is its own state', () => {
        payload = { ...base, status: 'NO_GAPS', truncated: false, controls: [], requirements: [], reviewDue: nothingDue };
        renderPanel();
        const none = screen.getByTestId('evidence-gap-none');
        expect(within(none).getByText('No evidence gap in the next 30 days')).toBeInTheDocument();
        // Requirements of packs not chosen are left out, so it speaks only for the rest.
        expect(none).toHaveTextContent(/Every applicable control linked to this framework's requirements in scope that holds/);
        expect(screen.queryByTestId('evidence-gap-not-assessed')).not.toBeInTheDocument();
    });
});
