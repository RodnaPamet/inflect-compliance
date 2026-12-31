/**
 * The hover of `TimeSeriesChart`: which datum a pointer picks, how often, what
 * shows once it has left, and what other charts see of it.
 *
 * `ParentSize` hands out a fixed size, since jsdom lays nothing out, and
 * animation frames run only when a test says so.
 */
import * as React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';

const WIDTH = 610;
const HEIGHT = 200;

jest.mock('@visx/responsive', () => ({
    ...jest.requireActual('@visx/responsive'),
    ParentSize: ({ children }: { children: (size: { width: number; height: number }) => React.ReactNode }) => (
        <div>{children({ width: WIDTH, height: HEIGHT })}</div>
    ),
}));

import {
    Areas,
    Bars,
    ChartTooltipSync,
    TimeSeriesChart,
    XAxis,
    type ChartProps,
    type Data,
    type Series,
} from '@/components/ui/charts';
import { ChartTooltipSyncContext } from '@inflect/ui/components/ui/charts/tooltip-sync';

interface Values {
    open: number;
}

const day = (n: number) => new Date(Date.UTC(2026, 3, n));
const dataOf = (...days: number[]): Data<Values> => days.map((n) => ({ date: day(n), values: { open: n } }));
const SERIES: Series<Values>[] = [{ id: 'open', isActive: true, valueAccessor: (d) => d.values.open }];

// Margins of 5 leave a plot of 600, so ten days apart are 600 pixels apart.
const MARGIN = { top: 5, right: 5, bottom: 5, left: 5 };

// ─── Animation frames by hand ─────────────────────────────────────────

let frames: Map<number, FrameRequestCallback>;
let realRequest: typeof requestAnimationFrame;
let realCancel: typeof cancelAnimationFrame;

beforeEach(() => {
    frames = new Map();
    let id = 0;
    realRequest = window.requestAnimationFrame;
    realCancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = (callback) => {
        id += 1;
        frames.set(id, callback);
        return id;
    };
    window.cancelAnimationFrame = (handle) => {
        frames.delete(handle);
    };
});

afterEach(() => {
    window.requestAnimationFrame = realRequest;
    window.cancelAnimationFrame = realCancel;
});

function nextFrame() {
    act(() => {
        const due = [...frames.values()];
        frames.clear();
        due.forEach((callback) => callback(performance.now()));
    });
}

// ─── Charts and pointers ──────────────────────────────────────────────

function Chart({ children, ...props }: Partial<ChartProps<Values>> & { children?: React.ReactNode }) {
    return (
        <TimeSeriesChart<Values>
            data={dataOf(1, 2, 11)}
            series={SERIES}
            margin={MARGIN}
            tooltipContent={(d) => `day ${d.date.getUTCDate()}`}
            {...props}
        >
            {children}
        </TimeSeriesChart>
    );
}

const plotOf = (container: Element, index = 0) =>
    container.querySelectorAll('rect[fill="transparent"]')[index] as SVGRectElement;
const tooltips = (container: Element) =>
    [...container.querySelectorAll('[data-chart-tooltip]')].map((node) => node.textContent);

/** Move to `x` pixels into the plot. The frame that picks is still to come. */
const moveTo = (plot: Element, x: number) => fireEvent.mouseMove(plot, { clientX: MARGIN.left + x, clientY: 50 });

function pointAt(plot: Element, x: number) {
    moveTo(plot, x);
    nextFrame();
}

// ─── Which datum ──────────────────────────────────────────────────────

