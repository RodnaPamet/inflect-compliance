/** @jest-environment jsdom */

/**
 * What a page can count on from the shared <Combobox>: how it opens and
 * closes, what the keys do, which rows there are and in which order, what a
 * screen reader hears, and what the page is told.
 *
 * Most cases run on a short list and on a long one. The long one draws only
 * the rows in view, by another component, and must not feel different.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';

import {
    Combobox,
    COMBOBOX_VIRTUALIZE_THRESHOLD,
    type ComboboxOption,
} from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { TooltipProvider } from '@/components/ui/tooltip';

const FRUITS: ComboboxOption[] = [
    { value: 'apple', label: 'Apple' },
    { value: 'banana', label: 'Banana' },
    { value: 'cherry', label: 'Cherry' },
    { value: 'date', label: 'Date' },
];

/** The fruits, then as many numbers as it takes to be a long list. */
const LONG: ComboboxOption[] = [
    ...FRUITS,
    ...Array.from({ length: COMBOBOX_VIRTUALIZE_THRESHOLD }, (_, index) => ({
        value: `n${index}`,
        label: `Number ${index}`,
    })),
];

const LISTS = [
    ['a short list', FRUITS],
    ['a long list', LONG],
] as const;

type Props = Omit<React.ComponentProps<typeof Combobox>, 'selected' | 'setSelected' | 'multiple'>;

function One({
    start = null,
    onChange,
    ...props
}: Props & {
    start?: ComboboxOption | null;
    onChange?: (option: ComboboxOption | null) => void;
}) {
    const [selected, setSelected] = React.useState(start);
    return (
        <Combobox
            forceDropdown
            options={FRUITS}
            {...props}
            selected={selected}
            setSelected={(option: ComboboxOption | null) => {
                setSelected(option);
                onChange?.(option);
            }}
        />
    );
}

function Several({ start = [], ...props }: Props & { start?: ComboboxOption[] }) {
    const [selected, setSelected] = React.useState(start);
    return (
        <Combobox
            forceDropdown
            options={FRUITS}
            {...props}
            multiple
            selected={selected}
            setSelected={setSelected}
        />
    );
}

const show = (picker: React.ReactElement) => render(<TooltipProvider>{picker}</TooltipProvider>);

const trigger = () => screen.getByRole('combobox', { expanded: false });
const listbox = () => screen.getByRole('listbox');
const searchBox = () => within(screen.getByRole('dialog')).getByRole('combobox');
const isClosed = () => waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());

/** The words of the rows, from top to bottom. */
const rows = () => screen.queryAllByRole('option').map((row) => row.textContent);
const chosenRows = () =>
    screen.queryAllByRole('option', { selected: true }).map((row) => row.textContent);

/** The row that the element with the focus names as the highlighted one. */
function highlighted() {
    const id = document.activeElement?.getAttribute('aria-activedescendant');
    return id ? (document.getElementById(id)?.textContent ?? `no row ${id}`) : null;
}

async function open(picker: React.ReactElement) {
    const user = userEvent.setup();
    const view = show(picker);
    await user.click(trigger());
    await screen.findByRole('listbox');
    return { user, ...view };
}

