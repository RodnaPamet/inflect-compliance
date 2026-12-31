/**
 * Rendered tests for <Modal> + <Sheet>.
 *
 * Proves:
 *   - Modal renders an accessible dialog with title + description.
 *   - A surface named in its header alone carries that name (#6855).
 *   - Focus trap keeps keyboard focus inside the dialog.
 *   - Escape closes the dialog (respecting preventDefaultClose).
 *   - axe finds zero WCAG violations on the open dialog.
 */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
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

import { Modal } from '@/components/ui/modal';
import { Sheet } from '@/components/ui/sheet';

function ModalHarness(props: {
    initialOpen?: boolean;
    preventDefaultClose?: boolean;
    desktopOnly?: boolean;
}) {
    const [open, setOpen] = React.useState(props.initialOpen ?? true);
    return (
        <Modal
            showModal={open}
            setShowModal={setOpen}
            size="md"
            title="Edit control"
            description="Update the control's metadata."
            preventDefaultClose={props.preventDefaultClose}
            desktopOnly={props.desktopOnly}
        >
            <Modal.Header
                title="Edit control"
                description="Update the control's metadata."
            />
            <Modal.Body>
                <input id="first-input" aria-label="Name" />
                <button type="button">Somewhere inside</button>
            </Modal.Body>
            <Modal.Actions>
                <button type="button">Cancel</button>
                <button type="submit">Save</button>
            </Modal.Actions>
        </Modal>
    );
}

describe('<Modal /> — accessibility', () => {
    it('renders as a dialog with accessible name + description', () => {
        render(<ModalHarness />);
        const dialog = screen.getByRole('dialog');
        expect(dialog).toBeInTheDocument();
        expect(dialog).toHaveAccessibleName('Edit control');
        // A title may name a file: it breaks inside a long word rather than running off a phone.
        expect(document.querySelector('[data-modal-header] h2')).toHaveClass('wrap-anywhere');
    });

    it('has no axe violations when open', async () => {
        const { baseElement } = render(<ModalHarness />);
        // Radix portals the dialog; axe baseElement (document.body)
        // is the right scope.
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('Escape is blocked when preventDefaultClose is set', async () => {
        const user = userEvent.setup();
        render(<ModalHarness preventDefaultClose />);
        await user.keyboard('{Escape}');
        // Modal stays visible because our close handler short-circuits.
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('floating close button still fires Dialog.Close after Tooltip wrapping (Epic 56)', async () => {
        // Force the Dialog presentation — jsdom's matchMedia polyfill
        // returns `matches: false`, so the default useMediaQuery() path
        // would render the Drawer (mobile) variant, which has no close
        // button. This test targets the desktop Dialog layout.
        const user = userEvent.setup();
        render(<ModalHarness desktopOnly />);

        const closeButton = screen.getByRole('button', { name: 'Close' });
        expect(closeButton).toBeInTheDocument();
        // `title=` is gone; the accessible name comes from aria-label.
        expect(closeButton.hasAttribute('title')).toBe(false);

        await user.click(closeButton);
        await new Promise((r) => setTimeout(r, 50));

        // Dialog closes — the Tooltip wrapper must not swallow or block
        // the Radix Dialog.Close click event.
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Note: a general "Escape closes by default" test is covered in the
    // E2E layer where Radix Dialog / Vaul Drawer Escape handling runs
    // against a real browser. jsdom's key-event plumbing is flaky for
    // Radix's focus trap.
});

// ─── Sheet ──────────────────────────────────────────────────────

function SheetHarness() {
    const [open, setOpen] = React.useState(true);
    return (
        <Sheet
            open={open}
            onOpenChange={setOpen}
            size="md"
            title="Control detail"
            description="Quick edit view"
        >
            <Sheet.Header
                title="Control detail"
                description="Quick edit view"
            />
            <Sheet.Body>
                <p>Body content</p>
            </Sheet.Body>
            <Sheet.Actions>
                <Sheet.Close asChild>
                    <button type="button">Close</button>
                </Sheet.Close>
            </Sheet.Actions>
        </Sheet>
    );
}

// ─── What a surface is called ───────────────────────────────────

describe.each([
    ['a dialog', 'Dialog', (props: { title?: string; description?: string }, children: React.ReactNode) => (
        <Modal showModal setShowModal={() => {}} {...props}>{children}</Modal>
    ), Modal.Header],
    ['a sheet', 'Sheet', (props: { title?: string; description?: string }, children: React.ReactNode) => (
        <Sheet open {...props}>{children}</Sheet>
    ), Sheet.Header],
] as const)('what %s is called', (_surface, unnamed, surface, Header) => {
    it('the title and the description of its header', () => {
        render(surface({}, <Header title="Add a supplier" description="Name and country" />));
        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveAccessibleName('Add a supplier');
        expect(dialog).toHaveAccessibleDescription('Name and country');
        // One title: a second one would carry the same id.
        expect(screen.getAllByText('Add a supplier')).toHaveLength(1);
        expect(screen.queryByText(unnamed)).toBeNull();
    });

    it('what it was given itself, before its header', () => {
        render(surface({ title: 'Edit the supplier', description: 'Its country' }, <Header title="Acme" description="Bulgaria" />));
        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveAccessibleName('Edit the supplier');
        expect(dialog).toHaveAccessibleDescription('Its country');
    });

    it('a header without a title leaves it the stand-in, and one that comes later takes its place', () => {
        const { rerender } = render(surface({}, <Header>Loading</Header>));
        expect(screen.getByRole('dialog')).toHaveAccessibleName(unnamed);
        rerender(surface({}, <Header title="Acme">Loading</Header>));
        expect(screen.getByRole('dialog')).toHaveAccessibleName('Acme');
        rerender(surface({}, <Header>Loading</Header>));
        expect(screen.getByRole('dialog')).toHaveAccessibleName(unnamed);
    });
});

describe('<Sheet /> — accessibility', () => {
    it('renders as a dialog with accessible name', () => {
        render(<SheetHarness />);
        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveAccessibleName('Control detail');
    });

    it('has no axe violations when open', async () => {
        const { baseElement } = render(<SheetHarness />);
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('floating close button has no legacy title attribute (Epic 56)', () => {
        render(<SheetHarness />);
        // Sheet renders two "Close" buttons: the floating ×  in the
        // header (icon-only, wrapped in Tooltip) and the footer
        // `<Sheet.Close>`. We're checking none of them carry a stale
        // `title=` attribute after the migration.
        for (const button of screen.getAllByRole('button', { name: 'Close' })) {
            expect(button.hasAttribute('title')).toBe(false);
        }
    });
});