describe('the nearest date is picked', () => {
    // The plot runs from 1 to 11 April, 60 pixels a day, and has no 3 to 10 April.
    it.each([
        [0, 'day 1'],
        [29, 'day 1'],
        [31, 'day 2'],
        [329, 'day 2'],
        [331, 'day 11'],
        [600, 'day 11'],
    ])('area chart, %p pixels in: %s', (x, expected) => {
        const { container } = render(<Chart />);
        pointAt(plotOf(container), x);
        expect(tooltips(container)).toEqual([expected]);
    });

    it.each([
        [0, 'day 1'],
        [190, 'day 1'],
        [210, 'day 2'],
        [390, 'day 2'],
        [410, 'day 11'],
        [600, 'day 11'],
    ])('bar chart, %p pixels in: %s', (x, expected) => {
        const { container } = render(<Chart type="bar" />);
        pointAt(plotOf(container), x);
        expect(tooltips(container)).toEqual([expected]);
    });

    it('a finger picks like a mouse', () => {
        const { container } = render(<Chart />);
        fireEvent.touchMove(plotOf(container), { changedTouches: [{ clientX: MARGIN.left + 100, clientY: 50 }] });
        nextFrame();
        expect(tooltips(container)).toEqual(['day 2']);
        fireEvent.touchEnd(plotOf(container), { changedTouches: [{ clientX: MARGIN.left + 100, clientY: 50 }] });
        expect(tooltips(container)).toEqual([]);
    });

    it('the line stands at the datum, not at the pointer, with a dot on its value', () => {
        const { container } = render(<Chart />);
        pointAt(plotOf(container), 100);
        const line = container.querySelector('[data-chart-hover-line]');
        expect(line?.parentElement?.getAttribute('transform')).toBe(`translate(${MARGIN.left + 60}, ${MARGIN.top})`);
        expect(container.querySelectorAll('[data-chart-hover-dot]')).toHaveLength(1);
        expect(container.querySelector('[data-chart-hover-band]')).toBeNull();
    });

    it('a bar chart marks the band instead', () => {
        const { container } = render(<Chart type="bar" />);
        pointAt(plotOf(container), 300);
        const band = container.querySelector('[data-chart-hover-band]');
        const x = Number(band?.getAttribute('x'));
        const width = Number(band?.getAttribute('width'));
        expect(x + width / 2).toBeCloseTo(MARGIN.left + 300);
        expect(container.querySelector('[data-chart-hover-line]')).toBeNull();
    });

    it('new data under a resting pointer moves the tooltip along, or closes it', () => {
        const { container, rerender } = render(<Chart />);
        pointAt(plotOf(container), 60);
        const lineAt = () =>
            container.querySelector('[data-chart-hover-line]')?.parentElement?.getAttribute('transform');
        rerender(<Chart data={dataOf(1, 2, 3)} />);
        expect(tooltips(container)).toEqual(['day 2']);
        expect(lineAt()).toBe(`translate(${MARGIN.left + 300}, ${MARGIN.top})`);
        rerender(<Chart data={dataOf(1, 3)} />);
        expect(tooltips(container)).toEqual([]);
    });
});

// ─── How often ────────────────────────────────────────────────────────

describe('at most one update a frame', () => {
    it('several moves in one frame pick once, for the last of them', () => {
        const onHoverDateChange = jest.fn();
        const { container } = render(<Chart onHoverDateChange={onHoverDateChange} />);
        const plot = plotOf(container);
        moveTo(plot, 0);
        moveTo(plot, 60);
        moveTo(plot, 600);
        expect(onHoverDateChange).not.toHaveBeenCalled();
        expect(tooltips(container)).toEqual([]);

        nextFrame();
        expect(onHoverDateChange.mock.calls).toEqual([[day(11)]]);
        expect(tooltips(container)).toEqual(['day 11']);
    });

    it('moving on within the same datum says nothing new', () => {
        const onHoverDateChange = jest.fn();
        const { container } = render(<Chart onHoverDateChange={onHoverDateChange} />);
        pointAt(plotOf(container), 60);
        pointAt(plotOf(container), 65);
        expect(onHoverDateChange).toHaveBeenCalledTimes(1);
    });

    it('a pointer that left before the frame picks nothing', () => {
        const onHoverDateChange = jest.fn();
        const { container } = render(<Chart onHoverDateChange={onHoverDateChange} />);
        moveTo(plotOf(container), 60);
        fireEvent.mouseLeave(plotOf(container));
        nextFrame();
        expect(tooltips(container)).toEqual([]);
        expect(onHoverDateChange).not.toHaveBeenCalledWith(day(2));
    });

    it('a frame still pending when the chart goes is cancelled', () => {
        const onHoverDateChange = jest.fn();
        const { container, unmount } = render(<Chart onHoverDateChange={onHoverDateChange} />);
        moveTo(plotOf(container), 60);
        unmount();
        nextFrame();
        expect(onHoverDateChange).not.toHaveBeenCalled();
    });
});