describe('<Combobox /> trigger', () => {
    it('takes the name and the test id written on the picker itself', () => {
        show(<One aria-label="Fruit" data-testid="fruit" />);
        expect(screen.getByRole('combobox', { name: 'Fruit' })).toBe(screen.getByTestId('fruit'));
    });

    it('prefers those of `buttonProps`', () => {
        show(
            <One
                aria-label="Fruit"
                data-testid="fruit"
                buttonProps={{ 'aria-label': 'Dessert', 'data-testid': 'dessert' }}
            />,
        );
        expect(screen.getByRole('combobox', { name: 'Dessert' })).toBe(
            screen.getByTestId('dessert'),
        );
        expect(screen.queryByTestId('fruit')).toBeNull();
    });

    it('says that it is required, wrong and described', () => {
        show(<One required invalid aria-describedby="hint" />);
        expect(trigger()).toHaveAttribute('aria-required', 'true');
        expect(trigger()).toHaveAttribute('aria-invalid', 'true');
        expect(trigger()).toHaveAttribute('data-invalid');
        expect(trigger()).toHaveAttribute('aria-describedby', 'hint');
    });

    it('does not open when disabled', async () => {
        const user = userEvent.setup();
        show(<One disabled />);
        expect(trigger()).toBeDisabled();
        await user.click(trigger());
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it("can be the page's own element, which keeps what the page wrote on it", async () => {
        const { user } = await open(
            <One id="fruit" trigger={<button data-testid="mine" aria-label="Add a fruit">+</button>} />,
        );
        const mine = screen.getByTestId('mine');
        expect(mine).toHaveAttribute('id', 'fruit');
        expect(mine).toHaveAttribute('aria-expanded', 'true');
        expect(listbox()).toHaveAccessibleName('Add a fruit');
        await user.keyboard('{Escape}');
        expect(screen.getByRole('combobox', { name: 'Add a fruit' })).toBe(mine);
    });

    it('gives a form several values joined with a comma', () => {
        const { container } = show(<Several name="fruit" start={[FRUITS[0]!, FRUITS[2]!]} />);
        expect(container.querySelector('input[name="fruit"]')).toHaveValue('apple,cherry');
        expect(trigger()).toHaveTextContent('Apple, Cherry');
    });
});

describe('<Combobox /> list: what a screen reader hears', () => {
    it.each(LISTS)('%s: "selected" is the choice, not the highlight', async (_, options) => {
        const { user } = await open(<One options={options} start={FRUITS[1]} />);
        expect(chosenRows()).toEqual(['Banana']);
        await user.keyboard('{ArrowDown}');
        expect(highlighted()).toBe('Apple');
        expect(chosenRows()).toEqual(['Banana']);
        await user.hover(screen.getByRole('option', { name: 'Cherry' }));
        expect(highlighted()).toBe('Cherry');
        expect(chosenRows()).toEqual(['Banana']);
    });

    it.each(LISTS)('%s: is one list, and the search box names its rows', async (_, options) => {
        const { user } = await open(<One options={options} />);
        expect(screen.getAllByRole('listbox')).toHaveLength(1);
        expect(searchBox()).toHaveFocus();
        expect(searchBox()).toHaveAttribute('aria-controls', listbox().id);
        expect(highlighted()).toBe('Apple');
        await user.keyboard('{ArrowDown}');
        expect(highlighted()).toBe('Banana');
    });

    it.each(LISTS)('%s: says that several can be chosen', async (_, options) => {
        await open(<Several options={options} start={[FRUITS[0]!, FRUITS[1]!]} />);
        expect(listbox()).toHaveAttribute('aria-multiselectable', 'true');
        expect(chosenRows()).toEqual(['Apple', 'Banana']);
    });

    it.each(LISTS)('%s: has the name of its field', async (_, options) => {
        await open(
            <FormField label="Fruit" required>
                <One options={options} />
            </FormField>,
        );
        expect(listbox()).toHaveAccessibleName('Fruit');
        expect(screen.getByRole('dialog')).toHaveAccessibleName('Fruit');
    });

    it('has the name the page gives the picker', async () => {
        await open(<One aria-label="Dessert" />);
        expect(listbox()).toHaveAccessibleName('Dessert');
    });

    it('is not named by what is chosen', async () => {
        await open(<One start={FRUITS[0]} />);
        expect(listbox()).toHaveAccessibleName('Options');
    });

    it('counts the rows of a long list that are not drawn', async () => {
        await open(<One options={LONG} />);
        const second = screen.getByRole('option', { name: 'Banana' });
        expect(second).toHaveAttribute('aria-posinset', '2');
        expect(second).toHaveAttribute('aria-setsize', String(LONG.length));
    });
});

describe('<Combobox /> keys', () => {
    it('go round a short list, and stop at the ends of a long one', async () => {
        const short = await open(<One />);
        await short.user.keyboard('{ArrowUp}');
        expect(highlighted()).toBe('Date');
        await short.user.keyboard('{ArrowDown}');
        expect(highlighted()).toBe('Apple');
        short.unmount();

        const long = await open(<One options={LONG} />);
        await long.user.keyboard('{ArrowUp}');
        expect(highlighted()).toBe('Apple');
    });

    it.each(LISTS)('%s: work without a search box', async (_, options) => {
        const onChange = jest.fn();
        const { user } = await open(<One options={options} hideSearch onChange={onChange} />);
        expect(listbox()).toHaveFocus();
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(highlighted()).toBe('Apple');
        await user.keyboard('{End}');
        await waitFor(() => expect(highlighted()).toBe(options[options.length - 1]!.label));
        await user.keyboard('{Home}');
        await waitFor(() => expect(highlighted()).toBe('Apple'));
        await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}');
        expect(highlighted()).toBe('Banana');
        await user.keyboard('{Enter}');
        expect(onChange).toHaveBeenCalledWith(FRUITS[1]);
        await isClosed();
    });

    it.each(LISTS)('%s: know the arrows of a terminal and of a Mac, and no other key held with Ctrl, Alt or Cmd', async (_, options) => {
        const onChange = jest.fn();
        const { user } = await open(<One options={options} onChange={onChange} />);
        await user.keyboard('{Control>}nn{/Control}');
        expect(highlighted()).toBe('Cherry');
        await user.keyboard('{Control>}p{/Control}');
        expect(highlighted()).toBe('Banana');
        await user.keyboard('{Meta>}{ArrowDown}{/Meta}');
        await waitFor(() => expect(highlighted()).toBe(options[options.length - 1]!.label));
        await user.keyboard('{Meta>}{ArrowUp}{/Meta}');
        await waitFor(() => expect(highlighted()).toBe('Apple'));
        // The page around may mean these.
        expect(fireEvent.keyDown(searchBox(), { key: 'k', ctrlKey: true })).toBe(true);
        expect(fireEvent.keyDown(searchBox(), { key: 'ArrowDown', altKey: true })).toBe(true);
        expect(highlighted()).toBe('Apple');
        await user.keyboard('{Shift>}{Enter}{/Shift}');
        expect(onChange).toHaveBeenCalledWith(FRUITS[0]);
    });

    it('Space picks too when there is no search box', async () => {
        const onChange = jest.fn();
        const { user } = await open(<One hideSearch onChange={onChange} />);
        await user.keyboard(' ');
        expect(onChange).toHaveBeenCalledWith(FRUITS[0]);
    });

    it.each(LISTS)('%s: pass over what cannot be picked', async (_, options) => {
        const { user } = await open(
            <One
                options={options.map((option) =>
                    option.value === 'banana' ? { ...option, disabledTooltip: 'Sold out' } : option,
                )}
            />,
        );
        await user.keyboard('{ArrowDown}');
        expect(highlighted()).toBe('Cherry');
    });

    it('Backspace closes only when there is nothing to delete', async () => {
        const { user } = await open(<One />);
        await user.keyboard('a{Backspace}');
        expect(searchBox()).toHaveValue('');
        await user.keyboard('{Backspace}');
        await isClosed();
    });

    it('an Enter or a Backspace that is held down does nothing more', async () => {
        const onChange = jest.fn();
        await open(<One onChange={onChange} />);
        fireEvent.keyDown(searchBox(), { key: 'Enter', repeat: true });
        fireEvent.keyDown(searchBox(), { key: 'Backspace', repeat: true });
        expect(onChange).not.toHaveBeenCalled();
        expect(listbox()).toBeInTheDocument();
    });

    it('leaves the Enter of an input method alone', async () => {
        const onChange = jest.fn();
        await open(<One onChange={onChange} />);
        fireEvent.keyDown(searchBox(), { key: 'Enter', keyCode: 229 });
        expect(onChange).not.toHaveBeenCalled();
    });

    it('Escape closes the list only, and the focus goes back to the trigger', async () => {
        const onWindowKey = jest.fn();
        const { user } = await open(<One />);
        window.addEventListener('keydown', onWindowKey);
        await user.keyboard('{Escape}');
        window.removeEventListener('keydown', onWindowKey);
        await isClosed();
        expect(onWindowKey).not.toHaveBeenCalled();
        expect(trigger()).toHaveFocus();
    });

    it('do not reach what stands around the picker', async () => {
        const onKeyDown = jest.fn();
        const { user } = await open(
            <div onKeyDown={onKeyDown}>
                <One />
            </div>,
        );
        onKeyDown.mockClear();
        await user.keyboard('{ArrowDown}{Enter}');
        expect(onKeyDown).not.toHaveBeenCalled();
    });
});

describe('<Combobox /> choice', () => {
    it('tells `onSelect` first, and picking the chosen option again clears it', async () => {
        const calls: string[] = [];
        const { user } = await open(
            <One
                start={FRUITS[0]}
                onSelect={(option) => calls.push(`onSelect ${option.value}`)}
                onChange={(option) => calls.push(`setSelected ${option?.value ?? null}`)}
            />,
        );
        await user.click(screen.getByRole('option', { name: 'Apple' }));
        expect(calls).toEqual(['onSelect apple', 'setSelected null']);
        await isClosed();
    });

    it.each(LISTS)('%s: `maxSelected` 0 lets nothing be chosen', async (_, options) => {
        const { user } = await open(<Several options={options} maxSelected={0} />);
        const apple = screen.getByRole('option', { name: 'Apple' });
        expect(apple).toHaveAttribute('aria-disabled', 'true');
        await user.click(apple);
        await user.keyboard('{ArrowDown}{Enter}');
        expect(chosenRows()).toEqual([]);
    });

    it.each(LISTS)('%s: at the limit only a choice can be taken back', async (_, options) => {
        const { user } = await open(<Several options={options} maxSelected={2} />);
        await user.click(screen.getByRole('option', { name: 'Apple' }));
        await user.click(screen.getByRole('option', { name: 'Banana' }));
        await user.click(screen.getByRole('option', { name: 'Cherry' }));
        expect(chosenRows()).toEqual(['Apple', 'Banana']);
        await user.click(screen.getByRole('option', { name: 'Apple' }));
        await user.click(screen.getByRole('option', { name: 'Cherry' }));
        expect(chosenRows()).toEqual(['Banana', 'Cherry']);
    });

    it('says why an option cannot be picked, and does not pick it', async () => {
        const onChange = jest.fn();
        const { user } = await open(
            <One
                options={[{ value: 'fig', label: 'Fig', disabledTooltip: 'Out of season' }]}
                onChange={onChange}
            />,
        );
        const fig = screen.getByRole('option', { name: 'Fig' });
        expect(fig).toHaveAttribute('aria-disabled', 'true');
        await user.click(fig);
        expect(onChange).not.toHaveBeenCalled();
        await user.unhover(fig);
        await user.hover(fig);
        expect((await screen.findAllByText('Out of season')).length).toBeGreaterThan(0);
    });
});

describe('<Combobox /> rows', () => {
    it('stand in this order: marked first, chosen, the rest', async () => {
        await open(
            <Several
                options={[...FRUITS, { value: 'none', label: 'None', first: true }]}
                start={[FRUITS[2]!]}
            />,
        );
        expect(rows()).toEqual(['None', 'Cherry', 'Apple', 'Banana', 'Date']);
    });

    it('keep their place while the list is open, and move at the next opening', async () => {
        const { user } = await open(<Several />);
        await user.click(screen.getByRole('option', { name: 'Date' }));
        expect(rows()).toEqual(['Apple', 'Banana', 'Cherry', 'Date']);
        await user.keyboard('{Escape}');
        await isClosed();
        await user.click(trigger());
        expect(rows()).toEqual(['Date', 'Apple', 'Banana', 'Cherry']);
    });

    it('include a choice that is not among the options', async () => {
        await open(<One start={{ value: 'fig', label: 'Fig' }} />);
        expect(rows()).toEqual(['Fig', 'Apple', 'Banana', 'Cherry', 'Date']);
    });

    it('show new words for an option while the list is open', async () => {
        const { rerender } = await open(<One start={FRUITS[0]} />);
        rerender(
            <TooltipProvider>
                <One start={FRUITS[0]} options={[{ value: 'apple', label: 'Red apple' }]} />
            </TooltipProvider>,
        );
        expect(rows()).toEqual(['Red apple']);
    });

    it('draw a line where the page asks, but not in what a search finds', async () => {
        const { user } = await open(
            <One options={[{ ...FRUITS[0]!, separatorAfter: true }, ...FRUITS.slice(1)]} />,
        );
        const lines = () => listbox().querySelectorAll('[aria-hidden="true"].h-px').length;
        expect(lines()).toBe(1);
        await user.keyboard('a');
        expect(lines()).toBe(0);
    });

    it('carry a description and what the page puts at their end', async () => {
        await open(
            <One
                optionDescription={(option) => `About ${option.value}`}
                optionRight={(option) => <span>{option.value.length} letters</span>}
            />,
        );
        const apple = screen.getAllByRole('option')[0]!;
        expect(within(apple).getByText('About apple')).toBeInTheDocument();
        expect(within(apple).getByText('5 letters')).toBeInTheDocument();
    });
});

describe('<Combobox /> search', () => {
    it.each(LISTS)('%s: finds by keyword and by value', async (_, options) => {
        const { user } = await open(
            <One
                options={options.map((option) =>
                    option.value === 'cherry' ? { ...option, keywords: ['kirsche'] } : option,
                )}
            />,
        );
        await user.keyboard('kirsche');
        expect(rows()).toEqual(['Cherry']);
        await user.clear(searchBox());
        await user.keyboard('banana');
        expect(rows()).toEqual(['Banana']);
        expect(highlighted()).toBe('Banana');
    });

    it.each(LISTS)('%s: says so when nothing matches', async (_, options) => {
        const { user } = await open(<One options={options} emptyState="No such fruit" />);
        await user.keyboard('zzz');
        expect(rows()).toEqual([]);
        expect(screen.getByRole('status')).toHaveTextContent('No such fruit');
        expect(screen.getAllByRole('listbox')).toHaveLength(1);
        expect(highlighted()).toBeNull();
        expect(searchBox()).toHaveFocus();
    });

    it('is left to the page with `shouldFilter` off', async () => {
        const { user } = await open(<One shouldFilter={false} start={FRUITS[3]} />);
        expect(rows()[0]).toBe('Date');
        await user.keyboard('zzz');
        expect(rows()).toEqual(['Apple', 'Banana', 'Cherry', 'Date']);
    });

    it('is told to the page, and is empty again after closing', async () => {
        const onSearchChange = jest.fn();
        const { user } = await open(<One onSearchChange={onSearchChange} />);
        await user.keyboard('ch');
        await user.keyboard('{Escape}');
        await isClosed();
        expect(onSearchChange.mock.calls.flat()).toEqual(['', 'c', 'ch', '']);
        await user.click(trigger());
        expect(searchBox()).toHaveValue('');
    });
});

describe('<Combobox /> while the options load', () => {
    it.each([
        ['with `loading`', { loading: true }],
        ['without options', { options: undefined }],
    ])('%s it waits, and does not say that nothing matches', async (_, props) => {
        await open(<One {...props} emptyState="No such fruit" />);
        expect(listbox()).toHaveAttribute('aria-busy', 'true');
        expect(rows()).toEqual([]);
        expect(screen.getByRole('status')).toHaveTextContent('Loading');
        expect(screen.queryByText('No such fruit')).toBeNull();
    });
});

describe('<Combobox /> opened by the page', () => {
    it('stays as the page says and tells it what the reader wants', async () => {
        const onOpenChange = jest.fn();
        const user = userEvent.setup();
        const { rerender } = show(<One open={false} onOpenChange={onOpenChange} />);
        await user.click(trigger());
        expect(onOpenChange).toHaveBeenLastCalledWith(true);
        expect(screen.queryByRole('listbox')).toBeNull();

        rerender(
            <TooltipProvider>
                <One open onOpenChange={onOpenChange} />
            </TooltipProvider>,
        );
        await user.keyboard('{Escape}');
        expect(onOpenChange).toHaveBeenLastCalledWith(false);
        expect(listbox()).toBeInTheDocument();
    });
});

describe('<Combobox onCreate />', () => {
    const createRow = (words = 'Create "fig"') => screen.getByRole('option', { name: words });

    /** An `onCreate` whose answer the test gives. */
    function creator() {
        let settle: { yes: (done: boolean) => void; fail: (why: Error) => void } | undefined;
        const onCreate = jest.fn(
            (_search: string) =>
                new Promise<boolean>((yes, fail) => {
                    settle = { yes, fail };
                }),
        );
        return {
            onCreate,
            answer: (done: boolean) => act(async () => settle?.yes(done)),
            fail: () => act(async () => settle?.fail(new Error('No connection'))),
        };
    }

    it('creates what was typed on Enter, once, and closes', async () => {
        const { onCreate, answer } = creator();
        const { user } = await open(<One onCreate={onCreate} />);
        await user.keyboard('fig');
        expect(highlighted()).toBe('Create "fig"');
        await user.keyboard('{Enter}');
        expect(createRow()).toHaveAttribute('aria-busy', 'true');
        await user.keyboard('{Enter}');
        await user.click(createRow());
        expect(onCreate.mock.calls).toEqual([['fig']]);
        await answer(true);
        await isClosed();
    });

    it('keeps the list and the text when the answer is no', async () => {
        const { onCreate, answer } = creator();
        const { user } = await open(<One onCreate={onCreate} />);
        await user.keyboard('fig{Enter}');
        await answer(false);
        expect(createRow()).not.toHaveAttribute('aria-busy');
        expect(searchBox()).toHaveValue('fig');
    });

    it('does the same when creating fails, and can be tried again', async () => {
        const { onCreate, fail, answer } = creator();
        const { user } = await open(<One onCreate={onCreate} />);
        await user.keyboard('fig{Enter}');
        await fail();
        expect(createRow()).not.toHaveAttribute('aria-busy');
        expect(searchBox()).toHaveValue('fig');
        await user.keyboard('{Enter}');
        expect(onCreate).toHaveBeenCalledTimes(2);
        await answer(true);
        await isClosed();
    });

    it.each(LISTS)('%s: the arrows and End reach the row, for one value', async (_, options) => {
        const { onCreate } = creator();
        const { user } = await open(<One options={options} onCreate={onCreate} />);
        await user.keyboard('{End}');
        expect(highlighted()).toBe('Create new option…');
        // The row stands outside the part that scrolls, and is the list's all the same.
        expect(listbox()).toHaveAttribute('aria-owns', createRow('Create new option…').id);
        await user.keyboard('{Enter}');
        expect(onCreate).toHaveBeenCalledWith('');
    });

    it('offers it for several values only after a text, below what matches', async () => {
        const { onCreate } = creator();
        const { user } = await open(<Several onCreate={onCreate} />);
        expect(rows()).toEqual(['Apple', 'Banana', 'Cherry', 'Date']);
        await user.keyboard('ch');
        expect(rows()).toEqual(['Cherry', 'Create "ch"']);
        expect(highlighted()).toBe('Cherry');
    });
});

describe('<Combobox /> height', () => {
    /** The room that the screen leaves, as the strip that wears the class would measure it. */
    const roomOf = (px: number) =>
        jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
            return this.dataset.comboboxRoom === undefined ? 0 : px;
        });
    const laidOut = () =>
        jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
            return this.dataset.comboboxRoom === undefined ? 0 : 1;
        });

    it.each([
        ['a long list fits a low window', 120, '120px'],
        ['and is no taller than it needs to be', 250, '250px'],
        ['where no room is left it is one row to scroll in, and does not cover the page', 0, '36px'],
    ])('%s', async (_, px, height) => {
        const measured = roomOf(px);
        const width = laidOut();
        try {
            await open(<One options={LONG} />);
            expect(listbox()).toHaveStyle({ height });
            // The same rule as a short list's, so both leave room for the search box.
            const strip = document.querySelector('[data-combobox-room]')!;
            expect(strip).toHaveClass('max-h-[min(50vh,250px,calc(var(--radix-popper-available-height,100vh)-3.5rem))]');
        } finally {
            measured.mockRestore();
            width.mockRestore();
        }
    });
});

describe('<Combobox /> width', () => {
    it.each(LISTS)('%s: is at least as wide as the trigger, never exactly', async (_, options) => {
        await open(<One options={options} matchTriggerWidth />);
        const popover = screen.getByRole('dialog');
        const boxes = [popover, ...popover.querySelectorAll<HTMLElement>('*')];
        // The popover, and the box inside it whose width is measured: with the
        // first alone the rows end where the longest option does.
        const floors = boxes.filter((box) =>
            box.classList.contains('sm:min-w-[var(--radix-popover-trigger-width)]'),
        );
        expect(floors).toHaveLength(2);
        expect(floors[0]).toContainElement(floors[1]!);
        expect(floors[1]).toContainElement(listbox());
        expect(popover.outerHTML).not.toMatch(/[^-]\bw-\[var\(--radix-popover-trigger-width\)\]/);
    });
});
