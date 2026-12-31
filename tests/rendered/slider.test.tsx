/**
 * `Slider` beyond its keys (those are in `polish-primitives.test.tsx`): where
 * the value lies on the track, the marks, the names, the label over the thumb.
 */
import { render, screen } from '@testing-library/react';

import { Slider, type SliderProps } from '@/components/ui/slider';

async function show(props: Partial<SliderProps>) {
    const { container } = render(
        <Slider value={5} onChange={() => {}} min={0} max={10} ariaLabel="Weight" {...props} />,
    );
    const thumb = await screen.findByRole('slider');
    return {
        thumb,
        percent: container.querySelector('[data-value-percent]')?.getAttribute('data-value-percent'),
        dots: Array.from(
            container.querySelectorAll<HTMLElement>('[data-orientation] span[aria-hidden][style*="left"]'),
            (dot) => parseFloat(dot.style.left),
        ),
    };
}

describe('Slider', () => {
    it('tells the percent with two decimals', async () => {
        expect((await show({ value: 1, min: 0, max: 3 })).percent).toBe('33.33');
    });

    it('says 0 where there is nothing to slide', async () => {
        expect((await show({ value: 4, min: 4, max: 4 })).percent).toBe('0.00');
    });

    it('marks both ends and the two thirds between, unless the caller says what to mark', async () => {
        const { dots } = await show({ min: 0, max: 9, value: 0 });
        expect(dots.map(Math.round)).toEqual([0, 33, 67, 100]);
    });

    it("marks the caller's values", async () => {
        const { dots } = await show({ min: 1, max: 5, value: 1, marks: [1, 3, 5] });
        expect(dots).toEqual([0, 50, 100]);
    });

    it('is named by a visible label before `ariaLabel`', async () => {
        render(<span id="visible">Impact</span>);
        const { thumb } = await show({ ariaLabelledBy: 'visible' });
        expect(thumb).toHaveAccessibleName('Impact');
    });

    it('describes the thumb by the hint, and says the formatted value over it', async () => {
        const { thumb } = await show({ hint: 'From 0 to 10', formatLabel: (v) => `${v} kg` });
        expect(thumb).toHaveAccessibleDescription('From 0 to 10');
        expect(thumb).toHaveAttribute('aria-valuetext', '5 kg');
        expect(screen.getByText('5 kg')).toBeInTheDocument();
    });
});
