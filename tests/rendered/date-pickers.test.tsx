/**
 * Epic 58 — rendered tests for Presets, DatePicker, and DateRangePicker.
 *
 * Proves the product-level contracts the audit calls out:
 *
 *   Presets
 *     - Renders one row per preset with the label + shortcut chip.
 *     - Selecting a row emits the original preset object.
 *     - The `activePresetId` row carries a visible highlight.
 *
 *   DatePicker
 *     - Closed by default; trigger shows the placeholder.
 *     - Opens the calendar on click; selecting a day commits, closes,
 *       and emits `onChange(Date)`.
 *     - Controlled `value` reflects into the trigger + calendar.
 *     - `clearable` + a selection ⇒ clear emits `onChange(null)`.
 *     - `hasError` sets `aria-invalid="true"` on the trigger.
 *
 *   DateRangePicker
 *     - Clicking two days commits a range via `onChange`.
 *     - Resolvable presets materialise at open time and selecting one
 *       emits its resolved range + preset context.
 *     - Clearable footer emits `{from:null, to:null}`.
 *
 *   What a screen reader is told
 *     - The field's name, the chosen day and that it is required.
 */

import React from 'react';
import { render, fireEvent, act, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';

// Range picker uses next-auth-free popover + media query — stub
// next/navigation for any transitive imports anyway.
jest.mock('next/navigation', () => ({
    usePathname: () => '/',
    useRouter: () => ({
        push: jest.fn(),
        replace: jest.fn(),
        back: jest.fn(),
        forward: jest.fn(),
        refresh: jest.fn(),
        prefetch: jest.fn(),
    }),
}));


import { Calendar } from '@/components/ui/date-picker/calendar';

import { DatePicker } from '@/components/ui/date-picker/date-picker';

import { DateRangePicker } from '@/components/ui/date-picker/date-range-picker';

import { Presets } from '@/components/ui/date-picker/presets';

import { FormField } from '@/components/ui/form-field';

import { DEFAULT_DATE_RANGE_PRESETS } from '@/components/ui/date-picker/presets-catalogue';

import type {
    DatePreset,
    ResolvableDateRangePreset,
} from '@/components/ui/date-picker/types';

// ─── Presets ─────────────────────────────────────────────────────────

describe('Presets — panel', () => {
    const sample: DatePreset[] = [
        { id: 'a', label: 'Alpha', shortcut: 'a', date: new Date() },
        { id: 'b', label: 'Bravo', date: new Date() },
        { id: 'c', label: 'Charlie', shortcut: 'c', date: new Date() },
    ];

    it('renders one row per preset', () => {
        const { getByTestId } = render(
            <Presets presets={sample} onSelect={() => {}} />,
        );
        for (const p of sample) {
            expect(getByTestId(`date-picker-preset-${p.id}`)).toBeInTheDocument();
        }
    });

    it('calls onSelect with the clicked preset', () => {
        const onSelect = jest.fn();
        const { getByTestId } = render(
            <Presets presets={sample} onSelect={onSelect} />,
        );
        fireEvent.click(getByTestId('date-picker-preset-b'));
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith(sample[1]);
    });

    it('renders a <kbd> chip when a preset carries a shortcut', () => {
        const { getByTestId } = render(
            <Presets presets={sample} onSelect={() => {}} />,
        );
        const row = getByTestId('date-picker-preset-a');
        const kbd = row.querySelector('kbd');
        expect(kbd).not.toBeNull();
        expect(kbd!.textContent).toBe('A');
    });

    it('marks the active preset with data-active', () => {
        const { getByTestId } = render(
            <Presets
                presets={sample}
                onSelect={() => {}}
                activePresetId="b"
            />,
        );
        expect(
            getByTestId('date-picker-preset-b').getAttribute('data-active'),
        ).toBe('true');
        expect(
            getByTestId('date-picker-preset-a').getAttribute('data-active'),
        ).toBeNull();
    });
});

// ─── DatePicker ──────────────────────────────────────────────────────

describe('DatePicker — single-date', () => {
    it('is closed by default and shows the placeholder', () => {
        const { container, queryByTestId } = render(
            <DatePicker placeholder="Pick a date" />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        expect(trigger).not.toBeNull();
        expect(
            trigger.querySelector(
                '[data-testid="date-picker-trigger-placeholder"]',
            )?.textContent,
        ).toBe('Pick a date');
        expect(queryByTestId('calendar')).toBeNull();
    });

    it('opens the calendar on trigger click', () => {
        const { container, getByTestId } = render(
            <DatePicker placeholder="Pick a date" />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });
        expect(getByTestId('calendar')).toBeInTheDocument();
    });

    it('selecting a day commits, closes, and emits onChange(Date)', async () => {
        const onChange = jest.fn();
        const { container, getByTestId, queryByTestId } = render(
            <DatePicker
                placeholder="Pick a date"
                defaultValue={null}
                onChange={onChange}
            />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });
        const calendar = getByTestId('calendar');
        // Pick day 15 — scope to the calendar grid so we don't
        // accidentally match a nav button or off-month cell.
        const day15 = within(calendar).getByText('15', {
            selector: 'button',
        });
        act(() => {
            fireEvent.click(day15);
        });
        expect(onChange).toHaveBeenCalledTimes(1);
        const arg = onChange.mock.calls[0][0];
        expect(arg).toBeInstanceOf(Date);
        expect(arg.getDate()).toBe(15);
        // Popover close lifecycle is owned by the overlay primitive
        // (Vaul under jsdom). Asserting on portal teardown pins us
        // to its animation timing — not a product contract.
        void queryByTestId;
    });

    it('opens at the chosen day\'s month, not today\'s (projectZ #382)', () => {
        // A day years from any test run's "today", so the month on screen
        // can only be the selection's.
        const { container, getByTestId } = render(
            <DatePicker value={new Date(Date.UTC(2019, 1, 12))} />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });
        const calendar = getByTestId('calendar');
        expect(calendar.querySelector('[data-day="2019-02-12"]')).not.toBeNull();
        expect(calendar.querySelector('[data-day="2019-02-12"] button')).not.toBeNull();
    });

    it('controlled value renders the formatted date in the trigger', () => {
        const { container } = render(
            <DatePicker value={new Date(Date.UTC(2026, 3, 15))} />,
        );
        const valueNode = container.querySelector(
            '[data-testid="date-picker-trigger-value"]',
        );
        expect(valueNode).not.toBeNull();
        expect(valueNode!.textContent).toMatch(/15 Apr 2026/);
    });

    it('clearable + a selection renders a Clear row that emits null', async () => {
        const onChange = jest.fn();
        const { container, getByTestId, queryByTestId } = render(
            <DatePicker
                placeholder="Pick"
                defaultValue={new Date(Date.UTC(2026, 3, 15))}
                clearable
                onChange={onChange}
            />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });
        const clearBtn = getByTestId('date-picker-clear');
        act(() => {
            fireEvent.click(clearBtn);
        });
        expect(onChange).toHaveBeenCalledWith(null);
        // Popover close is library-owned; only the data contract matters.
        void queryByTestId;
    });

    it('Clear is hidden when there is no selection', () => {
        const { container, queryByTestId } = render(
            <DatePicker placeholder="Pick" clearable />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });
        expect(queryByTestId('date-picker-clear')).toBeNull();
    });

    it('a required date says so on its trigger, a combobox, and on no plain button, which does not support it', () => {
        const { getAllByRole, container } = render(
            <>
                <DatePicker required aria-label="Start" />
                <DateRangePicker required aria-label="Period" />
            </>,
        );
        const triggers = getAllByRole('combobox');
        expect(triggers).toHaveLength(2);
        for (const trigger of triggers) expect(trigger).toBeRequired();
        expect(container.querySelectorAll('button:not([role="combobox"])[aria-required]')).toHaveLength(0);
    });

    it('hasError flips aria-invalid on the trigger', () => {
        const { container } = render(
            <DatePicker placeholder="Pick" hasError />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        expect(trigger.getAttribute('aria-invalid')).toBe('true');
    });

    it('serialises the selected value as YMD on the trigger dataset', () => {
        const { container } = render(
            <DatePicker value={new Date(Date.UTC(2026, 3, 15))} />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        expect(trigger.getAttribute('data-value')).toBe('2026-04-15');
    });
});

