import type { SetStateAction } from 'react';

/** A dialog's `setShowModal` for one that is mounted only while it is open: any answer but "stay open" closes it. */
export const closing =
    (onClose: () => void) =>
    (next: SetStateAction<boolean>): void => {
        if (!(typeof next === 'function' ? next(true) : next)) onClose();
    };
