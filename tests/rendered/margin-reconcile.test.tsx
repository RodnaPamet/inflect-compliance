/**
 * Whether a margin adds up, on its page (Infleqt Audit 8H): the state, each check with both sides
 * or why it was not checked, and the list's mark on a margin that does not reconcile.
 */
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => 'en'));

import { MarginReconciliation } from '@/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginReconciliation';
import { marginView } from '../helpers/margin';
import en from '../../messages/en.json';

afterEach(cleanup);
const words = en.auditProfitability.reconcile;
const textOf = (id: string) => document.getElementById(id)?.textContent ?? '';

describe('a margin’s reconciliation', () => {
    it('says a check that differs, with both sides to the cent', () => {
        render(
            <MarginReconciliation
                run={marginView({
                    reconciled: {
                        state: 'DIFFERS',
                        checks: [
                            { check: 'LINES', state: 'MATCH', run: { lines: 3, amount: null }, against: { lines: 3, amount: null } },
                            { check: 'REVENUE', state: 'DIFFERS', run: { lines: 3, amount: '100.5' }, against: { lines: 3, amount: '100.505' } },
                            { check: 'OWN_COST', state: 'NOT_CHECKED', why: 'SOME_GROUPS' },
                        ],
                    },
                })}
            />,
        );
        expect(textOf('margin-reconcile-state')).toBe(words.state.DIFFERS);
        expect(textOf('margin-reconcile-REVENUE')).toContain('This margin: 3 lines · 100.50 EUR · Held to: 3 lines · 100.51 EUR');
        expect(textOf('margin-reconcile-REVENUE')).toContain(words.badge.DIFFERS);
        expect(textOf('margin-reconcile-LINES')).toContain('This margin: 3 lines · Held to: 3 lines');
        expect(textOf('margin-reconcile-OWN_COST')).toContain(words.notChecked.SOME_GROUPS);
        expect(textOf('margin-reconcile-OWN_COST')).toContain(words.badge.NOT_CHECKED);
        expect(screen.getByText(words.exactly)).toBeTruthy();
    });

    it('says when it all matches', () => {
        const checks = (['LINES', 'REVENUE', 'OWN_COST', 'PERIODS', 'GROUPS'] as const).map((check) => ({
            check,
            state: 'MATCH' as const,
            run: { lines: 1, amount: '30' },
            against: { lines: 1, amount: '30' },
        }));
        render(<MarginReconciliation run={marginView({ reconciled: { state: 'MATCH', checks } })} />);
        expect(textOf('margin-reconcile-state')).toBe(words.state.MATCH);
        expect(document.querySelectorAll('#margin-reconcile li')).toHaveLength(5);
    });
});
