/**
 * `AppShellFrame` landmark nesting (#3104).
 *
 * The frame composes four slots into one page, and three of them paint
 * landmarks: the rail is an `<aside>`, `topChrome` renders `NavBar`'s
 * `<header role="banner">`, and the content column is `<main>`. Landmarks are
 * a flat navigation surface for a screen-reader user — "jump to banner",
 * "jump to main" — so one containing another is a defect even when it looks
 * right on screen.
 *
 * It WAS wrong: `<main>` wrapped the whole main region, top bar included, so
 * the banner sat inside it. axe `landmark-banner-is-top-level`, measured
 * moderate by projectZ T19 against a byte-identical vendored copy, which had
 * to suppress that rule to keep its own suite green.
 *
 * ── WHY THIS TEST IS SHAPED THE WAY IT IS ───────────────────────────────────
 *
 * "The banner is not inside main" passes trivially in two worlds that are not
 * the fixed one: a frame that renders no banner at all, and a frame with no
 * `<main>`. Both are worse than the bug. So every nesting assertion here is
 * paired with an existence assertion, and the content is checked to be INSIDE
 * `<main>` — otherwise moving the landmark to wrap nothing would pass.
 */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import * as React from 'react';

jest.mock('next/navigation', () => ({
    usePathname: () => '/t/acme/controls',
}));

import { AppShellFrame } from '@/components/layout/AppShellFrame';

function renderFrame(opts: { fullBleed?: boolean; skipToContentLabel?: string } = {}) {
    return render(
        <AppShellFrame
            sidebar={({ collapsed }) => (
                <div data-testid="rail">{collapsed ? 'collapsed' : 'expanded'}</div>
            )}
            mobileNav={({ open }) => (open ? <div data-testid="drawer" /> : null)}
            // Stands in for `NavBar`, which is what carries the banner role in
            // production (`nav-bar.tsx`, and `nav-bar-import-discipline` forbids
            // a parallel one elsewhere). The frame never sees NavBar itself —
            // it only ever receives whatever the host puts in this slot.
            topChrome={() => (
                <header role="banner" data-testid="chrome">
                    <nav aria-label="Breadcrumb">crumbs</nav>
                </header>
            )}
            fullBleed={opts.fullBleed}
            skipToContentLabel={opts.skipToContentLabel}
        >
            <h1 data-testid="page-content">Controls</h1>
        </AppShellFrame>,
    );
}

