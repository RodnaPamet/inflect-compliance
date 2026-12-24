/** What the warehouse panels hand each other (Inflect Business P25.2c). Types only. */
import type { BinRow, MovementDetail } from '../_shared/stock-types';

/** The movement a finished piece of work wrote. */
export interface WorkDone {
    kind: 'received' | 'dispatched' | 'transferred';
    movementId: string;
    movementNumber: number;
    /** What is on its way now, for a transfer. */
    transferNumber: number | null;
}

export interface WorkAnswer {
    movement: Pick<MovementDetail, 'id' | 'movementNumber'>;
}

export interface WorkPanelProps {
    warehouseId: string;
    bins: readonly BinRow[];
    /** New movements are paused. */
    disabled: boolean;
    onDone: (done: WorkDone) => void;
    onDirty: (dirty: boolean) => void;
    onStartOver: () => void;
}
