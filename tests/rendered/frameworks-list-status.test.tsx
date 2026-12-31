/** @jest-environment jsdom */

/**
 * The Frameworks list (#4125):
 *
 *   - **Import framework** is offered only to a member who holds
 *     `frameworks.install`, the key the install API checks. Everyone else
 *     used to walk the whole wizard and be refused at its last click.
 *   - The status badge reads **In use**, with a hint saying what it means:
 *     at least one requirement has a mapped control. It is derived from
 *     coverage, not from a pack install, so "Installed" overstated it.
 *   - A failed coverage calculation shows the same "couldn't compute" state
 *     in the CARDS view as in the table: never "0%" and never "Available",
 *     which read exactly like a framework nobody has started.
 *
 * And (#4459):
 *
 *   - There is no "Create framework" button. It created nothing and opened an
 *     explanation naming a tab the framework page does not have.
 *   - The empty state speaks to the person reading it, not to an operator.
 *   - A framework's kind is a translated label, not the stored enum value.
 *   - The Requirements figure counts the requirements the coverage beside it
 *     is worked out over, not every requirement row of every pack.
 *   - A framework "In use" never reads "0%" coverage.
 *   - The table view has no row selection: nothing acts on ticked rows.
 */
import * as React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children, content }: { children: React.ReactNode; content: React.ReactNode }) => (
        <span data-testid="tooltip-mock">
            {children}
            <span data-testid="tooltip-content">{content}</span>
        </span>
    ),
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: () => null,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    // Dotted namespaces (`common.truncationBanner`) resolve too, so the
    // banner's own "first {cap}" line renders and its limit can be read.
    const resolve = (ns: string, key: string) =>
        [...ns.split('.'), ...key.split('.')].reduce(
            (o: unknown, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    return {
        useTranslations: (ns: string) => {
            const fn = (key: string, params?: Record<string, unknown>) => {
                let v = resolve(ns, key);
                if (typeof v !== 'string') return key;
                for (const [p, val] of Object.entries(params ?? {})) {
                    v = (v as string).replace(`{${p}}`, String(val)).replace(`{${p}, number}`, String(val));
                }
                return v;
            };
            fn.rich = (key: string) => {
                const v = resolve(ns, key);
                return typeof v === 'string' ? v.replace(/<(\w+)>(.*?)<\/\1>/g, '$2') : key;
            };
            return fn;
        },
        useLocale: () => 'en',
    };
});

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/frameworks',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ tenantSlug: 'acme' }),
}));

import { FrameworkKind } from '@prisma/client';
import { FrameworksClient } from '@/app/t/[tenantSlug]/(app)/frameworks/FrameworksClient';
import { viewModeStorageKey } from '@/components/ui/hooks';

const en = require('../../messages/en.json');
const bg = require('../../messages/bg.json');

function renderTable(ui: React.ReactElement) {
    window.localStorage.setItem(viewModeStorageKey('frameworks'), '"table"');
    render(ui);
    return screen.findByRole('table');
}

const FRAMEWORKS = [
    { id: 'fw1', key: 'ISO27001', name: 'ISO 27001', kind: 'ISO_STANDARD', version: '2022', description: null, _count: { requirements: 93, packs: 1 } },
    { id: 'fw2', key: 'NIS2', name: 'NIS 2', kind: 'EU_DIRECTIVE', version: null, description: null, _count: { requirements: 20, packs: 1 } },
];

afterEach(() => {
    cleanup();
    window.localStorage.clear();
});

describe('Import framework is offered only to a member who can install', () => {
    it('is absent without frameworks.install (the default)', () => {
        render(<FrameworksClient frameworks={FRAMEWORKS} coverages={{}} tenantSlug="acme" />);
        expect(document.getElementById('import-framework-btn')).toBeNull();
    });

    it('is present with frameworks.install, pointing at the install wizard', () => {
        render(<FrameworksClient frameworks={FRAMEWORKS} coverages={{}} tenantSlug="acme" canInstall />);
        const btn = document.getElementById('import-framework-btn');
        expect(btn).not.toBeNull();
        expect(btn!.closest('a')!.getAttribute('href')).toBe('/t/acme/frameworks/ISO27001/install');
    });

});

