/**
 * A DIALOG OWES A KEYBOARD USER TWO THINGS, AND THIS PRIMITIVE DID NEITHER.
 *
 * `<Modal>` used to pass `onOpenAutoFocus={(e) => e.preventDefault()}` AND
 * `onCloseAutoFocus={(e) => e.preventDefault()}` unconditionally, which breaks
 * both halves of the contract at once:
 *
 *   • focus never ENTERS the dialog, so the next Tab continues through the page
 *     behind the overlay — a keyboard user is tabbing through content they
 *     cannot see, and a screen reader is never told a dialog opened;
 *   • focus never RETURNS on close, so dismissing the dialog drops the user at
 *     the top of the document and they have to tab back to where they were.
 *
 * Both are now Radix's defaults. `preventAutoFocus` is the explicit opt-out for
 * content that manages focus itself.
 */

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';

// Modal uses Next.js's useRouter() as a fallback close path; stub it.
jest.mock('next/navigation', () => ({
    useRouter: () => ({
        push: jest.fn(),
        replace: jest.fn(),
        back: jest.fn(),
        forward: jest.fn(),
        refresh: jest.fn(),
        prefetch: jest.fn(),
    }),
    usePathname: () => '/',
    useSearchParams: () => new URLSearchParams(),
}));

import { OverflowAction, PageActions } from '@/components/layout/PageActions';
import { Modal } from '@/components/ui/modal';

function Harness({
    preventAutoFocus,
    surface = 'dialog',
}: {
    preventAutoFocus?: boolean;
    surface?: 'dialog' | 'drawer';
}) {
    const [open, setOpen] = React.useState(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>
                opener
            </button>
            <Modal
                showModal={open}
                setShowModal={setOpen}
                // jsdom's matchMedia answers `matches: false`, which
                // useMediaQuery reads as a phone: without desktopOnly this is
                // the vaul Drawer branch.
                desktopOnly={surface === 'dialog'}
                size="md"
                title="detail"
                preventAutoFocus={preventAutoFocus}
            >
                <Modal.Header title="detail" />
                <Modal.Body>
                    <input aria-label="name" />
                    <button type="button" onClick={() => setOpen(false)}>
                        cancel
                    </button>
                </Modal.Body>
            </Modal>
        </>
    );
}

describe('<Modal /> — focus moves in and comes back', () => {
    it('moves focus INTO the dialog on open', async () => {
        const user = userEvent.setup();
        render(<Harness />);

        const opener = screen.getByRole('button', { name: 'opener' });
        await user.click(opener);

        const dialog = screen.getByRole('dialog');
        // Which element Radix lands on is its business — the contract is that
        // the focused element is inside the dialog, not out on the page behind
        // the overlay.
        expect(dialog.contains(document.activeElement)).toBe(true);
        expect(document.activeElement).not.toBe(opener);
    });

    it('returns focus to the trigger on close', async () => {
        const user = userEvent.setup();
        render(<Harness />);

        const opener = screen.getByRole('button', { name: 'opener' });
        await user.click(opener);
        expect(screen.getByRole('dialog')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Close' }));

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(opener).toHaveFocus();
    });

    it('preventAutoFocus opts out of BOTH halves', async () => {
        // The escape hatch for content that manages focus itself. It must be a
        // genuine opt-out, not merely a different first focus target: with it
        // set, focus stays exactly where the user left it.
        const user = userEvent.setup();
        render(<Harness preventAutoFocus />);

        const opener = screen.getByRole('button', { name: 'opener' });
        await user.click(opener);

        const dialog = screen.getByRole('dialog');
        expect(dialog.contains(document.activeElement)).toBe(false);
        expect(opener).toHaveFocus();
    });
});

/**
 * THE PHONE SHEET HAD THE SAME HOLE, AND ONLY THE DIALOG GOT THE FIX.
 *
 * Below md the Modal is a vaul Drawer. vaul's Drawer.Content is a Radix
 * Dialog.Content too, with the same null trigger ref, so closing a controlled
 * sheet dropped focus on <body>: a paired-keyboard or switch user who cancels a
 * confirm on a phone was thrown back to the top of the page. Measured in
 * projectZ at 393 px on a confirm opened from a calendar booking.
 */
describe('<Modal /> as a phone drawer — focus moves in', () => {
    /**
     * vaul keeps Radix from focusing the first field when a sheet opens, so
     * the keyboard does not rise over it. What it left instead was no focus
     * move at all: focus stayed on the opener, behind the overlay. Measured in
     * projectZ (#308): after opening a sheet, document.activeElement was still
     * the opener, so a screen reader announced nothing and Tab walked the page
     * underneath.
     */
    it('moves focus to the sheet itself: inside the dialog, and not on a field', async () => {
        const user = userEvent.setup();
        render(<Harness surface="drawer" />);

        const opener = screen.getByRole('button', { name: 'opener' });
        await user.click(opener);

        const sheet = screen.getByRole('dialog');
        expect(sheet).toHaveAttribute('data-vaul-drawer');
        // The sheet, not the first field: focusing an input would raise the
        // phone's keyboard over a sheet that has only just opened.
        expect(sheet).toHaveFocus();
        expect(screen.getByLabelText('name')).not.toHaveFocus();
        expect(opener).not.toHaveFocus();
    });

    it('the next Tab lands on the first control in the sheet, not on the page behind', async () => {
        const user = userEvent.setup();
        render(<Harness surface="drawer" />);
        await user.click(screen.getByRole('button', { name: 'opener' }));

        await user.tab();
        expect(screen.getByLabelText('name')).toHaveFocus();
    });

    it('holds focus without being a tab stop or drawing a ring around itself', async () => {
        const user = userEvent.setup();
        render(<Harness surface="drawer" />);
        await user.click(screen.getByRole('button', { name: 'opener' }));

        const sheet = screen.getByRole('dialog');
        expect(sheet).toHaveAttribute('tabindex', '-1');
        expect(sheet.className).toMatch(/(^|\s)outline-none(\s|$)/);
    });

    it('preventAutoFocus opts out of this half too: focus stays on the opener', async () => {
        const user = userEvent.setup();
        render(<Harness surface="drawer" preventAutoFocus />);

        const opener = screen.getByRole('button', { name: 'opener' });
        await user.click(opener);

        expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(false);
        expect(opener).toHaveFocus();
    });
});

describe('<Modal /> as a phone drawer — focus comes back', () => {
    it('renders the drawer surface (no floating close button)', async () => {
        const user = userEvent.setup();
        render(<Harness surface="drawer" />);
        await user.click(screen.getByRole('button', { name: 'opener' }));

        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveAttribute('data-vaul-drawer');
        expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    });

    it('returns focus to the opener on close', async () => {
        const user = userEvent.setup();
        render(<Harness surface="drawer" />);

        const opener = screen.getByRole('button', { name: 'opener' });
        await user.click(opener);
        expect(screen.getByRole('dialog')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'cancel' }));

        await waitFor(() =>
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
        );
        expect(opener).toHaveFocus();
    });

    it('preventAutoFocus opts out of the return as well', async () => {
        const user = userEvent.setup();
        render(<Harness surface="drawer" preventAutoFocus />);

        const opener = screen.getByRole('button', { name: 'opener' });
        await user.click(opener);
        await user.click(screen.getByRole('button', { name: 'cancel' }));

        await waitFor(() =>
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
        );
        expect(opener).not.toHaveFocus();
    });
});

