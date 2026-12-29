/**
 * What a change of "Waiting on" leaves behind, for the audit log and for what listens
 * (Islestone modules A10a and 8.4h): ids of people and firms, and which of the two columns
 * moved. A stand-in transaction. On real rows: `tests/integration/pm-firms.test.ts`.
 */
import { recordWaitingOn } from '@/app-layer/usecases/pm/waiting-on';

const mockLog = jest.fn();
const mockEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({ logEvent: async (_db: unknown, _ctx: unknown, entry: unknown) => mockLog(entry) }));
jest.mock('@/app-layer/usecases/pm/automation-events', () => ({ recordWorkItemEvent: (_db: unknown, _ctx: unknown, name: string, _item: unknown, data: unknown) => mockEvent(name, data) }));

type Args = Parameters<typeof recordWaitingOn>;
const item = (waitingOnUserId: string | null, waitingOnFirmId: string | null) => ({ id: 'i-1', number: 7, project: { keyPrefix: 'WEB' }, waitingOnUserId, waitingOnFirmId }) as unknown as Args[2];
const record = async (from: Args[2], to: Args[3], reason?: string) => {
    await recordWaitingOn({} as Args[0], {} as Args[1], from, to, reason);
    return mockLog.mock.calls.at(-1)![0] as { action: string; detailsJson: { changedFields: string[]; summary?: string }; metadata: Record<string, unknown> };
};

it('says from whom to whom, by id, and names the column that moved', async () => {
    const onto = await record(item('u-1', null), { userId: null, firmId: 'f-1' });
    expect(onto).toMatchObject({ action: 'WORK_ITEM_WAITING_ON_CHANGED', entityId: 'i-1', metadata: { fromUserId: 'u-1', toUserId: null, fromFirmId: null, toFirmId: 'f-1' } });
    expect(onto.detailsJson.changedFields).toEqual(['waitingOnUserId', 'waitingOnFirmId']);
    expect((await record(item(null, 'f-1'), { userId: null, firmId: 'f-2' })).detailsJson.changedFields).toEqual(['waitingOnFirmId']);
    expect((await record(item('u-1', null), { userId: 'u-2', firmId: null })).detailsJson.changedFields).toEqual(['waitingOnUserId']);
    expect(mockEvent.mock.calls[0]).toEqual(['WORK_ITEM_WAITING_ON_CHANGED', { fromUserId: 'u-1', toUserId: null, fromFirmId: null, toFirmId: 'f-1' }]);
});

it('gives the reason where nobody chose it', async () => {
    const ended = await record(item(null, 'f-1'), { userId: null, firmId: null }, 'A review round opened');
    expect(ended).toMatchObject({ detailsJson: { summary: 'A review round opened' }, metadata: { reason: 'A review round opened', fromFirmId: 'f-1', toFirmId: null } });
});
