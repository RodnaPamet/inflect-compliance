/**
 * Where a module is bought by the seat, its people picker lists somebody without a seat
 * and says why they cannot be chosen (#6939). Somebody a record names already can still be
 * taken out.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';

import { UserCombobox } from '@/components/ui/user-combobox';
import { TooltipProvider } from '@/components/ui/tooltip';
import enMessages from '../../messages/en.json';

const PEOPLE = [
    { id: 'seated', name: 'Sam Seated', email: 'sam@example.com', image: null },
    { id: 'none', name: 'Nora None', email: 'nora@example.com', image: null, withoutSeat: true },
];

function Picker({ start, onPick }: { start: string[]; onPick: (ids: string[]) => void }) {
    const [ids, setIds] = React.useState(start);
    return (
        <NextIntlClientProvider locale="en" messages={enMessages}>
            <TooltipProvider>
                <UserCombobox id="owner" tenantSlug="acme" multiple selectedIds={ids} seatsOf="CRM" preloadedMembers={PEOPLE}
                    onChange={(next) => { setIds(next); onPick(next); }} />
            </TooltipProvider>
        </NextIntlClientProvider>
    );
}

const choice = async (name: string) => (await screen.findAllByRole('option')).find((row) => row.textContent?.includes(name)) as HTMLElement;

it('lists somebody without a seat, and cannot be made to choose them', async () => {
    const onPick = jest.fn();
    const user = userEvent.setup();
    render(<Picker start={[]} onPick={onPick} />);
    await user.click(screen.getByRole('combobox'));
    const nora = await choice('Nora None');
    expect(nora).toHaveAttribute('aria-disabled', 'true');
    await user.click(nora).catch(() => {});
    expect(onPick).not.toHaveBeenCalled();
    await user.click(await choice('Sam Seated'));
    expect(onPick).toHaveBeenLastCalledWith(['seated']);
});

it('lets go of somebody who was chosen before their seat was taken back', async () => {
    const onPick = jest.fn();
    const user = userEvent.setup();
    render(<Picker start={['none']} onPick={onPick} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(await choice('Nora None'));
    expect(onPick).toHaveBeenLastCalledWith([]);
});
