/**
 * What an import or a summary of client data asks about the hour and the
 * machine (Infleqt Audit 6c), which a suite states: it runs at any hour, on a
 * disk of any size.
 *
 *     jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
 *     jest.mock('@/app-layer/jobs/worker-stopping', () => jest.requireActual('../helpers/dataset-work').worker);
 *     jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
 */
const GIB = 1024 ** 3;

/** `quietUntil: null` is by day. */
export const machine: { quietUntil: Date | null; stopping: boolean; freeBytes: number } = { quietUntil: null, stopping: false, freeBytes: 100 * GIB };

export function resetMachine(): void {
    machine.quietUntil = null;
    machine.stopping = false;
    machine.freeBytes = 100 * GIB;
}

export const hours = {
    ...jest.requireActual<typeof import('@/lib/audit-datasets/quiet-hours')>('@/lib/audit-datasets/quiet-hours'),
    quietUntil: () => machine.quietUntil,
};

export const worker = {
    workerStopping: { get aborted() { return machine.stopping; } },
};

const room = jest.requireActual<typeof import('@/app-layer/services/upload-disk-room')>('@/app-layer/services/upload-disk-room');
type Store = Parameters<typeof room.couldEverFit>[0];
const space = async () => ({ freeBytes: machine.freeBytes, totalBytes: 250 * GIB });
/** A store that has a disk, as a local one has, has the disk of the machine that is stated. */
const stated = (store: Store): Store => ({ diskSpace: async () => (await store.diskSpace()) && space() });
export const disk: typeof room = {
    ...room,
    ownDisk: space,
    hasRoomForUpload: (store, ...rest) => room.hasRoomForUpload(stated(store), ...rest),
    hasRoomForPart: (store, ...rest) => room.hasRoomForPart(stated(store), ...rest),
    couldEverFit: (store, ...rest) => room.couldEverFit(stated(store), ...rest),
};
