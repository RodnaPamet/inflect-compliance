/**
 * P27: what one watch task is about, what its title gives away, and where the
 * records disagree about who acts for a company.
 */
import { ERP_AREA_STATES, type ErpArea } from '@/lib/erp/cutover/areas';
import type { UnsettledEffect, UnsettledEffectKind } from '@/lib/erp/cutover/unsettled';
import { UNSETTLED_EFFECT_ENTITY, authorityMismatches, watchSubjectOf, watchTitleOf } from '@/lib/erp/cutover/watch';
import { ERP_EVENT_CONTRACTS } from '@/lib/modules/erp/events';

const effect = (kind: UnsettledEffectKind, access: UnsettledEffect['access'], over: Partial<UnsettledEffect> = {}): UnsettledEffect => ({
    kind, access, id: 'r1', subjectId: 's1', bookId: 'b1', state: 'UNKNOWN', since: '2026-06-10T00:00:00.000Z', dueOn: null, overdue: false, ownerUserId: null, ...over,
});
const at = (state: string, nativeFrom: string | null = '2026-06-01') => ({ domainState: state, nativeFrom });
const all = (state: string): Partial<Record<ErpArea, { domainState: string; nativeFrom: string | null }>> => ({ SALES: at(state), PAYMENTS: at(state), FILINGS: at(state), PAYROLL: at(state) });
const check = (over: Partial<Parameters<typeof authorityMismatches>[0]>) => authorityMismatches({ rehearsal: false, today: '2026-06-15', areas: all('NATIVE'), issuerInForce: 'NATIVE_ERP', effects: [], ...over })
    .map((m) => `${m.code}:${m.area}:${m.count}`);

describe('one task per effect', () => {
    it('counts a payment batch once, however many lines wait, and everything else by its own record', () => {
        expect(watchSubjectOf(effect('PAYMENT_LINE', 'TREASURY', { id: 'line-1' }))).toBe(watchSubjectOf(effect('PAYMENT_DISPATCH', 'TREASURY', { id: 'sent-1' })));
        expect(watchSubjectOf(effect('FILING_ATTEMPT', 'BOOKS', { id: 'a' }))).not.toBe(watchSubjectOf(effect('FILING_ATTEMPT', 'BOOKS', { id: 'b' })));
    });

    it('gives payroll and illness one title that says neither', () => {
        const titles = [effect('NOI_PAPER', 'MEDICAL'), effect('DECLARATION_ATTEMPT', 'PAYROLL'), effect('REGISTER_RECORD', 'PAYROLL'), effect('LOST_EFFECT', 'PAYROLL')].map(watchTitleOf);
        expect(new Set(titles)).toEqual(new Set(['Find out what happened to something ERP sent']));
        expect(watchTitleOf(effect('FILING_HANDOFF', 'BOOKS'))).toBe('Find out whether a tax filing arrived');
    });

    it('every record an effect names is one the event may carry', () => {
        const carried = ERP_EVENT_CONTRACTS.find((c) => c.name === 'erp.effect.unconfirmed')?.entityTypes ?? [];
        expect([...carried].sort()).toEqual([...new Set(Object.values(UNSETTLED_EFFECT_ENTITY))].sort());
    });
});

describe('who acts for a company', () => {
    it('agrees when ERP issues and new sales come to it, or neither', () => {
        expect(check({})).toEqual([]);
        expect(check({ areas: {}, issuerInForce: 'EXTERNAL_HANDOFF' })).toEqual([]);
        expect(check({ areas: {}, issuerInForce: null })).toEqual([]);
    });

    it('finds the route on the wrong side, from the area\'s first day', () => {
        expect(check({ issuerInForce: 'EXTERNAL_HANDOFF' })).toEqual(['ROUTE_STILL_EXTERNAL:SALES:0']);
        expect(check({ issuerInForce: null })).toEqual(['ROUTE_STILL_EXTERNAL:SALES:0']);
        expect(check({ areas: { SALES: at('NATIVE', '2026-06-16') } })).toEqual(['ROUTE_ALREADY_NATIVE:SALES:0']);
        expect(check({ areas: all('RETURNED') })).toEqual(['ROUTE_ALREADY_NATIVE:SALES:0']);
    });

    it('a frozen area has no writer, so its route is not wrong', () => {
        expect(check({ areas: all('FROZEN') })).toEqual([]);
        expect(check({ areas: all('FROZEN'), issuerInForce: 'EXTERNAL_HANDOFF' })).toEqual([]);
    });

    it('counts what is still open in an area ERP does not write', () => {
        const effects = [effect('PAYMENT_LINE', 'TREASURY'), effect('PAYMENT_LINE', 'TREASURY'), effect('FILING_ATTEMPT', 'BOOKS'), effect('EXTERNAL_INVOICE', 'BOOKS'), effect('LOST_EFFECT', 'BOOKS')];
        expect(check({ effects })).toEqual([]);
        expect(check({ effects, areas: { ...all('NATIVE'), PAYMENTS: at('RETURNED') } })).toEqual(['OPEN_EFFECTS_OUTSIDE_ERP:PAYMENTS:2']);
    });

    it('a rehearsal has no former system to disagree with', () => {
        expect(check({ rehearsal: true, areas: {}, issuerInForce: 'NATIVE_ERP' })).toEqual([]);
        expect(ERP_AREA_STATES).toContain('RETURNED');
    });
});
