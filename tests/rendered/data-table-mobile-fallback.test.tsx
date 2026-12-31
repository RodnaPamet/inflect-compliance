/**
 * `mobileFallback` and the keyboard-operable card — the phone contract.
 *
 * Two things are pinned here, and they fail in opposite directions.
 *
 * ── 1. The DEFAULT is the safe one ──────────────────────────────────────────
 *
 * An eight-column table at 390px does not fit, will not wrap, and pushes the
 * whole PAGE sideways. `mobileFallback` defaults to `'card'` so that collapse
 * happens with no opt-in; `'scroll'` is an ESCAPE HATCH for a table that is
 * genuinely desktop-only. A regression here is silent — the table still
 * renders, it just takes the document with it — so the assertion that matters
 * is that OMITTING the prop collapses, not that passing `'card'` does.
 *
 * The wrapper's `min-w-0 max-w-full` belongs to the same failure: a child with
 * `overflow-x-auto` still expands its parent unless the parent is allowed to
 * be narrower than its content, and before hydration (`useIsBelowMd` resolves
 * false on the server) the desktop table is what a phone first paints. jsdom
 * does no layout, so the classes are asserted on the element rather than the
 * drift being measured — the measurement lives in the upstream mobile-drift
 * ratchet, and 484px at a 393px viewport is what it caught.
 *
 * ── 2. A clickable card was not operable at all ─────────────────────────────
 *
 * It was a bare `<div>` with `onClick`: no role, no tabIndex, no key handler.
 * A keyboard user could not reach the row and a screen-reader user was never
 * told it was actionable, so the whole mobile list was unusable for them —
 * silently, because the pointer path worked fine.
 */
/** @jest-environment jsdom */

import * as React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

let mockBelowMd = false;
jest.mock("@/components/ui/table/use-is-below-md", () => ({
    useIsBelowMd: () => mockBelowMd,
}));

import { DataTable, createColumns } from "@/components/ui/table";

interface Row {
    id: string;
    name: string;
    status: string;
}

const columns = createColumns<Row>([
    { id: "name", header: "Name", accessorKey: "name" },
    { id: "status", header: "Status", accessorKey: "status" },
]);

const data: Row[] = [
    { id: "r1", name: "First", status: "OPEN" },
    { id: "r2", name: "Second", status: "CLOSED" },
];

function renderTable(
    props: Partial<React.ComponentProps<typeof DataTable<Row>>> = {},
) {
    return render(
        <DataTable<Row>
            data={data}
            columns={columns}
            getRowId={(r) => r.id}
            {...props}
        />,
    );
}

beforeEach(() => {
    mockBelowMd = false;
});

describe("DataTable — mobileFallback", () => {
    it("collapses to cards on a phone when the prop is OMITTED", () => {
        // The default, exercised by its absence. Passing `'card'` explicitly
        // would prove the branch reads the prop; this proves the DEFAULT is
        // the collapsing one, which is the decision the prop exists to make
        // visible.
        mockBelowMd = true;
        renderTable();

        expect(screen.getByTestId("data-table-cards")).toBeInTheDocument();
        expect(screen.queryByRole("table")).toBeNull();
    });

    it('keeps the scrolling table on a phone for mobileFallback="scroll"', () => {
        mockBelowMd = true;
        renderTable({ mobileFallback: "scroll" });

        expect(screen.queryByTestId("data-table-cards")).toBeNull();
        expect(screen.getByRole("table")).toBeInTheDocument();
    });

    it('renders the table on desktop whatever the fallback says', () => {
        // The prop is about the phone only; a `'card'` must not leak into the
        // desktop rendering.
        renderTable({ mobileFallback: "card" });

        expect(screen.queryByTestId("data-table-cards")).toBeNull();
        expect(screen.getByRole("table")).toBeInTheDocument();
    });

    // The three cases that keep the TABLE on a phone even under the 'card'
    // default. They are the other conjuncts of the card gate, asserted as
    // behaviour: `tests/guards/mobile-datatable-cards.test.ts` used to pin
    // them as source text, where `/!error/` and `/!loading/` each matched
    // twice in the file and either conjunct could have been deleted with a
    // survivor satisfying the needle.
    it("keeps the table's own chrome on a phone while loading", () => {
        mockBelowMd = true;
        renderTable({ loading: true });

        expect(screen.queryByTestId("data-table-cards")).toBeNull();
    });

    it("keeps the table's own chrome on a phone when errored", () => {
        mockBelowMd = true;
        renderTable({ error: "Could not load" });

        expect(screen.queryByTestId("data-table-cards")).toBeNull();
    });

    it("keeps the table's own empty chrome on a phone with no rows", () => {
        mockBelowMd = true;
        renderTable({ data: [] });

        expect(screen.queryByTestId("data-table-cards")).toBeNull();
    });

    it("lets the wrapper be narrower than its content, so the PAGE cannot drift", () => {
        // `min-w-0 max-w-full` is what makes the table's own `overflow-x-auto`
        // actually work. Without them the wrapper grows to fit the table, the
        // wrapper pushes the page, and the document scrolls sideways while the
        // table's scroll container sits there with nothing left to scroll.
        renderTable({ "data-testid": "wrapped" });

        const wrapper = screen.getByTestId("wrapped");
        expect(wrapper).toHaveClass("min-w-0");
        expect(wrapper).toHaveClass("max-w-full");
    });

    it("keeps those classes on the card branch too", () => {
        mockBelowMd = true;
        renderTable({ "data-testid": "wrapped" });

        const wrapper = screen.getByTestId("wrapped");
        expect(wrapper).toHaveClass("min-w-0");
        expect(wrapper).toHaveClass("max-w-full");
    });
});

