/**
 * The agents "Views ▾" menu (#2436, #2439, #2771).
 *
 * Six claims:
 *
 *   1. THE ENTRIES, IN TWO LABELLED GROUPS. Pinned as exact ordered lists, not
 *      as counts: `>= n` is satisfied by n of the wrong things, and a group
 *      heading that went missing would leave the rows reading as one flat list
 *      while every count still held.
 *
 *   2. `selected` MARKS THE CURRENT ROUTE — and exactly one row, so the menu
 *      says where you are. On the register itself NOTHING is selected, which is
 *      correct: the register is not an entry in its own menu.
 *
 *   3. A PERMISSION-ABSENT ITEM IS NOT RENDERED, not rendered disabled.
 *      `ViewsMenuGroup.items` drops falsy members, which is what makes the
 *      inline `perm && {…}` gate work — and the distinction matters: a disabled
 *      row in a NAVIGATION menu advertises a destination whose page would
 *      refuse the click. Asserted in both directions, including that the row is
 *      not merely `aria-disabled`.
 *
 *   4. A GROUP LEFT EMPTY DISAPPEARS, HEADING AND ALL — the half of the falsy
 *      filtering that a per-item assertion cannot see.
 *
 *   5. THE PROPOSALS BADGE APPEARS ONLY WHEN PROPOSALS AWAIT REVIEW. Three
 *      states, because there are three: a positive count, zero, and `null`
 *      (the page could not read the queue). A badge reading "0" is a
 *      notification about the absence of anything to notify.
 *
 *   6. A WORKSPACE WITHOUT COMPLIANCE IS OFFERED THE QUEUE AND THE RUNS ONLY
 *      (#6796), whatever the viewer's permissions: the register's other pages
 *      are refused there by path.
 *
 * The menu is CLOSED until its trigger is clicked — a `<Popover>` — so every
 * assertion below opens it first. Reading the closed trigger would assert
 * nothing about the entries.
 */
import * as React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.setTimeout(120_000);

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, Record<string, unknown>>;
    const cache = new Map<string, (key: string) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string) => {
            const bag = ns.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                en,
            );
            const v = key.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                bag,
            );
            return typeof v === 'string' ? v : key;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    usePathname: () => '/t/acme/agents',
    useSearchParams: () => new URLSearchParams(),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
}));

import {
    AgentsViewsMenu,
    type AgentsViewRoute,
} from '@/app/t/[tenantSlug]/(app)/agents/AgentsViewsMenu';

import { OfferedPagesProvider } from '@/lib/modules/use-offered-pages';
import { explicitOfferedPages } from '@/lib/modules/policy';

const EN = require('../../messages/en.json') as {
    agents: { views: Record<string, string> };
    common: { ui: { viewsMenu: string } };
};
const VIEWS = EN.agents.views;

/** The entry ids, in the order the menu declares them. */
const ENTRY_IDS = [
    // #3301 — FIRST in OPERATE, because it is the only entry that accepts an
    // intent; the two below it review what one produced.
    'agents-view-compose',
    'agents-view-proposals',
    'agents-view-runs',
    // Agent memory, Step 9 — OPERATE, beside Activity, on `agent_memory.view`.
    'agents-view-memory',
    'agents-view-receipts',
    'agents-view-quarantine',
    'agents-view-decisions',
    'agents-view-reports',
    // #3807 — the pilot auditor's set-up, an ASSURANCE entry on the register key.
    'agents-view-audit-pilot',
    'agents-view-review-quality',
    'agents-view-external-tools',
    // #4900 — reachable on its own, beside the catalogue it reads.
    'agents-view-parameter-sets',
    'agents-view-peers',
] as const;

async function openMenu(
    opts: {
        current?: AgentsViewRoute;
        canReviewProposals?: boolean;
        canCompose?: boolean;
        canInvestigate?: boolean;
        canReadReports?: boolean;
        canReadMemories?: boolean;
        proposalsAwaitingReview?: number | null;
        offeredPages?: string[];
    } = {},
) {
    const user = userEvent.setup();
    render(
        <OfferedPagesProvider pages={opts.offeredPages}>
        <AgentsViewsMenu
            current={opts.current ?? 'register'}
            tenantSlug="acme"
            canReviewProposals={opts.canReviewProposals ?? true}
            canCompose={opts.canCompose}
            canInvestigate={opts.canInvestigate ?? true}
            canReadReports={opts.canReadReports}
            canReadMemories={opts.canReadMemories ?? true}
            proposalsAwaitingReview={opts.proposalsAwaitingReview ?? null}
        />
        </OfferedPagesProvider>,
    );
    const trigger = document.getElementById('agents-views-menu');
    if (trigger) await user.click(trigger);
    return { user, trigger };
}

/** The rendered menu-item rows, in DOM order. */
const items = () => screen.queryAllByRole('menuitem');

