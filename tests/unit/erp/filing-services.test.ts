/**
 * The two filings and the shared readings of their periods (Inflect Business
 * P19): each service writes and names its own file, and says for itself how a
 * filed period is corrected and why it may not be handed off yet.
 */
import { packetServiceOf } from '@/app-layer/usecases/erp/filing/services';
import { cleanFilingPeriod } from '@/app-layer/usecases/erp/filing/support';
import { ERP_PACKET_SERVICES } from '@/lib/erp/filing/contract';

const book = { taxpayerId: '200000001' } as Parameters<ReturnType<typeof packetServiceOf>['fileOf']>[0];
const reasonOf = (run: () => unknown) => {
    try {
        run();
        return 'ok';
    } catch (e) {
        return (e as { details?: { reason?: string } }).details?.reason ?? String(e);
    }
};

it('has one service of its own for each filing', () => {
    expect(ERP_PACKET_SERVICES.map((s) => packetServiceOf(s).service)).toEqual([...ERP_PACKET_SERVICES]);
    expect(reasonOf(() => packetServiceOf('CIT_ANNUAL_RETURN').fileOf(book, '2026', 'SAFT_XML'))).not.toBe('ok');
    expect(reasonOf(() => packetServiceOf('SAF_T').fileOf(book, '2026-02', 'CIT_SCHEDULE'))).not.toBe('ok');
});

it('reads a period only as its own service writes it', () => {
    expect(cleanFilingPeriod('SAF_T', '2026-02')).toEqual({ periodLabel: '2026-02', datasetKind: 'MONTHLY' });
    expect(cleanFilingPeriod('SAF_T', '2026').datasetKind).toBe('ANNUAL');
    expect(cleanFilingPeriod('CIT_ANNUAL_RETURN', '2026').periodLabel).toBe('2026');
    for (const bad of ['2026-02', '26', '', null, 2026]) expect(reasonOf(() => cleanFilingPeriod('CIT_ANNUAL_RETURN', bad))).toBe('ERP_FIELD_INVALID');
});

it('corrects a tax return once by law, whatever was replaced before the deadline', () => {
    const cit = packetServiceOf('CIT_ANNUAL_RETURN');
    expect(cit.correctionBasis('2025', '2026-06-30', 3)).toBe('REPLACE_BEFORE_DEADLINE');
    expect(cit.correctionBasis('2025', '2026-07-01', 0)).toBe('STATUTORY_CORRECTION');
    expect(cit.correctionBasis('2025', '2026-07-01', 1)).toBe('WRITTEN_NOTICE');
    expect(cit.correctionBasis('2025', '2026-10-01', 0)).toBe('WRITTEN_NOTICE');
    expect(cit.correctionBasis('2015', '2026-07-01', 0)).toMatchObject({ reason: 'ERP_CIT_TOO_OLD' });
});

it('hands off neither the 2026 return nor any SAF-T file yet', () => {
    expect(packetServiceOf('CIT_ANNUAL_RETURN').handoffRefusal('2026')).toMatchObject({ reason: 'ERP_CIT_FORM_NOT_PUBLISHED' });
    expect(packetServiceOf('SAF_T').handoffRefusal('2026-02')).toMatchObject({ reason: 'ERP_SAFT_VALIDATOR_UNVERIFIED' });
});
