/**
 * `FilterSelect`, the picker of a filter bar: its two levels, what a choice
 * does, and the keys. What the page does with the answers is in the
 * `filter-toolbar-*` tests.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { Circle } from 'lucide-react';
import * as React from 'react';

import { FilterSelect, type FilterSelectProps } from '@/components/ui/filter/filter-select';
import type { Filter } from '@/components/ui/filter/types';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';

const status: Filter = {
    key: 'status',
    icon: Circle,
    label: 'Status',
    multiple: true,
    options: [
        { value: 'OPEN', label: 'Open', right: 12 },
        { value: 'CLOSED', label: 'Closed', keywords: ['done'] },
    ],
};
const owner: Filter = {
    key: 'owner',
    icon: Circle,
    label: 'Owner',
    options: [
        { value: 'u1', label: 'Ann', right: 4 },
        { value: 'u2', label: 'Boris', right: 5 },
    ],
};
const score: Filter = { key: 'score', icon: Circle, label: 'Score', type: 'range', options: null };
const tag: Filter = { key: 'tag', icon: Circle, label: 'Tag', options: [] };

const onSelect = jest.fn();
const onRemove = jest.fn();
const onRemoveFilter = jest.fn();

const realMatchMedia = window.matchMedia;
beforeEach(() => {
    jest.clearAllMocks();
    // A desktop: the picker is a popover there, and not a sheet.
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

function show(props: Partial<FilterSelectProps> = {}) {
    return render(
        <FilterSelect
            filters={[status, owner, score, tag]}
            onSelect={onSelect}
            onRemove={onRemove}
            onRemoveFilter={onRemoveFilter}
            {...props}
        />,
    );
}

const trigger = () => document.querySelector<HTMLElement>('[data-filter-trigger]') as HTMLElement;
const names = () => screen.getAllByRole('option').map((row) => row.textContent);

/** Opens the picker, and a filter in it. */
async function open(filter?: string) {
    const user = userEvent.setup();
    await user.click(trigger());
    const box = await screen.findByRole('combobox');
    if (filter === undefined) return { user, box };
    await user.click(screen.getByRole('option', { name: filter }));
    return { user, box: filter === 'Score' ? box : await screen.findByRole('combobox', { name: `${filter}…` }) };
}

describe('FilterSelect: the first level', () => {
    it('lists the filters, and narrows them by what is typed', async () => {
        show();
        const { user, box } = await open();
        expect(screen.getByRole('dialog', { name: 'Filter' })).toBeInTheDocument();
        expect(box).toHaveAttribute('placeholder', 'Filter…');
        expect(screen.getByRole('listbox', { name: 'Filter' })).toBeInTheDocument();
        expect(names()).toEqual(['Status', 'Owner', 'Score', 'Tag']);

        await user.type(box, 'own');
        expect(names()).toEqual(['Owner']);
        await user.type(box, 'zzz');
        expect(screen.queryAllByRole('option')).toEqual([]);
        expect(screen.getByText('No results')).toBeInTheDocument();
    });

    it('leaves out a filter that only the page itself turns on', async () => {
        show({ filters: [status, { ...owner, offered: false }] });
        await open();
        expect(names()).toEqual(['Status']);
    });

    it('draws a line after a filter that asks for one', async () => {
        show({ filters: [{ ...status, separatorAfter: true }, owner] });
        await open();
        const list = screen.getByRole('listbox');
        const row = within(list).getByRole('option', { name: 'Status' });
        expect(row.nextElementSibling).toHaveAttribute('data-menu-line');
        expect(list.querySelectorAll('[data-menu-line]')).toHaveLength(1);
    });

    it('counts the filters that are on, and hints at the key while there is none', () => {
        const { rerender } = show();
        expect(trigger()).toHaveTextContent('FilterF');
        expect(trigger().firstElementChild).toHaveClass('lucide-list-filter');
        const active = [
            { key: 'status', operator: 'IS_ONE_OF' as const, values: ['OPEN', 'CLOSED'] },
            { key: 'owner', operator: 'IS' as const, values: ['u1'] },
        ];
        const props = { filters: [status, owner], onSelect, onRemove, activeFilters: active };
        rerender(<FilterSelect {...props} />);
        expect(trigger()).toHaveTextContent(/^Filter2$/);
        // A search of the page counts too.
        rerender(<FilterSelect {...props} searchValue="iso" />);
        expect(trigger()).toHaveTextContent(/^Filter3$/);
    });

    it('opens on F while the focus is in its region, and nowhere else', async () => {
        function Page() {
            const region = React.useRef<HTMLDivElement>(null);
            return (
                <>
                    <button type="button">Elsewhere</button>
                    <div ref={region}>
                        <FilterSelect filters={[status]} onSelect={onSelect} onRemove={onRemove} hostRef={region} />
                    </div>
                </>
            );
        }
        render(<Page />, { wrapper: KeyboardShortcutProvider });
        const user = userEvent.setup();
        screen.getByRole('button', { name: 'Elsewhere' }).focus();
        await user.keyboard('f');
        expect(screen.queryByRole('dialog')).toBeNull();

        trigger().focus();
        await user.keyboard('f');
        expect(await screen.findByRole('dialog', { name: 'Filter' })).toBeInTheDocument();
    });

    it('has no accessibility fault, closed or open', async () => {
        const { baseElement } = show({ activeFilters: [{ key: 'owner', value: 'u1' }] });
        expect(await axe(baseElement)).toHaveNoViolations();
        await open('Owner');
        expect(await axe(screen.getByRole('dialog'))).toHaveNoViolations();
    });
});

