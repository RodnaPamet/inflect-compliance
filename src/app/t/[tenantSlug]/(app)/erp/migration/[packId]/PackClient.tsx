'use client';

/**
 * One set of records from the former system (Inflect Business P27.1).
 *
 *   Overview        what comes next, each kind and where it stands, what is signed
 *   Records         every record, why one is held, and setting one aside
 *   Reconciliation  what was signed against what ERP holds
 *
 * Every act is offered as the server says (`can`) and names the version on
 * screen. A set changed meanwhile is read again and the person acts again.
 */
import { useCallback, useState } from 'react';
import { BadgeCheck, Coins, PenLine, RefreshCw, Undo2, Upload } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { MigrationKind } from '@/lib/erp/cutover/migration';
import { MIGRATION_PACK_VARIANT, migrationListHref, migrationNext, migrationPackPath, type MigrationNext, type MigrationPackWire } from '@/lib/erp/cutover/migration-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useErpT, useMemberName } from '../../_shared/use-erp-ui';
import { useMigrationSend } from '../use-migration-send';
import { AcceptModal, StockCostsModal, WithdrawModal } from './DecisionModals';
import { LoadModal } from './LoadModal';
import { PackOverview } from './PackOverview';
import { PackReading } from './PackReading';
import { PackRows } from './PackRows';
import { SignModal } from './SignModal';
import { UploadModal } from './UploadModal';

type TabKey = 'overview' | 'records' | 'reconciliation';
type Dialog = 'upload' | 'sign' | 'accept' | 'withdraw' | 'costs' | { load: MigrationKind };

/** The tone of what comes next: done, held, or somebody's turn. */
const toneOf = (next: MigrationNext) => (next === 'ACCEPTED' ? 'success' : next === 'HELD' ? 'warning' : 'info');

export interface PackActs {
    /** Reads the set again, and everything read beside it. */
    reread: () => void;
    /** Closes the dialog, says what was done and reads the set again. */
    done: (message: string) => void;
    /** The set changed meanwhile: closes the dialog, says so and reads it again. */
    stale: () => void;
}

