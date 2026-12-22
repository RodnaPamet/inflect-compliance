'use client';

/**
 * One VAT return or VIES statement (Inflect Business P17).
 *
 *   Figures   every box, each summed one opening the documents behind it.
 *   Checks    what stops the return, then what to look at.
 *   Ledger    why the return and the ledger's VAT accounts differ, group by
 *             group, each difference signed by a person.
 *   Files     the exact files, with their checksums.
 *   History   НАП's answers and every revision for the month.
 *
 * Nothing here reaches НАП: a person uploads the files in the portal and
 * records what it answered. Each step names the version on screen, so a
 * return changed meanwhile is refused and read again.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle2, FileCheck, Inbox, Send, Undo2, Upload, XCircle } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { useToast } from '@/components/ui/hooks';
import { formatDate } from '@inflect/ui/lib/format-date';
import { taxMoney, taxPackageVariant, type TaxAdvanceBlock, type TaxPackageDetailWire } from '@/lib/erp/tax-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { BoxSheet } from './BoxSheet';
import { HandOffModal, type HandOffFacts } from './HandOffModal';
import { PackageBoxes } from './PackageBoxes';
import { PackageBridge } from './PackageBridge';
import { PackageFiles } from './PackageFiles';
import { PackageFindings } from './PackageFindings';
import { PackageHistory } from './PackageHistory';
import { PackageStepModal, type PackageStep } from './PackageStepModal';
import { ProcessingDecisionModal } from './ProcessingDecisionModal';
import { ReceiptModal } from './ReceiptModal';
import { SignoffModal } from './SignoffModal';
import { WithdrawModal } from './WithdrawModal';

type TabKey = 'figures' | 'checks' | 'ledger' | 'files' | 'history';
type Dialog = PackageStep | 'withdraw' | 'handoff' | 'receipt' | 'decision';

export function PackageClient({
    detail,
    advanceBlock,
    authorities,
}: {
    detail: TaxPackageDetailWire;
    /** Why the server would refuse to submit or approve it now, blockers and stale sources aside. */
    advanceBlock: TaxAdvanceBlock | null;
    /** Authorities in force the return may be handed off under. */
    authorities: HandOffFacts['authorities'];
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const router = useRouter();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const [tab, setTab] = useState<TabKey>('figures');
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [box, setBox] = useState<string | null>(null);
    const [signing, setSigning] = useState<string | null>(null);

    const { package: made, own, can, current, filing, unsigned, deadline, revisions } = detail;
    const status = made.packageStatus;
    const open = status === 'DRAFT' || status === 'PENDING_APPROVAL';
    const vat = made.taxService === 'VAT_RETURN';
    const title = t('erp.taxPackage.title', { service: t(`erp.tax.service.${made.taxService}`), period: made.periodCode });
    const refund = made.boxes['60'] > 0;

    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.tax.returns.colStatus'), value: t(`erp.taxPackage.status.${status}`), variant: taxPackageVariant(status), id: 'erp-tax-package-status' },
        { label: t('erp.tax.returns.colRevision'), value: String(made.revision) },
        ...(vat
            ? [
                  {
                      label: t(refund ? 'erp.taxPackage.refundable' : 'erp.taxPackage.payable'),
                      value: taxMoney(refund ? made.boxes['60'] : made.boxes['50'], made.currency, locale),
                      id: 'erp-tax-package-result',
                  },
              ]
            : []),
        { label: t('erp.tax.kpi.due'), value: formatDate(deadline.dueDay) },
        { label: t('erp.tax.returns.colIncoming'), value: made.incomingNumber ?? '—', id: 'erp-tax-package-incoming' },
    ];

    const may = {
        submit: can.submit && !advanceBlock,
        approve: can.approve && !advanceBlock,
        return: can.returnToPreparer,
        handoff: can.handOff,
        receipt: can.recordReceipt,
        decision: can.recordDecision,
        withdraw: can.withdraw,
    };
    const steps = [
        { key: 'submit', offered: may.submit, icon: <Send /> },
        { key: 'approve', offered: may.approve, icon: <CheckCircle2 /> },
        { key: 'return', offered: may.return, icon: <Undo2 /> },
        { key: 'handoff', offered: may.handoff, icon: <Upload /> },
        { key: 'receipt', offered: may.receipt, icon: <Inbox /> },
        { key: 'decision', offered: may.decision, icon: <FileCheck /> },
        { key: 'withdraw', offered: may.withdraw, icon: <XCircle /> },
    ] as const;
    const offered = steps.filter((s) => s.offered);

    const close = () => {
        setDialog(null);
        setSigning(null);
    };
    const done = (message: string) => {
        close();
        toast.success(message);
        router.refresh();
    };
    const stale = () => {
        close();
        toast.error(t('erp.tax.refusal.ERP_STALE_VERSION'));
        router.refresh();
    };
    const target = { id: made.id, version: made.version };
    const signingGroup = made.bridge.groups.find((g) => g.code === signing) ?? null;

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[
                {
                    label: t('erp.tax.title'),
                    href: `/t/${tenantSlug}/erp/tax?book=${encodeURIComponent(made.bookId)}&period=${made.periodCode}&view=returns`,
                },
                { label: title },
            ]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={
                offered.length > 0 ? (
                    <div className="flex flex-wrap gap-compact">
                        {offered.map((s) => (
                            <Button key={s.key} variant="secondary" icon={s.icon} onClick={() => setDialog(s.key)} id={`erp-tax-package-${s.key}`}>
                                {t(`erp.taxPackage.action.${s.key}`)}
                            </Button>
                        ))}
                    </div>
                ) : undefined
            }
            tabs={[
                { key: 'figures', label: t('erp.taxPackage.tabFigures') },
                { key: 'checks', label: t('erp.taxPackage.tabChecks'), count: made.findings.length },
                { key: 'ledger', label: t('erp.taxPackage.tabLedger'), count: unsigned.length },
                { key: 'files', label: t('erp.taxPackage.tabFiles'), count: made.files.length },
                { key: 'history', label: t('erp.taxPackage.tabHistory') },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                <InlineNotice variant={status === 'RECEIVED' || status === 'INVALIDATED' ? 'warning' : status === 'REJECTED' ? 'error' : status === 'ACCEPTED' ? 'success' : 'info'} id="erp-tax-package-stands">
                    {t(`erp.taxPackage.statusHint.${status}`)}
                    {made.closedCode && ` ${t(`erp.taxPackage.closed.${made.closedCode}`)}`}
                </InlineNotice>
                {!current && (
                    <InlineNotice variant="warning" id="erp-tax-package-outdated">
                        {t('erp.taxPackage.outdated')}
                    </InlineNotice>
                )}
                {open && made.blockerCount > 0 && (
                    <InlineNotice variant="error" id="erp-tax-package-blocked">
                        {t('erp.taxPackage.blocked', { count: made.blockerCount })}
                    </InlineNotice>
                )}
                {open && current && made.blockerCount === 0 && advanceBlock && (
                    <InlineNotice variant="warning" id="erp-tax-package-waits">
                        {advanceBlock === 'UNSIGNED' ? t('erp.taxPackage.waits.UNSIGNED', { count: unsigned.length }) : t(`erp.taxPackage.waits.${advanceBlock}`)}
                    </InlineNotice>
                )}
                {can.handOff && (
                    <InlineNotice variant="warning" id="erp-tax-package-not-handed-off">
                        {t('erp.taxPackage.handoff.waits')}
                    </InlineNotice>
                )}
                {made.approvedAlone && (
                    <InlineNotice variant="warning" id="erp-tax-package-alone">
                        {t('erp.taxPackage.approvedAlone')}
                    </InlineNotice>
                )}
                {made.amendmentBasis && (
                    <p className="text-sm text-content-muted" id="erp-tax-package-amends">
                        {t(`erp.taxPackage.amends.${made.amendmentBasis}`)}
                    </p>
                )}

                {tab === 'figures' && <PackageBoxes made={made} onOpen={setBox} />}
                {tab === 'checks' && <PackageFindings made={made} />}
                {tab === 'ledger' && <PackageBridge made={made} unsigned={unsigned} maySign={can.sign && current} onSign={setSigning} />}
                {tab === 'files' && <PackageFiles made={made} mayDownload={can.downloadFiles} />}
                {tab === 'history' && <PackageHistory made={made} revisions={revisions} />}
            </div>

            {(dialog === 'submit' || dialog === 'approve' || dialog === 'return') && (
                <PackageStepModal
                    step={dialog}
                    target={target}
                    own={own}
                    onClose={() => {
                        close();
                        // A refused step may have marked the return as out of date.
                        router.refresh();
                    }}
                    onStale={stale}
                    onDone={() => done(t(`erp.taxPackage.done.${dialog}`))}
                />
            )}
            {dialog === 'withdraw' && (
                <WithdrawModal
                    target={target}
                    maybeSubmitted={status === 'APPROVED' && filing?.status === 'HANDED_OFF'}
                    onClose={close}
                    onStale={stale}
                    onDone={() => done(t('erp.taxPackage.done.withdraw'))}
                />
            )}
            {dialog === 'handoff' && (
                <HandOffModal
                    facts={{
                        filing,
                        obligation: { bookId: made.bookId, service: made.taxService, periodLabel: made.periodCode, deadline: deadline.dueDay },
                        authorities,
                    }}
                    onClose={() => {
                        close();
                        // The month's filing may have been added before a refusal.
                        router.refresh();
                    }}
                    onStale={stale}
                    onDone={() => done(t('erp.taxPackage.done.handoff'))}
                />
            )}
            {dialog === 'receipt' && <ReceiptModal target={target} onClose={close} onStale={stale} onDone={() => done(t('erp.taxPackage.done.receipt'))} />}
            {dialog === 'decision' && (
                <ProcessingDecisionModal
                    target={target}
                    received={status === 'RECEIVED'}
                    onClose={close}
                    onStale={stale}
                    onDone={() => done(t('erp.taxPackage.done.decision'))}
                />
            )}
            {signingGroup && (
                <SignoffModal
                    target={target}
                    group={signingGroup}
                    currency={made.currency}
                    onClose={close}
                    onStale={stale}
                    onDone={() => done(t('erp.taxPackage.done.sign'))}
                />
            )}
            {box && <BoxSheet made={made} box={box} onClose={() => setBox(null)} />}
        </EntityDetailLayout>
    );
}