describe('FilterSelect: the options of a filter', () => {
    it('one value: applies it and closes', async () => {
        show();
        const { user } = await open('Owner');
        await user.click(screen.getByRole('option', { name: /Boris/ }));
        expect(onSelect.mock.calls).toEqual([['owner', 'u2']]);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('one value: a tick stands in for the number of the one that is on, and a click takes it off', async () => {
        show({ activeFilters: [{ key: 'owner', value: 'u1' }] });
        const { user } = await open('Owner');
        expect(names()).toEqual(['Ann', 'Boris5']);
        expect(screen.getByRole('option', { name: 'Ann' })).toHaveAttribute('aria-checked', 'true');
        await user.click(screen.getByRole('option', { name: 'Ann' }));
        expect(onRemove.mock.calls).toEqual([['owner', 'u1']]);
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('several values: stays open, with the focus in the box', async () => {
        show({ activeFilters: [{ key: 'status', operator: 'IS_ONE_OF', values: ['OPEN'] }] });
        const { user, box } = await open('Status');
        expect(screen.getByRole('listbox', { name: 'Status' })).toBeInTheDocument();
        await user.click(screen.getByRole('option', { name: 'Closed' }));
        await user.click(screen.getByRole('option', { name: /Open/ }));
        expect(onSelect.mock.calls).toEqual([['status', 'CLOSED']]);
        expect(onRemove.mock.calls).toEqual([['status', 'OPEN']]);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(box).toHaveFocus();
    });

    it('is found by its name, its value and its other words, and the search stays here', async () => {
        const onSearchChange = jest.fn();
        show({ searchPlaceholder: 'Search risks…', onSearchChange });
        const { user, box } = await open('Status');
        await user.type(box, 'done');
        expect(names()).toEqual(['Closed']);
        await user.clear(box);
        await user.type(box, 'nothing');
        expect(screen.getByText('No results')).toBeInTheDocument();
        await user.keyboard('{Enter}');
        expect(onSelect).not.toHaveBeenCalled();
        expect(onSearchChange).not.toHaveBeenCalled();
    });

    it('shows every option of a filter that is searched elsewhere', async () => {
        show({ filters: [{ ...owner, shouldFilter: false }] });
        const { user, box } = await open('Owner');
        await user.type(box, 'zzz');
        expect(names()).toEqual(['Ann4', 'Boris5']);
    });

    it('waits for options in the room the list had, and then shows them', async () => {
        const width = jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240);
        const height = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(170);
        try {
            const props = { onSelect, onRemove };
            const { rerender } = render(<FilterSelect {...props} filters={[{ ...owner, options: null }]} />);
            await open('Owner');
            const waiting = screen.getByText('Loading…').parentElement;
            expect(waiting).toHaveStyle({ width: '240px', height: '170px' });
            rerender(<FilterSelect {...props} filters={[owner]} />);
            expect(names()).toEqual(['Ann4', 'Boris5']);
            expect(screen.queryByText('Loading…')).toBeNull();
        } finally {
            width.mockRestore();
            height.mockRestore();
        }
    });

    it('takes the typed text where there are no options to offer', async () => {
        show();
        const { user, box } = await open('Tag');
        expect(screen.getByText('Start typing to search…')).toBeInTheDocument();
        await user.type(box, ' audit ');
        expect(names()).toEqual(['audit']);
        await user.keyboard('{Enter}');
        expect(onSelect.mock.calls).toEqual([['tag', 'audit']]);
    });
});

describe('FilterSelect: a range', () => {
    it('hands the range on, and offers Clear only while there is one', async () => {
        show();
        const { user } = await open('Score');
        expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
        await user.type(screen.getByRole('textbox', { name: 'Minimum value' }), '5{Enter}');
        expect(onSelect.mock.calls).toEqual([['score', '5|']]);
    });

    it.each([
        ['the whole filter, where the page can do that', onRemoveFilter, [['score']]],
        ['else the range it has', undefined, [['score', '5|20']]],
    ])('Clear and two empty boxes remove %s', async (_, removeFilter, expected) => {
        show({ activeFilters: [{ key: 'score', value: '5|20' }], onRemoveFilter: removeFilter });
        const { user } = await open('Score');
        const removed = removeFilter ?? onRemove;
        await user.click(screen.getByRole('button', { name: 'Clear' }));
        expect(removed.mock.calls).toEqual(expected);

        removed.mockClear();
        fireEvent.change(screen.getByRole('textbox', { name: 'Minimum value' }), { target: { value: '' } });
        fireEvent.change(screen.getByRole('textbox', { name: 'Maximum value' }), { target: { value: '' } });
        fireEvent.keyDown(screen.getByRole('textbox', { name: 'Maximum value' }), { key: 'Enter' });
        expect(removed.mock.calls).toEqual(expected);
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('Escape goes back from half a range, and closes on a whole one', async () => {
        const { unmount } = show({ activeFilters: [{ key: 'score', value: '5|' }] });
        const half = await open('Score');
        await half.user.keyboard('{Escape}');
        expect(await screen.findByRole('option', { name: 'Score' })).toBeInTheDocument();
        unmount();

        show({ activeFilters: [{ key: 'score', value: '5|20' }] });
        const whole = await open('Score');
        await whole.user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('a click outside applies what a box holds', async () => {
        show();
        const { user } = await open('Score');
        await user.type(screen.getByRole('textbox', { name: 'Minimum value' }), '7');
        expect(onSelect).not.toHaveBeenCalled();
        await user.click(document.body);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(onSelect.mock.calls).toEqual([['score', '7|']]);
    });
});

describe('FilterSelect: going back', () => {
    it.each(['{Escape}', '{Backspace}', '{Delete}'])('%s leaves the options, then the picker', async (key) => {
        const page = jest.fn();
        window.addEventListener('keydown', page);
        show();
        const { user } = await open('Owner');
        await user.keyboard(key);
        const first = await screen.findByRole('combobox', { name: 'Filter…' });
        expect(first).toHaveFocus();
        await user.keyboard(key);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        window.removeEventListener('keydown', page);
        // Used up here: the same press must not clear the page's filters.
        expect(page.mock.calls.every(([event]) => event.defaultPrevented)).toBe(true);
    });

    it('Backspace deletes text first, and held down it stops at the empty box', async () => {
        show();
        const { user, box } = await open('Owner');
        await user.type(box, 'a{Backspace}');
        expect(box).toBeInTheDocument();
        fireEvent.keyDown(box, { key: 'Backspace', repeat: true });
        expect(box).toBeInTheDocument();
        fireEvent.keyDown(box, { key: 'Backspace' });
        expect(await screen.findByRole('combobox', { name: 'Filter…' })).toBeInTheDocument();
    });

    it('opens at the first level again', async () => {
        show();
        const { user } = await open('Owner');
        await user.click(document.body);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await open();
        expect(names()).toEqual(['Status', 'Owner', 'Score', 'Tag']);
    });
});

describe('FilterSelect: the search of the page', () => {
    const onSearchChange = jest.fn();
    const onSearchCommit = jest.fn();
    const search = { searchPlaceholder: 'Search risks…', searchId: 'risk-search', onSearchChange, onSearchCommit };

    it('keeps all filters listed, and reports each change once', async () => {
        show({ ...search, searchValue: 'is' });
        const { user, box } = await open();
        expect(box).toHaveValue('is');
        expect(document.getElementById('risk-search')).toContainElement(box);
        expect(onSearchChange).not.toHaveBeenCalled();

        await user.type(box, 'o');
        expect(box).toHaveValue('iso');
        expect(onSearchChange.mock.calls).toEqual([['iso']]);
        for (const name of ['Status', 'Owner', 'Score', 'Tag']) {
            expect(screen.getByRole('option', { name })).toBeInTheDocument();
        }
    });

    it('Enter after typing ends the search, and does not open the first filter', async () => {
        show(search);
        const { user, box } = await open();
        await user.type(box, 'iso{Enter}');
        expect(onSearchCommit).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(screen.queryByRole('combobox', { name: 'Status…' })).toBeNull();
    });

    it('Enter still picks a filter that the arrows went to', async () => {
        show(search);
        const { user, box } = await open();
        await user.type(box, 'iso{ArrowDown}{ArrowDown}{Enter}');
        expect(await screen.findByRole('combobox', { name: 'Owner…' })).toBeInTheDocument();
        expect(onSearchCommit).not.toHaveBeenCalled();
    });

    it('keeps text that the page has not taken yet, and follows a change from outside', async () => {
        const props = { filters: [status], onSelect, onRemove, ...search };
        const { rerender } = render(<FilterSelect {...props} searchValue="" />);
        const { user, box } = await open();
        await user.type(box, 'iso');
        await user.click(document.body);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect((await open()).box).toHaveValue('iso');

        rerender(<FilterSelect {...props} searchValue="iso" />);
        rerender(<FilterSelect {...props} searchValue="" />);
        await act(async () => {});
        expect(screen.getByRole('combobox')).toHaveValue('');
    });
});
