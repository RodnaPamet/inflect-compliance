/**
 * `NumberStepper`: typing. The buttons, the arrow keys and the bounds of a
 * step are in `polish-primitives.test.tsx`.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import * as React from 'react';

import { FormField } from '@/components/ui/form-field';
import { NumberStepper, type NumberStepperProps } from '@/components/ui/number-stepper';

const onChange = jest.fn();

beforeEach(() => {
    onChange.mockReset();
});

function Stepper({ value: initial = 5, ...props }: Partial<NumberStepperProps>) {
    const [value, setValue] = React.useState(initial);
    return (
        <NumberStepper
            {...props}
            value={value}
            onChange={(next) => {
                onChange(next);
                setValue(next);
            }}
        />
    );
}

function field(): HTMLInputElement {
    return screen.getByRole('spinbutton');
}

describe('NumberStepper: typing', () => {
    it('gives the number held within the bounds, and shows it on Enter', async () => {
        const user = userEvent.setup();
        render(<Stepper min={1} max={10} />);

        await user.click(field());
        await user.keyboard('42');
        expect(onChange.mock.calls).toEqual([[4], [10]]);
        expect(field()).toHaveValue('42');
        expect(field()).toHaveAttribute('aria-valuenow', '10');

        await user.keyboard('{Enter}');
        expect(field()).toHaveValue('10');
        expect(field()).toHaveFocus();
    });

    it('in a form, Enter means the number and never sends the form', async () => {
        const user = userEvent.setup();
        const sent = jest.fn((event: React.FormEvent) => event.preventDefault());
        render(
            <form onSubmit={sent}>
                <Stepper min={1} max={100} />
                <button type="submit">Save</button>
            </form>,
        );
        await user.click(field());
        await user.keyboard('500{Enter}');
        expect(field()).toHaveValue('100');
        expect(sent).not.toHaveBeenCalled();
        await user.keyboard('{Enter}');
        await user.keyboard('{ArrowDown}{Enter}');
        expect(field()).toHaveValue('99');
        expect(sent).not.toHaveBeenCalled();

        // The form is still sent from its button.
        await user.click(screen.getByRole('button', { name: 'Save' }));
        expect(sent).toHaveBeenCalledTimes(1);
    });

    it('holds a number under the lower bound too, and shows it on leaving the field', async () => {
        const user = userEvent.setup();
        render(<Stepper min={3} max={10} />);
        await user.click(field());
        await user.keyboard('1');
        expect(onChange).toHaveBeenLastCalledWith(3);
        expect(field()).toHaveValue('1');
        await user.tab();
        expect(field()).toHaveValue('3');
    });

    it('takes "-" and an empty field as text on the way', async () => {
        const user = userEvent.setup();
        render(<Stepper min={-10} max={10} />);

        await user.click(field());
        await user.keyboard('-');
        expect(field()).toHaveValue('-');
        expect(onChange).not.toHaveBeenCalled();
        await user.keyboard('7');
        expect(onChange.mock.calls).toEqual([[-7]]);

        await user.clear(field());
        expect(field()).toHaveValue('');
        expect(onChange).toHaveBeenCalledTimes(1);
        await user.tab();
        expect(field()).toHaveValue('-7');
    });

    it('goes back to the value when the text is no number', async () => {
        const user = userEvent.setup();
        render(<Stepper />);
        await user.click(field());
        await user.keyboard('1a{Enter}');
        expect(field()).toHaveValue('1');
        expect(onChange.mock.calls).toEqual([[1]]);
    });

    it('Escape gives the text up and leaves the field', async () => {
        const user = userEvent.setup();
        render(<Stepper />);
        await user.click(field());
        await user.keyboard('-');
        await user.keyboard('{Escape}');
        expect(field()).toHaveValue('5');
        expect(field()).not.toHaveFocus();
        expect(onChange).not.toHaveBeenCalled();
    });

    it('selects the text on focus, so that typing replaces it', async () => {
        const user = userEvent.setup();
        render(<Stepper value={25} />);
        await user.click(field());
        expect([field().selectionStart, field().selectionEnd]).toEqual([0, 2]);
    });

    it('all four arrow keys step, and stop at a bound', () => {
        render(<Stepper min={4} max={6} />);
        fireEvent.keyDown(field(), { key: 'ArrowRight' });
        fireEvent.keyDown(field(), { key: 'ArrowRight' });
        expect(onChange.mock.calls).toEqual([[6]]);
        onChange.mockReset();
        fireEvent.keyDown(field(), { key: 'ArrowLeft' });
        fireEvent.keyDown(field(), { key: 'ArrowDown' });
        fireEvent.keyDown(field(), { key: 'ArrowLeft' });
        expect(onChange.mock.calls).toEqual([[5], [4]]);
    });

    it('shows a value that changes from outside while nobody types', () => {
        const { rerender } = render(<NumberStepper value={5} onChange={onChange} />);
        rerender(<NumberStepper value={8} onChange={onChange} />);
        expect(field()).toHaveValue('8');
    });
});

describe('NumberStepper: formatted', () => {
    it('lays the formatted text over the field until the field has the focus', async () => {
        const user = userEvent.setup();
        const { container } = render(<Stepper value={30} formatValue={(v) => `${v} days`} ariaLabel="Retention" />);

        expect(screen.getByText('30 days').closest('[aria-hidden="true"]')).not.toBeNull();
        expect(screen.getAllByRole('spinbutton', { name: 'Retention' })).toHaveLength(1);
        expect(field()).toHaveAttribute('aria-valuetext', '30 days');
        expect(field()).toHaveClass('text-transparent');
        // A press goes through the text to the field under it.
        expect(screen.getByText('30 days').parentElement).toHaveClass('pointer-events-none');
        expect(await axe(container)).toHaveNoViolations();

        await user.click(field());
        expect(screen.queryByText('30 days')).not.toBeInTheDocument();
        expect(field()).not.toHaveClass('text-transparent');
        await user.keyboard('45');
        await user.tab();
        expect(screen.getByText('45 days')).toBeInTheDocument();
    });
});

describe('NumberStepper: in a FormField', () => {
    it('alone it still has a name, and one of its own wins over the label', () => {
        const { unmount } = render(<Stepper />);
        expect(field()).toHaveAccessibleName('Number');
        unmount();
        render(
            <FormField label="Priority">
                <Stepper ariaLabel="Priority of the rule" />
            </FormField>,
        );
        expect(field()).toHaveAccessibleName('Priority of the rule');
    });

    it('the field gets the id, the description and the error, and the frame no unknown attribute', () => {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
        render(
            <FormField label="Priority" error="Too high" required>
                <Stepper />
            </FormField>,
        );
        const label = screen.getByText('Priority').closest('label');
        expect(field()).toHaveAttribute('id', label?.htmlFor);
        expect(field()).toHaveAccessibleName(/^Priority/);
        expect(field()).toHaveAttribute('aria-invalid', 'true');
        expect(field()).toHaveAttribute('aria-required', 'true');
        expect(field()).toHaveAccessibleDescription('Too high');
        expect(errors).not.toHaveBeenCalled();
        errors.mockRestore();
    });
});
