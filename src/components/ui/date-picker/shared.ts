'use client';

import { createContext } from 'react';

export interface DatePickerContextValue {
    isOpen: boolean;
    setIsOpen: (open: boolean) => void;
}

/** Whether the picker around a component is open, and the way to open or close it. */
export const DatePickerContext = createContext<DatePickerContextValue>({
    isOpen: false,
    setIsOpen: () => {},
});