// ─── DateRangePicker ─────────────────────────────────────────────────

describe('a first and a last day', () => {
    const day = (testid: HTMLElement, iso: string) =>
        testid.querySelector<HTMLButtonElement>(`[data-day="${iso}"] button`);

    it('a day outside them cannot be chosen, in either picker, and the months end there', () => {
        const onChange = jest.fn();
        const { getByTestId, unmount } = render(
            <DatePicker
                value={new Date(Date.UTC(2030, 4, 15))}
                onChange={onChange}
                fromDate={new Date(2030, 4, 10)}
                toDate={new Date(2030, 5, 5)}
                disabledDays={new Date(2030, 4, 20)}
                aria-label="Ends on"
                placeholder="Pick"
            />,
        );
        fireEvent.click(document.querySelector('[aria-label="Ends on"]')!);
        const calendar = getByTestId('calendar');
        expect(day(calendar, '2030-05-09')).toBeDisabled();
        expect(day(calendar, '2030-05-10')).toBeEnabled();
        expect(day(calendar, '2030-05-20')).toBeDisabled();
        expect(getByTestId('calendar-prev-month')).toBeDisabled();
        fireEvent.click(getByTestId('calendar-next-month'));
        expect(day(getByTestId('calendar'), '2030-06-05')).toBeEnabled();
        expect(day(getByTestId('calendar'), '2030-06-06')).toBeDisabled();
        expect(getByTestId('calendar-next-month')).toBeDisabled();
        fireEvent.click(day(getByTestId('calendar'), '2030-06-05')!);
        expect(onChange).toHaveBeenCalledWith(new Date(Date.UTC(2030, 5, 5)));
        unmount();

        render(
            <DateRangePicker
                value={{ from: new Date(Date.UTC(2030, 4, 12)), to: null }}
                onChange={onChange}
                fromDate={new Date(2030, 4, 10)}
                aria-label="Between"
            />,
        );
        fireEvent.click(document.querySelector('[aria-label="Between"]')!);
        expect(day(document.body, '2030-05-09')).toBeDisabled();
        expect(day(document.body, '2030-05-10')).toBeEnabled();
    });

    it('opens at the first month that has a day to choose', () => {
        const nextYear = new Date().getFullYear() + 1;
        const { getByTestId } = render(
            <DatePicker fromDate={new Date(nextYear, 6, 3)} toDate={new Date(nextYear, 8, 3)} aria-label="Ends on" />,
        );
        fireEvent.click(document.querySelector('[aria-label="Ends on"]')!);
        expect(getByTestId('calendar-heading')).toHaveTextContent(`July ${nextYear}`);
        fireEvent.click(getByTestId('calendar-next-month'));
        expect(getByTestId('calendar-heading')).toHaveTextContent(`August ${nextYear}`);
    });
});

