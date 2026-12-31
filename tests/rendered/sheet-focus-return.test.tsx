/** @jest-environment jsdom */

/**
 * A sheet owes a keyboard user what a dialog does (#6670): the focus goes into
 * it on open and comes back to the control it was opened from. `<Sheet>` had
 * neither. vaul moves no focus on open, so the next Tab walked the page behind
 * the overlay and a screen reader was told of nothing; and on close Radix looks
 * for a Trigger, which a controlled sheet does not have.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';

const mockIsMobile = { current: false };
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({
        device: mockIsMobile.current ? ('mobile' as const) : ('desktop' as const),
        width: mockIsMobile.current ? 390 : 1280,
        height: 844,
        isMobile: mockIsMobile.current,
        isTablet: false,
        isDesktop: !mockIsMobile.current,
    }),
}));

import { Sheet, type SheetRootProps } from '@/components/ui/sheet';

function Page({ field, contentProps, goes }: { field?: boolean; contentProps?: SheetRootProps['contentProps']; goes?: boolean }) {
    const [open, setOpen] = React.useState(false);
    const [row, setRow] = React.useState(true);
    return (
        <main>
            <h1>Assets</h1>
            {row && (
                <button type="button" onClick={() => setOpen(true)}>
                    open
                </button>
            )}
            <Sheet open={open} onOpenChange={setOpen} title="Server room" contentProps={contentProps}>
                <Sheet.Body>
                    {field && <input aria-label="name" autoFocus />}
                    <button
                        type="button"
                        onClick={() => {
                            if (goes) setRow(false);
                            setOpen(false);
                        }}
                    >
                        done
                    </button>
                </Sheet.Body>
            </Sheet>
        </main>
    );
}

async function openSheet(props: React.ComponentProps<typeof Page> = {}) {
    const user = userEvent.setup();
    render(<Page {...props} />);
    const opener = screen.getByRole('button', { name: 'open' });
    await user.click(opener);
    return { user, opener, sheet: await screen.findByRole('dialog', { name: 'Server room' }) };
}
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe.each([
    ['on a desktop', false],
    ['on a phone', true],
])('a sheet %s', (_where, mobile) => {
    beforeEach(() => {
        mockIsMobile.current = mobile;
    });

    it('takes the focus on open, and the next Tab stays in it', async () => {
        const { user, sheet } = await openSheet();
        expect(sheet).toHaveFocus();
        await user.tab();
        expect(screen.getByRole('button', { name: 'done' })).toHaveFocus();
    });

    it('gives it back to the control it was opened from', async () => {
        const { user, opener } = await openSheet();
        await user.click(screen.getByRole('button', { name: 'done' }));
        await closed();
        expect(opener).toHaveFocus();
    });

    it('leaves it to a field that takes it itself, and still gives it back', async () => {
        const { user, opener } = await openSheet({ field: true });
        expect(screen.getByLabelText('name')).toHaveFocus();
        await user.click(screen.getByRole('button', { name: 'done' }));
        await closed();
        expect(opener).toHaveFocus();
    });

    it('goes to the heading of the page when the control is gone', async () => {
        const { user } = await openSheet({ goes: true });
        await user.click(screen.getByRole('button', { name: 'done' }));
        await closed();
        expect(screen.getByRole('heading', { name: 'Assets' })).toHaveFocus();
    });

    it('lets a page answer in its own way', async () => {
        const onCloseAutoFocus = jest.fn((e: Event) => e.preventDefault());
        const { user, opener } = await openSheet({
            contentProps: { onOpenAutoFocus: () => screen.getByRole('button', { name: 'done' }).focus(), onCloseAutoFocus },
        });
        expect(screen.getByRole('button', { name: 'done' })).toHaveFocus();
        await user.click(screen.getByRole('button', { name: 'done' }));
        await closed();
        expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
        expect(opener).not.toHaveFocus();
    });
});
