/**
 * The payroll rule sets, their hash, the profile checks and the due days
 * (Inflect Business P23.1, P23.3).
 */
import fs from 'node:fs';
import path from 'node:path';
import * as brakes from '@/lib/erp/payroll/brakes';
import { contributionsDueOn, correctionContributionsDueOn, incomeTaxDueOn, isServiceMonth, liabilityDueOn, monthAfter, type RunDates } from '@/lib/erp/payroll/deadlines';
import { payrollRulesetHash } from '@/lib/erp/payroll/ruleset-hash';
import { PAYROLL_RULESETS, employerProfileProblems, rulesetByCode, rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import { PROFILE, rules } from './fixtures';

describe('rule sets', () => {
    it('changes the ceiling and the self-insured minimum on 1 August 2026', () => {
        const read = (m: string) => {
            const r = rules(m);
            return [r.code, r.maximumBaseMinor, r.selfInsuredMinimumMinor];
        };
        for (const m of ['2026-01', '2026-06', '2026-07']) expect(read(m)).toEqual(['BG-2026-01', 211_164, 55_066]);
        for (const m of ['2026-08', '2026-12']) expect(read(m)).toEqual(['BG-2026-08', 230_000, 62_020]);
    });

    it('has no rules outside 2026 and 2027: a new year is never guessed', () => {
        for (const m of ['2025-12', '2028-01', '2026-13', '2026-7', '']) expect(rulesetForPeriod(m)).toBeNull();
        expect(rulesetByCode('BG-2028-01')).toBeNull();
    });

    it('covers each month once', () => {
        for (let m = '2025-06'; m < '2028-06'; m = monthAfter(m)) {
            expect(PAYROLL_RULESETS.filter((r) => r.validFrom <= m && m <= r.validTo).length).toBeLessThanOrEqual(1);
        }
    });

    it('splits each fund as the law does in both years, and ships no schedule for categories I and II', () => {
        for (const r of PAYROLL_RULESETS) {
            expect(Object.keys(r.schedules).sort()).toEqual(['III:BORN_BEFORE_1960', 'III:BORN_FROM_1960']);
            const totals = Object.values(r.schedules).map((s) => [s.reduce((n, f) => n + f.employerBp, 0), s.reduce((n, f) => n + f.employeeBp, 0)]);
            // Without the accident rate: 18.52% employer and 13.78% employee for both cohorts
            expect(totals).toEqual([[1_852, 1_378], [1_852, 1_378]]);
            for (const [cohort, s] of Object.entries(r.schedules)) {
                // The one rate of state insurance a declaration states, without work accident: 10.92% and 8.38%, or 13.72% and 10.58% born before 1960
                const state = s.filter((f) => r.roundedTogether.includes(f.fund));
                expect([state.length, state.reduce((n, f) => n + f.employerBp, 0), state.reduce((n, f) => n + f.employeeBp, 0)]).toEqual(cohort === 'III:BORN_FROM_1960' ? [3, 1_092, 838] : [3, 1_372, 1_058]);
                expect(s.find((f) => f.fund === 'HEALTH')).toEqual({ fund: 'HEALTH', employerBp: r.healthEmployerBp, employeeBp: r.healthEmployeeBp });
            }
            // 0.15% of the minimum wage an hour: 0.9303 in 2026, 0.99 in 2027
            expect(r.minimumNightPerHourMilli).toBe((r.minimumWageMinor * 15) / 10);
        }
    });

    it('names a source with an address for every figure', () => {
        const notFigures = ['code', 'engine', 'validFrom', 'validTo', 'currency', 'rounding', 'sources'];
        for (const r of PAYROLL_RULESETS) {
            const sourced = new Set(r.sources.map((s) => s.rule));
            for (const key of Object.keys(r).filter((k) => !notFigures.includes(k))) expect({ key, sourced: sourced.has(key) }).toEqual({ key, sourced: true });
            for (const s of r.sources) {
                expect(s.url).toMatch(/^[a-z0-9.-]+\.bg\/|^kik-info\.com\//);
                expect(s.citation.length).toBeGreaterThan(10);
            }
        }
    });

    it('hashes the whole set, whatever the order of its keys', () => {
        const july = rules('2026-07');
        const hash = payrollRulesetHash(july);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        const reversed = Object.fromEntries(Object.entries(july).reverse()) as unknown as typeof july;
        expect(payrollRulesetHash(reversed)).toBe(hash);
        expect(payrollRulesetHash(rules('2026-08'))).not.toBe(hash);
        expect(payrollRulesetHash({ ...july, incomeTaxBp: 1_001 })).not.toBe(hash);
        expect(payrollRulesetHash({ ...july, sources: july.sources.slice(1) })).not.toBe(hash);
    });
});

describe('an employer profile', () => {
    const problems = (over: Partial<typeof PROFILE>) => employerProfileProblems({ ...PROFILE, ...over }, rules('2026-07'));

    it('accepts the limits themselves', () => {
        expect(problems({})).toEqual([]);
        expect(problems({ workAccidentBp: 40, nightPerHourMilli: 93_030, occupationFloorsMinor: { '1': 211_164, '9': 62_020 } })).toEqual([]);
        expect(problems({ workAccidentBp: 110 })).toEqual([]);
    });

    it('names everything outside them', () => {
        expect(problems({ economicActivityCode: ' ' })).toEqual(['ACTIVITY_CODE_MISSING']);
        expect(problems({ workAccidentBp: 39 })).toEqual(['WORK_ACCIDENT_RATE_OUT_OF_RANGE']);
        expect(problems({ workAccidentBp: 111 })).toEqual(['WORK_ACCIDENT_RATE_OUT_OF_RANGE']);
        expect(problems({ occupationFloorsMinor: {} })).toEqual(['FLOORS_MISSING']);
        expect(problems({ occupationFloorsMinor: { '10': 80_000 } })).toEqual(['FLOOR_GROUP_UNKNOWN']);
        expect(problems({ occupationFloorsMinor: { '1': 62_019 } })).toEqual(['FLOOR_BELOW_MINIMUM_WAGE']);
        expect(problems({ occupationFloorsMinor: { '1': 211_165 } })).toEqual(['FLOOR_ABOVE_MAXIMUM_BASE']);
        expect(problems({ overtimeBp: 4_999, holidayBp: 9_999, nightPerHourMilli: 93_029 })).toEqual([
            'OVERTIME_BELOW_MINIMUM', 'HOLIDAY_BELOW_MINIMUM', 'NIGHT_BELOW_MINIMUM',
        ]);
    });
});

describe('due days', () => {
    it('follows the withholding month for tax: July earned, August withheld, 25 September', () => {
        expect(incomeTaxDueOn('2026-08-05')).toBe('2026-09-25');
        expect(contributionsDueOn('2026-07')).toBe('2026-08-25');
        expect(contributionsDueOn('2026-12')).toBe('2027-01-25');
        // 25 October 2026 is a Sunday: the day stays nominal
        expect(contributionsDueOn('2026-09')).toBe('2026-10-25');
    });

    it('dates every liability of a run and of a correction', () => {
        const run: RunDates = { runKind: 'REGULAR', periodCode: '2026-07', accrualOn: '2026-07-31', paymentOn: '2026-08-05', withholdingOn: '2026-08-05' };
        const due = (r: RunDates) => (['NET_PAY', 'INCOME_TAX', 'STATE_INSURANCE', 'HEALTH_INSURANCE', 'NET_DEDUCTIONS'] as const).map((l) => liabilityDueOn(l, r));
        expect(due(run)).toEqual(['2026-08-05', '2026-09-25', '2026-08-25', '2026-08-25', null]);
        // Corrected in October: contributions follow the month it is accrued in
        const correction: RunDates = { ...run, runKind: 'DELTA', accrualOn: '2026-10-15', paymentOn: '2026-11-05', withholdingOn: '2026-11-05' };
        expect(due(correction)).toEqual(['2026-11-05', '2026-12-25', '2026-11-25', '2026-11-25', null]);
        expect(correctionContributionsDueOn('2026-12-31')).toBe('2027-01-25');
    });

    it('reads months strictly', () => {
        expect(['2026-01', '2026-12'].every(isServiceMonth)).toBe(true);
        expect(['2026-00', '2026-13', '2026-1', '2026-01-01', null, 202601].some(isServiceMonth)).toBe(false);
        expect(() => monthAfter('2026-13')).toThrow(RangeError);
    });
});

it('has three brakes, all released', () => {
    expect(brakes).toEqual({ ERP_PAYROLL_PREPARE_ACTIVE: true, ERP_PAYROLL_PAYOUT_ACTIVE: true, ERP_PAYROLL_DECLARATIONS_ACTIVE: true });
});

it('keeps Node crypto in the hash file alone, because the screens load the others', () => {
    const seen = new Set<string>();
    const visit = (file: string): string[] => {
        if (seen.has(file)) return [];
        seen.add(file);
        const source = fs.readFileSync(file, 'utf8');
        const imports = [...source.matchAll(/^(?:import|export)\s(?!type\b)[^;]*?from '([^']+)'/gm)].map((m) => m[1]);
        const own = imports.some((i) => /^(node:)?crypto$/.test(i)) ? [path.basename(file)] : [];
        const next = imports
            .filter((i) => i.startsWith('.') || i.startsWith('@/'))
            .map((i) => path.resolve(i.startsWith('@/') ? path.join(process.cwd(), 'src', i.slice(2)) : path.join(path.dirname(file), i)) + '.ts')
            .filter((f) => fs.existsSync(f));
        return [...own, ...next.flatMap(visit)];
    };
    const dir = path.join(process.cwd(), 'src/lib/erp/payroll');
    const mine = ['types', 'rulesets', 'accident-rates', 'reliefs', 'engine', 'episodes', 'delta', 'reconcile', 'posting', 'deadlines', 'brakes'].map((f) => path.join(dir, `${f}.ts`));
    expect(mine.flatMap(visit)).toEqual([]);
    expect(seen.size).toBeGreaterThan(mine.length); // it did follow the imports
    expect(visit(path.join(dir, 'ruleset-hash.ts'))).toEqual(['ruleset-hash.ts']);
});
