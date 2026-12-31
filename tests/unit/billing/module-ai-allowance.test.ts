/**
 * How much AI a month a module's seats include (Islestone module 8.1c): today, no
 * limit, for every module, any number of seats and both kinds of server. The rest is
 * shown with a stand-in amount.
 */
import { AI_TOKENS_A_SEAT, aiStandingOf, isAiMeasured, monthlyAiAllowance } from '@/lib/billing/module-ai-allowance';
import { GRANTED_MODULES } from '@/lib/modules/gate';

import { withAiAllowance } from '../../helpers/module-ai-allowance';

const MODES = ['SAAS', 'SELFHOSTED'] as const;

describe('how much AI a module’s seats include', () => {
    // The number is the owner's open question (decision 853). Whoever writes one changes this test, on purpose, with the owner's answer.
    it('is no limit today, for every module, any number of seats and every server', () => {
        expect(GRANTED_MODULES.length).toBeGreaterThanOrEqual(3);
        expect(Object.keys(AI_TOKENS_A_SEAT).sort()).toEqual([...GRANTED_MODULES].sort());
        for (const id of GRANTED_MODULES) {
            for (const mode of MODES) {
                expect(isAiMeasured(id, mode)).toBe(false);
                for (const seats of [null, 0, 1, 25, 100_000]) expect(monthlyAiAllowance(id, seats, mode)).toBeNull();
            }
        }
    });

    it('is so much for each seat once there is an amount, and that for one module alone', async () => {
        await withAiAllowance('PM', 1_000, () => {
            expect([0, 1, 25].map((seats) => monthlyAiAllowance('PM', seats, 'SAAS'))).toEqual([0, 1_000, 25_000]);
            expect([isAiMeasured('PM', 'SAAS'), isAiMeasured('CRM', 'SAAS'), isAiMeasured('ERP', 'SAAS')]).toEqual([true, false, false]);
            expect(monthlyAiAllowance('CRM', 25, 'SAAS')).toBeNull();
        });
        expect(AI_TOKENS_A_SEAT.PM).toBeNull();
    });

    it('stays no limit on a server its operator runs, and where nobody counts the seats', async () => {
        await withAiAllowance('PM', 1_000, () => {
            expect(isAiMeasured('PM', 'SELFHOSTED')).toBe(false);
            expect(monthlyAiAllowance('PM', 25, 'SELFHOSTED')).toBeNull();
            expect(monthlyAiAllowance('PM', null, 'SAAS')).toBeNull();
        });
    });

    it('is near its end from four fifths, and used up at the amount itself', () => {
        const at = (used: number) => aiStandingOf(used, 1_000);
        expect([0, 799, 800, 999, 1_000, 5_000].map(at)).toEqual(['FREE', 'FREE', 'NEAR', 'NEAR', 'USED_UP', 'USED_UP']);
        // No seat includes nothing, so there is nothing to begin with.
        expect(aiStandingOf(0, 0)).toBe('USED_UP');
    });
});