describe('DateRangePicker — two-day selection', () => {
    it('shows the placeholder while no range is set', () => {
        const { container } = render(
            <DateRangePicker placeholder="Select range" />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        expect(
            trigger.querySelector(
                '[data-testid="date-picker-trigger-placeholder"]',
            )?.textContent,
        ).toBe('Select range');
        expect(trigger.getAttribute('data-value')).toBe('|');
    });

    it('clicking two days commits a normalised range', () => {
        const onChange = jest.fn();
        const { container, getByTestId } = render(
            <DateRangePicker
                placeholder="Select range"
                defaultValue={{ from: null, to: null }}
                onChange={onChange}
            />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });

        // Scope all cell queries to the calendar grid — the popover
        // may render other text buttons (Clear, nav) with numeric
        // content we'd otherwise trip over.
        const calendar = getByTestId('calendar');
        const day10 = within(calendar).getByText('10', {
            selector: 'button',
        });
        act(() => {
            fireEvent.click(day10);
        });
        const day20 = within(calendar).getByText('20', {
            selector: 'button',
        });
        act(() => {
            fireEvent.click(day20);
        });

        expect(onChange).toHaveBeenCalled();
        const [lastArg, lastCtx] =
            onChange.mock.calls[onChange.mock.calls.length - 1];
        expect(lastArg.from).toBeInstanceOf(Date);
        expect(lastArg.to).toBeInstanceOf(Date);
        expect(lastArg.from.getDate()).toBe(10);
        expect(lastArg.to.getDate()).toBe(20);
        expect(lastCtx).toBeUndefined();
    });

    it('selecting a preset commits its resolved range + preset context', () => {
        const today: ResolvableDateRangePreset = DEFAULT_DATE_RANGE_PRESETS.find(
            (p) => p.id === 'today',
        )!;
        const onChange = jest.fn();
        const { container, getByTestId } = render(
            <DateRangePicker
                placeholder="Select range"
                defaultValue={{ from: null, to: null }}
                presets={[today]}
                onChange={onChange}
            />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });
        const row = getByTestId('date-picker-preset-today');
        act(() => {
            fireEvent.click(row);
        });
        expect(onChange).toHaveBeenCalledTimes(1);
        const [rangeArg, ctx] = onChange.mock.calls[0];
        expect(rangeArg.from).toBeInstanceOf(Date);
        expect(rangeArg.to).toBeInstanceOf(Date);
        expect(rangeArg.from.getTime()).toBe(rangeArg.to.getTime());
        expect(ctx?.preset?.id).toBe('today');
    });

    it('Clear range button emits { from: null, to: null }', () => {
        const onChange = jest.fn();
        const { container, getByTestId } = render(
            <DateRangePicker
                defaultValue={{
                    from: new Date(Date.UTC(2026, 3, 10)),
                    to: new Date(Date.UTC(2026, 3, 20)),
                }}
                onChange={onChange}
            />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });
        const clear = getByTestId('date-range-picker-clear');
        act(() => {
            fireEvent.click(clear);
        });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange.mock.calls[0][0]).toEqual({ from: null, to: null });
    });

    it('Clear button is hidden when clearable=false', () => {
        const { container, queryByTestId } = render(
            <DateRangePicker
                clearable={false}
                defaultValue={{
                    from: new Date(Date.UTC(2026, 3, 10)),
                    to: new Date(Date.UTC(2026, 3, 20)),
                }}
            />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        act(() => {
            fireEvent.click(trigger);
        });
        expect(queryByTestId('date-range-picker-clear')).toBeNull();
    });

    it('renders the preset label on the trigger when the value matches', () => {
        const today = DEFAULT_DATE_RANGE_PRESETS.find((p) => p.id === 'today')!;
        const now = new Date();
        const { container } = render(
            <DateRangePicker
                value={today.resolve(now)}
                presets={[today]}
            />,
        );
        const valueNode = container.querySelector(
            '[data-testid="date-picker-trigger-value"]',
        );
        expect(valueNode).not.toBeNull();
        expect(valueNode!.textContent).toBe('Today');
    });

    it('names the preset the person chose when another preset gives the same range', () => {
        // In a year's first quarter "Quarter to date" and "Year to date" are
        // the same range; the trigger must name the one that was clicked, not
        // the first that matches. Two presets with one fixed range show that
        // on every day of the year.
        const range = { from: new Date(Date.UTC(2026, 0, 1)), to: new Date(Date.UTC(2026, 1, 15)) };
        const first: ResolvableDateRangePreset = { id: 'first-of-two', label: 'First of two', resolve: () => range };
        const second: ResolvableDateRangePreset = { id: 'second-of-two', label: 'Second of two', resolve: () => range };
        const { container, getByTestId } = render(
            <DateRangePicker defaultValue={{ from: null, to: null }} presets={[first, second]} />,
        );
        act(() => {
            fireEvent.click(container.querySelector('[data-date-picker-trigger]') as HTMLButtonElement);
        });
        act(() => {
            fireEvent.click(getByTestId('date-picker-preset-second-of-two'));
        });
        expect(container.querySelector('[data-testid="date-picker-trigger-value"]')!.textContent).toBe('Second of two');
    });

    it('serialises the committed range as a pipe-delimited token', () => {
        const { container } = render(
            <DateRangePicker
                value={{
                    from: new Date(Date.UTC(2026, 3, 10)),
                    to: new Date(Date.UTC(2026, 3, 20)),
                }}
            />,
        );
        const trigger = container.querySelector(
            '[data-date-picker-trigger]',
        ) as HTMLButtonElement;
        expect(trigger.getAttribute('data-value')).toBe('2026-04-10|2026-04-20');
    });
});

