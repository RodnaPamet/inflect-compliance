'use client';

/**
 * One bank account (Inflect Business P20.3c).
 *
 *   Reconciliation  the bank's closing balance beside the ledger's, with
 *                   every named part of the difference and what is left.
 *   Statements      what was read, and a file import checked before it is
 *                   recorded.
 *   To decide       lines the server could not tell apart from a
 *                   transaction it already holds.
 *   Feed            the consent the bank is read under, and how far it read.
 *
 * What may be done comes from the server: `can` is this person's standing,
 * and a feed's own `can` is what its state allows. Anything recorded on one
 * tab changes the others, so each act reads them all again.
 */
import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import type { ErpBankFeedView } from '@/app-layer/usecases/erp/bank-feeds';
import type { ErpBankReconciliationView } from '@/app-layer/usecases/erp/bank-reconciliation';
import type { listErpBankStatements } from '@/app-layer/usecases/erp/bank-statements';
import type { ErpBankAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import { bankReconciliationPath, bankStatementsPath, ERP_BANK_STATE_VARIANT } from '@/lib/erp/bank-ui';
import type { Wire } from '@/lib/erp/ledger-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { useAssistantBook } from '../../use-assistant-book';
import { FeedPanel } from './FeedPanel';
import { ReconciliationPanel } from './ReconciliationPanel';
import { ReviewPanel } from './ReviewPanel';
import { StatementsPanel } from './StatementsPanel';

export type BankReconciliationWire = Wire<ErpBankReconciliationView>;
export type BankStatementsWire = Wire<Awaited<ReturnType<typeof listErpBankStatements>>>;
export type BankFeedWire = Wire<ErpBankFeedView>;
type TabKey = 'reconciliation' | 'statements' | 'review' | 'feed';

export function BankAccountClient({
    initialReconciliation,
    initialStatements,
    initialFeed,
    feedsActive,
    can,
}: {
    initialReconciliation: BankReconciliationWire;
    initialStatements: BankStatementsWire;
    initialFeed: BankFeedWire | null;
    feedsActive: boolean;
    can: ErpBankAffordances;
}) {
    const t = useTranslations('modules');
    const href = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const router = useRouter();
    const [tab, setTab] = useState<TabKey>('reconciliation');
    const { account } = initialReconciliation;
    useAssistantBook(account.bookId);

    const latest = useTenantSWR<BankReconciliationWire>(bankReconciliationPath(account.id), { fallbackData: initialReconciliation });
    const statementsRead = useTenantSWR<BankStatementsWire>(bankStatementsPath(account.id), { fallbackData: initialStatements });
    const now = latest.data ?? initialReconciliation;
    const statements = statementsRead.data ?? initialStatements;
    // Held here, so what an act answered is still shown after a tab is left.
    const [feed, setFeed] = useState(initialFeed);
    // With feeds off there is nothing to connect, but a feed that was
    // connected can still be revoked or taken back to a checkpoint.
    const showsFeed = feedsActive || feed !== null;
    const readLatest = latest.mutate;
    const readStatements = statementsRead.mutate;
    const refresh = useCallback(() => {
        void readLatest();
        void readStatements();
    }, [readLatest, readStatements]);

    const [reopening, setReopening] = useState(false);
    const [reopenFailed, setReopenFailed] = useState<string | null>(null);
    async function reopen() {
        setReopening(true);
        const body = { expectedVersion: account.version, reopen: true };
        const result = await erpSend(apiUrl(`/erp/bank-accounts/${account.id}`), body, t('erp.bank.account.reopenFailed'), 'PATCH');
        setReopenFailed(result.ok ? null : result.message);
        setReopening(false);
        // What this person may do on an account in use is the server's to say.
        if (result.ok) {
            refresh();
            router.refresh();
        }
    }

    const meta: MetaItem[] = [
        {
            kind: 'status',
            label: t('erp.bank.account.metaState'),
            value: t(`erp.bank.state.${now.state}`),
            variant: ERP_BANK_STATE_VARIANT[now.state],
            id: 'erp-bank-account-state',
        },
        { label: t('erp.bank.account.metaNumber'), value: `•••• ${account.identifierTail}` },
        { label: t('erp.bank.account.metaCurrency'), value: account.currency },
        // A long account name wraps: the strip keeps a value on one line, which a phone cuts off.
        { label: t('erp.bank.account.metaLedgerAccount'), value: <span className="whitespace-normal">{`${account.ledgerAccountCode ?? ''} ${account.ledgerAccountLabel ?? ''}`.trim() || '—'}</span> },
    ];

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.bank.overview.title'), href: href(`/erp/bank?book=${account.bookId}`) }, { label: account.label }]}
            title={account.label}
            meta={<MetaStrip items={meta} />}
            tabs={[
                { key: 'reconciliation', label: t('erp.bank.account.tabReconciliation') },
                { key: 'statements', label: t('erp.bank.account.tabStatements') },
                { key: 'review', label: t('erp.bank.account.tabReview'), count: now.linesInReview },
                ...(showsFeed ? [{ key: 'feed' as const, label: t('erp.bank.account.tabFeed') }] : []),
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {account.status === 'CLOSED' && (
                    <InlineNotice variant="info" id="erp-bank-account-closed">
                        <span className="flex flex-wrap items-center gap-compact">
                            <span>{t('erp.bank.account.closed')}</span>
                            {can.reopen && (
                                <Button variant="secondary" size="sm" onClick={() => void reopen()} loading={reopening} disabled={reopening} id="erp-bank-account-reopen">
                                    {t('erp.bank.account.reopen')}
                                </Button>
                            )}
                        </span>
                    </InlineNotice>
                )}
                {reopenFailed && (
                    <InlineNotice variant="error" id="erp-bank-account-reopen-error">
                        {reopenFailed}
                    </InlineNotice>
                )}
                {(latest.error || statementsRead.error) && (
                    <InlineNotice variant="error" id="erp-bank-account-error">
                        {t('erp.bank.account.loadFailed')}
                    </InlineNotice>
                )}
                {tab === 'reconciliation' && <ReconciliationPanel latest={now} statements={statements.items} />}
                {tab === 'statements' && (
                    <StatementsPanel account={account} statements={statements} canImport={can.manage} onImported={refresh} onReview={() => setTab('review')} />
                )}
                {tab === 'review' && <ReviewPanel bankAccountId={account.id} canDecide={can.manage} canCorrect={can.approve} onDecided={refresh} />}
                {tab === 'feed' && (
                    <FeedPanel
                        account={account}
                        feed={feed}
                        feedsActive={feedsActive}
                        can={can}
                        onFeed={(next) => {
                            setFeed(next);
                            refresh();
                        }}
                    />
                )}
            </div>
        </EntityDetailLayout>
    );
}