describe('AppShellFrame landmarks (#3104)', () => {
    it('renders exactly one main landmark', () => {
        renderFrame();
        expect(screen.getAllByRole('main')).toHaveLength(1);
    });

    it('paints a banner at all — the control the nesting check needs', () => {
        // Without this, "the banner is not inside main" would also hold for a
        // frame that dropped the top bar entirely.
        renderFrame();
        expect(screen.getByRole('banner')).toBeInTheDocument();
    });

    it('does NOT nest the banner inside main', () => {
        renderFrame();
        const main = screen.getByRole('main');
        const banner = screen.getByRole('banner');
        expect(main.contains(banner)).toBe(false);
        // And the other direction, since a banner wrapping main would be the
        // same class of defect with the operands swapped.
        expect(banner.contains(main)).toBe(false);
    });

    it('keeps the page content INSIDE main', () => {
        // The assertion that stops the landmark being moved onto an empty
        // element: narrowing `<main>` is only correct while it still holds the
        // content it names.
        renderFrame();
        const main = screen.getByRole('main');
        expect(main.contains(screen.getByTestId('page-content'))).toBe(true);
    });

    it('keeps the top bar and the rail inside the frame but outside main', () => {
        renderFrame();
        const main = screen.getByRole('main');
        expect(main.contains(screen.getByTestId('chrome'))).toBe(false);
        expect(main.contains(screen.getByTestId('rail'))).toBe(false);
        // Still rendered, just not under the main landmark.
        expect(screen.getByTestId('chrome')).toBeInTheDocument();
        expect(screen.getByTestId('rail')).toBeInTheDocument();
    });

    it('holds for fullBleed too, which changes the content container classes', () => {
        // `fullBleed` drops the width cap and centering on the very element that
        // now carries the landmark, so it is the one prop that could plausibly
        // move it.
        renderFrame({ fullBleed: true });
        const main = screen.getByRole('main');
        expect(main.contains(screen.getByRole('banner'))).toBe(false);
        expect(main.contains(screen.getByTestId('page-content'))).toBe(true);
    });

    it('leaves the layout chain on the element that always carried it', () => {
        // The fix swapped element NAMES, not classes. The main-region column is
        // the flex/overflow container and must keep being one; `<main>` keeps
        // the padding + scroll classes it already had. If a later edit "tidies"
        // these onto one element the chain documented in the source breaks, and
        // that is invisible in jsdom without pinning it here.
        renderFrame();
        const main = screen.getByRole('main');
        expect(main.className).toContain('md:overflow-y-auto');
        expect(main.className).toContain('md:flex-1');

        // Found by what it CONTAINS rather than by depth: the frame wraps the
        // top bar and the content in a fragment, which emits no DOM node, so
        // counting `parentElement` hops encodes a detail that is not the point.
        const column = main.parentElement;
        expect(column?.tagName).toBe('DIV');
        expect(column?.contains(screen.getByTestId('chrome'))).toBe(true);
        expect(column?.className).toContain('md:overflow-hidden');
        expect(column?.className).toContain('flex-1');
    });

    it('clips nothing on paper, so a long print view keeps its end', () => {
        // A clipping box is as tall as its content in one piece; the page
        // breaks make the printed content taller, and what stood past the box
        // was not printed. Every box around the content lets go in print.
        renderFrame();
        const main = screen.getByRole('main');
        for (const box of [main, main.parentElement, main.parentElement?.parentElement]) {
            expect(box?.className.split(/\s+/)).toContain('print:overflow-visible');
        }
    });

    it('below md the main-region column is no scroll container, so sticky chrome sticks', () => {
        // `overflow-auto` here made the column the scroll container every
        // `position: sticky` descendant sticks to. Below md the column never
        // scrolls (the document does), so the NavBar's `sticky top-0` and a
        // host's sticky action bar scrolled away with the page. jsdom does no
        // layout, so the class is the contract: `overflow-x-clip` clips wide
        // content without making a scroll container, and `md:overflow-hidden`
        // still clamps the desktop chain.
        renderFrame();
        const column = screen.getByRole('main').parentElement;
        const classes = column?.className.split(/\s+/) ?? [];
        expect(classes).toContain('overflow-x-clip');
        expect(classes).toContain('md:overflow-hidden');
        for (const scrolls of ['overflow-auto', 'overflow-scroll', 'overflow-hidden', 'overflow-y-auto']) {
            expect(classes).not.toContain(scrolls);
        }
    });

    it('the top chrome sits in no box of its own, so the bar can stick (#3216)', () => {
        // A sticky element sticks only within its parent. The wrapper that
        // marks the chrome `no-print` was exactly as tall as the bar, which
        // left `sticky top-0` no room: below md the bar scrolled away. With
        // `contents` the wrapper draws no box, and the bar's parent is the
        // main-region column, as tall as the page.
        renderFrame();
        const wrapper = screen.getByTestId('chrome').parentElement;
        expect(wrapper?.className.split(/\s+/)).toEqual(
            expect.arrayContaining(['no-print', 'contents']),
        );
        expect(wrapper?.parentElement).toBe(screen.getByRole('main').parentElement);
    });
});

describe('AppShellFrame, the link past the navigation (Islestone module 8.5)', () => {
    it('is the first thing Tab reaches, and takes the focus to main without touching the address', async () => {
        const user = userEvent.setup();
        renderFrame({ skipToContentLabel: 'Skip to content' });

        await user.tab();
        const link = screen.getByRole('link', { name: 'Skip to content' });
        expect(link).toHaveFocus();
        expect(document.getElementById(link.getAttribute('href')!.slice(1))).toBe(screen.getByRole('main'));

        await user.keyboard('{Enter}');
        expect(screen.getByRole('main')).toHaveFocus();
        expect(window.location.hash).toBe('');
    });

    it('leaves main out of the tab order', async () => {
        const user = userEvent.setup();
        renderFrame({ skipToContentLabel: 'Skip to content' });
        for (let i = 0; i < 4; i++) {
            await user.tab();
            expect(screen.getByRole('main')).not.toHaveFocus();
        }
    });

    it('is seen only while it has the focus, and never on paper', () => {
        renderFrame({ skipToContentLabel: 'Skip to content' });
        const classes = screen.getByTestId('skip-to-content').className.split(/\s+/);
        expect(classes).toEqual(expect.arrayContaining(['sr-only', 'focus:not-sr-only', 'no-print']));
    });

    it('is left out by a host that gives it no words', () => {
        renderFrame();
        expect(screen.queryByTestId('skip-to-content')).toBeNull();
    });

    it('has no accessibility violation', async () => {
        const { container } = renderFrame({ skipToContentLabel: 'Skip to content' });
        expect(await axe(container)).toHaveNoViolations();
    });
});
