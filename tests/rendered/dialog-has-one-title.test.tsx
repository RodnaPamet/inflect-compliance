/**
 * A dialog or a sheet has one title, whatever names it.
 *
 * Radix counts the titles of a dialog and, in a development build, warns when
 * it finds more than one ("Dialog has multiple titles"). `<Modal>` and
 * `<Sheet>` used to render two for a surface that was given a `title` and also
 * shows one in its header: both carried the same id, and a screen reader read
 * the first. Now the surface's own `title` names it and the header's is an
 * ordinary heading.
 *
 * Radix decides "development" by an export condition, which Jest does not set.
 * This file sets it, and its first test proves the warning is live here, so the
 * others cannot pass because nothing was listening.
 *
 * @jest-environment-options {"customExportConditions": ["browser", "development"]}
 */

import * as Dialog from '@radix-ui/react-dialog';
import { render, screen } from '@testing-library/react';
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

const MULTIPLE_TITLES = /multiple titles/i;

let warn: jest.SpyInstance;

beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    warn.mockRestore();
});

function titleWarnings(): string[] {
    return warn.mock.calls.map((call) => String(call[0])).filter((text) => MULTIPLE_TITLES.test(text));
}

/** The elements a screen reader takes the dialog's name from. */
function namingElements(dialog: HTMLElement): Element[] {
    const ids = (dialog.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
    expect(ids).toHaveLength(1);
    return [...document.querySelectorAll(`[id="${ids[0]}"]`)];
}

it('the warning is live in this file: two Radix titles in one dialog are reported', () => {
    render(
        <Dialog.Root open>
            <Dialog.Portal>
                <Dialog.Content aria-describedby={undefined}>
                    <Dialog.Title>First</Dialog.Title>
                    <Dialog.Title>Second</Dialog.Title>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>,
    );
    expect(titleWarnings()).toHaveLength(1);
});

describe.each([
    [
        'a dialog',
        (props: { title?: string; open?: boolean }, children: React.ReactNode) => (
            <Modal showModal={props.open ?? true} setShowModal={() => {}} title={props.title} desktopOnly>
                {children}
            </Modal>
        ),
        Modal.Header,
    ],
    [
        'a dialog on a phone',
        (props: { title?: string; open?: boolean }, children: React.ReactNode) => (
            <Modal showModal={props.open ?? true} setShowModal={() => {}} title={props.title}>
                {children}
            </Modal>
        ),
        Modal.Header,
    ],
    [
        'a sheet',
        (props: { title?: string; open?: boolean }, children: React.ReactNode) => (
            <Sheet open={props.open ?? true} title={props.title}>
                {children}
            </Sheet>
        ),
        Sheet.Header,
    ],
] as const)('%s', (_surface, surface, Header) => {
    it('given a title and showing one in its header has one title, its own', () => {
        render(surface({ title: 'Edit the supplier' }, <Header title="Acme" />));
        const dialog = screen.getByRole('dialog');

        expect(titleWarnings()).toEqual([]);
        // One element carries the id the dialog is labelled by, and it is the
        // title the surface was given.
        const naming = namingElements(dialog);
        expect(naming).toHaveLength(1);
        expect(naming[0]).toHaveTextContent('Edit the supplier');
        expect(dialog).toHaveAccessibleName('Edit the supplier');

        // The header's title is still a heading on the screen, and no longer a
        // second name for the dialog.
        const shown = screen.getByRole('heading', { level: 2, name: 'Acme' });
        expect(naming).not.toContain(shown);
        expect(shown).not.toHaveAttribute('id');
    });

    it('shows its header\'s title the same, whichever of the two names it', () => {
        const classesOf = (heading: HTMLElement) => [...heading.classList].sort();

        const first = render(surface({}, <Header title="Acme" />));
        const asTheName = screen.getByRole('heading', { level: 2, name: 'Acme' });
        const looks = classesOf(asTheName);
        expect(looks.length).toBeGreaterThan(0);
        first.unmount();

        render(surface({ title: 'Edit the supplier' }, <Header title="Acme" />));
        const asAHeading = screen.getByRole('heading', { level: 2, name: 'Acme' });
        expect(asAHeading.tagName).toBe(asTheName.tagName);
        expect(classesOf(asAHeading)).toEqual(looks);
    });

    it('given the same title twice reads it once', () => {
        render(surface({ title: 'Add a supplier' }, <Header title="Add a supplier" />));
        const dialog = screen.getByRole('dialog');

        expect(titleWarnings()).toEqual([]);
        expect(namingElements(dialog)).toHaveLength(1);
        expect(dialog).toHaveAccessibleName('Add a supplier');
        expect(screen.getAllByRole('heading', { level: 2, name: 'Add a supplier' })).toHaveLength(2);
    });

    it('named in its header alone is labelled by that heading', () => {
        render(surface({}, <Header title="Add a supplier" />));
        const dialog = screen.getByRole('dialog');

        expect(titleWarnings()).toEqual([]);
        const naming = namingElements(dialog);
        expect(naming).toEqual([screen.getByRole('heading', { level: 2, name: 'Add a supplier' })]);
        expect(dialog).toHaveAccessibleName('Add a supplier');
    });

    it('opened after it was mounted has one title from its first moment', () => {
        const { rerender } = render(surface({ open: false }, <Header title="Add a supplier" />));
        expect(screen.queryByRole('dialog')).toBeNull();
        rerender(surface({ open: true }, <Header title="Add a supplier" />));
        const dialog = screen.getByRole('dialog');

        expect(titleWarnings()).toEqual([]);
        expect(namingElements(dialog)).toEqual([screen.getByRole('heading', { level: 2, name: 'Add a supplier' })]);
    });

    it('puts its header\'s title into the page once as it opens', () => {
        // A title that was first an ordinary heading and then Radix's would be
        // taken out and put in again, and focus placed inside it would be lost
        // in between.
        const { rerender } = render(surface({ open: false }, <Header title="Add a supplier" />));
        const page = new MutationObserver(() => {});
        page.observe(document.body, { childList: true, subtree: true });
        rerender(surface({ open: true }, <Header title="Add a supplier" />));
        const takenOut = page
            .takeRecords()
            .flatMap((record) => [...record.removedNodes])
            .filter((node): node is Element => node instanceof Element)
            .flatMap((node) => (node.matches('h2') ? [node] : [...node.querySelectorAll('h2')]));
        page.disconnect();

        expect(takenOut).toEqual([]);
        expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
        expect(screen.getByRole('dialog')).toHaveAccessibleName('Add a supplier');
        expect(titleWarnings()).toEqual([]);
    });

    it('with no title at all has the stand-in, once', () => {
        render(surface({}, <Header>Loading</Header>));
        const dialog = screen.getByRole('dialog');

        expect(titleWarnings()).toEqual([]);
        expect(namingElements(dialog)).toHaveLength(1);
        expect(dialog.getAttribute('aria-labelledby')).not.toBeNull();
    });

    it('whose title arrives later, and leaves again, has one title all the while', () => {
        const { rerender } = render(surface({}, <Header>Loading</Header>));
        const standIn = screen.getByRole('dialog').getAttribute('aria-labelledby');

        rerender(surface({}, <Header title="Acme">Loaded</Header>));
        const dialog = screen.getByRole('dialog');
        expect(namingElements(dialog)).toEqual([screen.getByRole('heading', { level: 2, name: 'Acme' })]);
        expect(dialog).toHaveAccessibleName('Acme');

        rerender(surface({}, <Header>Loading</Header>));
        expect(screen.queryByRole('heading', { name: 'Acme' })).toBeNull();
        expect(namingElements(screen.getByRole('dialog'))).toHaveLength(1);
        expect(screen.getByRole('dialog').getAttribute('aria-labelledby')).toBe(standIn);

        expect(titleWarnings()).toEqual([]);
    });

    it('given a title only after it opened turns its header\'s title into a heading', () => {
        const { rerender } = render(surface({}, <Header title="Acme" />));
        rerender(surface({ title: 'Edit the supplier' }, <Header title="Acme" />));
        const dialog = screen.getByRole('dialog');

        expect(titleWarnings()).toEqual([]);
        expect(namingElements(dialog)).toHaveLength(1);
        expect(dialog).toHaveAccessibleName('Edit the supplier');
        expect(screen.getByRole('heading', { level: 2, name: 'Acme' })).toBeInTheDocument();

        rerender(surface({}, <Header title="Acme" />));
        expect(titleWarnings()).toEqual([]);
        expect(namingElements(screen.getByRole('dialog'))).toEqual([screen.getByRole('heading', { level: 2, name: 'Acme' })]);
    });
});

it('a confirmation, which is given its title and shows it, has one title', () => {
    render(
        <Modal.Confirm
            showModal
            setShowModal={() => {}}
            title="Remove the supplier?"
            description="Its documents stay."
            confirmLabel="Remove supplier"
            onConfirm={() => {}}
        />,
    );
    const dialog = screen.getByRole('dialog');

    expect(titleWarnings()).toEqual([]);
    expect(namingElements(dialog)).toHaveLength(1);
    expect(dialog).toHaveAccessibleName('Remove the supplier?');
    expect(dialog).toHaveAccessibleDescription('Its documents stay.');
});

it('a sheet title with an id of its own keeps that id beside the sheet\'s title', () => {
    render(
        <Sheet open title="Assistant">
            <Sheet.Title id="assistant-title">Assistant</Sheet.Title>
        </Sheet>,
    );
    const dialog = screen.getByRole('dialog');

    expect(titleWarnings()).toEqual([]);
    expect(namingElements(dialog)).toHaveLength(1);
    expect(dialog).toHaveAccessibleName('Assistant');
    // Whatever else points at the visible title by its id still finds it.
    expect(document.querySelectorAll('[id="assistant-title"]')).toHaveLength(1);
    expect(document.getElementById('assistant-title')).toHaveTextContent('Assistant');
});