describe("DataTableCards — a clickable card is operable by keyboard", () => {
    const clickableCards = () => {
        const onRowClick = jest.fn();
        mockBelowMd = true;
        renderTable({ onRowClick });
        const cards = screen.getByTestId("data-table-cards");
        return { onRowClick, cards };
    };

    it("announces a clickable card as a button and puts it in the tab order", () => {
        const { cards } = clickableCards();

        const buttons = within(cards).getAllByRole("button");
        expect(buttons).toHaveLength(data.length);
        for (const button of buttons) {
            expect(button.tagName).toBe("BUTTON");
            expect(button).not.toHaveAttribute("tabindex");
        }
    });

    it("leaves a read-only card as a plain list item, out of the tab order", () => {
        // The other half of the contract: a card with nothing to activate
        // must NOT claim to be a button, or a screen-reader user is promised
        // an action that does not exist.
        mockBelowMd = true;
        renderTable();
        const cards = screen.getByTestId("data-table-cards");

        expect(within(cards).getAllByRole("listitem")).toHaveLength(data.length);
        expect(within(cards).queryAllByRole("button")).toHaveLength(0);
        for (const item of within(cards).getAllByRole("listitem")) {
            expect(item).not.toHaveAttribute("tabindex");
        }
    });

    // Enter, Space and nothing else: a real `<button>` sends its click for
    // those two and swallows the page scroll itself.
    it.each([
        ["Enter", "{Enter}", 1],
        ["Space", " ", 1],
        ["any other key", "a{ArrowDown}{Escape}", 0],
    ])("answers %s as a button does", async (_name, keys, times) => {
        const user = userEvent.setup();
        const { onRowClick, cards } = clickableCards();

        within(cards).getAllByRole("button")[1].focus();
        await user.keyboard(keys);

        expect(onRowClick).toHaveBeenCalledTimes(times);
        if (times) expect(onRowClick.mock.calls[0][0].id).toBe("r2");
    });

    it("still activates on a pointer click", () => {
        // The keyboard work must not have displaced the path that already
        // worked.
        const { onRowClick, cards } = clickableCards();

        fireEvent.click(within(cards).getAllByRole("button")[0]);

        expect(onRowClick).toHaveBeenCalledTimes(1);
    });

    it("gives the card a 44px tap floor and a visible focus ring", () => {
        // Below 44px a tap lands between rows as often as on one, and the
        // miss scrolls the list. The focus ring is the keyboard half of the
        // same affordance: a reachable row that shows nothing when focused is
        // reachable in name only.
        const { cards } = clickableCards();
        const card = within(cards).getAllByRole("listitem")[0];

        expect(card).toHaveClass("min-h-11");
        expect(within(card).getByRole("button")).toHaveClass("inset-0", "focus-visible:ring-2");
    });

    it("renders ONE decorative trailing chevron, so the row reads as actionable", () => {
        // Without it a card looks like a read-only summary and the user never
        // discovers the row opens. It is decoration: hidden from AT, and
        // `pointer-events-none` so it cannot swallow the tap it advertises.
        //
        // The count is `1`, not `>= 1`, and that is the load-bearing part —
        // see the exclusion test below.
        const { cards } = clickableCards();
        const card = within(cards).getAllByRole("listitem")[0];

        // `svg[aria-hidden]` rather than every `svg`: the selection
        // checkbox's own glyphs are not aria-hidden, and whether Radix mounts
        // them for an unchecked row is its business, not this test's.
        const chevrons = card.querySelectorAll("svg[aria-hidden='true']");
        expect(chevrons).toHaveLength(1);
        expect(chevrons[0]).toHaveClass("pointer-events-none");
    });

    it("renders no chevron on a read-only card", () => {
        // The positive control for the assertion above: a detector that found
        // a chevron on every card would pass it without telling us anything.
        mockBelowMd = true;
        renderTable();
        const cards = screen.getByTestId("data-table-cards");

        expect(cards.querySelectorAll("svg[aria-hidden='true']")).toHaveLength(0);
    });

    it("drops the desktop __row-chevron COLUMN rather than rendering it twice", () => {
        // `useTable` appends a `__row-chevron` column whenever `onRowClick` is
        // set, and its cell is `opacity-0` until `group-hover/row`. A card has
        // no such group, so rendering that cell gives an invisible full-width
        // line — dead vertical space on the viewport with least of it, and no
        // affordance — next to the card's own chevron.
        //
        // Pinned by the cell's own class rather than by a count, so this says
        // which one went: the column's chevron carries `opacity-0`, the card's
        // does not.
        const { cards } = clickableCards();

        expect(cards.querySelectorAll(".opacity-0")).toHaveLength(0);
        // ...while the column itself is still there on the desktop table, so
        // this is a card-rendering decision and not a column being deleted.
        mockBelowMd = false;
        const desktop = render(
            <DataTable<Row>
                data={data}
                columns={columns}
                getRowId={(r) => r.id}
                onRowClick={jest.fn()}
            />,
        );
        expect(
            desktop.container.querySelectorAll(".opacity-0").length,
        ).toBeGreaterThan(0);
    });
});