describe('the In use badge', () => {
    it('reads "In use" with the hint that says what it means', () => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={{ ISO27001: { coveragePercent: 4, mapped: 4, total: 93 } }}
                tenantSlug="acme"
            />,
        );
        const card = screen.getByTestId('fw-card-ISO27001');
        expect(within(card).getByText(en.frameworks.list.installed)).toBeTruthy();
        expect(within(card).getByText(en.frameworks.list.inUseHint)).toBeTruthy();
        expect(card.textContent).not.toContain('Installed');
    });
});

describe('a failed coverage calculation in the cards view', () => {
    it('shows the error state, never 0% and never Available', () => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={{ ISO27001: { coveragePercent: 50, mapped: 46, total: 93 } }}
                coverageErrors={['NIS2']}
                tenantSlug="acme"
            />,
        );
        const card = screen.getByTestId('fw-card-NIS2');
        expect(within(card).getAllByText(en.frameworks.list.coverageError).length).toBeGreaterThan(0);
        expect(card.textContent).not.toContain('0%');
        expect(within(card).queryByText(en.frameworks.list.available)).toBeNull();
        // The bar would draw a 0% coverage the page does not know.
        expect(within(card).queryByRole('progressbar')).toBeNull();
        // A framework whose coverage did compute is unaffected.
        expect(screen.getByTestId('fw-card-ISO27001').textContent).toContain('50%');
    });

    it('the table view does not call it Available either', () => {
        window.localStorage.setItem(viewModeStorageKey('frameworks'), '"table"');
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={{}}
                coverageErrors={['NIS2']}
                tenantSlug="acme"
            />,
        );
        return screen.findByRole('table').then(() => {
            const row = screen.getByText('NIS 2').closest('tr')!;
            expect(within(row).queryByText(en.frameworks.list.available)).toBeNull();
            expect(within(row).getAllByText(en.frameworks.list.coverageError).length).toBe(2);
        });
    });
});

describe('no Create framework button (#4459)', () => {
    it('renders neither the button nor its explanation, for any viewer', () => {
        render(<FrameworksClient frameworks={FRAMEWORKS} coverages={{}} tenantSlug="acme" canInstall />);
        expect(document.getElementById('create-framework-btn')).toBeNull();
        expect(screen.queryByRole('button', { name: /create framework/i })).toBeNull();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.body.textContent).not.toMatch(/Customize|Coming soon/);
        // The Import entry point is unaffected.
        expect(document.getElementById('import-framework-btn')).not.toBeNull();
    });

    it('leaves no message key behind for it', () => {
        for (const messages of [en, bg]) {
            for (const key of ['createFramework', 'customTitle', 'customDescription', 'customToday', 'customComingSoon', 'close']) {
                expect(messages.frameworks.list[key]).toBeUndefined();
            }
        }
    });
});

describe('the empty state (#4459)', () => {
    it('tells the reader to ask whoever runs the installation, not to run a seed', () => {
        render(<FrameworksClient frameworks={[]} coverages={{}} tenantSlug="acme" />);
        expect(screen.getByText(en.frameworks.list.empty)).toBeTruthy();
        for (const messages of [en, bg]) {
            expect(messages.frameworks.list.empty).not.toMatch(/seed/i);
        }
    });
});

