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
import { openSeal, sealDraft } from '@/lib/pm/status/draft-seal';

const ctx = { tenantId: 't1', userId: 'u1', requestId: 'r1' } as unknown as RequestContext;
const READ = '2031-03-17T09:00:00.000Z';
const texts = [{ key: 'SUMMARY', text: 'S' }, { key: 'DONE', text: 'D' }] as const;
const drafted = (answerId: string, reportId = 'r1') => ({ seal: sealDraft(ctx, { answerId, reportId, figuresReadAt: READ, texts }) });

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
    expect(await marksGiven(ctx, 'r1', [{ key: 'SUMMARY', text: 'Mine' }])).toEqual(new Map());
    expect(mockModel).not.toHaveBeenCalled();
    const marks = await marksGiven(ctx, 'r1', [{ key: 'SUMMARY', text: 'S', drafted: drafted('a') }, { key: 'DONE', text: 'D', drafted: drafted('a') }, { key: 'LEFT', text: 'L', drafted: null }]);
    expect(mockModel).toHaveBeenCalledTimes(1);
    expect([...marks]).toEqual([['SUMMARY', { by: 'a-model', answer: 'a', of: 2, changed: false, figures: READ }], ['DONE', expect.objectContaining({ by: 'a-model' })], ['LEFT', null]]);
});

it('refuses an answer this person was never given', async () => {
    mockModel.mockResolvedValue(null);
    await expect(marksGiven(ctx, 'r1', [{ key: 'SUMMARY', text: 'S', drafted: drafted('of somebody else') }])).rejects.toMatchObject({ status: 400, details: { reason: 'REPORT_TEXT_DRAFT_UNKNOWN' } });
});

it('refuses a seal of another report before it asks the log, and says itself whether a text was changed', async () => {
    mockModel.mockResolvedValue('a-model');
    await expect(marksGiven(ctx, 'r1', [{ key: 'SUMMARY', text: 'S', drafted: drafted('a', 'r2') }])).rejects.toMatchObject({ status: 400, details: { reason: 'REPORT_TEXT_DRAFT_UNKNOWN' } });
    expect(mockModel).not.toHaveBeenCalled();
    const marks = await marksGiven(ctx, 'r1', [{ key: 'SUMMARY', text: 'S and mine', drafted: drafted('a') }]);
    expect(marks.get('SUMMARY')).toMatchObject({ changed: true });
});

describe('a seal', () => {
    const { seal } = drafted('a');
    it('is this person’s, in this workspace, for this report, as it was given', () => {
        expect(openSeal(ctx, 'r1', seal)).toMatchObject({ answerId: 'a', of: 2, figuresReadAt: READ });
        const [body, mac] = seal.split('.') as [string, string];
        const forged = Buffer.from(Buffer.from(body, 'base64url').toString('utf8').replace('"a"', '"b"'), 'utf8').toString('base64url');
        const others = [openSeal({ ...ctx, userId: 'u2' }, 'r1', seal), openSeal({ ...ctx, tenantId: 't2' }, 'r1', seal), openSeal(ctx, 'r2', seal), openSeal(ctx, 'r1', `${forged}.${mac}`), openSeal(ctx, 'r1', body), openSeal(ctx, 'r1', `${body}.`), openSeal(ctx, 'r1', `${seal}.x`), openSeal(ctx, 'r1', 'x')];
        expect(others).toEqual(others.map(() => null));
    });
    it('knows a text by what a save stores of it, and none under another heading', () => {
        const open = openSeal(ctx, 'r1', drafted('a').seal)!;
        expect([open.changed('SUMMARY', ' S\r\n'), open.changed('SUMMARY', 's'), open.changed('SUMMARY', ''), open.changed('BLOCKED', 'S')]).toEqual([false, true, true, null]);
    });
    it('holds no word of a text', () => {
        const long = sealDraft(ctx, { answerId: 'a', reportId: 'r1', figuresReadAt: READ, texts: [{ key: 'SUMMARY', text: 'Billing moved' }] });
        expect(Buffer.from(long.split('.')[0]!, 'base64url').toString('utf8')).not.toContain('Billing');
    });
});
