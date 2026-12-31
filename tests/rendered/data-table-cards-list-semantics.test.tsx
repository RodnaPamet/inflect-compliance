/**
 * `DataTableCards` list semantics (#3129).
 *
 * The card list's container is `role="list"`, and ARIA says a `list` may only
 * contain `listitem` children. It DID contain buttons: with `onRowClick` set,
 * each card took `role="button"` from `buttonLikeKeys` instead of
 * `role="listitem"`, so axe reported `aria-required-children` at impact
 * CRITICAL — measured by projectZ against a byte-identical vendored copy on two
 * real pages at 393px, in light and dark alike.
 *
 * Since then a card is a `listitem` whether it opens or not, and a clickable one
 * HOLDS the button that opens it. A card that was the button had the row's
 * checkbox and its "⋯" menu inside a button, where a screen reader may pass over
 * them: axe `nested-interactive`, WCAG 4.1.2 (#6732). They stand beside it now.
 *
 * ── WHY THIS TEST IS SHAPED THE WAY IT IS ───────────────────────────────────
 *
 * "No card is a `button` inside a `list`" passes trivially in three worlds that
 * are not the fixed one: a container that stopped being a `list`, cards that
 * stopped rendering, and `onRowClick` that was never wired. All three are worse
 * than the bug. So every negative assertion here is paired with an existence
 * one — the container's role is read, the child count is checked against the row
 * count, and the clickable branch proves the button both exists and activates.
 *
 * Both branches are covered because the roles DIFFER between them and only one
 * was broken: the read-only branch is the positive control that says this suite
 * can tell a `listitem` from a `button` at all.
 *
 * The keyboard contract is re-proved here rather than cited, because moving a
 * role is exactly the kind of edit that silently drops it. The fuller keyboard
 * surface (ignored keys, pointer click, the read-only tab order) lives in
 * `tests/rendered/data-table-mobile-fallback.test.tsx`.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import * as React from "react";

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
    { id: "r1", name: "Alpha", status: "OPEN" },
    { id: "r2", name: "Beta", status: "CLOSED" },
    { id: "r3", name: "Gamma", status: "OPEN" },
];

function renderCards(
    onRowClick?: (row: { id: string }, e: React.MouseEvent) => void,
) {
    mockBelowMd = true;
    render(
        <DataTable<Row>
            data={data}
            columns={columns}
            getRowId={(r) => r.id}
            onRowClick={onRowClick}
        />,
    );
    return screen.getByTestId("data-table-cards");
}

/** The roles the `list` actually exposes to AT, in DOM order. */
function directChildRoles(list: HTMLElement): (string | null)[] {
    return Array.from(list.children).map((el) => el.getAttribute("role"));
}

beforeEach(() => {
    mockBelowMd = false;
});

describe("DataTableCards list semantics (#3129)", () => {
    it("renders a list at all — the control every child assertion needs", () => {
        // Without this, "no child of the list is a button" would also hold for a
        // container that quietly stopped being a list, which is the cheap fix
        // this test exists to refuse.
        const cards = renderCards(() => {});
        expect(cards).toHaveAttribute("role", "list");
    });

    it("renders one card per row — so an empty list cannot pass", () => {
        const cards = renderCards(() => {});
        expect(cards.children).toHaveLength(data.length);
        expect(data.length).toBeGreaterThan(0);
    });

    it("clickable: every DIRECT CHILD of the list is a listitem, none a button", () => {
        // The defect, stated as the invariant ARIA actually checks.
        const cards = renderCards(() => {});

        expect(directChildRoles(cards)).toEqual(data.map(() => "listitem"));
        expect(directChildRoles(cards)).not.toContain("button");
    });

    it("clickable: the list still REPORTS its items, one per row", () => {
        // `aria-required-children` is about what the list announces. A wrapper
        // that existed but carried no role would satisfy the negative above and
        // still leave "list, 0 items".
        const cards = renderCards(() => {});
        expect(within(cards).getAllByRole("listitem")).toHaveLength(data.length);
    });

    it("clickable: each item holds the button that opens it, called by the row's first two values", () => {
        // The other half: a screen-reader user must still be told the row is
        // actionable, and which row it is.
        const cards = renderCards(() => {});

        const items = within(cards).getAllByRole("listitem");
        expect(items.map((item) => item.parentElement)).toEqual(data.map(() => cards));
        for (const [i, item] of items.entries()) {
            within(item).getByRole("button", { name: `${data[i].name} ${data[i].status}` });
        }
        expect(within(cards).getAllByRole("button")).toHaveLength(data.length);
    });

    it("clickable: the button covers the card, behind its content, and shows the focus", () => {
        const cards = renderCards(() => {});
        const item = within(cards).getAllByRole("listitem")[0];
        const button = within(item).getByRole("button");

        expect(item).toHaveClass("min-h-11", "cursor-pointer", "relative", "isolate");
        expect(button).toHaveClass("absolute", "inset-0", "-z-10", "focus-visible:ring-2");
        // Empty: what a control holds is text to a screen reader.
        expect(button).toBeEmptyDOMElement();
    });

    it.each([
        ["Enter", "{Enter}"],
        ["Space", " "],
    ])("clickable: a keyboard reaches each card and opens it with %s, once", async (_key, press) => {
        const user = userEvent.setup();
        const onRowClick = jest.fn();
        const cards = renderCards(onRowClick);

        await user.tab();
        expect(within(cards).getAllByRole("button")[0]).toHaveFocus();
        await user.tab();
        expect(within(cards).getAllByRole("button")[1]).toHaveFocus();
        await user.keyboard(press);

        expect(onRowClick).toHaveBeenCalledTimes(1);
        expect(onRowClick.mock.calls[0][0].id).toBe("r2");
    });

    it("read-only: the card IS the listitem, and nothing claims to be a button", () => {
        // The positive control for every assertion above: the roles differ
        // between the two branches, and only the clickable one was broken. A
        // suite that could not tell these apart would pass the negatives while
        // saying nothing.
        const cards = renderCards();

        expect(directChildRoles(cards)).toEqual(data.map(() => "listitem"));
        expect(within(cards).getAllByRole("listitem")).toHaveLength(data.length);
        expect(within(cards).queryAllByRole("button")).toHaveLength(0);

        for (const item of within(cards).getAllByRole("listitem")) {
            // It carries the card's own chrome, and it is not in the tab order.
            expect(item.getAttribute("class")).toContain("flex");
            expect(item).not.toHaveAttribute("tabindex");
        }
    });
});