describe("a framework's kind (#4459)", () => {
    it('reads as a label on the card, never the enum value', () => {
        render(<FrameworksClient frameworks={FRAMEWORKS} coverages={{}} tenantSlug="acme" />);
        expect(within(screen.getByTestId('fw-card-ISO27001')).getByText(en.frameworks.kinds.isoStandard)).toBeTruthy();
        expect(within(screen.getByTestId('fw-card-NIS2')).getByText(en.frameworks.kinds.euDirective)).toBeTruthy();
        expect(document.body.textContent).not.toMatch(/ISO STANDARD|EU DIRECTIVE|ISO_STANDARD|EU_DIRECTIVE/);
    });

    it('reads as a label in the Domain column too', async () => {
        await renderTable(<FrameworksClient frameworks={FRAMEWORKS} coverages={{}} tenantSlug="acme" />);
        const row = screen.getByText('NIS 2').closest('tr')!;
        expect(within(row).getByText(en.frameworks.kinds.euDirective)).toBeTruthy();
        expect(row.textContent).not.toMatch(/EU DIRECTIVE/);
    });

    it('has a label for every stored kind', () => {
        const kinds = Object.values(FrameworkKind);
        expect(kinds.length).toBeGreaterThan(0);
        const frameworks = kinds.map((kind, i) => ({
            id: `k${i}`, key: `K${i}`, name: `Framework ${i}`, kind, version: null, description: null,
            _count: { requirements: 1, packs: 1 },
        }));
        render(<FrameworksClient frameworks={frameworks} coverages={{}} tenantSlug="acme" />);
        for (let i = 0; i < kinds.length; i++) {
            const card = screen.getByTestId(`fw-card-K${i}`);
            expect(card.textContent).not.toContain(kinds[i].replace('_', ' '));
            expect(card.textContent).not.toContain(kinds[i]);
        }
        for (const messages of [en, bg]) {
            expect(Object.keys(messages.frameworks.kinds)).toHaveLength(kinds.length);
        }
    });
});

describe('the Requirements figure (#4459)', () => {
    // A multi-pack framework the workspace scoped to some packs, with
    // deprecated requirements: the catalogue holds 120 rows, coverage is
    // worked out over 40.
    const SCOPED = [
        { id: 'fw3', key: 'EUDRONE', name: 'EU drones', kind: 'REGULATION', version: null, description: null, _count: { requirements: 120, packs: 7 } },
    ];

    it('is the population the coverage beside it is worked out over', () => {
        render(
            <FrameworksClient
                frameworks={SCOPED}
                coverages={{ EUDRONE: { coveragePercent: 25, mapped: 10, total: 40 } }}
                tenantSlug="acme"
            />,
        );
        const card = screen.getByTestId('fw-card-EUDRONE');
        expect(card.textContent).toContain('40');
        expect(card.textContent).not.toContain('120');
        expect(card.textContent).toContain('25%');
    });

    it('is the same figure in the table', async () => {
        await renderTable(
            <FrameworksClient
                frameworks={SCOPED}
                coverages={{ EUDRONE: { coveragePercent: 25, mapped: 10, total: 40 } }}
                tenantSlug="acme"
            />,
        );
        const row = screen.getByText('EU drones').closest('tr')!;
        expect(row.textContent).toContain('40');
        expect(row.textContent).not.toContain('120');
    });

    it("falls back to the catalogue's count only where coverage is unknown", () => {
        render(<FrameworksClient frameworks={SCOPED} coverages={{}} coverageErrors={['EUDRONE']} tenantSlug="acme" />);
        expect(screen.getByTestId('fw-card-EUDRONE').textContent).toContain('120');
    });
});

