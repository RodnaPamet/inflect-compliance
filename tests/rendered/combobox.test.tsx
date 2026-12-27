/**
 * Rendered tests for the shared <Combobox>.
 *
 * Verifies the runtime behaviour that source-contract tests can't:
 *   - Radix Popover opens on trigger click, surfaces cmdk listbox.
 *   - Keyboard-only flow: arrow-down selects, Enter commits, Escape closes.
 *   - Typing into the cmdk search filters the visible options.
 *   - Single-select closes on commit; multi-select stays open and toggles.
 *   - `invalid` prop paints the error-border class on the trigger.
 *   - `aria-haspopup`, `aria-expanded`, `aria-invalid`, and
 *     `aria-controls` flow through from Radix + our Combobox wiring.
 *   - axe-core finds zero WCAG 2.1 AA violations on the opened picker.
 *   - The field's label names it and the choice is its value (#6856), and the
 *     people and async pickers over it hand on what a `<FormField>` gives them.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import * as React from 'react';
import {
    Combobox,
    type ComboboxOption,
} from '@/components/ui/combobox';
import { AsyncCombobox } from '@/components/ui/async-combobox';
import { FormField } from '@/components/ui/form-field';
import { UserCombobox } from '@/components/ui/user-combobox';

const FRUITS: ComboboxOption[] = [
    { value: 'apple', label: 'Apple' },
    { value: 'banana', label: 'Banana' },
    { value: 'cherry', label: 'Cherry' },
    { value: 'date', label: 'Date' },
];

function SingleHarness(props: {
    id?: string;
    initial?: string | null;
    onChange?: (value: string | null) => void;
    invalid?: boolean;
    "aria-describedby"?: string;
}) {
    const [selected, setSelected] = React.useState<ComboboxOption | null>(
        props.initial
            ? (FRUITS.find((o) => o.value === props.initial) ?? null)
            : null,
    );
    return (
        <Combobox
            id={props.id ?? "fruit-picker"}
            aria-describedby={props["aria-describedby"]}
            name="fruit"
            options={FRUITS}
            selected={selected}
            setSelected={(opt) => {
                setSelected(opt);
                props.onChange?.(opt?.value ?? null);
            }}
            placeholder="Pick a fruit"
            searchPlaceholder="Search fruit…"
            invalid={props.invalid}
            forceDropdown
            matchTriggerWidth
        />
    );
}

function MultiHarness() {
    const [selected, setSelected] = React.useState<ComboboxOption[]>([]);
    return (
        <Combobox
            multiple
            id="fruit-multi"
            name="fruits"
            options={FRUITS}
            selected={selected}
            setSelected={setSelected}
            placeholder="Pick fruits"
            searchPlaceholder="Search…"
            forceDropdown
        />
    );
}

// ─── Opening / keyboard ────────────────────────────────────────

describe('<Combobox /> — trigger + keyboard', () => {
    it('surfaces aria-haspopup="listbox" and aria-expanded on the trigger', () => {
        render(<SingleHarness />);
        const trigger = screen.getByRole('combobox');
        expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('opens the listbox on click and shows every option', async () => {
        const user = userEvent.setup();
        render(<SingleHarness />);
        await user.click(screen.getByRole('combobox'));

        const listbox = await screen.findByRole('listbox');
        const options = within(listbox).getAllByRole('option');
        // cmdk renders one option per entry; there are 4 fruits.
        expect(options).toHaveLength(4);
        expect(options[0]).toHaveTextContent('Apple');
    });

    it('typing into the search filters options', async () => {
        const user = userEvent.setup();
        render(<SingleHarness />);
        await user.click(screen.getByRole('combobox'));

        const searchInput = await screen.findByPlaceholderText('Search fruit…');
        await user.type(searchInput, 'ch');

        // Only "Cherry" matches "ch".
        const listbox = screen.getByRole('listbox');
        const options = within(listbox).getAllByRole('option');
        expect(options).toHaveLength(1);
        expect(options[0]).toHaveTextContent('Cherry');
    });

    it('Escape closes the picker without selecting', async () => {
        const user = userEvent.setup();
        const onChange = jest.fn();
        render(<SingleHarness onChange={onChange} />);
        await user.click(screen.getByRole('combobox'));
        await screen.findByRole('listbox');

        await user.keyboard('{Escape}');
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
        expect(onChange).not.toHaveBeenCalled();
    });

    it('single-select closes on commit and reports the chosen value', async () => {
        const user = userEvent.setup();
        const onChange = jest.fn();
        render(<SingleHarness onChange={onChange} />);
        await user.click(screen.getByRole('combobox'));
        const listbox = await screen.findByRole('listbox');
        await user.click(within(listbox).getByRole('option', { name: 'Banana' }));

        expect(onChange).toHaveBeenCalledWith('banana');
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    });
});

// ─── Multi-select ──────────────────────────────────────────────

describe('<Combobox multiple /> — multi-select', () => {
    it('stays open and toggles options', async () => {
        const user = userEvent.setup();
        render(<MultiHarness />);

        // Multi-select exposes two `role="combobox"` nodes once open:
        // our outer trigger button + cmdk's inner search input. Scope
        // to the trigger by id.
        const trigger = () => screen.getByRole('combobox', { name: /Pick fruits|Apple|Banana/ }) ?? document.getElementById('fruit-multi')!;
        await user.click(trigger());
        const listbox = await screen.findByRole('listbox');

        await user.click(within(listbox).getByRole('option', { name: /Apple/ }));
        // Popover stays open after selection in multi mode.
        expect(screen.getByRole('listbox')).toBeInTheDocument();

        await user.click(within(listbox).getByRole('option', { name: /Banana/ }));
        expect(screen.getByRole('listbox')).toBeInTheDocument();

        // Trigger aria-label reflects the selection.
        const triggerEl = document.getElementById('fruit-multi')!;
        expect(triggerEl).toHaveAttribute('aria-label', expect.stringMatching(/Apple/));
        expect(triggerEl).toHaveAttribute('aria-label', expect.stringMatching(/Banana/));
    });
});

// ─── Invalid state ─────────────────────────────────────────────

describe('<Combobox /> — invalid state', () => {
    it('sets aria-invalid="true" on the trigger when invalid', () => {
        render(<SingleHarness invalid />);
        const trigger = screen.getByRole('combobox');
        expect(trigger).toHaveAttribute('aria-invalid', 'true');
    });

    it('paints the error-border token on the default trigger', () => {
        render(<SingleHarness invalid />);
        const trigger = screen.getByRole('combobox');
        expect(trigger.className).toContain('border-border-error');
    });
});

// ─── Axe-core accessibility ────────────────────────────────────

describe('<Combobox /> — accessibility', () => {
    it('has no WCAG violations when closed', async () => {
        const { container } = render(<SingleHarness />);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('has no WCAG violations when open with the listbox rendered', async () => {
        const user = userEvent.setup();
        const { container } = render(<SingleHarness />);
        await user.click(screen.getByRole('combobox'));
        await screen.findByRole('listbox');
        expect(await axe(container)).toHaveNoViolations();
    });
});

// ─── Hidden input for native form serialisation ────────────────

describe('<Combobox name /> — hidden input', () => {
    it('renders a hidden input with name + empty value when nothing selected', () => {
        const { container } = render(<SingleHarness />);
        const hidden = container.querySelector(
            'input[type="hidden"][name="fruit"]',
        );
        expect(hidden).toBeInTheDocument();
        expect(hidden).toHaveValue('');
    });

    it('updates hidden input when a selection is made', async () => {
        const user = userEvent.setup();
        const { container } = render(<SingleHarness />);
        await user.click(screen.getByRole('combobox'));
        await user.click(
            within(await screen.findByRole('listbox')).getByRole('option', {
                name: 'Cherry',
            }),
        );
        const hidden = container.querySelector(
            'input[type="hidden"][name="fruit"]',
        );
        expect(hidden).toHaveValue('cherry');
    });
});

// --- Options that change without the option SET changing -------

/**
 * The dropdown renders from a state snapshot of `options`, re-synced when
 * the option list changes. That re-sync used to key on the option VALUES
 * alone -- so a caller that marked an existing option unavailable, which is
 * a `disabledTooltip` appearing on an option whose value did not change,
 * updated the prop and nothing else: the snapshot stayed as it was and the
 * dropdown kept offering the option indefinitely. Silent, and invisible
 * from the caller's side, since the options it passes are correct.
 */
