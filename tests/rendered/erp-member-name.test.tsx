/**
 * @jest-environment jsdom
 *
 * Who prepared a correction is what the second person reads before approving
 * it. While the roster is still on its way nobody is called a former member
 * (Inflect Business P25.H, finding 2).
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';

const roster: { data?: { id: string; name: string | null; email: string }[]; error?: unknown } = {};
jest.mock('@/components/ui/user-combobox', () => ({ useTenantMembers: () => roster }));
jest.mock('@/lib/tenant-context-provider', () => ({ useTenantContext: () => ({ tenantSlug: 'acme' }) }));

import { useMemberName as useStockName } from '@/app/t/[tenantSlug]/(app)/erp/_shared/use-erp-ui';
import { useMemberName as usePurchasingName } from '@/app/t/[tenantSlug]/(app)/erp/purchasing/_shared/use-purchasing-ui';

function Names({ userId }: { userId: string | null }) {
    const stock = useStockName('Former member');
    const purchasing = usePurchasingName('Former member');
    return (
        <>
            <p data-testid="stock">{stock(userId) ?? 'nobody'}</p>
            <p data-testid="purchasing">{purchasing(userId)}</p>
        </>
    );
}

const shown = () => [screen.getByTestId('stock').textContent, screen.getByTestId('purchasing').textContent];

afterEach(() => {
    delete roster.data;
    delete roster.error;
});

describe('a colleague named on the stock and purchasing screens', () => {
    it('is not called a former member while the roster is still being read', () => {
        render(<Names userId="u1" />);
        expect(shown()).toEqual(['…', '…']);
    });

    it('is named once it has answered, and only somebody it does not hold is a former member', () => {
        roster.data = [{ id: 'u1', name: 'Ivan Petrov', email: 'ivan@example.test' }];
        const { rerender } = render(<Names userId="u1" />);
        expect(shown()).toEqual(['Ivan Petrov', 'Ivan Petrov']);
        rerender(<Names userId="gone" />);
        expect(shown()).toEqual(['Former member', 'Former member']);
        rerender(<Names userId={null} />);
        expect(shown()).toEqual(['nobody', 'Former member']);
    });
});