describe('an In use framework never reads 0% (#4459)', () => {
    // One mapped requirement of 250 rounds to 0 on the server.
    const COVERAGE = { ISO27001: { coveragePercent: 0, mapped: 1, total: 250 } };

    it('reads <1% on the card', () => {
        render(<FrameworksClient frameworks={FRAMEWORKS} coverages={COVERAGE} tenantSlug="acme" />);
        const card = screen.getByTestId('fw-card-ISO27001');
        expect(within(card).getByText(en.frameworks.list.installed)).toBeTruthy();
        expect(within(card).getByText(en.frameworks.list.coverageBelowOnePercent)).toBeTruthy();
        expect(card.textContent).not.toMatch(/(^|[^<\d])0%/);
    });

    it('reads <1% in the table', async () => {
        await renderTable(<FrameworksClient frameworks={FRAMEWORKS} coverages={COVERAGE} tenantSlug="acme" />);
        const row = screen.getByText('ISO 27001').closest('tr')!;
        expect(within(row).getByText(en.frameworks.list.coverageBelowOnePercent)).toBeTruthy();
        expect(row.textContent).not.toMatch(/(^|[^<\d])0%/);
    });

    it('a framework with nothing mapped still reads 0%', () => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={{ ISO27001: { coveragePercent: 0, mapped: 0, total: 250 } }}
                tenantSlug="acme"
            />,
        );
        const card = screen.getByTestId('fw-card-ISO27001');
        expect(card.textContent).toContain('0%');
        expect(within(card).queryByText(en.frameworks.list.coverageBelowOnePercent)).toBeNull();
    });
});

describe('a card title link takes a touch square (#5924)', () => {
    // The title is a line of its own, 20px of text: on a phone it was a tap
    // target under 24px. The square is a `::after` the hit-area class draws,
    // so the classes are what jsdom can check.
    it('wears the shared text-link hit area and still opens the framework', () => {
        render(<FrameworksClient frameworks={FRAMEWORKS} coverages={{}} tenantSlug="acme" />);
        const link = screen.getByTestId('fw-title-link-ISO27001');
        const classes = link.className.split(/\s+/);
        expect(classes).toEqual(expect.arrayContaining(['relative', 'pointer-coarse:after:min-h-11', 'pointer-coarse:after:min-w-11']));
        expect(link).toHaveTextContent('ISO 27001');
        expect(link.getAttribute('href')).toContain('ISO27001');
    });
});

describe('the table view has no row selection (#4459)', () => {
    it('renders no checkboxes', async () => {
        await renderTable(<FrameworksClient frameworks={FRAMEWORKS} coverages={{}} tenantSlug="acme" />);
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    });
});

// #6030 — a framework the tenant answers through the crosswalks reads 0%
// "Available" by its own count. The hint says how many requirements the
// tenant's other frameworks reach, links to the Coverage tab, and leaves the
// percentage exactly as it was.
describe('the crosswalk hint (#6030)', () => {
    const coverages = { NIS2: { coveragePercent: 0, mapped: 0, total: 20 } };

    it('shows beside an untouched 0%, linking to the Coverage tab', () => {
        render(
            <FrameworksClient frameworks={FRAMEWORKS} coverages={coverages} inheritedReach={{ NIS2: 12 }} tenantSlug="acme" />,
        );
        const card = screen.getByTestId('fw-card-NIS2');
        const hint = within(card).getByTestId('fw-inherited-reach-NIS2');
        expect(hint.getAttribute('href')).toBe('/t/acme/frameworks/NIS2?tab=coverage');
        expect(hint.textContent).toContain('partly covered from your other frameworks');
        expect(card.textContent).toContain('0%');
        expect(within(card).getByText(en.frameworks.list.available)).toBeTruthy();
    });

    it('shows nothing without reach, and nothing over a failed coverage calculation', () => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={coverages}
                coverageErrors={['ISO27001']}
                inheritedReach={{ ISO27001: 5 }}
                tenantSlug="acme"
            />,
        );
        expect(screen.queryByTestId('fw-inherited-reach-NIS2')).toBeNull();
        expect(screen.queryByTestId('fw-inherited-reach-ISO27001')).toBeNull();
    });

    it('appears in the table view under the coverage figure too', async () => {
        await renderTable(
            <FrameworksClient frameworks={FRAMEWORKS} coverages={coverages} inheritedReach={{ NIS2: 3 }} tenantSlug="acme" />,
        );
        expect(screen.getByTestId('fw-inherited-reach-NIS2')).toBeTruthy();
    });

    it('has its words in both catalogs', () => {
        expect(en.frameworks.list.inheritedReach).toContain('{count, plural');
        expect(bg.frameworks.list.inheritedReach).toContain('{count, plural');
    });
});

