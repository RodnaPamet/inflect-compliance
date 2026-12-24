'use client';

/** Leave one record out, and say which ERP record stands for it when one does (Inflect Business P27.1). */
import { useState } from 'react';
import { SET_ASIDE_CODES, type MigrationKind } from '@/lib/erp/cutover/migration';
import { migrationPackPath, type MigrationPackWire, type MigrationRowWire } from '@/lib/erp/cutover/migration-ui';
import { ActModal } from '../../_shared/ActModal';
import { SelectField } from '../../_shared/SelectField';
import { useErpT } from '../../_shared/use-erp-ui';
import { useWholeList } from '../../payments/payees/use-whole-list';
import { useMigrationSend } from '../use-migration-send';
import type { PackActs } from './PackClient';

/** The kinds another record may name, and the list that holds what stands for one of them. */
const RECORDS: Readonly<Partial<Record<MigrationKind, string>>> = { CUSTOMERS: '/erp/customers?limit=100', SUPPLIERS: '/erp/suppliers?limit=100', ITEMS: '/erp/items?limit=100' };
interface ErpRecord { id: string; legalName?: string; itemLabel?: string; sku?: string }

export function SetAsideModal({ pack, kind, row, acts, onClose }: { pack: MigrationPackWire; kind: MigrationKind; row: MigrationRowWire; acts: PackActs; onClose: () => void }) {
    const t = useErpT();
    const act = useMigrationSend(acts.stale);
    const [code, setCode] = useState('');
    const [target, setTarget] = useState('');
    const standsFor = RECORDS[kind] !== undefined && (code === 'ENTERED_BY_HAND' || code === 'DUPLICATE_AT_SOURCE');
    const records = useWholeList<ErpRecord>(standsFor ? RECORDS[kind] ?? null : null);
    async function leave() {
        const done = await act.send(`${migrationPackPath(pack.id)}/rows/${encodeURIComponent(row.id)}/set-aside`, { code, ...(standsFor && target ? { targetId: target } : {}) });
        if (done.ok) acts.done(t('erp.migration.pack.setAsideDone'));
    }
    return (
        <ActModal
            id="erp-migration-set-aside" title={t('erp.migration.setAside.title')} confirm={t('erp.migration.setAside.confirm')} dismiss={t('erp.migration.action.cancel')}
            description={t('erp.migration.setAside.description', { record: row.sourceId ?? t('erp.migration.setAside.noName', { line: row.lineNo }) })}
            act={act} onConfirm={() => void leave()} onClose={onClose} disabled={!code}
        >
            <SelectField id="erp-migration-set-aside-code" label={t('erp.migration.setAside.why')} required value={code} onChange={setCode} options={SET_ASIDE_CODES.map((c) => ({ value: c, label: t(`erp.migration.setAsideCode.${c}`) }))} />
            {standsFor && (
                <SelectField
                    id="erp-migration-set-aside-record" label={t('erp.migration.setAside.record')} hint={t(records.failed ? 'erp.migration.setAside.recordFailed' : 'erp.migration.setAside.recordHint')} search
                    placeholder={t('erp.migration.setAside.recordNone')} value={target} onChange={setTarget} disabled={!records.items}
                    options={(records.items ?? []).map((r) => ({ value: r.id, label: r.legalName ?? [r.sku, r.itemLabel].filter(Boolean).join(' · ') }))}
                />
            )}
        </ActModal>
    );
}