describe('the button that opens it', () => {
    it('keeps its arrow outside the label, which cuts what does not fit', async () => {
        const { trigger } = await openMenu();
        const arrow = screen.getByText('\u25be');
        expect(trigger!.contains(arrow)).toBe(true);
        expect(arrow.closest('.truncate')).toBeNull();
        expect(screen.getByText(EN.common.ui.viewsMenu).closest('.truncate')).not.toBeNull();
        expect(trigger).toHaveAccessibleName(EN.common.ui.viewsMenu);
    });
});

describe('thirteen entries in two labelled groups', () => {
    it('renders exactly those, in order', async () => {
        await openMenu();
        // The ids, as an exact ordered list — a count would pass for six rows
        // pointing anywhere. Reports joined the ASSURANCE group in 4/4: it is
        // the assessor pack, which is an assurance question rather than an
        // operate one.
        expect(items().map((el) => el.id)).toEqual([...ENTRY_IDS]);
    });

    it('each entry links to its own /agents child route', async () => {
        await openMenu();
        expect(items().map((el) => el.getAttribute('href'))).toEqual([
            '/t/acme/agents/compose',
            '/t/acme/agents/proposals',
            '/t/acme/agents/runs',
            '/t/acme/agents/memory',
            '/t/acme/agents/receipts',
            '/t/acme/agents/quarantine',
            '/t/acme/agents/decisions',
            '/t/acme/agents/reports',
            '/t/acme/agents/audit-pilot',
            '/t/acme/agents/review-quality',
            '/t/acme/agents/external-tools',
            '/t/acme/agents/parameter-sets',
            '/t/acme/agents/peers',
        ]);
    });

    it('renders BOTH group headings', async () => {
        await openMenu();
        expect(screen.getByText(VIEWS.groupOperate)).toBeTruthy();
        expect(screen.getByText(VIEWS.groupAssurance)).toBeTruthy();
    });

    it('the labels are the destinations, not acronyms', async () => {
        await openMenu();
        expect(items().map((el) => el.textContent?.trim())).toEqual([
            VIEWS.compose,
            VIEWS.proposals,
            VIEWS.runs,
            VIEWS.memory,
            VIEWS.receipts,
            VIEWS.quarantine,
            VIEWS.decisions,
            VIEWS.reports,
            VIEWS.auditPilot,
            VIEWS.reviewQuality,
            VIEWS.externalTools,
            VIEWS.parameterSets,
            VIEWS.peers,
        ]);
    });
});

describe('`selected` marks the current route', () => {
    it.each([
        ['proposals', 'agents-view-proposals'],
        ['runs', 'agents-view-runs'],
        ['memory', 'agents-view-memory'],
        ['receipts', 'agents-view-receipts'],
        ['quarantine', 'agents-view-quarantine'],
        ['decisions', 'agents-view-decisions'],
        ['review-quality', 'agents-view-review-quality'],
        ['audit-pilot', 'agents-view-audit-pilot'],
        ['peers', 'agents-view-peers'],
    ] as const)('on %s exactly that one row is selected', async (current, id) => {
        await openMenu({ current });
        // The selected TONE is the observable — the shared `ROW_CLASS` plus
        // `bg-bg-subtle text-content-emphasis` for the current row. Counted
        // over the whole menu so "exactly one" is the claim, not "this one".
        const marked = items().filter((el) => el.className.includes('bg-bg-subtle'));
        expect(marked.map((el) => el.id)).toEqual([id]);
    });

    it('on the REGISTER nothing is selected — it is not an entry in its own menu', async () => {
        await openMenu({ current: 'register' });
        expect(items().filter((el) => el.className.includes('bg-bg-subtle'))).toEqual([]);
        // Paired positive over the same render: the menu is populated, so the
        // empty selection above is a real answer rather than an empty menu.
        expect(items().length).toBe(ENTRY_IDS.length);
    });
});

describe('a permission-absent entry is NOT RENDERED', () => {
    it('drops the two operate entries without admin.view', async () => {
        await openMenu({ canReviewProposals: false });
        expect(items().map((el) => el.id)).toEqual([
            'agents-view-memory',
            'agents-view-receipts',
            'agents-view-quarantine',
            'agents-view-decisions',
            'agents-view-reports',
            'agents-view-audit-pilot',
            'agents-view-review-quality',
            'agents-view-external-tools',
            'agents-view-parameter-sets',
            'agents-view-peers',
        ]);
    });

    it('drops the assurance entries without the register key', async () => {
        await openMenu({ canInvestigate: false });
        expect(items().map((el) => el.id)).toEqual([
            'agents-view-compose',
            'agents-view-proposals',
            'agents-view-runs',
            // Its own key: a custom role holds it with or without the register key.
            'agents-view-memory',
        ]);
    });

    it('does not render them DISABLED — they are absent from the DOM entirely', async () => {
        await openMenu({ canInvestigate: false });
        // The distinction the falsy filtering exists for. A disabled row in a
        // navigation menu advertises a destination whose page would refuse the
        // click; these have no row at all.
        for (const id of ['agents-view-receipts', 'agents-view-quarantine']) {
            expect(document.getElementById(id)).toBeNull();
        }
        expect(screen.queryAllByRole('menuitem', { hidden: true }).length).toBe(4);
        expect(document.querySelectorAll('[aria-disabled="true"]').length).toBe(0);
        expect(document.querySelectorAll('[disabled]').length).toBe(0);
    });

    it('an emptied GROUP disappears, heading and all', async () => {
        await openMenu({ canInvestigate: false });
        expect(screen.getByText(VIEWS.groupOperate)).toBeTruthy();
        expect(screen.queryByText(VIEWS.groupAssurance)).toBeNull();
    });

    it('with no permission the menu renders NOTHING — not an empty popover', async () => {
        await openMenu({ canReviewProposals: false, canInvestigate: false, canReadMemories: false });
        // Not even the trigger: `ViewsMenu` returns null when every group is
        // empty, so there is no button to click and no heading to read.
        expect(document.getElementById('agents-views-menu')).toBeNull();
        expect(items()).toEqual([]);
        expect(screen.queryByText(VIEWS.groupOperate)).toBeNull();
    });
});

