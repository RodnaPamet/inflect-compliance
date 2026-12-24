'use client';

/** The acts that decide a whole set (Inflect Business P27.1): state what its stock cost, accept it, take it back. */
import { useEffect, useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MIGRATION_WITHDRAW_CODES } from '@/lib/erp/cutover/migration';
import { migrationPackPath, type MigrationPackWire, type MigrationReadingWire } from '@/lib/erp/cutover/migration-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../../_shared/ActModal';
import { SelectField } from '../../_shared/SelectField';
import { useErpT } from '../../_shared/use-erp-ui';
import { useMigrationSend } from '../use-migration-send';
import type { PackActs } from './PackClient';

interface Props {
    pack: MigrationPackWire;
    acts: PackActs;
    onClose: () => void;
}

export function StockCostsModal({ pack, acts, onClose }: Props) {
    const t = useErpT();
    const act = useMigrationSend(acts.stale);
    async function state() {
        const done = await act.send<{ prepared: number }>(`${migrationPackPath(pack.id)}/stock-costs`, {});
        if (done.ok) acts.done(done.body.prepared > 0 ? t('erp.migration.pack.costsDone', { count: done.body.prepared }) : t('erp.migration.pack.costsNone'));
    }
    return (
        <ActModal
            id="erp-migration-costs" title={t('erp.migration.costs.title')} description={t('erp.migration.costs.description')} confirm={t('erp.migration.costs.confirm')}
            dismiss={t('erp.migration.action.cancel')} act={act} onConfirm={() => void state()} onClose={onClose}
        />
    );
}

/** The comparison is read when the dialog opens, and the server compares once more when the set is accepted. */
export function AcceptModal({ pack, acts, onClose }: Props) {
    const t = useErpT();
    const act = useMigrationSend(acts.stale);
    const read = useTenantSWR<MigrationReadingWire>(`${migrationPackPath(pack.id)}/reading`);
    const { mutate } = read;
    useEffect(() => void mutate(), [mutate]);
    async function accept() {
        const done = await act.send(`${migrationPackPath(pack.id)}/accept`, { expectedVersion: pack.version });
        if (done.ok) acts.done(t('erp.migration.pack.acceptedDone'));
        else if (done.reason === 'ERP_MIGRATION_DIFFERS') void mutate();
    }
    const differing = (read.data?.parts ?? []).filter((p) => p.state === 'DIFFERS').map((p) => t(`erp.migration.kind.${p.rowKind}`));
    return (
        <ActModal
            id="erp-migration-accept" title={t('erp.migration.accept.title')} description={t('erp.migration.accept.description')} confirm={t('erp.migration.accept.confirm')}
            dismiss={t('erp.migration.action.cancel')} act={act} onConfirm={() => void accept()} onClose={onClose} disabled={!read.data?.accepts}
        >
            {read.data ? (
                <InlineNotice variant={read.data.accepts ? 'success' : 'warning'} id="erp-migration-accept-reading">
                    {read.data.accepts ? t('erp.migration.accept.matches') : t('erp.migration.accept.differs', { names: differing.join(', ') })}
                </InlineNotice>
            ) : read.error ? (
                <InlineNotice variant="error" id="erp-migration-accept-reading">{t('erp.migration.reading.failed')}</InlineNotice>
            ) : (
                <p className="text-sm text-content-muted">{t('erp.migration.accept.reading')}</p>
            )}
        </ActModal>
    );
}

export function WithdrawModal({ pack, acts, onClose }: Props) {
    const t = useErpT();
    const act = useMigrationSend(acts.stale);
    const [code, setCode] = useState('');
    async function withdraw() {
        const done = await act.send(`${migrationPackPath(pack.id)}/withdraw`, { expectedVersion: pack.version, withdrawnCode: code });
        if (done.ok) acts.done(t('erp.migration.pack.withdrawnDone'));
    }
    return (
        <ActModal
            id="erp-migration-withdraw-dialog" title={t('erp.migration.withdraw.title')} description={t('erp.migration.withdraw.description')} confirm={t('erp.migration.action.withdraw')}
            dismiss={t('erp.migration.action.cancel')} danger act={act} onConfirm={() => void withdraw()} onClose={onClose} disabled={!code}
        >
            <SelectField id="erp-migration-withdraw-code" label={t('erp.migration.withdraw.why')} required value={code} onChange={setCode} options={MIGRATION_WITHDRAW_CODES.map((c) => ({ value: c, label: t(`erp.migration.withdrawCode.${c}`) }))} />
        </ActModal>
    );
}
