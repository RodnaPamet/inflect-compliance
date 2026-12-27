/**
 * What each of the module's pickers takes to be a field of a form: `FormField`
 * clones its child with the id, the description and the required mark, and a
 * picker that kept one of them for itself left it unread (#6856).
 */
export interface PickerField {
    id?: string;
    /** The accessible name of the trigger when no `<label>` points at it. */
    label?: string;
    disabled?: boolean;
    'aria-describedby'?: string;
    'aria-required'?: boolean;
    'aria-invalid'?: boolean;
}

/** The same for the `Combobox` a picker is made of. */
export function fieldProps({ id, label, disabled, ...aria }: PickerField) {
    return {
        id,
        disabled,
        'aria-describedby': aria['aria-describedby'],
        'aria-required': aria['aria-required'],
        'aria-invalid': aria['aria-invalid'],
        buttonProps: label ? { 'aria-label': label } : undefined,
    };
}
