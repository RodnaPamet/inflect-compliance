/**
 * When client data is not worked on (Infleqt Audit 6c): the window, the page's
 * question about it, and the limits a page works out its words from.
 */
import { DATASET_SUMMARY_TIMEOUT_MS, minutesToStore } from '@/lib/audit-datasets/limits';
import { isQuietEnd, quietUntil } from '@/lib/audit-datasets/quiet-hours';

const at = (time: string) => new Date(`2027-01-05T${time}Z`);

it.each([
    ['00:00:00.000', '2027-01-05T05:30:00.000Z'],
    ['05:29:59.999', '2027-01-05T05:30:00.000Z'],
    ['05:30:00.000', null],
    ['12:00:00.000', null],
    ['23:59:59.999', null],
])('at %s an import waits until %s', (time, until) => {
    expect(quietUntil(at(time))?.toISOString() ?? null).toBe(until);
});

it.each([
    ['23:49:59.999', null],
    ['23:50:00.001', '2027-01-06T05:30:00.000Z'],
    ['03:00:00.000', '2027-01-05T05:30:00.000Z'],
    ['05:30:00.000', null],
])('at %s a summary, which cannot stop half-way, waits until %s', (time, until) => {
    expect(quietUntil(at(time), DATASET_SUMMARY_TIMEOUT_MS)?.toISOString() ?? null).toBe(until);
});

it('tells the end of the quiet hours from any other time work goes on at', () => {
    expect([at('05:30:00.000'), at('05:30:00.001'), at('05:31:00.000')].map(isQuietEnd)).toEqual([true, false, false]);
});

it('says about how long storing takes at the pace', () => {
    expect([0, 1, 600_000, 600_001, 3_000_000].map(minutesToStore)).toEqual([1, 1, 1, 2, 5]);
});