export function PackClient({ initial }: { initial: MigrationPackWire }) {
    const t = useErpT();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const nameOf = useMemberName(t('erp.migration.pack.someone'));
    const read = useTenantSWR<MigrationPackWire>(migrationPackPath(initial.id), { fallbackData: initial });
    const pack = read.data ?? initial;
    const [tab, setTab] = useState<TabKey>('overview');
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const { mutate } = read;
    const reread = useCallback(() => void mutate(), [mutate]);
    const stale = useCallback(() => {
        setDialog(null);
        toast.error(t('erp.migration.refusal.ERP_STALE_VERSION'));
        reread();
    }, [toast, t, reread]);
    const done = useCallback(
        (message: string) => {
            setDialog(null);
            toast.success(message);
            reread();
        },
        [toast, reread],
    );
    const acts: PackActs = { reread, done, stale };
    const refresh = useMigrationSend(stale);
    async function readApprovals() {
        if ((await refresh.send(`${migrationPackPath(pack.id)}/refresh`, {})).ok) done(t('erp.migration.pack.refreshed'));
    }

    const next = migrationNext(pack);
    const { can } = pack;
    const hasRows = pack.parts.some((p) => p.rowCount > 0);
    const title = t('erp.migration.pack.title', { no: pack.packNo, name: pack.sourceLabel });
    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.migration.col.state'), value: t(`erp.migration.packStatus.${pack.packStatus}`), variant: MIGRATION_PACK_VARIANT[pack.packStatus], id: 'erp-migration-status' },
        { label: t('erp.migration.col.day'), value: formatDate(pack.cutoverDay) },
        { label: t('erp.migration.pack.exportedAt'), value: formatDate(pack.sourceExportedAt) },
        { label: t('erp.migration.col.currency'), value: t(`erp.migration.create.currencyName.${pack.sourceCurrency}`) },
        ...(pack.signedByUserId ? [{ label: t('erp.migration.pack.signedBy'), value: nameOf(pack.signedByUserId) ?? '' }] : []),
        ...(pack.acceptedByUserId ? [{ label: t('erp.migration.pack.acceptedBy'), value: nameOf(pack.acceptedByUserId) ?? '' }] : []),
    ];
    const steps = [
        { key: 'upload', offered: can.stageKinds.length > 0, icon: <Upload />, act: () => setDialog('upload') },
        { key: 'sign', offered: can.sign && hasRows, icon: <PenLine />, act: () => setDialog('sign') },
        { key: 'refresh', offered: can.refresh && next !== 'LOAD' && next !== 'LOADER', icon: <RefreshCw />, act: () => void readApprovals() },
        { key: 'costs', offered: can.stateStockCosts, icon: <Coins />, act: () => setDialog('costs') },
        { key: 'accept', offered: can.accept && next === 'ACCEPT', icon: <BadgeCheck />, act: () => setDialog('accept') },
    ].filter((s) => s.offered);
    // The step that moves the set on stays in sight on a phone; the others go behind the menu there.
    const lead = steps.at(-1)?.key;
    const button = (s: (typeof steps)[number]) => {
        const busy = s.key === 'refresh' && refresh.saving;
        return (
            <Button key={s.key} variant="secondary" icon={s.icon} onClick={s.act} loading={busy} disabled={busy} id={`erp-migration-${s.key}`}>
                {t(`erp.migration.action.${s.key}`)}
            </Button>
        );
    };

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.migration.title'), href: migrationListHref(tenantSlug, pack.bookId) }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={
                steps.length > 0 || can.withdraw ? (
                    <>
                        {steps.map((s) =>
                            s.key === lead ? (
                                <PrimaryAction key={s.key}>{button(s)}</PrimaryAction>
                            ) : (
                                <OverflowAction key={s.key} label={t(`erp.migration.action.${s.key}`)} onSelect={s.act}>
                                    {button(s)}
                                </OverflowAction>
                            ),
                        )}
                        {can.withdraw && (
                            <Button variant="secondary" icon={<Undo2 />} onClick={() => setDialog('withdraw')} id="erp-migration-withdraw">
                                {t('erp.migration.action.withdraw')}
                            </Button>
                        )}
                    </>
                ) : undefined
            }
            tabs={[
                { key: 'overview', label: t('erp.migration.pack.tabOverview') },
                { key: 'records', label: t('erp.migration.pack.tabRecords'), count: pack.parts.reduce((n, p) => n + p.rowCount, 0) },
                { key: 'reconciliation', label: t('erp.migration.pack.tabReconciliation') },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {(refresh.error || read.error) && (
                    <InlineNotice variant="error" id="erp-migration-error">
                        {refresh.error ?? t('erp.migration.refusal.generic')}
                    </InlineNotice>
                )}
                <InlineNotice variant={toneOf(next)} id="erp-migration-next">
                    {t(`erp.migration.next.${next}`)}
                    {pack.withdrawnCode && ` ${t('erp.migration.withdrawnFor', { name: t(`erp.migration.withdrawCode.${pack.withdrawnCode}`) })}`}
                    {pack.approvedAlone && ` ${t('erp.migration.acceptedAlone')}`}
                </InlineNotice>
                {tab === 'overview' && <PackOverview pack={pack} onLoad={(load) => setDialog({ load })} />}
                {tab === 'records' && <PackRows pack={pack} acts={acts} />}
                {tab === 'reconciliation' && <PackReading pack={pack} />}
            </div>
            {dialog === 'upload' && <UploadModal pack={pack} acts={acts} onClose={() => setDialog(null)} />}
            {dialog === 'sign' && <SignModal pack={pack} acts={acts} onClose={() => setDialog(null)} />}
            {dialog === 'accept' && <AcceptModal pack={pack} acts={acts} onClose={() => setDialog(null)} />}
            {dialog === 'withdraw' && <WithdrawModal pack={pack} acts={acts} onClose={() => setDialog(null)} />}
            {dialog === 'costs' && <StockCostsModal pack={pack} acts={acts} onClose={() => setDialog(null)} />}
            {dialog !== null && typeof dialog === 'object' && <LoadModal pack={pack} kind={dialog.load} acts={acts} onClose={() => setDialog(null)} />}
        </EntityDetailLayout>
    );
}