describe('a view-key reader (#3710) gets exactly the entries whose pages admit it', () => {
    // AUDITOR: the inventory view key opens proposals, runs and the pack, and
    // neither `admin.view` (compose) nor the register key (the rest).
    it('proposals, runs and reports — and not compose, nor the register-key surfaces', async () => {
        await openMenu({
            canReviewProposals: true,
            canCompose: false,
            canInvestigate: false,
            canReadReports: true,
            canReadMemories: false,
        });
        expect(items().map((el) => el.id)).toEqual([
            'agents-view-proposals',
            'agents-view-runs',
            'agents-view-reports',
        ]);
    });

    it('the two new gates default to the ones they split from, so an unchanged page renders as before', async () => {
        await openMenu({ canReviewProposals: true, canInvestigate: true });
        expect(items().map((el) => el.id)).toEqual([...ENTRY_IDS]);
        cleanup();
        await openMenu({ canReviewProposals: false, canInvestigate: false, canReadMemories: false });
        expect(items()).toEqual([]);
    });
});

describe('a workspace without compliance (#6796)', () => {
    it('is offered the proposals and the runs, and none of the register pages, to a viewer who holds every key', async () => {
        await openMenu({ current: 'proposals', offeredPages: explicitOfferedPages() });
        expect(items().map((el) => el.id)).toEqual(['agents-view-proposals', 'agents-view-runs']);
        expect(screen.queryByText(VIEWS.groupAssurance)).toBeNull();
    });
});

describe('the Memory entry asks its own gate, never the register key (agent memory, Step 9)', () => {
    it('is absent without the key, even with the register key', async () => {
        await openMenu({ canInvestigate: true, canReadMemories: false });
        expect(document.getElementById('agents-view-memory')).toBeNull();
        // Paired positive over the same render: the rest of the menu is there.
        expect(items().length).toBe(ENTRY_IDS.length - 1);
    });

    it('is present with the key, even without the register key', async () => {
        await openMenu({ canInvestigate: false, canReadMemories: true });
        expect(items().map((el) => el.id)).toEqual([
            'agents-view-compose',
            'agents-view-proposals',
            'agents-view-runs',
            'agents-view-memory',
        ]);
    });
});

describe('the Proposals badge appears only when proposals await review', () => {
    /** The badge chip lives inside the Proposals row. */
    const badgeText = () => {
        const row = document.getElementById('agents-view-proposals');
        if (!row) return null;
        // The visible chip, not the sr-only sentence beside it. A SPAN: the
        // row's icon is an aria-hidden <svg> too (lucide marks unlabelled
        // icons hidden, #5772), and it comes first.
        const chip = row.querySelector('span[aria-hidden="true"]');
        return chip?.textContent ?? null;
    };

    it('renders the count when proposals are waiting', async () => {
        await openMenu({ proposalsAwaitingReview: 3 });
        expect(badgeText()).toBe('3');
        // …and says what it counts, for a screen reader. A bare number read
        // after a label says nothing.
        const row = document.getElementById('agents-view-proposals') as HTMLElement;
        expect(within(row).getByText(`3 ${VIEWS.proposalsBadgeLabel}`)).toBeTruthy();
    });

    it('renders NO badge at zero', async () => {
        await openMenu({ proposalsAwaitingReview: 0 });
        expect(document.getElementById('agents-view-proposals')).not.toBeNull();
        expect(badgeText()).toBeNull();
    });

    it('renders NO badge when the count is unreadable (null)', async () => {
        // Distinct from zero in meaning and identical in rendering, on purpose:
        // "this page cannot tell you" must not render as a confident nothing
        // NOR as a confident number.
        await openMenu({ proposalsAwaitingReview: null });
        expect(document.getElementById('agents-view-proposals')).not.toBeNull();
        expect(badgeText()).toBeNull();
    });

    it('no OTHER entry carries a badge', async () => {
        await openMenu({ proposalsAwaitingReview: 7 });
        const badged = items().filter((el) => el.querySelector('span[aria-hidden="true"]'));
        expect(badged.map((el) => el.id)).toEqual(['agents-view-proposals']);
    });
});
