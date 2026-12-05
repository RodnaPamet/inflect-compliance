/**
 * THE FINANCIAL YEAR END SETTING (#6017, ISA 402) on the Admin hub.
 *
 *   1. Choosing a month alone saves nothing: the day is asked for first.
 *   2. Once both are chosen it saves both, and says so.
 *   3. The day list offers only days that exist in that month every year.
 *   4. A refused save puts the stored value back and shows the server's reason.
 *   5. "Not set" in the month clears it.
 *
 * The Combobox is a plain select here: this file tests the setting's rules,
 * not the picker.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { useTenantApiUrl: () => apiUrl };
});

const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@inflect/ui/components/ui/hooks/use-toast', () => ({
    __esModule: true,
    useToast: () => toast,
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select
            data-testid={id}
            value={selected?.value ?? ''}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            {!options.some((o) => o.value === '') && <option value="">—</option>}
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

import { FinancialYearEndSetting } from '@/app/t/[tenantSlug]/(app)/admin/FinancialYearEndSetting';

const EN = (require('../../messages/en.json') as { financialYearEnd: Record<string, string> }).financialYearEnd;

let fetchMock: jest.Mock;
function answer(status: number, body: unknown) {
    fetchMock = jest.fn(async () => ({ ok: status < 300, status, json: async () => body }));
    global.fetch = fetchMock as unknown as typeof fetch;
}

const month = () => screen.getByTestId('financial-year-end-month') as HTMLSelectElement;
const day = () => screen.getByTestId('financial-year-end-day') as HTMLSelectElement;
const dayValues = () => Array.from(day().options).map((o) => o.value).filter(Boolean);

afterEach(() => Object.values(toast).forEach((f) => f.mockClear()));

describe('FinancialYearEndSetting', () => {
    it('asks for the day before saving, then saves both', async () => {
        answer(200, { financialYearEnd: { month: 6, day: 30 } });
        render(<FinancialYearEndSetting initial={null} />);
        expect(screen.queryByTestId('financial-year-end-day')).toBeNull();

        fireEvent.change(month(), { target: { value: '6' } });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(dayValues()).toHaveLength(30);

        fireEvent.change(day(), { target: { value: '30' } });
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith(EN.saved));
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('/api/t/acme/admin/financial-year-end');
        expect(JSON.parse((init as RequestInit).body as string)).toEqual({ month: 6, day: 30 });
    });

    it('never offers 29 February', () => {
        answer(200, {});
        render(<FinancialYearEndSetting initial={{ month: 2, day: 28 }} />);
        expect(dayValues()).toHaveLength(28);
    });

    it('a refused save puts the stored value back and shows the reason', async () => {
        answer(403, { error: { message: 'Only an Admin or Owner can change the financial year end.' } });
        render(<FinancialYearEndSetting initial={{ month: 12, day: 31 }} />);
        fireEvent.change(day(), { target: { value: '30' } });
        await waitFor(() =>
            expect(toast.error).toHaveBeenCalledWith('Only an Admin or Owner can change the financial year end.'),
        );
        expect(day().value).toBe('31');
        expect(month().value).toBe('12');
    });

    it('"Not set" clears it', async () => {
        answer(200, { financialYearEnd: null });
        render(<FinancialYearEndSetting initial={{ month: 12, day: 31 }} />);
        fireEvent.change(month(), { target: { value: '' } });
        await waitFor(() => expect(toast.success).toHaveBeenCalled());
        expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ month: null, day: null });
        expect(screen.queryByTestId('financial-year-end-day')).toBeNull();
    });
});
