import { act, render, renderHook } from '@testing-library/react';

import {
    keyboardAvoidanceSideStyle,
    keyboardAvoidanceStyle,
    useKeyboardInset,
} from '@/lib/hooks/use-keyboard-inset';
import { Sheet } from '@/components/ui/sheet';

/**
 * THE SOFT KEYBOARD MUST NOT COVER THE INPUT THE USER JUST TAPPED.
 *
 * Every overlay in this codebase caps its height in `vh` — the LAYOUT
 * viewport, which does NOT shrink when the keyboard opens. So a sheet at 92vh
 * keeps its full height, the keyboard slides up over the bottom half, and the
 * field the user is typing into is behind it.
 *
 * These tests drive a FAKE VisualViewport, because jsdom has none — and without
 * one the hook would degrade to "no keyboard" and every assertion here would
 * pass by testing nothing.
 */

const LAYOUT_HEIGHT = 851; // Pixel 5
const KEYBOARD_HEIGHT = 340; // ~40% of the screen. Not a rounding error.

interface FakeViewport {
    height: number;
    offsetTop: number;
    addEventListener: jest.Mock;
    removeEventListener: jest.Mock;
    _fire: () => void;
}

function installViewport(height: number, offsetTop = 0): FakeViewport {
    const listeners: Array<() => void> = [];

    const vv: FakeViewport = {
        height,
        offsetTop,
        addEventListener: jest.fn((_e: string, fn: () => void) =>
            listeners.push(fn),
        ),
        removeEventListener: jest.fn(),
        _fire: () => listeners.forEach((fn) => fn()),
    };

    Object.defineProperty(window, 'visualViewport', {
        value: vv,
        configurable: true,
    });
    Object.defineProperty(window, 'innerHeight', {
        value: LAYOUT_HEIGHT,
        configurable: true,
    });

    return vv;
}

afterEach(() => {
    Object.defineProperty(window, 'visualViewport', {
        value: undefined,
        configurable: true,
    });
});

describe('useKeyboardInset', () => {
    it('reports no inset when the keyboard is closed', () => {
        installViewport(LAYOUT_HEIGHT);

        const { result } = renderHook(() => useKeyboardInset());

        expect(result.current.inset).toBe(0);
        expect(result.current.isOpen).toBe(false);
    });

    it('reports the keyboard height when it opens', () => {
        const vv = installViewport(LAYOUT_HEIGHT);

        const { result } = renderHook(() => useKeyboardInset());

        act(() => {
            vv.height = LAYOUT_HEIGHT - KEYBOARD_HEIGHT;
            vv._fire();
        });

        expect(result.current.inset).toBe(KEYBOARD_HEIGHT);
        expect(result.current.visibleHeight).toBe(
            LAYOUT_HEIGHT - KEYBOARD_HEIGHT,
        );
        expect(result.current.isOpen).toBe(true);
    });

    it('accounts for offsetTop when the browser scrolls to follow the focused input', () => {
        // The one that is easy to miss. When the browser shifts the visual
        // viewport up to keep a focused field in view, the hidden region is what
        // lies BELOW it — not merely the height difference. Ignoring offsetTop
        // under-reports the inset and the overlay is still partly covered.
        const vv = installViewport(LAYOUT_HEIGHT);

        const { result } = renderHook(() => useKeyboardInset());

        act(() => {
            vv.height = 400;
            vv.offsetTop = 111;
            vv._fire();
        });

        expect(result.current.inset).toBe(LAYOUT_HEIGHT - 400 - 111);
        expect(result.current.offsetTop).toBe(111);
    });

    it('knows the keyboard is open when iOS has scrolled by its whole height', () => {
        // Nothing of the layout viewport is covered then, so there is nothing to
        // lift by. Read as "closed", the sheet kept a height the screen no longer has.
        const vv = installViewport(LAYOUT_HEIGHT);
        const { result } = renderHook(() => useKeyboardInset());

        act(() => {
            vv.height = LAYOUT_HEIGHT - KEYBOARD_HEIGHT;
            vv.offsetTop = KEYBOARD_HEIGHT;
            vv._fire();
        });

        expect(result.current).toEqual({
            inset: 0, offsetTop: KEYBOARD_HEIGHT, visibleHeight: LAYOUT_HEIGHT - KEYBOARD_HEIGHT, isOpen: true,
        });
    });

    it('does not take a pinch zoom for a keyboard', () => {
        const vv = installViewport(LAYOUT_HEIGHT);
        const { result } = renderHook(() => useKeyboardInset());

        act(() => {
            Object.assign(vv, { height: LAYOUT_HEIGHT / 2, scale: 2 });
            vv._fire();
        });

        expect(result.current.isOpen).toBe(false);
    });

    it('IGNORES a small viewport wobble — the URL bar is not a keyboard', () => {
        // Mobile browsers resize the visual viewport constantly as the URL bar
        // collapses on scroll. Treating a 60px change as "the keyboard opened"
        // makes every overlay twitch while the user scrolls, which is worse than
        // the bug.
        const vv = installViewport(LAYOUT_HEIGHT);

        const { result } = renderHook(() => useKeyboardInset());

        act(() => {
            vv.height = LAYOUT_HEIGHT - 60;
            vv._fire();
        });

        expect(result.current.isOpen).toBe(false);
    });

    it('listens to BOTH resize and scroll', () => {
        // `resize` fires when the keyboard opens; `scroll` fires when the
        // browser shifts the viewport to follow the focused input. Listen to
        // only one and the overlay is right on open and wrong the moment the
        // user scrolls inside it.
        const vv = installViewport(LAYOUT_HEIGHT);

        renderHook(() => useKeyboardInset());

        const events = vv.addEventListener.mock.calls.map((c) => c[0]);
        expect(events).toContain('resize');
        expect(events).toContain('scroll');
    });

    it('degrades safely when VisualViewport does not exist', () => {
        // Older browsers, and jsdom itself. An overlay that is occasionally too
        // tall is vastly better than an overlay that throws.
        Object.defineProperty(window, 'visualViewport', {
            value: undefined,
            configurable: true,
        });

        const { result } = renderHook(() => useKeyboardInset());

        expect(result.current.isOpen).toBe(false);
        expect(result.current.inset).toBe(0);
    });

    it('cleans up its listeners', () => {
        const vv = installViewport(LAYOUT_HEIGHT);

        const { unmount } = renderHook(() => useKeyboardInset());
        unmount();

        expect(vv.removeEventListener).toHaveBeenCalledTimes(2);
    });
});