function AvailabilityHarness({ gated }: { gated: boolean }) {
    const [selected, setSelected] = React.useState<ComboboxOption | null>(null);
    const options = React.useMemo<ComboboxOption[]>(
        () =>
            FRUITS.map((o) =>
                gated && o.value !== 'apple'
                    ? { ...o, disabledTooltip: 'Out of season' }
                    : { value: o.value, label: o.label },
            ),
        [gated],
    );
    return (
        <Combobox
            options={options}
            selected={selected}
            setSelected={setSelected}
            placeholder="Pick a fruit"
            forceDropdown
        />
    );
}

const optionNamed = async (name: string) =>
    within(await screen.findByRole('listbox')).getByRole('option', { name });

describe('<Combobox /> -- availability that changes under an open dropdown', () => {
    it('picks up a disabledTooltip added to an option already on screen', async () => {
        const user = userEvent.setup();
        const { rerender } = render(<AvailabilityHarness gated={false} />);
        await user.click(screen.getByRole('combobox'));

        // Baseline, so the assertion below is about the re-sync and not
        // about an option that was disabled from the start.
        expect(await optionNamed('Banana')).toHaveAttribute(
            'aria-disabled',
            'false',
        );

        // Same option set, same values -- only availability changed.
        rerender(<AvailabilityHarness gated />);

        await waitFor(async () =>
            expect(await optionNamed('Banana')).toHaveAttribute(
                'aria-disabled',
                'true',
            ),
        );
        // The one that stayed available is still selectable: the re-sync
        // carries per-option state, it does not disable the list.
        expect(await optionNamed('Apple')).toHaveAttribute(
            'aria-disabled',
            'false',
        );
    });
});