/**
 * What stands beside the button keeps its own work (#6732): the checkbox
 * selects, the menu opens, a cell's link and button act, and none of them
 * opens the card as well.
 */
describe("a clickable card with controls", () => {
    const controls = createColumns<Row>([
        { id: "name", header: "Name", accessorKey: "name" },
        {
            id: "links",
            header: "Links",
            cell: ({ row }) => (
                <>
                    <a href={`#${row.original.id}`}>Source</a>
                    <button type="button">Retry</button>
                    <span>two links</span>
                </>
            ),
        },
        {
            id: "actions",
            header: "",
            meta: { cardAction: true },
            cell: () => (
                <button type="button" aria-label="Archive">
                    x
                </button>
            ),
        },
    ]);

    function show() {
        mockBelowMd = true;
        const onRowClick = jest.fn();
        const onSelect = jest.fn();
        const view = render(
            <DataTable<Row>
                data={data}
                columns={controls}
                getRowId={(r) => r.id}
                onRowClick={onRowClick}
                onRowSelectionChange={onSelect}
                selectedRows={{}}
            />,
        );
        return { view, onRowClick, onSelect, first: within(screen.getAllByRole("listitem")[0]) };
    }

    it("nests no control in another", async () => {
        const { view, first } = show();
        // They are there, so there was something to nest.
        first.getByRole("checkbox");
        first.getByRole("button", { name: "Row actions" });
        first.getByRole("link", { name: "Source" });
        expect(await axe(view.container)).toHaveNoViolations();
    });

    it("opens by a press on its text, and not by one on a control in it", async () => {
        const user = userEvent.setup();
        const { onRowClick, onSelect, first } = show();

        await user.click(first.getByRole("checkbox"));
        expect(onSelect).toHaveBeenCalled();
        await user.click(first.getByRole("link", { name: "Source" }));
        await user.click(first.getByRole("button", { name: "Retry" }));
        await user.click(first.getByRole("button", { name: "Row actions" }));
        // The menu is elsewhere on the page and still the card's child to React.
        await user.click(await screen.findByRole("button", { name: "Archive" }));
        expect(onRowClick).not.toHaveBeenCalled();

        await user.click(first.getByText("two links"));
        expect(onRowClick).toHaveBeenCalledTimes(1);
        expect(onRowClick.mock.calls[0][0].id).toBe("r1");
    });

    it("lets a keyboard use its controls without opening it", async () => {
        const user = userEvent.setup();
        const { onRowClick, onSelect, first } = show();

        first.getByRole("checkbox").focus();
        await user.keyboard(" ");
        expect(onSelect).toHaveBeenCalled();
        first.getByRole("button", { name: "Retry" }).focus();
        await user.keyboard("{Enter}");
        expect(onRowClick).not.toHaveBeenCalled();
    });
});