// ─── After the pointer ────────────────────────────────────────────────

describe('once the pointer has left', () => {
    it('the tooltip closes and null is reported', () => {
        const onHoverDateChange = jest.fn();
        const { container } = render(<Chart onHoverDateChange={onHoverDateChange} />);
        pointAt(plotOf(container), 60);
        fireEvent.mouseLeave(plotOf(container));
        expect(tooltips(container)).toEqual([]);
        expect(onHoverDateChange.mock.calls).toEqual([[day(2)], [null]]);
    });

    it.each([
        ['alone', React.Fragment],
        ['under a sync provider', ChartTooltipSync],
    ])('the default datum comes back (%s)', (_, Around) => {
        const { container } = render(
            <Around>
                <Chart defaultTooltipIndex={0} />
            </Around>,
        );
        expect(tooltips(container)).toEqual(['day 1']);
        pointAt(plotOf(container), 600);
        expect(tooltips(container)).toEqual(['day 11']);
        fireEvent.mouseLeave(plotOf(container));
        expect(tooltips(container)).toEqual(['day 1']);
    });

    it('the latest value has its dot again', () => {
        const { container } = render(
            <Chart>
                <Areas />
            </Chart>,
        );
        const dot = () => container.querySelector('[data-chart-latest-value]')?.getAttribute('visibility');
        expect(dot()).toBe('visible');
        pointAt(plotOf(container), 60);
        expect(dot()).toBe('hidden');
        fireEvent.mouseLeave(plotOf(container));
        expect(dot()).toBe('visible');
    });
});

// ─── Two charts ───────────────────────────────────────────────────────

describe('charts under one ChartTooltipSync', () => {
    it('echo a date both have, and close together', () => {
        const ownReport = jest.fn();
        const echoReport = jest.fn();
        const { container } = render(
            <ChartTooltipSync>
                <Chart onHoverDateChange={ownReport} />
                <Chart type="bar" data={dataOf(2, 3)} onHoverDateChange={echoReport} />
            </ChartTooltipSync>,
        );
        pointAt(plotOf(container), 60);
        expect(tooltips(container)).toEqual(['day 2', 'day 2']);

        // The second chart has no 11 April.
        pointAt(plotOf(container), 600);
        expect(tooltips(container)).toEqual(['day 11']);

        fireEvent.mouseLeave(plotOf(container));
        expect(tooltips(container)).toEqual([]);
        expect(ownReport.mock.calls).toEqual([[day(2)], [day(11)], [null]]);
        // Nobody pointed at the second chart, so it has nothing to report.
        expect(echoReport).not.toHaveBeenCalled();
    });

    it('do not answer the echo with another update', () => {
        const sent = jest.fn();
        const setFromOutside: { current?: (date: Date | null) => void } = {};
        function RecordingSync({ children }: { children: React.ReactNode }) {
            const [tooltipDate, setDate] = React.useState<Date | null>();
            const value = React.useMemo(
                () => ({
                    tooltipDate,
                    setTooltipDate: (date: Date | null) => {
                        sent(date);
                        setDate(date);
                    },
                }),
                [tooltipDate],
            );
            React.useEffect(() => {
                setFromOutside.current = setDate;
            }, []);
            return <ChartTooltipSyncContext.Provider value={value}>{children}</ChartTooltipSyncContext.Provider>;
        }
        const { container } = render(
            <RecordingSync>
                <Chart />
                <Chart />
            </RecordingSync>,
        );
        pointAt(plotOf(container), 60);
        nextFrame();
        expect(tooltips(container)).toEqual(['day 2', 'day 2']);
        expect(sent.mock.calls).toEqual([[day(2)]]);

        // A date from elsewhere, as keyboard navigation sets it: both show it, neither sends.
        act(() => setFromOutside.current?.(day(11)));
        nextFrame();
        expect(tooltips(container)).toEqual(['day 11', 'day 11']);
        expect(sent).toHaveBeenCalledTimes(1);
    });

    it('charts without the provider keep their hover to themselves', () => {
        const { container } = render(
            <>
                <Chart />
                <Chart />
            </>,
        );
        pointAt(plotOf(container, 1), 60);
        expect(tooltips(container)).toEqual(['day 2']);
    });
});

