/**
 * The first and last day of an absence (Inflect Business P22). Choosing the
 * first day fills the last one too, so for one day off a person often clicks
 * the day already shown: the calendar answers that with null, and the field
 * must not lose its day.
 */
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-hr-time-doubles').intlDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { DayRangeFields, type DayRange } from '@/app/t/[tenantSlug]/(app)/erp/hr/_time/TimeBits';

function Range() {
    const [value, setValue] = useState<DayRange>({ from: null, to: null });
    return <DayRangeFields idPrefix="x" value={value} onChange={setValue} />;
}
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const choose = (id: string, day: string) => fireEvent.change(field(id), { target: { value: day } });

it.each(['x-to', 'x-from'])('keeps the one day when %s is clicked again on it', (id) => {
    render(<Range />);
    choose('x-from', '2027-02-08');
    choose(id, '');
    expect([field('x-from').value, field('x-to').value]).toEqual(['2027-02-08', '2027-02-08']);
});

it('still moves both ends', () => {
    render(<Range />);
    choose('x-from', '2027-02-08');
    choose('x-to', '2027-02-12');
    choose('x-from', '2027-02-15');
    expect([field('x-from').value, field('x-to').value]).toEqual(['2027-02-15', '2027-02-15']);
});
