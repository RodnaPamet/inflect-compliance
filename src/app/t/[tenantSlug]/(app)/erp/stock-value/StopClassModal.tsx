'use client';

/** Stopping a cost class, or using it again (Inflect Business P26). Its goods and history stay. */
import { costClassPath, type CostClassRow } from '@/lib/erp/costing/value-ui';
import { useErpT } from '../_shared/use-erp-ui';
import { useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

export function StopClassModal({ row, onClose, onStale, onDone }: { row: CostClassRow; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useErpT();
    const { saving, error, send } = useValueSend(onStale);
    const act = row.active ? 'stop' : 'resume';
    async function save() {
        const done = await send(costClassPath(row.id), { expectedVersion: row.version, active: !row.active }, 'PATCH');
        if (done) onDone();
    }
    return (
        <ValueFormModal
            id="erp-cost-class-stop"
            title={t(`erp.stockValue.setup.class.${act}Title`, { label: row.label })}
            description={t(`erp.stockValue.setup.class.${act}Description`)}
            confirmLabel={t(`erp.stockValue.setup.class.${act}`)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        />
    );
}
