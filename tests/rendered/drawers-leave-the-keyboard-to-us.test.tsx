/**
 * On an iPhone the keyboard moves a sheet ONCE.
 *
 * vaul lifts its drawer by the keyboard's whole height, also when iOS has
 * already scrolled the page up by it. The assistant then stood above the top of
 * the screen. This runs the real library: the suite's stand-in lifts nothing,
 * so with it every assertion here would hold whatever the components passed.
 */
import { act, render } from '@testing-library/react';

jest.mock('vaul', () => jest.requireActual('../../node_modules/vaul/dist/index.js'));
jest.mock('next/navigation', () => ({ useRouter: () => ({ back: jest.fn() }) }));

import { Modal } from '@/components/ui/modal';
import { Popover } from '@/components/ui/popover';
import { Sheet } from '@/components/ui/sheet';

const SCREEN = 851;
const KEYBOARD = 340;

const field = <input aria-label="field" />;
const SURFACES = {
    modal: { margin: 0, ui: <Modal showModal setShowModal={() => {}} title="t">{field}</Modal> },
    sheet: { margin: 8, ui: <Sheet open title="t"><Sheet.Body>{field}</Sheet.Body></Sheet> },
    popover: { margin: 0, ui: <Popover openPopover setOpenPopover={() => {}} content={field}><button type="button">open</button></Popover> },
};

afterEach(() => Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true }));

describe.each(Object.entries(SURFACES))('the %s', (_name, { margin, ui }) => {
    it.each([0, KEYBOARD])('ends at the keyboard when iOS has scrolled by %d', (scrolled) => {
        const listeners: Array<() => void> = [];
        const viewport = {
            height: SCREEN, offsetTop: 0, scale: 1,
            addEventListener: (_event: string, listener: () => void) => listeners.push(listener),
            removeEventListener: () => {},
        };
        Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: SCREEN, configurable: true });
        const { getByLabelText } = render(ui);

        act(() => getByLabelText('field').focus());
        Object.assign(viewport, { height: SCREEN - KEYBOARD, offsetTop: scrolled });
        // A phone reports it more than once: whoever writes last, wins.
        for (let i = 0; i < 2; i += 1) act(() => listeners.forEach((listener) => listener()));

        const drawer = getByLabelText('field').closest<HTMLElement>('[role="dialog"]')!;
        expect(drawer.style.bottom).toBe(`${KEYBOARD - scrolled + margin}px`);
        expect(drawer.style.height).toBe('');
        expect(parseFloat(drawer.style.maxHeight)).toBeLessThanOrEqual(SCREEN - KEYBOARD);
    });
});