describe('keyboardAvoidanceStyle', () => {
    const OPEN = { inset: KEYBOARD_HEIGHT, offsetTop: 0, visibleHeight: LAYOUT_HEIGHT - KEYBOARD_HEIGHT, isOpen: true };
    /** Where a bottom sheet of that style stands in the layout viewport. */
    const edges = (style: React.CSSProperties) => {
        const bottom = LAYOUT_HEIGHT - parseFloat(String(style.bottom));
        return { top: bottom - parseFloat(String(style.maxHeight)), bottom };
    };

    it('does NOTHING when the keyboard is closed', () => {
        // We must not override the component's own design in the 95% of cases
        // where there is no keyboard at all.
        expect(keyboardAvoidanceStyle({ inset: 0, offsetTop: 0, visibleHeight: 851, isOpen: false })).toEqual({});
    });

    it.each([0, 120, KEYBOARD_HEIGHT])('keeps a sheet inside what is visible when the page was scrolled up by %dpx', (offsetTop) => {
        const { top, bottom } = edges(keyboardAvoidanceStyle({ ...OPEN, inset: KEYBOARD_HEIGHT - offsetTop, offsetTop }, 8));

        expect(top).toBeGreaterThanOrEqual(offsetTop);
        expect(bottom).toBeLessThanOrEqual(offsetTop + OPEN.visibleHeight);
        // And uses it: no gap of a keyboard's height on either side.
        expect(bottom - top).toBeGreaterThan(OPEN.visibleHeight - 40);
    });

    it('moves the edge and puts no empty band inside', () => {
        // As padding, the lift counted towards the height: a list was mostly blank.
        expect(keyboardAvoidanceStyle(OPEN).paddingBottom).toBe(0);
    });

    it('holds a side panel at both ends', () => {
        expect(keyboardAvoidanceSideStyle({ ...OPEN, inset: 0, offsetTop: KEYBOARD_HEIGHT }, 8)).toEqual({ top: `${KEYBOARD_HEIGHT + 8}px`, bottom: '8px' });
    });
});

/**
 * THE HOOK BEING CORRECT IS NOT THE FIX BEING DELIVERED.
 *
 * Everything above would pass with the overlays never calling the hook at all.
 * These two assert the SURFACE carries the cap — which is what the user sees.
 */
describe('the overlays apply the cap', () => {
    function openSheet() {
        return render(
            <Sheet open size="md" title="detail">
                <Sheet.Body>
                    <input aria-label="name" />
                </Sheet.Body>
            </Sheet>,
        );
    }

    it('a Sheet mounted with the keyboard open ends above it', () => {
        // Installed BEFORE mount, so the hook's first measure already sees it.
        installViewport(LAYOUT_HEIGHT - KEYBOARD_HEIGHT);

        const { baseElement } = openSheet();
        const surface = baseElement.querySelector<HTMLElement>(
            '[data-sheet-direction]',
        );

        expect(surface).not.toBeNull();
        expect(surface!.getAttribute('data-sheet-direction')).toBe('bottom');
        expect(surface!.style.bottom).toBe(`${KEYBOARD_HEIGHT + 8}px`);
        expect(surface!.style.paddingBottom).toBe('0px');
    });

    it('…and keeps its own slide-in transform while doing so', () => {
        // The merge, not a second `style` prop. JSX keeps only the LAST `style`
        // and silently drops the first, so the failure mode of getting this
        // wrong is the sheet losing its entrance animation — invisible to a test
        // that only checked maxHeight.
        installViewport(LAYOUT_HEIGHT - KEYBOARD_HEIGHT);

        const { baseElement } = openSheet();
        const surface = baseElement.querySelector<HTMLElement>(
            '[data-sheet-direction]',
        );

        expect(
            surface!.style.getPropertyValue('--initial-transform'),
        ).not.toBe('');
    });

    it('leaves the surface unstyled when there is no keyboard', () => {
        // The 95% case: the component's own `85vh` CSS must govern.
        installViewport(LAYOUT_HEIGHT);

        const { baseElement } = openSheet();
        const surface = baseElement.querySelector<HTMLElement>(
            '[data-sheet-direction]',
        );

        expect(surface!.style.maxHeight).toBe('');
        expect(surface!.style.bottom).toBe('');
    });
});
