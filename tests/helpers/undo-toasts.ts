/**
 * The undo toasts of a page under test, with the real `useToastWithUndo`: only
 * what sonner would draw is played, so the row is hidden, shown again and taken
 * out of the read as it is for a person. In the test file:
 *
 *     jest.mock('sonner', () => jest.requireActual('../helpers/undo-toasts').sonnerDouble);
 *
 * and then `undoToasts`, `pressUndo()` and `closeUndoWindows()`.
 */
import { act } from '@testing-library/react';
import type { ReactElement } from 'react';

interface Shown {
    message: string;
    pendingId: string;
    onUndo: (pendingId: string) => void;
}

/** The toasts raised so far, the first one first. Empty it in `beforeEach`. */
export const undoToasts: Shown[] = [];

export const sonnerDouble = {
    Toaster: () => null,
    toast: Object.assign((message: string) => message, {
        custom: (draw: (id: string) => ReactElement<Shown>) => {
            const id = `toast-${undoToasts.length}`;
            undoToasts.push(draw(id).props);
            return id;
        },
        ...Object.fromEntries(['dismiss', 'success', 'error', 'warning', 'info', 'message', 'loading'].map((name) => [name, jest.fn()])),
    }),
};

/** The person presses Undo on the last toast. */
export const pressUndo = () => act(async () => undoToasts.at(-1)!.onUndo(undoToasts.at(-1)!.pendingId));

/** Every open window closes, as after its five seconds. */
export async function closeUndoWindows() {
    // Asked for here, not imported: the hook imports sonner, which this file plays.
    const { __closeUndoWindowsForTest } = jest.requireActual<typeof import('@/components/ui/hooks/use-toast-with-undo')>('@/components/ui/hooks/use-toast-with-undo');
    await act(async () => __closeUndoWindowsForTest());
}
