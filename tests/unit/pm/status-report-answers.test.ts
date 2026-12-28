/**
 * A status report and the decision log (Islestone module 7.4d): what a person did is
 * theirs once it has committed, so a log that cannot be written never undoes it or
 * refuses it, and says so in a warning with no word of the report in it.
 */
const mockRecord = jest.fn();
const mockModel = jest.fn();
jest.mock('@/app-layer/usecases/module-answers', () => ({ recordModuleAnswerOutcome: (...a: unknown[]) => mockRecord(...a), moduleAnswerModel: (...a: unknown[]) => mockModel(...a) }));
const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({ logger: { ...jest.requireActual('@/lib/observability/logger').logger, warn: (...a: unknown[]) => mockWarn(...a) } }));

import type { RequestContext } from '@/app-layer/types';
import { marksGiven, tellOutcomes } from '@/app-layer/usecases/pm/status-report-answers';

const ctx = { tenantId: 't1', userId: 'u1', requestId: 'r1' } as unknown as RequestContext;
const drafted = (answerId: string) => ({ answerId, of: 1, changed: false, figuresReadAt: '2031-03-17T09:00:00.000Z' });

beforeEach(() => {
    for (const mock of [mockRecord, mockModel, mockWarn]) mock.mockReset();
});

it('tells the log of each answer, and of none where there is none', async () => {
    await tellOutcomes(ctx, []);
    expect(mockRecord).not.toHaveBeenCalled();
    await tellOutcomes(ctx, new Map([['a', 'ACCEPTED'], ['b', 'REJECTED']] as const));
    expect(mockRecord.mock.calls).toEqual([[ctx, 'a', 'ACCEPTED'], [ctx, 'b', 'REJECTED']]);
});

it('goes on when the log cannot be written, with a warning that quotes nothing', async () => {
    mockRecord.mockRejectedValue(new Error('no row for “PLT-1 Sign-in page”'));
    await expect(tellOutcomes(ctx, [['a', 'EDITED']])).resolves.toBeUndefined();
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockWarn.mock.calls)).not.toContain('PLT-1');
});

it('asks the log once for each answer of a save, and loads nothing for a save of a person’s own words', async () => {
    mockModel.mockResolvedValue('a-model');
    expect(await marksGiven(ctx, [{ key: 'SUMMARY', text: 'Mine' }])).toEqual(new Map());
    expect(mockModel).not.toHaveBeenCalled();
    const marks = await marksGiven(ctx, [{ key: 'SUMMARY', text: 'S', drafted: drafted('a') }, { key: 'DONE', text: 'D', drafted: drafted('a') }, { key: 'LEFT', text: 'L', drafted: null }]);
    expect(mockModel).toHaveBeenCalledTimes(1);
    expect([...marks]).toEqual([['SUMMARY', expect.objectContaining({ by: 'a-model', answer: 'a' })], ['DONE', expect.objectContaining({ by: 'a-model' })], ['LEFT', null]]);
});

it('refuses an answer this person was never given', async () => {
    mockModel.mockResolvedValue(null);
    await expect(marksGiven(ctx, [{ key: 'SUMMARY', text: 'S', drafted: drafted('of somebody else') }])).rejects.toMatchObject({ status: 400, details: { reason: 'REPORT_TEXT_DRAFT_UNKNOWN' } });
});
