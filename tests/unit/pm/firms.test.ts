/**
 * What an item waits on as ONE value, a person or a firm (Islestone module 8.4h): the
 * picker's, the filter's, the lane's, the figures' and the list asked for in words. Pure.
 * On real rows: `tests/integration/pm-firms.test.ts`.
 */
import { readListRequest } from '@/app-layer/domain/pm/list-request';
import { fieldWaits, segmentsOf } from '@/app-layer/domain/pm/analytics/waiting';
import { SetWorkItemWaitingOnSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { laneKeyOf } from '@/components/pm/work-items/board/board-model';
import { rowBelongs } from '@/components/pm/work-items/data/list-filters';
import { firmKey, firmOfKey, waitingOnColumns, waitingOnKeyOf, withFirm } from '@/lib/pm/firms/firm';
import { comparedFirmName, tidyFirmName } from '@/lib/pm/firms/name-hash';
import type { WorkItemRow, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { LIST_CONFIG, LIST_GROUND } from '../../helpers/pm-list-ground';

const onPerson = { waitingOnUserId: 'u1', waitingOnFirm: null } as unknown as WorkItemRow;
const onFirm = { waitingOnUserId: null, waitingOnFirm: { id: 'u1', name: 'Acme' } } as unknown as WorkItemRow;
const onNobody = { waitingOnUserId: null, waitingOnFirm: null } as unknown as WorkItemRow;

describe('whom an item waits on, as one value', () => {
    it('goes to the two columns and back, and never mistakes a firm for a person of the same id', () => {
        expect([onPerson, onFirm, onNobody].map(waitingOnKeyOf)).toEqual(['u1', 'firm:u1', null]);
        for (const key of ['u1', firmKey('u1'), null]) {
            const { waitingOnUserId, waitingOnFirmId } = waitingOnColumns(key);
            expect(waitingOnKeyOf({ waitingOnUserId, waitingOnFirm: waitingOnFirmId === null ? null : { id: waitingOnFirmId } })).toBe(key);
        }
        expect([firmOfKey('u1'), firmOfKey(null), firmOfKey(undefined), firmOfKey(firmKey('f'))]).toEqual([null, null, null, 'f']);
    });

    it('is the lane of a board and what a filter of the list compares', () => {
        const ctx = {} as Parameters<typeof laneKeyOf>[2];
        expect([onPerson, onFirm, onNobody].map((row) => laneKeyOf(row, 'waitingOn', ctx))).toEqual(['u1', 'firm:u1', '']);
        const belongs = (waitingOnId: string) => [onPerson, onFirm, onNobody].map((row) => rowBelongs({ waitingOnId }, row));
        expect(belongs('firm:u1')).toEqual(['no', 'yes', 'no']);
        expect(belongs('u1,none')).toEqual(['yes', 'no', 'yes']);
    });

    it('is one wait on a firm in the figures, and another as it passes to a person', () => {
        const fact = (at: string, waitingOnUserId: string | null, waitingOnFirmId: string | null) => ({ workItemId: 'i', projectId: 'p', teamId: 't', cycleId: null, stateCategory: 'STARTED' as const, deleted: false, at: new Date(at), seq: Date.parse(at), waitingOnUserId, waitingOnFirmId });
        const rows = [fact('2031-03-03T09:00:00Z', null, 'u1'), fact('2031-03-04T09:00:00Z', null, 'u1'), fact('2031-03-05T09:00:00Z', 'u1', null), fact('2031-03-06T09:00:00Z', null, null)];
        expect(fieldWaits(segmentsOf(rows, () => true, Date.parse('2031-03-10T00:00:00Z'))).map((w) => [w.party, w.pieces.length, w.running])).toEqual([['firm:u1', 1, false], ['u1', 1, false]]);
    });

    it('is asked for in words by the firm’s name, a retired one too, and an unknown one is refused by what there is', () => {
        const config: WorkItemViewConfig = { ...LIST_CONFIG, firms: [{ id: 'f-acme', name: 'Acme Sofia' }, { id: 'f-old', name: 'Globex', retired: true }] };
        const read = (waitingOn: string[]) => readListRequest({ leftOut: [], waitingOn }, { ...LIST_GROUND, config }, null);
        expect(read(['acme sofia', 'Globex', 'none'])).toMatchObject({ kind: 'LIST', view: { filters: { waitingOnId: ['firm:f-acme', 'firm:f-old', 'none'] } } });
        expect(read(['Initech'])).toMatchObject({ kind: 'UNCLEAR' });
        // Who holds an item is a person: a firm's name fits nobody there.
        expect(readListRequest({ leftOut: [], assignee: ['Acme Sofia'] }, { ...LIST_GROUND, config }, null)).toMatchObject({ kind: 'UNCLEAR' });
    });

    it('is written as a person or as a firm, never as both', () => {
        const takes = (body: unknown) => SetWorkItemWaitingOnSchema.safeParse(body).success;
        expect([{ userId: 'u1' }, { userId: null }, { firmId: 'f1' }].map(takes)).toEqual([true, true, true]);
        expect([{}, { firmId: null }, { userId: 'u1', firmId: 'f1' }, { userId: null, firmId: 'f1' }, { firmId: 'f1', name: 'Acme' }].map(takes)).toEqual([false, false, false, false, false]);
    });
});

describe('a firm’s name', () => {
    it('is kept as it was written, without the spaces nobody sees, and compared without its case and what has no width', () => {
        expect(tidyFirmName('  Акме \t Строй\nООД ')).toBe('Акме Строй ООД');
        // The same letter in one sign and in two.
        expect(tidyFirmName('Cafe\u0301')).toBe('Caf\u00e9');
        expect(new Set(['Акме Строй', ' АКМЕ  СТРОЙ ', 'Ак\u200bме Строй'].map(comparedFirmName)).size).toBe(1);
        expect(comparedFirmName('Acme')).not.toBe(comparedFirmName('Acme 2'));
        expect(comparedFirmName('\u200b\u00a0')).toBe('');
    });

    it('stands beside a person’s only where they are from one', () => {
        expect([withFirm('Ana', 'Acme'), withFirm('Ana', null), withFirm('Ana', undefined)]).toEqual(['Ana · Acme', 'Ana', 'Ana']);
    });
});