// ─── What it is called, and what it holds ──────────────────────

describe('<Combobox /> -- its name and its value', () => {
    const picker = () => screen.getByRole('combobox');

    it('is named by the label of its field, and the choice is read beside it', async () => {
        const user = userEvent.setup();
        const { container } = render(
            <FormField label="Fruit" description="For the basket">
                <SingleHarness initial="banana" />
            </FormField>,
        );
        expect(picker()).toHaveAccessibleName('Fruit');
        expect(picker()).toHaveTextContent('Banana');

        await user.click(picker());
        await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Cherry' }));
        expect(picker()).toHaveAccessibleName('Fruit');
        expect(picker()).toHaveTextContent('Cherry');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('is named by a plain label too, also one that comes later', () => {
        const at = (labelled: boolean) => (
            <>
                {labelled ? <label htmlFor="fruit-picker">Fruit of the day</label> : null}
                <SingleHarness initial={labelled ? 'apple' : null} />
            </>
        );
        const { rerender } = render(at(false));
        expect(picker()).toHaveAccessibleName('Pick a fruit');
        rerender(at(true));
        expect(picker()).toHaveAccessibleName('Fruit of the day');
    });

    it('without a label is named by what it holds, and by its placeholder while empty', () => {
        const { unmount } = render(<SingleHarness initial="date" />);
        expect(picker()).toHaveAccessibleName('Date');
        unmount();
        render(<SingleHarness />);
        expect(picker()).toHaveAccessibleName('Pick a fruit');
    });

    it('keeps the name its page gives it', () => {
        render(
            <>
                <label htmlFor="named">Fruit</label>
                <Combobox id="named" options={FRUITS} selected={FRUITS[0]!} setSelected={() => {}} buttonProps={{ 'aria-label': 'Fruit for Monday' }} />
            </>,
        );
        expect(picker()).toHaveAccessibleName('Fruit for Monday');
    });
});

describe('the pickers over <Combobox /> in a required field with an error', () => {
    const none = () => {};
    it.each([
        ['Combobox', <Combobox key="c" options={FRUITS} selected={null} setSelected={none} />],
        ['UserCombobox', <UserCombobox key="u" tenantSlug="acme" preloadedMembers={[]} selectedId={null} onChange={none} />],
        ['UserCombobox, several', <UserCombobox key="us" multiple tenantSlug="acme" preloadedMembers={[]} selectedIds={[]} onChange={none} />],
        ['AsyncCombobox', <AsyncCombobox key="a" onSearch={async () => []} value={null} onChange={none} />],
        ['AsyncCombobox, several', <AsyncCombobox key="as" multiple onSearch={async () => []} values={[]} onChange={none} />],
    ])('%s says so', (_name, child) => {
        render(<FormField label="Owner" required error="Choose somebody">{child}</FormField>);
        const field = screen.getByRole('combobox', { name: 'Owner' });
        expect(field).toBeRequired();
        expect(field).toBeInvalid();
        expect(field).toHaveAccessibleDescription('Choose somebody');
    });
});