/**
 * THE CROSSWALK HINT IS TAPPABLE ON A PHONE — #6010.
 *
 * The nightly mobile audit measured this link at 324×16 CSS px on a 390 phone
 * and 294×32 on a 360 one, under both the 24px and the 44px floors, because an
 * inline <a> is exactly as tall as its one `text-xs` line. The audit takes
 * `min(width, height)` of what a tap lands on, so the HEIGHT is what binds.
 *
 * Asserted on the RENDERED element rather than the source: the className
 * carries a comment naming the very class, and a source scan would be satisfied
 * by that comment instead of the code it names — which is why the touch-target
 * guard masks comments at its read seam.
 */
describe('the crosswalk hint on a touch screen', () => {
    const withReach = () =>
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={{ ISO27001: { coveragePercent: 10, mapped: 9, total: 93 } }}
                inheritedReach={{ ISO27001: 1 }}
                tenantSlug="acme"
            />,
        );

    it('presents a 44px hit area on a coarse pointer', () => {
        withReach();
        const link = screen.getByTestId('fw-inherited-reach-ISO27001');
        expect(link.className).toContain('pointer-coarse:min-h-11');
    });

    it('is laid out so a min-height applies to it at all', () => {
        // An inline element ignores `min-height`, so the floor above would be
        // decoration without this: the class pair is the fix, not either half.
        withReach();
        expect(screen.getByTestId('fw-inherited-reach-ISO27001').className).toMatch(/\binline-flex\b/);
    });

    it('still goes to the Coverage tab, where the crosswalk names the requirements', () => {
        withReach();
        expect(screen.getByTestId('fw-inherited-reach-ISO27001').getAttribute('href')).toBe(
            '/t/acme/frameworks/ISO27001?tab=coverage',
        );
    });
});

