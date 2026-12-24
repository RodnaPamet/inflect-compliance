/**
 * What approving a module's proposal does, said beside the approve control
 * (Inflect Business P20.2b).
 *
 * Approving an ERP bank match settles nothing: it stages a match a second
 * person decides. A reviewer who thinks they just paid an invoice off would be
 * wrong, so the panel says it. Every other proposal reads as it did.
 */
import * as React from 'react';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../messages/en.json';
import { ProposalDiffPanel } from '@/components/agentic/ProposalDiffPanel';
import type { ProposalDiff } from '@/lib/agentic/proposal-diff-status';

const base = { status: 'CREATE', fields: [{ field: 'total', before: null, after: '480.00 EUR', changed: true }] } as unknown as ProposalDiff;

function show(diff: ProposalDiff) {
    render(
        <NextIntlClientProvider locale="en" messages={en}>
            <ProposalDiffPanel proposalId="p1" diff={diff} approveAction={<button type="button">Approve</button>} />
        </NextIntlClientProvider>,
    );
}

describe('the approval note', () => {
    it('says what approving a bank match does, beside the control', () => {
        show({ ...base, approvalNote: 'ERP_bank_match' });
        expect(screen.getByTestId('proposal-approval-note-p1')).toHaveTextContent(en.agents.proposals.approvalNote.ERP_bank_match);
        expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    });

    it('is absent where an action explains nothing', () => {
        show(base);
        expect(screen.queryByTestId('proposal-approval-note-p1')).not.toBeInTheDocument();
    });

    it('is absent where the proposal cannot be approved', () => {
        show({ ...base, status: 'PAYLOAD_UNREADABLE', fields: [], approvalNote: 'ERP_bank_match' });
        expect(screen.queryByTestId('proposal-approval-note-p1')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    });
});
