/** @jest-environment jsdom */
/**
 * The bow-tie panel's Diagram / List switch is one choice, not two actions.
 *
 * It was a pair of buttons whose selected side was painted primary, so a view
 * choice read as the page's main action, and nothing told a screen reader which
 * view was on. It is the shared toggle group now: a radio group with one side
 * checked, and choosing the other side changes what is drawn.
 */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => ({
        data: {
            projection: {
                event: { riskId: 'r1', title: 'Ledger outage', category: null, score: 12, ale: null },
                threats: [{ id: 't1', label: 'Expired certificate', tef: null, vulnerability: null }],
                preventiveBarriers: [],
                consequences: [],
                mitigatingBarriers: [],
            },
            graph: null,
        },
        error: undefined,
        mutate: jest.fn(),
    }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useMoneyFormatter: () => (v: number | null) => String(v),
}));
jest.mock('@/lib/content-i18n/use-content-text', () => ({
    useContentText: () => (text: string) => text,
}));

import { BowTiePanel } from '@/app/t/[tenantSlug]/(app)/risks/[riskId]/BowTiePanel';

describe('the bow-tie view switch', () => {
    it('opens on the diagram, and says so', () => {
        render(<BowTiePanel riskId="r1" />);
        const [diagram, list] = screen.getAllByRole('radio');
        expect(diagram).toBeChecked();
        expect(list).not.toBeChecked();
        expect(screen.getByTestId('risk-bowtie-empty')).toBeInTheDocument();
        expect(screen.queryByText('Expired certificate')).not.toBeInTheDocument();
    });

    it('draws the list once the list is chosen, and the diagram again after', () => {
        render(<BowTiePanel riskId="r1" />);
        fireEvent.click(screen.getAllByRole('radio')[1]);
        expect(screen.getAllByRole('radio')[1]).toBeChecked();
        expect(screen.getByText('Expired certificate')).toBeInTheDocument();
        expect(screen.queryByTestId('risk-bowtie-empty')).not.toBeInTheDocument();

        fireEvent.click(screen.getAllByRole('radio')[0]);
        expect(screen.getByTestId('risk-bowtie-empty')).toBeInTheDocument();
    });
});