/**
 * THE CONTROL IS OFTEN GONE BY THEN.
 *
 * What a dialog does is often what takes its button off the page: the project is
 * private now, the import is undone, the row is deleted. And a dialog that opens
 * in another's place finds the focus on nothing, because the other one is gone.
 * Both left the focus on <body> (the walk through the PM module, 8.4g).
 */
describe.each(['dialog', 'drawer'] as const)('<Modal /> (%s) — the control is gone', (surface) => {
    const desktopOnly = surface === 'dialog';
    const settled = () => act(async () => new Promise((done) => setTimeout(done, 30)));
    const press = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
        await user.click(screen.getByRole('button', { name }));
        await settled();
    };

    /** A page with a list of one row; `goes` says when the row and its button leave it. */
    function Page({ goes, children }: { goes?: 'before' | 'later'; children?: React.ReactNode }) {
        const [open, setOpen] = React.useState(false);
        const [row, setRow] = React.useState(true);
        const act = () => {
            if (goes === 'before') setRow(false);
            if (goes === 'later') setTimeout(() => setRow(false), 10);
            setOpen(false);
        };
        return (
            <main>
                <h1>Imports</h1>
                {row && (
                    <button type="button" onClick={() => setOpen(true)}>
                        undo
                    </button>
                )}
                <button type="button">other</button>
                {children}
                <Modal showModal={open} setShowModal={setOpen} desktopOnly={desktopOnly} title="Undo it?">
                    <button type="button" onClick={act}>
                        confirm
                    </button>
                </Modal>
            </main>
        );
    }

    it.each(['before', 'later'] as const)('goes to the heading of the page when the control leaves it (%s the dialog has closed)', async (goes) => {
        const user = userEvent.setup();
        render(<Page goes={goes} />);
        await press(user, 'undo');
        await press(user, 'confirm');
        await waitFor(() => expect(screen.queryByRole('button', { name: 'undo' })).toBeNull());
        await settled();
        const heading = screen.getByRole('heading', { name: 'Imports' });
        expect(heading).toHaveFocus();
        // It holds the focus and is no stop on the way through the page.
        expect(heading).toHaveAttribute('tabindex', '-1');
        await user.tab();
        expect(screen.getByRole('button', { name: 'other' })).toHaveFocus();
    });

    it('takes the focus from nobody who has moved on when the control goes', async () => {
        const user = userEvent.setup();
        const { rerender } = render(<main><h1>Page</h1><Harness surface={surface} key="h" /><input aria-label="search" key="s" /></main>);
        await press(user, 'opener');
        await press(user, 'cancel');
        expect(screen.getByRole('button', { name: 'opener' })).toHaveFocus();
        await user.click(screen.getByLabelText('search'));
        rerender(<main><h1>Page</h1><input aria-label="search" key="s" /></main>);
        await settled();
        expect(screen.getByLabelText('search')).toHaveFocus();
    });

    it('goes to the heading when the control is there and disabled', async () => {
        const user = userEvent.setup();
        function Busy() {
            const [open, setOpen] = React.useState(false);
            const [busy, setBusy] = React.useState(false);
            return (
                <main>
                    <h1>Reports</h1>
                    <button type="button" disabled={busy} onClick={() => setOpen(true)}>
                        start
                    </button>
                    <Modal showModal={open} setShowModal={setOpen} desktopOnly={desktopOnly} title="Start it?">
                        <button type="button" onClick={() => { setBusy(true); setOpen(false); }}>
                            confirm
                        </button>
                    </Modal>
                </main>
            );
        }
        render(<Busy />);
        await press(user, 'start');
        await press(user, 'confirm');
        expect(screen.getByRole('heading', { name: 'Reports' })).toHaveFocus();
    });

    /** One dialog in the place of another, as the module's two-step dialogs are. */
    function Steps({ kept = true }: { kept?: boolean }) {
        const [step, setStep] = React.useState(0);
        const close = () => setStep(0);
        return (
            <main>
                <h1>Webhooks</h1>
                {(kept || step < 2) && (
                    <button type="button" onClick={() => setStep(1)}>
                        add
                    </button>
                )}
                {step === 1 && (
                    <Modal key="form" showModal setShowModal={close} desktopOnly={desktopOnly} title="Form">
                        <button type="button" onClick={() => setStep(2)}>
                            save
                        </button>
                    </Modal>
                )}
                {step === 2 && (
                    <Modal key="secret" showModal setShowModal={close} desktopOnly={desktopOnly} title="Secret">
                        {/* A field that takes the focus itself, before Radix would. */}
                        <input aria-label="secret" autoFocus readOnly />
                        <button type="button" onClick={close}>
                            done
                        </button>
                    </Modal>
                )}
            </main>
        );
    }

    it('from a dialog that took another one\'s place, goes to what the first was opened from', async () => {
        const user = userEvent.setup();
        render(<Steps />);
        await press(user, 'add');
        await press(user, 'save');
        expect(screen.getByRole('dialog', { name: 'Secret' }).contains(document.activeElement)).toBe(true);
        await press(user, 'done');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(screen.getByRole('button', { name: 'add' })).toHaveFocus();
    });

    it('goes to the button of the menu whose entry opened it', async () => {
        const user = userEvent.setup();
        function Menu() {
            const [open, setOpen] = React.useState(false);
            return (
                <main>
                    <h1>Projects</h1>
                    <PageActions>
                        {['Archive', 'Copy'].map((label) => (
                            <OverflowAction key={label} label={label} onSelect={() => setOpen(true)}>
                                <button type="button">{label}</button>
                            </OverflowAction>
                        ))}
                    </PageActions>
                    <Modal showModal={open} setShowModal={setOpen} desktopOnly={desktopOnly} title="Archive it?">
                        <button type="button" onClick={() => setOpen(false)}>
                            cancel
                        </button>
                    </Modal>
                </main>
            );
        }
        render(<Menu />);
        const more = await screen.findByRole('button', { name: 'More actions' });
        await user.click(more);
        await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
        await settled();
        await user.click(await screen.findByRole('button', { name: 'cancel' }));
        await waitFor(() => expect(more).toHaveFocus());
    });

    it('never leaves a dialog that is still open: its control, or the dialog itself', async () => {
        const user = userEvent.setup();
        function Nested() {
            const [outer, setOuter] = React.useState(false);
            const [inner, setInner] = React.useState(false);
            const [row, setRow] = React.useState(true);
            return (
                <main>
                    <h1>Page</h1>
                    <button type="button" onClick={() => setOuter(true)}>
                        outer
                    </button>
                    <Modal showModal={outer} setShowModal={setOuter} desktopOnly={desktopOnly} title="Outer">
                        {row && (
                            <button type="button" onClick={() => setInner(true)}>
                                remove
                            </button>
                        )}
                        <Modal showModal={inner} setShowModal={setInner} desktopOnly={desktopOnly} title="Inner">
                            <button type="button" onClick={() => setInner(false)}>
                                keep
                            </button>
                            <button type="button" onClick={() => { setRow(false); setInner(false); }}>
                                go
                            </button>
                        </Modal>
                    </Modal>
                </main>
            );
        }
        render(<Nested />);
        await press(user, 'outer');
        await press(user, 'remove');
        await press(user, 'keep');
        await waitFor(() => expect(screen.getByRole('button', { name: 'remove' })).toHaveFocus());
        await press(user, 'remove');
        await press(user, 'go');
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inner' })).toBeNull());
        await settled();
        expect(screen.getByRole('dialog', { name: 'Outer' })).toHaveFocus();
    });
});
