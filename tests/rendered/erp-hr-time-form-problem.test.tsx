/**
 * Why an attendance form was not saved (Inflect Business P22.3), rendered: the
 * sentence sits under the fields, so on a phone it has to be brought into view.
 */
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-hr-time-doubles').intlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-hr-time-doubles').navigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/components/ui/async-combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').asyncComboboxDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);

import { RecordShiftModal } from '@/app/t/[tenantSlug]/(app)/erp/hr/attendance/RecordShiftModal';
import { resetApi } from '../helpers/erp-hr-time-doubles';

const brought: Element[] = [];
const originalScroll = Element.prototype.scrollIntoView;
const originalFetch = global.fetch;
beforeEach(() => {
    resetApi('/t/acme/erp/hr/attendance');
    brought.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) {
        brought.push(this);
    };
});
afterAll(() => {
    Element.prototype.scrollIntoView = originalScroll;
    global.fetch = originalFetch;
});

it('brings what is missing in a shift into view', () => {
    render(<RecordShiftModal today="2027-02-20" onClose={jest.fn()} onDone={jest.fn()} />);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(document.getElementById('hr-shift-submit')!);
    const problem = screen.getByRole('alert');
    expect(problem).toHaveTextContent('Choose a person.');
    expect(brought).toContain(problem);
});
