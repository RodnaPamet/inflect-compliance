'use client';

/**
 * One fixed asset (Inflect Business P18).
 *
 *   Details        what it is, its components, accounting beside tax.
 *   Schedule       the months posted and the months to come.
 *   Cost centres   who carries its depreciation, and since when.
 *   Changes        transfers, impairments, estimates and the disposal.
 *
 * A step is offered only where the server would take it, and names the
 * version on screen; what changed meanwhile is refused and read again. The
 * page says what holds the asset up and who can move it on.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle2, Pencil, Send, Undo2, XCircle } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import {
    assetMoney, assetNumberText, assetPath, assetStatusVariant, assetSteps, carryingOf, changeSteps, closedReasonKey, writtenOffOf, type AssetDetailWire, type AssetEventWire, type AssetViewer,
} from '@/lib/erp/assets/register-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { CloseModal } from '../CloseModal';
import { StepModal } from '../StepModal';
import { AssetChanges, type ChangeStep } from './AssetChanges';
import { AssetFacts } from './AssetFacts';
import { AssetSchedule } from './AssetSchedule';
import { AssetShares } from './AssetShares';
import { ChangeModal } from './ChangeModal';

type TabKey = 'details' | 'schedule' | 'shares' | 'changes';
type AssetAct = 'submit' | 'approve' | 'change' | 'reject' | 'withdraw';
type Dialog = { about: 'asset'; act: AssetAct } | { about: 'change'; act: ChangeStep; event: AssetEventWire };

export function AssetClient({ asset, viewer }: { asset: AssetDetailWire; viewer: AssetViewer }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const router = useRouter();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const [tab, setTab] = useState<TabKey>('details');
    const [dialog, setDialog] = useState<Dialog | null>(null);

    const status = asset.assetStatus;
    const may = assetSteps(asset, viewer);
    const waiting = asset.events.some((e) => e.eventStatus === 'PROPOSED');
    const money = (minor: string) => assetMoney(minor, asset.currency, locale);
    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.assetRegister.colStatus'), value: t(`erp.assetRegister.status.${status}`), variant: assetStatusVariant(status), id: 'erp-asset-status' },
        { label: t('erp.assetRegister.detail.number'), value: assetNumberText(asset.assetNumber) },
        { label: t('erp.assetRegister.register.colCost'), value: money(asset.costMinor), id: 'erp-asset-cost' },
        { label: t('erp.assetRegister.register.colWrittenOff'), value: money(writtenOffOf(asset)), id: 'erp-asset-written-off' },
        { label: t('erp.assetRegister.register.colCarrying'), value: money(carryingOf(asset)), id: 'erp-asset-carrying' },
    ];
    const offered = (
        [
            { act: 'submit', icon: <Send /> },
            { act: 'approve', icon: <CheckCircle2 /> },
            { act: 'change', icon: <Pencil /> },
            { act: 'reject', icon: <XCircle /> },
            { act: 'withdraw', icon: <Undo2 /> },
        ] as const
    ).filter((s) => may[s.act]);

    const close = () => setDialog(null);
    const done = (message: string) => {
        close();
        toast.success(message);
        router.refresh();
    };
    const stale = () => {
        close();
        toast.error(t('erp.assetRegister.refusal.ERP_STALE_VERSION'));
        router.refresh();
    };

    const path = assetPath(asset.bookId, asset.id);
    const target = dialog?.about === 'change' ? { path: `${path}/events/${dialog.event.id}/${dialog.act}`, expectedVersion: dialog.event.version } : { path: `${path}/${dialog?.act}`, expectedVersion: asset.version };
    const said = dialog && t(`erp.assetRegister.done.${dialog.about}.${dialog.act}`);
    const modal = { ...target, onClose: close, onStale: stale, onDone: () => said && done(said) };
    /** Approving moves the cost only where the purchase was booked to another account. */
    const movesCost = asset.sourceKind !== 'OPENING' && asset.sourceAccount !== null && asset.sourceAccount !== asset.accounts.costAccount;

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.assetRegister.title'), href: `/t/${tenantSlug}/erp/assets?book=${encodeURIComponent(asset.bookId)}` }, { label: asset.label }]}
            title={asset.label}
            meta={<MetaStrip items={meta} />}
            actions={
                offered.length > 0 ? (
                    <div className="flex flex-wrap gap-compact">
                        {offered.map((s) => (
                            <Button key={s.act} variant="secondary" icon={s.icon} onClick={() => setDialog({ about: 'asset', act: s.act })} id={`erp-asset-${s.act}`}>
                                {t(`erp.assetRegister.action.${s.act}`)}
                            </Button>
                        ))}
                    </div>
                ) : undefined
            }
            tabs={[
                { key: 'details', label: t('erp.assetRegister.detail.tabDetails') },
                { key: 'schedule', label: t('erp.assetRegister.detail.tabSchedule') },
                { key: 'shares', label: t('erp.assetRegister.shares.heading') },
                { key: 'changes', label: t('erp.assetRegister.detail.tabChanges'), count: asset.events.length },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {status !== 'ACTIVE' && (
                    <InlineNotice variant={status === 'REJECTED' ? 'warning' : 'info'} id="erp-asset-stands">
                        {t(`erp.assetRegister.statusHint.${status}`)}
                        {asset.closedCode && ` ${t(`erp.assetRegister.reason.${closedReasonKey(asset.closedCode)}`)}`}
                    </InlineNotice>
                )}
                {may.ownWork && (
                    <InlineNotice variant="warning" id="erp-asset-own-work">
                        {t('erp.assetRegister.detail.ownWork')}
                    </InlineNotice>
                )}
                {waiting && tab !== 'changes' && (
                    <InlineNotice variant="info" id="erp-asset-change-waits">
                        {t('erp.assetRegister.detail.changeWaits')}
                    </InlineNotice>
                )}
                {tab === 'details' && <AssetFacts asset={asset} viewer={viewer} />}
                {tab === 'schedule' && <AssetSchedule asset={asset} />}
                {tab === 'shares' && <AssetShares asset={asset} />}
                {tab === 'changes' && <AssetChanges asset={asset} viewer={viewer} onStep={(act, event) => setDialog({ about: 'change', act, event })} />}
            </div>

            {dialog?.act === 'submit' && <StepModal act="submitAsset" {...modal} />}
            {dialog?.act === 'approve' && <StepModal act={dialog.about === 'asset' ? 'approveAsset' : 'approveChange'} alone={dialog.about === 'asset' ? may.alone : changeSteps(dialog.event, viewer).alone} asksEntryDate={dialog.about === 'asset' && movesCost} {...modal} />}
            {dialog?.act === 'reject' && <CloseModal act={dialog.about === 'asset' ? 'rejectAsset' : 'rejectChange'} {...modal} />}
            {dialog?.act === 'withdraw' && <CloseModal act={dialog.about === 'asset' ? 'withdrawAsset' : 'withdrawChange'} {...modal} />}
            {dialog?.act === 'change' && (
                <ChangeModal
                    asset={asset}
                    onClose={close}
                    onStale={stale}
                    onDone={() => {
                        setTab('changes');
                        if (said) done(said);
                    }}
                />
            )}
        </EntityDetailLayout>
    );
}