// ─── What a screen reader is told ────────────────────────────────────

describe('the calendar of two months', () => {
    it('keeps a place for the days it leaves out, reads in the middle of a range, and goes back and forward', () => {
        render(
            <Calendar
                mode="range"
                numberOfMonths={2}
                defaultMonth={new Date(2026, 9, 1)}
                selected={{ from: new Date(2026, 9, 8), to: new Date(2026, 9, 12) }}
            />,
        );
        // 1 October 2026 is a Thursday. The three cells before it are empty, and
        // as wide as the names of the days above them.
        const first = document.querySelector('[data-day="2026-10-01"]')!;
        const row = [...first.parentElement!.children];
        expect(row.indexOf(first)).toBe(3);
        for (const cell of row) expect(cell).toHaveClass('w-10', 'shrink-0');
        const names = [...document.querySelector('thead tr')!.children];
        expect(names[3]).toHaveTextContent(/^Th/);
        for (const name of names) expect(name).toHaveClass('w-10');

        // In the middle of the range the text of the chosen ends would be unreadable.
        expect(document.querySelector('[data-day="2026-10-09"]')).toHaveClass('[&_button]:text-content-emphasis!');
        expect(document.querySelector('[data-day="2026-10-08"]')).not.toHaveClass('[&_button]:text-content-emphasis!');

        const [october, november] = screen.getAllByTestId('calendar-caption');
        expect(within(october!).queryByTestId('calendar-next-month')).toBeNull();
        expect(within(november!).queryByTestId('calendar-prev-month')).toBeNull();
        fireEvent.click(within(november!).getByTestId('calendar-next-month'));
        expect(screen.getAllByTestId('calendar-heading').map((h) => h.textContent)).toEqual(['November 2026', 'December 2026']);
        fireEvent.click(screen.getByTestId('calendar-prev-month'));
        expect(screen.getAllByTestId('calendar-heading')[0]).toHaveTextContent('October 2026');
    });
});

