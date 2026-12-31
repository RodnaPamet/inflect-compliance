/**
 * `AnimatedSizeContainer`: the first size is taken at once, a later one is
 * moved to. jsdom has no `ResizeObserver`, so the test reports the sizes.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';

import { AnimatedSizeContainer } from '@/components/ui/animated-size-container';

const realResizeObserver = globalThis.ResizeObserver;
let report: (width: number, height: number) => void;

beforeEach(() => {
    globalThis.ResizeObserver = class {
        constructor(callback: ResizeObserverCallback) {
            report = (width, height) =>
                act(() => callback([{ contentRect: { width, height } } as ResizeObserverEntry], this));
        }
        observe() {}
        unobserve() {}
        disconnect() {}
    };
});

afterEach(() => {
    globalThis.ResizeObserver = realResizeObserver;
});

/** Enough for a size that is taken at once, and far too little for a move of 0.3 s. */
async function twoFrames() {
    await act(async () => {
        for (let i = 0; i < 2; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
    });
}

function box() {
    return screen.getByTestId('box');
}

describe('AnimatedSizeContainer', () => {
    it('takes the first size at once and moves to the next one', async () => {
        const arrived = jest.fn();
        render(
            <AnimatedSizeContainer height data-testid="box" onAnimationComplete={arrived}>
                <p>Content</p>
            </AnimatedSizeContainer>,
        );
        expect(box().style.height).toBe('auto');

        report(100, 200);
        await twoFrames();
        expect(box().style.height).toBe('200px');
        expect(arrived).toHaveBeenCalledTimes(1);

        report(100, 400);
        await twoFrames();
        expect(arrived).toHaveBeenCalledTimes(1);
        const onTheWay = parseFloat(box().style.height);
        expect(onTheWay).toBeGreaterThanOrEqual(200);
        expect(onTheWay).toBeLessThan(400);
        await waitFor(() => expect(box().style.height).toBe('400px'), { timeout: 3000 });
    });

    it('follows only the sides it is asked to follow', async () => {
        const { rerender } = render(<AnimatedSizeContainer data-testid="box">Content</AnimatedSizeContainer>);
        report(120, 80);
        await twoFrames();
        expect(box().style.width).toBe('auto');
        expect(box().style.height).toBe('auto');

        rerender(
            <AnimatedSizeContainer width data-testid="box">
                Content
            </AnimatedSizeContainer>,
        );
        await waitFor(() => expect(box().style.width).toBe('120px'));
        expect(box().style.height).toBe('auto');
    });

    it('gives the ref, the class and the other props to the outer box, which hides what does not fit', () => {
        const ref = React.createRef<HTMLDivElement>();
        render(
            <AnimatedSizeContainer ref={ref} height className="rounded-lg" title="A box" data-testid="box">
                <p>Content</p>
            </AnimatedSizeContainer>,
        );
        expect(ref.current).toBe(box());
        expect(box()).toHaveClass('overflow-hidden', 'rounded-lg');
        expect(box()).toHaveAttribute('title', 'A box');
        expect(box()).toContainElement(screen.getByText('Content'));
    });
});
