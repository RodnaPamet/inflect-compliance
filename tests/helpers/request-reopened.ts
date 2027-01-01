/** Data whose request was reopened after the import, as a page of work that stands on it is told (F3 order 1). */
import type { ReopenedUnder } from '@/lib/audit-datasets/request-reopened';

export const reopenedUnder = (over: Partial<ReopenedUnder> = {}): ReopenedUnder => ({
    dataset: { id: 'd-1', label: 'Stock at year end' },
    request: { id: 'rq-7', number: 7, title: 'Stock list' },
    state: 'SENT_BACK', on: '2026-01-14T09:00:00.000Z', added: 0, ...over,
});
