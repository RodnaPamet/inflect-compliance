/**
 * `FilterRangePanel`, the two boxes of a range filter, and `FilterScroll`, in
 * which the panel and every filter menu scroll.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { Circle } from 'lucide-react';
import * as React from 'react';

import { FilterRangePanel, type FilterRangePanelProps } from '@/components/ui/filter/filter-range-panel';
import { FilterScroll } from '@/components/ui/filter/filter-scroll';
import type { Filter } from '@/components/ui/filter/types';

const onApply = jest.fn();
const onBack = jest.fn();
const onCloseOuter = jest.fn();

beforeEach(() => jest.clearAllMocks());

function Panel({ activeToken, scale, ...filter }: { activeToken?: string; scale?: number } & Partial<Filter>) {
    const [token, setToken] = React.useState(activeToken);
    const props: FilterRangePanelProps = {
        filter: { key: 'score', icon: Circle, label: 'Score', type: 'range', options: null, rangeDisplayScale: scale, ...filter },
        activeToken: token,
        onApply: (next) => {
            onApply(next);
            setToken(next);
        },
        onBack,
        onCloseOuter,
    };
    return <FilterRangePanel {...props} />;
}

const min = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Minimum value' });
const max = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Maximum value' });

describe('FilterRangePanel', () => {
    it('starts in the minimum, and says what an empty box means', async () => {
        const { container } = render(<Panel />);
        expect(min()).toHaveFocus();
        expect(min()).toHaveAttribute('placeholder', 'No min');
        expect(max()).toHaveAttribute('placeholder', 'No max');
        expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('applies on Enter and on leaving a box, and not while typing', async () => {
        const user = userEvent.setup();
        render(<Panel />);
        await user.keyboard('5');
        expect(onApply).not.toHaveBeenCalled();
        await user.keyboard('{Enter}');
        expect(onApply.mock.calls).toEqual([['5|']]);
        await user.click(max());
        await user.keyboard('20');
        await user.click(document.body);
        expect(onApply.mock.calls).toEqual([['5|'], ['5|20']]);
    });

    it('leaving a box as it was applies nothing', async () => {
        const user = userEvent.setup();
        render(<Panel activeToken="5|20" />);
        await user.click(max());
        await user.click(min());
        await user.keyboard('{Enter}');
        // Typed and put back is as it was, too.
        await user.keyboard('1{Backspace}{Enter}');
        await user.click(document.body);
        expect(onApply).not.toHaveBeenCalled();
    });

    it('swaps bounds that are the wrong way round, and an empty box takes its bound away', async () => {
        const user = userEvent.setup();
        render(<Panel activeToken="5|20" />);
        await user.clear(min());
        await user.keyboard('70{Enter}');
        expect(onApply).toHaveBeenLastCalledWith('20|70');
        expect([min().value, max().value]).toEqual(['20', '70']);
        await user.clear(max());
        await user.keyboard('{Enter}');
        expect(onApply).toHaveBeenLastCalledWith('20|');
        await user.clear(min());
        await user.keyboard('{Enter}');
        expect(onApply).toHaveBeenLastCalledWith('|');
    });

    it('reads what is typed in the scale in which it shows a bound', async () => {
        const user = userEvent.setup();
        render(<Panel activeToken="29|" scale={100} />);
        expect(min()).toHaveValue('0.29');
        await user.clear(min());
        await user.keyboard('5.5{Enter}');
        expect(onApply.mock.calls).toEqual([['550|']]);
        expect(min()).toHaveValue('5.5');
    });

    it('lets a page read the text its own way, and puts back what is no number', async () => {
        const user = userEvent.setup();
        render(<Panel activeToken="3|" scale={100} parseRangeInput={(text) => (text === '9' ? 900 : NaN)} />);
        await user.clear(min());
        await user.keyboard('9{Enter}');
        expect(onApply.mock.calls).toEqual([['900|']]);
        await user.clear(min());
        await user.keyboard('8{Enter}');
        expect(onApply).toHaveBeenCalledTimes(1);
        expect(min()).toHaveValue('9');
    });

    it('steps with Up and Down, never below zero, and does not apply', async () => {
        const user = userEvent.setup();
        const { unmount } = render(<Panel rangeNumberStep={5} />);
        await user.keyboard('{ArrowUp}{ArrowUp}');
        expect(min()).toHaveValue('10');
        await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
        expect(min()).toHaveValue('0');
        expect(onApply).not.toHaveBeenCalled();
        unmount();

        render(<Panel scale={100} />);
        await user.keyboard('{ArrowUp}');
        expect(min()).toHaveValue('0.01');
    });

    it('goes from box to box at the ends of the text', async () => {
        const user = userEvent.setup();
        render(<Panel activeToken="50|80" />);
        await user.keyboard('{ArrowLeft}{ArrowRight}');
        expect(min()).toHaveFocus();
        await user.keyboard('{ArrowRight}');
        expect(max()).toHaveFocus();
        expect(max().selectionStart).toBe(0);
        await user.keyboard('{ArrowLeft}');
        expect(min()).toHaveFocus();
        expect(min().selectionStart).toBe(2);
        await user.keyboard('{ArrowRight}{Backspace}');
        expect(min()).toHaveFocus();
        expect(onBack).not.toHaveBeenCalled();
    });

    it('goes back from an empty minimum, from the back button and from outside the boxes', async () => {
        const user = userEvent.setup();
        render(<Panel />);
        await user.keyboard('4{Backspace}');
        expect(onBack).not.toHaveBeenCalled();
        await user.keyboard('{Backspace}');
        expect(onBack).toHaveBeenCalledTimes(1);
        const back = screen.getByRole('button', { name: 'Back to filter list' });
        await user.click(back);
        expect(onBack).toHaveBeenCalledTimes(2);
        fireEvent.keyDown(back, { key: 'Delete' });
        expect(onBack).toHaveBeenCalledTimes(3);
    });

    it('Escape goes back from half a range, and closes on a whole one', async () => {
        const user = userEvent.setup();
        const { unmount } = render(<Panel activeToken="5|" />);
        await user.keyboard('{Escape}');
        expect([onBack.mock.calls.length, onCloseOuter.mock.calls.length]).toEqual([1, 0]);
        unmount();
        render(<Panel activeToken="5|20" />);
        await user.keyboard('{Escape}');
        expect([onBack.mock.calls.length, onCloseOuter.mock.calls.length]).toEqual([1, 1]);
    });

    it('keeps the keys of its boxes from the page', () => {
        const page = jest.fn();
        window.addEventListener('keydown', page);
        render(<Panel />);
        fireEvent.keyDown(min(), { key: '4' });
        fireEvent.keyDown(min(), { key: 'Escape' });
        window.removeEventListener('keydown', page);
        expect(page).not.toHaveBeenCalled();
    });
});

describe('FilterScroll', () => {
    it('hands out the element that scrolls, and fades its end until the end is near', async () => {
        const sizes = { scrollHeight: 500, clientHeight: 100 };
        const spies = Object.entries(sizes).map(([name, value]) =>
            jest.spyOn(HTMLElement.prototype, name as 'scrollHeight', 'get').mockReturnValue(value),
        );
        const ref = React.createRef<HTMLDivElement>();
        const { container } = render(<FilterScroll ref={ref}>Rows</FilterScroll>);
        const fade = container.querySelector<HTMLElement>('[data-scroll-fade]') as HTMLElement;
        const nextFrame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

        const scroller = ref.current as HTMLDivElement;
        expect(scroller).toHaveTextContent('Rows');
        expect(scroller).toHaveClass('overflow-y-scroll');
        await nextFrame();
        expect(fade).toHaveStyle({ opacity: 1 });

        scroller.scrollTop = 200;
        fireEvent.scroll(scroller);
        await nextFrame();
        expect(fade).toHaveStyle({ opacity: 0.75 });

        scroller.scrollTop = 400;
        fireEvent.scroll(scroller);
        await nextFrame();
        expect(fade).toHaveStyle({ opacity: 0 });
        spies.forEach((spy) => spy.mockRestore());
    });

    it('fades in the colour of the surface, which follows the theme', () => {
        const { container } = render(<FilterScroll>Rows</FilterScroll>);
        const fade = container.querySelector('[data-scroll-fade]');
        expect(fade).toHaveClass('pointer-events-none', 'bg-gradient-to-t', 'from-bg-default');
        // Nothing more to see: the list does not overflow.
        expect(fade).toHaveStyle({ opacity: 0 });
    });
});