describe('two charts on one page with the same series', () => {
    it.each([
        ['area', Areas],
        ['bar', Bars],
    ] as const)('%s: no id is there twice, and every url(#…) finds its own', (type, Shapes) => {
        const { container } = render(
            <>
                <Chart type={type}>
                    <Shapes />
                    <XAxis showGridLines />
                </Chart>
                <Chart type={type}>
                    <Shapes />
                    <XAxis showGridLines />
                </Chart>
            </>,
        );
        const ids = [...container.querySelectorAll('[id]')].map(({ id }) => id);
        expect(ids.length).toBeGreaterThan(0);
        expect(new Set(ids).size).toBe(ids.length);

        for (const svg of container.querySelectorAll('svg[data-chart="time-series"]')) {
            const used = [...svg.innerHTML.matchAll(/url\(#([^)]+)\)/g)].map(([, id]) => id);
            expect(used.length).toBeGreaterThan(0);
            for (const id of used) expect(svg.querySelector(`[id="${id}"]`)).not.toBeNull();
        }
    });
});

// ─── The shapes, which the hover must leave alone ─────────────────────

describe('area shapes', () => {
    const chartOf = (data: Data<Values>) => (
        <Chart data={data}>
            <Areas />
        </Chart>
    );
    const lineOf = (container: Element) => container.querySelector('path[stroke="currentColor"]') as SVGPathElement;
    /** The heights of a line's points. The plot is 190 high, so its baseline is 190. */
    const heights = (line: SVGPathElement) =>
        (line.getAttribute('d') ?? '').match(/[^MLZ]+/g)?.map((point) => Number(point.split(',')[1]));

    it('rise from the baseline, stay put under a hover, and move over to changed values', async () => {
        const { container, rerender } = render(chartOf(dataOf(1, 2, 11)));
        const line = lineOf(container);
        expect(heights(line)).toEqual([190, 190, 190]);
        await waitFor(() => expect(heights(line)?.[2]).toBeLessThan(40), { timeout: 3000 });

        const drawn = line.getAttribute('d');
        pointAt(plotOf(container), 60);
        expect(lineOf(container)).toBe(line);
        expect(line.getAttribute('d')).toBe(drawn);

        const falling = dataOf(1, 2, 11).map((d, i) => ({ ...d, values: { open: 11 - i * 5 } }));
        rerender(chartOf(falling));
        expect(lineOf(container)).toBe(line);
        await waitFor(() => expect(heights(line)?.[0]).toBeLessThan(40), { timeout: 3000 });
        expect(heights(line)?.[2]).toBeGreaterThan(150);
    });

    it('another date range is another drawing', () => {
        const { container, rerender } = render(chartOf(dataOf(1, 2, 11)));
        const line = lineOf(container);
        rerender(chartOf(dataOf(2, 3, 12)));
        expect(lineOf(container)).not.toBe(line);
    });
});