describe('a cut inherited-reach read (#6381 follow-up)', () => {
    // The "partly covered from your other frameworks" counts come from reads
    // that stop at a cap. When one did, the list says the counts may be low;
    // when none did, it says nothing — a banner on every render would be noise
    // nobody reads, and one never shown hides the cut it exists for.
    const coverages = { ISO27001: { coveragePercent: 4, mapped: 4, total: 93 } };

    it('shows the banner, naming what may be low, when the summary was cut', () => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={coverages}
                inheritedReach={{ NIS2: 3 }}
                inheritedTruncated
                tenantSlug="acme"
            />,
        );
        const banner = screen.getByTestId('list-truncation-banner');
        expect(banner.textContent).toContain(en.frameworks.list.inheritedTruncated);
    });

    it('shows no banner when the summary was whole, or when the prop is absent', () => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={coverages}
                inheritedReach={{ NIS2: 3 }}
                inheritedTruncated={false}
                tenantSlug="acme"
            />,
        );
        // The hint itself renders, so the page is the one under test.
        expect(screen.getByTestId('fw-inherited-reach-NIS2')).toBeTruthy();
        expect(screen.queryByTestId('list-truncation-banner')).toBeNull();
        cleanup();

        render(<FrameworksClient frameworks={FRAMEWORKS} coverages={coverages} inheritedReach={{ NIS2: 3 }} tenantSlug="acme" />);
        expect(screen.getByTestId('fw-inherited-reach-NIS2')).toBeTruthy();
        expect(screen.queryByTestId('list-truncation-banner')).toBeNull();
    });

    // #6464 — the summary names WHICH bound fired; each gets its own banner,
    // with its own limit and sentence, and a bound that did not fire is not
    // named.
    it.each([
        ['MAPPING_EDGES', '2000'],
        ['REQUIREMENTS', '2000'],
        ['CANDIDATE_FRAMEWORKS', '12'],
    ] as const)('names %s with its limit (%s) and its own sentence, and no other bound', (cut, cap) => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={coverages}
                inheritedReach={{ NIS2: 3 }}
                inheritedTruncated
                inheritedTruncatedBy={[cut]}
                tenantSlug="acme"
            />,
        );
        const banners = screen.getAllByTestId('list-truncation-banner');
        expect(banners).toHaveLength(1);
        const banner = within(screen.getByTestId(`inherited-cut-${cut}`)).getByTestId('list-truncation-banner');
        expect(banner.textContent).toContain(`Reading stopped at its limit of ${cap}.`);
        // Every framework is listed: it is a count that was cut, not the list.
        expect(banner.textContent).not.toMatch(/Showing the first/);
        expect(banner.textContent).toContain(en.frameworks.list.inheritedTruncatedBy[cut]);
        for (const other of ['MAPPING_EDGES', 'REQUIREMENTS', 'CANDIDATE_FRAMEWORKS'].filter((c) => c !== cut)) {
            expect(screen.queryByTestId(`inherited-cut-${other}`)).toBeNull();
        }
        // The general sentence is the fallback, not shown beside a named bound.
        expect(banner.textContent).not.toContain(en.frameworks.list.inheritedTruncated);
    });

    it('names every bound that fired, each once', () => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={coverages}
                inheritedReach={{ NIS2: 3 }}
                inheritedTruncated
                inheritedTruncatedBy={['MAPPING_EDGES', 'CANDIDATE_FRAMEWORKS']}
                tenantSlug="acme"
            />,
        );
        expect(screen.getAllByTestId('list-truncation-banner')).toHaveLength(2);
        expect(screen.getByTestId('inherited-cut-MAPPING_EDGES')).toBeTruthy();
        expect(screen.getByTestId('inherited-cut-CANDIDATE_FRAMEWORKS')).toBeTruthy();
        expect(screen.queryByTestId('inherited-cut-REQUIREMENTS')).toBeNull();
    });

    it('says some counts are missing when a hint could not be worked out, and only then', () => {
        const list = (inheritedFailed?: boolean) => (
            <FrameworksClient frameworks={FRAMEWORKS} coverages={coverages} inheritedFailed={inheritedFailed} tenantSlug="acme" />
        );
        const { rerender } = render(list(true));
        expect(screen.getByTestId('inherited-reach-failed').textContent).toContain(en.frameworks.list.inheritedFailed);
        // A failure is not a read that stopped at a bound.
        expect(screen.queryByTestId('list-truncation-banner')).toBeNull();

        rerender(list(false));
        expect(screen.queryByTestId('inherited-reach-failed')).toBeNull();
        rerender(list());
        expect(screen.queryByTestId('inherited-reach-failed')).toBeNull();
        expect(bg.frameworks.list.inheritedFailed).not.toBe(en.frameworks.list.inheritedFailed);
    });

    it('a named bound with the summary not cut shows nothing', () => {
        render(
            <FrameworksClient
                frameworks={FRAMEWORKS}
                coverages={coverages}
                inheritedReach={{ NIS2: 3 }}
                inheritedTruncated={false}
                inheritedTruncatedBy={['MAPPING_EDGES']}
                tenantSlug="acme"
            />,
        );
        expect(screen.queryByTestId('list-truncation-banner')).toBeNull();
    });

    it('carries the per-bound sentences in both locales', () => {
        for (const cut of ['MAPPING_EDGES', 'REQUIREMENTS', 'CANDIDATE_FRAMEWORKS'] as const) {
            expect(typeof en.frameworks.list.inheritedTruncatedBy[cut]).toBe('string');
            expect(bg.frameworks.list.inheritedTruncatedBy[cut]).not.toBe(en.frameworks.list.inheritedTruncatedBy[cut]);
        }
    });

    it('carries the sentence in both locales', () => {
        expect(typeof en.frameworks.list.inheritedTruncated).toBe('string');
        expect(typeof bg.frameworks.list.inheritedTruncated).toBe('string');
        expect(bg.frameworks.list.inheritedTruncated).not.toBe(en.frameworks.list.inheritedTruncated);
    });
});
