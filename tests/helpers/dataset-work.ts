/**
 * What an import or a summary of client data asks about the hour and the
 * machine (Infleqt Audit 6c), which a suite states: it runs at any hour, on a
 * disk of any size.
 *
 *     jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
 *     jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
 */
const GIB = 1024 ** 3;

/** `quietUntil: null` is by day. */
export const machine: { quietUntil: Date | null; freeBytes: number } = { quietUntil: null, freeBytes: 100 * GIB };

export function resetMachine(): void {
    machine.quietUntil = null;
    machine.freeBytes = 100 * GIB;
}

export const hours = {
    ...jest.requireActual<typeof import('@/lib/audit-datasets/quiet-hours')>('@/lib/audit-datasets/quiet-hours'),
    quietUntil: () => machine.quietUntil,
};

export const disk = {
    ...jest.requireActual<typeof import('@/app-layer/services/upload-disk-room')>('@/app-layer/services/upload-disk-room'),
    ownDisk: async () => ({ freeBytes: machine.freeBytes, totalBytes: 250 * GIB }),
};
