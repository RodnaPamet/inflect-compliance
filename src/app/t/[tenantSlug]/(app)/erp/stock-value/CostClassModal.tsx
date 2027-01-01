'use client';

/** Adding a cost class, or renaming one (Inflect Business P26). Its code never changes. */
import { useState } from 'react';
import { costClassPath, type CostClassRow } from '@/lib/erp/costing/value-ui';
import { TextField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';
import { useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

export function CostClassModal({ row, onClose, onStale, onDone }: { /** Null adds a new one. */ row: CostClassRow | null; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useErpT();
    const [code, setCode] = useState('');
    const [label, setLabel] = useState(row?.label ?? '');
    const { saving, error, send } = useValueSend(onStale);
    const name = label.trim();
    const codeOk = /^[A-Z0-9_-]{1,32}$/.test(code.trim());
    async function save() {
        const done = row
            ? await send(costClassPath(row.id), { expectedVersion: row.version, label: name }, 'PATCH')
            : await send('/erp/stock-costing/classes', { code: code.trim(), label: name });
        if (done) onDone();
    }
    return (
        <ValueFormModal
            id="erp-cost-class"
            title={row ? t('erp.stockValue.setup.class.renameTitle', { code: row.code }) : t('erp.stockValue.setup.class.addTitle')}
            description={t(row ? 'erp.stockValue.setup.class.renameDescription' : 'erp.stockValue.setup.class.addDescription')}
            confirmLabel={t(row ? 'erp.stockValue.save' : 'erp.stockValue.setup.class.add')}
            disabled={name === '' || (row ? name === row.label : !codeOk)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            {!row && <TextField id="erp-cost-class-code" label={t('erp.stockValue.setup.class.code')} description={t('erp.stockValue.setup.class.codeHint')} value={code} onChange={(v) => setCode(v.toUpperCase())} maxLength={32} />}
            <TextField id="erp-cost-class-label" label={t('erp.stockValue.setup.class.label')} value={label} onChange={setLabel} maxLength={120} />
        </ValueFormModal>
    );
}
