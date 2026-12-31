/**
 * `FilterList`, the pills of the filters that are on: what a pill says, how
 * its value is changed, and what takes it away. The number of values is in
 * `filter-list-several-values.test.tsx`, the phone in
 * `filter-toolbar-phone-layout.test.tsx`.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { Circle } from 'lucide-react';

import { FilterList, type FilterListProps } from '@/components/ui/filter/filter-list';
import type { ActiveFilterInput, Filter } from '@/components/ui/filter/types';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';

const status: Filter = {
    key: 'status',
    icon: Circle,
    label: 'Status',
    multiple: true,
    options: [
        { value: 'OPEN', label: 'Open' },
        { value: 'CLOSED', label: 'Closed', keywords: ['done'] },
        { value: 'ACCEPTED', label: 'Accepted' },
    ],
};
const owner: Filter = {
    key: 'owner',
    icon: Circle,
    label: 'Owner',
    options: [
        { value: 'u1', label: 'Ann Ash — ann@acme.test', displayLabel: 'Ann Ash' },
        { value: 'u2', label: 'Boris Birch' },
    ],
};
const cell: Filter = { key: 'cell', icon: Circle, label: 'Cell', options: null };
const score: Filter = { key: 'score', icon: Circle, label: 'Score', type: 'range', options: null };

const onSelect = jest.fn();
const onRemove = jest.fn();
const onRemoveFilter = jest.fn();
const onRemoveAll = jest.fn();

const realMatchMedia = window.matchMedia;
beforeEach(() => {
    jest.clearAllMocks();
    // A desktop: a pill opens a popover there, and not a sheet.
    window.matchMedia = ((query: string) => ({
        matches: query.includes('min-width'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
    window.matchMedia = realMatchMedia;
});

function list(filter: Filter, active: ActiveFilterInput[], props: Partial<FilterListProps> = {}) {
    return (
        <FilterList
            filters={[filter]}
            activeFilters={active}
            onSelect={onSelect}
            onRemove={onRemove}
            onRemoveFilter={onRemoveFilter}
            onRemoveAll={onRemoveAll}
            {...props}
        />
    );
}

const pill = (key: string) => screen.getByTestId(`filter-pill-${key}`);
const valueOf = (key: string) => within(pill(key)).getAllByRole('button')[0];
const names = () => screen.getAllByRole('option').map((row) => row.textContent);

describe('FilterList: what a pill says', () => {
    it('the name of the value, in the short form where the option has one', () => {
        const { rerender } = render(list(owner, [{ key: 'owner', value: 'u1' }]));
        expect(pill('owner')).toHaveTextContent(/^OwnerisAnn Ash$/);
        rerender(list(owner, [{ key: 'owner', value: 'U2' }]));
        expect(valueOf('owner')).toHaveTextContent(/^Boris Birch$/);
        // Options that came without this one: the value as it is stored.
        rerender(list(owner, [{ key: 'owner', value: 'gone' }]));
        expect(valueOf('owner')).toHaveTextContent(/^gone$/);
    });

    it('cuts a long name', () => {
        render(list({ ...owner, options: [] }, [{ key: 'owner', value: 'x'.repeat(60) }]));
        expect(valueOf('owner').textContent?.length).toBeLessThanOrEqual(33);
        expect(valueOf('owner')).toHaveTextContent(/^x+(…|\.\.\.)$/);
    });

    it('waits a moment for options, and then says the value itself', () => {
        jest.useFakeTimers();
        try {
            render(list(cell, [{ key: 'cell', value: 'L2xI6' }]));
            expect(valueOf('cell')).toHaveTextContent('Loading…');
            act(() => jest.advanceTimersByTime(1000));
            expect(valueOf('cell')).toHaveTextContent(/^L2xI6$/);
            expect(valueOf('cell')).toBeDisabled();
        } finally {
            jest.useRealTimers();
        }
    });

    it('asks the filter for a name it has no option for, and does not wait then', () => {
        const getOptionLabel = (value: unknown) => `Likelihood and impact ${value}`;
        render(list({ ...cell, getOptionLabel }, [{ key: 'cell', value: 'L2' }]));
        expect(valueOf('cell')).toHaveTextContent(/^Likelihood and impact L2$/);
    });

    it('both ends of a range', () => {
        const { rerender } = render(list(score, [{ key: 'score', value: '5|20' }]));
        expect(valueOf('score')).toHaveTextContent(/^5 – 20$/);
        rerender(list(score, [{ key: 'score', value: '|20' }]));
        expect(valueOf('score')).toHaveTextContent(/^No min – 20$/);
        rerender(list({ ...score, formatRangeBound: (bound) => `${bound} pts` }, [{ key: 'score', value: '5|' }]));
        expect(valueOf('score')).toHaveTextContent(/^5 pts – No max$/);
        rerender(list({ ...score, formatRangePillLabel: (token) => `Band ${token}` }, [{ key: 'score', value: '5|9' }]));
        expect(valueOf('score')).toHaveTextContent(/^Band 5\|9$/);
    });

    it('"is", as text: there is nothing to switch', () => {
        render(list(status, [{ key: 'status', operator: 'IS_ONE_OF', values: ['OPEN'] }]));
        expect(within(pill('status')).getByText('is')).toBeInTheDocument();
        // The value, and the button that removes the filter.
        expect(within(pill('status')).getAllByRole('button')).toHaveLength(2);
        expect(screen.queryByText('is not')).toBeNull();
    });

    it('nothing for a filter the page does not have, which it reports', () => {
        const report = jest.spyOn(console, 'error').mockImplementation(() => {});
        render(list(owner, [{ key: 'colour', value: 'red' }]));
        expect(document.querySelector('[data-testid^="filter-pill-"]')).toBeNull();
        expect(screen.queryByTestId('filter-list-clear')).toBeNull();
        expect(report).toHaveBeenCalledWith(expect.stringContaining('colour'));
        report.mockRestore();
    });
});

describe('FilterList: changing a value', () => {
    it('lists what was on first, and keeps that order while the menu is open', async () => {
        const user = userEvent.setup();
        const { rerender } = render(list(status, [{ key: 'status', operator: 'IS_ONE_OF', values: ['ACCEPTED'] }]));
        await user.click(valueOf('status'));
        const menu = await screen.findByRole('dialog', { name: 'Status' });
        expect(names()).toEqual(['Accepted', 'Open', 'Closed']);
        expect(menu.querySelectorAll('[data-menu-line]')).toHaveLength(1);

        await user.click(screen.getByRole('option', { name: 'Closed' }));
        expect(onSelect.mock.calls).toEqual([['status', 'CLOSED']]);
        rerender(list(status, [{ key: 'status', operator: 'IS_ONE_OF', values: ['ACCEPTED', 'CLOSED'] }]));
        expect(names()).toEqual(['Accepted', 'Open', 'Closed']);
        expect(screen.getByRole('option', { name: 'Closed' })).toHaveAttribute('aria-checked', 'true');

        await user.click(screen.getByRole('option', { name: 'Accepted' }));
        expect(onRemove.mock.calls).toEqual([['status', 'ACCEPTED']]);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('finds an option by its other words, and says when there is none', async () => {
        const user = userEvent.setup();
        render(list(status, [{ key: 'status', operator: 'IS_ONE_OF', values: ['OPEN'] }]));
        await user.click(valueOf('status'));
        const box = await screen.findByRole('combobox');
        await user.type(box, 'done');
        expect(names()).toEqual(['Closed']);
        await user.type(box, 'zzz');
        expect(screen.getByText('No results')).toBeInTheDocument();
    });

    it('Escape closes the menu and leaves the filters alone', async () => {
        const user = userEvent.setup();
        render(list(owner, [{ key: 'owner', value: 'u1' }]), { wrapper: KeyboardShortcutProvider });
        await user.click(valueOf('owner'));
        await screen.findByRole('dialog', { name: 'Owner' });
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(onRemoveAll).not.toHaveBeenCalled();
    });

    it('a range: applies a new one, and Clear or two empty boxes remove the filter', async () => {
        const user = userEvent.setup();
        render(list(score, [{ key: 'score', value: '5|20' }]));
        await user.click(valueOf('score'));
        const min = await screen.findByRole('textbox', { name: 'Minimum value' });
        await user.clear(min);
        await user.keyboard('7{Enter}');
        expect(onSelect.mock.calls).toEqual([['score', '7|20']]);

        await user.click(screen.getByRole('button', { name: 'Clear' }));
        expect(onRemoveFilter.mock.calls).toEqual([['score']]);
        fireEvent.change(min, { target: { value: '' } });
        fireEvent.change(screen.getByRole('textbox', { name: 'Maximum value' }), { target: { value: '' } });
        fireEvent.keyDown(min, { key: 'Enter' });
        expect(onRemoveFilter).toHaveBeenCalledTimes(2);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('has no accessibility fault, closed or open', async () => {
        const user = userEvent.setup();
        const { container } = render(list(owner, [{ key: 'owner', value: 'u1' }]));
        expect(await axe(container)).toHaveNoViolations();
        await user.click(valueOf('owner'));
        expect(await axe(await screen.findByRole('dialog'))).toHaveNoViolations();
    });
});

describe('FilterList: taking filters away', () => {
    const two: ActiveFilterInput[] = [{ key: 'status', operator: 'IS_ONE_OF', values: ['OPEN', 'CLOSED'] }];

    it('removes a filter at once, or value by value where the page knows no other way', () => {
        const { rerender } = render(list(status, two));
        fireEvent.click(screen.getByRole('button', { name: 'Remove the Status filter' }));
        expect(onRemoveFilter.mock.calls).toEqual([['status']]);
        expect(onRemove).not.toHaveBeenCalled();

        rerender(list(status, two, { onRemoveFilter: undefined }));
        fireEvent.click(screen.getByRole('button', { name: 'Remove the Status filter' }));
        expect(onRemove.mock.calls).toEqual([['status', 'OPEN'], ['status', 'CLOSED']]);
    });

    it('Escape on the page clears the filters, and does nothing while there is none', () => {
        const { rerender } = render(list(status, []), { wrapper: KeyboardShortcutProvider });
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(onRemoveAll).not.toHaveBeenCalled();
        rerender(list(status, two));
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(onRemoveAll).toHaveBeenCalledTimes(1);
    });

    it('Escape takes a search away that no filter stands beside', () => {
        render(<FilterList filters={[status]} activeFilters={[]} onRemove={onRemove} onRemoveAll={onRemoveAll} hasSearch />, { wrapper: KeyboardShortcutProvider });
        // Only what can be seen as a filter has a button.
        expect(screen.queryByTestId('filter-list-clear')).toBeNull();
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(onRemoveAll).toHaveBeenCalledTimes(1);
    });

    it('the clear button shows where the keyboard focus is', () => {
        render(list(status, two));
        const clear = screen.getByTestId('filter-list-clear');
        expect(clear).toHaveClass('focus-visible:ring-2');
        fireEvent.click(clear);
        expect(onRemoveAll.mock.calls).toEqual([[]]);
    });
});
