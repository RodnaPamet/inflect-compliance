/**
 * A message's words take the product's status colours: `sonner`'s own are under
 * 4.5:1 on its light tints (src/components/theme/AppToaster.tsx). The contrast
 * itself is measured in a browser (tests/e2e/pm-board-accessibility.spec.ts).
 */
import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { toast } from 'sonner';

import { AppToaster } from '@/components/theme/AppToaster';

jest.mock('@/components/theme/ThemeProvider', () => ({ useTheme: () => ({ theme: 'light' }) }));

it.each(['success', 'info', 'warning', 'error'] as const)('a message of the kind %s is written in the product colour', async (kind) => {
    render(<AppToaster />);
    act(() => void toast[kind]('Said'));
    const toaster = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-sonner-toaster]');
        expect(found).not.toBeNull();
        return found!;
    });
    expect(toaster.style.getPropertyValue(`--${kind}-text`)).toBe(`var(--content-${kind})`);
});
