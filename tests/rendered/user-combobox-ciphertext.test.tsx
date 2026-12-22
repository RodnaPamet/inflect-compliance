/**
 * The people picker never shows stored ciphertext as a name, and does show a
 * name that only begins like one.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }));

import { UserCombobox } from '@/components/ui/user-combobox';
import { encryptField } from '@/lib/security/encryption';

it('hides an undecrypted person behind their id, and shows a typed "v2:" name', async () => {
    const sealed = encryptField('Hidden Person');
    render(
        <UserCombobox
            id="owner"
            tenantSlug="acme"
            selectedId={null}
            onChange={() => {}}
            preloadedMembers={[
                { id: 'sealed-person', name: sealed, email: encryptField('hidden@example.com'), image: null },
                { id: 'typed', name: 'v2: Vera', email: 'vera@example.com', image: null },
            ]}
        />,
    );
    await userEvent.setup().click(screen.getByRole('combobox'));
    expect(await screen.findByText('v2: Vera · vera@example.com')).toBeInTheDocument();
    expect(screen.getByText('User sealed-p')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('v1:');
});