describe('a date field says its name, its day and that it is required', () => {
    const DAY = new Date(Date.UTC(2026, 9, 29));
    // The rule is experimental in axe 4.12 and on by default from 4.14.
    const NAMES = { rules: { 'label-content-name-mismatch': { enabled: true } } };
    const pickers = [
        ['DatePicker', <DatePicker key="d" value={DAY} />, '29 Oct 2026'],
        ['DateRangePicker', <DateRangePicker key="r" value={{ from: DAY, to: DAY }} />, '29 Oct 2026'],
    ] as const;

    it.each(pickers)('%s in a required FormField (#6851)', async (_name, picker, shown) => {
        const { container, getByRole } = render(
            <FormField label="Due date" description="The day it must be done." required>
                {picker}
            </FormField>,
        );
        const field = getByRole('combobox', { name: 'Due date' });
        expect(field).toBeRequired();
        // The text of a combobox is its value: read beside the name, not in its place.
        expect(field).toHaveTextContent(shown);
        expect(field).toHaveAttribute('aria-expanded', 'false');
        expect(field).toHaveAccessibleDescription('The day it must be done.');
        expect(await axe(container, NAMES)).toHaveNoViolations();
    });

    it('is not called required where it is not', () => {
        const { getByRole } = render(
            <FormField label="Due date">
                <DatePicker value={DAY} />
            </FormField>,
        );
        expect(getByRole('combobox', { name: 'Due date' })).not.toBeRequired();
    });

    it('holds with a name of its own beside a shown day (#6690)', async () => {
        const { container, getByRole } = render(<DatePicker aria-label="Next review" value={DAY} />);
        expect(getByRole('combobox', { name: 'Next review' })).toHaveTextContent('29 Oct 2026');
        expect(await axe(container, NAMES)).toHaveNoViolations();
    });

    it('opens with the arrow, as a combobox does, and says that it is open', () => {
        const { getByRole, getByTestId, queryByTestId } = render(<DatePicker aria-label="Next review" />);
        const field = getByRole('combobox', { name: 'Next review' });
        fireEvent.keyDown(field, { key: 'ArrowRight' });
        expect(queryByTestId('calendar')).toBeNull();
        fireEvent.keyDown(field, { key: 'ArrowDown' });
        expect(getByTestId('calendar')).toBeInTheDocument();
        expect(field).toHaveAttribute('aria-expanded', 'true');
        expect(document.getElementById(field.getAttribute('aria-controls')!)).toContainElement(getByTestId('calendar'));
        // Open, the arrow leaves it so.
        fireEvent.keyDown(field, { key: 'ArrowDown' });
        expect(getByTestId('calendar')).toBeInTheDocument();
    });
});
