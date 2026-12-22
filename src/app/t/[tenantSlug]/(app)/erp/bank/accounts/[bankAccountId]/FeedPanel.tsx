'use client';

/**
 * The feed of one bank account (Inflect Business P20.3c): the consent it
 * reads under, how far it has read, and what stops it. A feed reads and can
 * never pay. When the balances of two readings do not meet, it stops at a
 * gap, and a person either takes it back to the last checkpoint that held or
 * accepts the gap as it is.
 *
 * Two questions decide every button: what the feed's state allows
 * (`feed.can`, from the server) and what this person may do (`can`, from the
 * server too). An act names the version on screen; a refusal because the feed
 * changed meanwhile reads it again and asks for the act again.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import type { readErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import type { ErpBankAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import { apiGet } from '@/lib/api-client';
import { bankAmountText, rollBackTarget } from '@/lib/erp/bank-ui';
import type { Wire } from '@/lib/erp/ledger-ui';
import { erpSend, type ErpSendResult } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { BankFeedWire, BankReconciliationWire } from './BankAccountClient';
import { CheckpointsTable } from './BankAccountTables';
import { ConnectFeedModal } from './ConnectFeedModal';
import { RevokeFeedDialog } from './RevokeFeedDialog';

type ReadWire = Wire<Awaited<ReturnType<typeof readErpBankFeed>>>;
type Act = 'read' | 'pause' | 'revoke' | 'rollBack' | 'accept';

export function FeedPanel({
    account,
    feed,
    feedsActive,
    can,
    onFeed,
}: {
    account: BankReconciliationWire['account'];
    feed: BankFeedWire | null;
    feedsActive: boolean;
    can: ErpBankAffordances;
    /** The feed as an act left it. */
    onFeed: (feed: BankFeedWire) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [connecting, setConnecting] = useState(false);
    const [revoking, setRevoking] = useState(false);
    const [busy, setBusy] = useState<Act | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [said, setSaid] = useState<{ tone: 'success' | 'info' | 'warning'; text: string } | null>(null);
    const live = feed !== null && feed.revoked === null;
    const canConnect = can.approve && feedsActive && !live;

    async function act<T>(which: Act, path: string, body: unknown): Promise<Extract<ErpSendResult<T>, { ok: true }> | null> {
        if (!feed) return null;
        setBusy(which);
        setError(null);
        setSaid(null);
        const result = await erpSend<T>(apiUrl(`/erp/bank-feeds/${feed.id}/${path}`), body, t('erp.bank.feed.failed'));
        if (result.ok) {
            setBusy(null);
            return result;
        }
        setError(result.message);
        if (result.status === 409) {
            try {
                onFeed(await apiGet<BankFeedWire>(apiUrl(`/erp/bank-feeds/${feed.id}`)));
                if (result.reason === 'ERP_STALE_VERSION') setError(t('erp.bank.feed.stale'));
            } catch {
                // The refusal above is still what happened; the feed on screen stays as it was.
            }
        }
        setBusy(null);
        return null;
    }

    async function readNow() {
        const result = await act<ReadWire>('read', 'read', {});
        if (!result) return;
        const { outcome, failure, statements, counts, feed: next } = result.body;
        const got = statements > 0 ? ` ${t('erp.bank.feed.readCounts', { statements, new: counts.new, same: counts.same, review: counts.review })}` : '';
        const why = failure ? ` ${t(`erp.bank.feed.failure.${failure}`)}` : '';
        setSaid({ tone: outcome === 'CAUGHT_UP' ? 'success' : outcome === 'MORE_TO_READ' ? 'info' : 'warning', text: `${t(`erp.bank.feed.outcome.${outcome}`)}${got}${why}` });
        onFeed(next);
    }

    async function settle(which: 'rollBack' | 'accept', checkpointId?: string | null) {
        const body = which === 'accept' ? { action: 'ACCEPT_GAP' } : { action: 'ROLL_BACK', checkpointId: checkpointId ?? null };
        const result = await act<BankFeedWire>(which, 'settle', { expectedVersion: feed?.version, ...body });
        if (result) onFeed(result.body);
    }

    async function pause(paused: boolean) {
        const result = await act<BankFeedWire>('pause', 'pause', { expectedVersion: feed?.version, paused });
        if (result) onFeed(result.body);
    }

    async function revoke() {
        const result = await act<{ feed: BankFeedWire; providerReleased: boolean }>('revoke', 'revoke', { expectedVersion: feed?.version });
        if (!result) return;
        setSaid(result.body.providerReleased ? { tone: 'success', text: t('erp.bank.feed.revoked') } : { tone: 'warning', text: t('erp.bank.feed.revokedNotReleased') });
        onFeed(result.body.feed);
    }

    const gap = feed?.checkpoints.find((c) => c.id === feed.gapCheckpointId) ?? null;
    const target = feed ? feed.checkpoints.find((c) => c.id === rollBackTarget(feed.checkpoints)) : undefined;

    return (
        <div className="space-y-section">
            <div className="space-y-default">
                <p className="max-w-2xl text-sm text-content-muted">{t('erp.bank.feed.lead')}</p>
                {!feedsActive && (
                    <InlineNotice variant="warning" id="erp-bank-feed-off">
                        {t('erp.bank.feedsPaused')}
                    </InlineNotice>
                )}
                {error && (
                    <InlineNotice variant="error" id="erp-bank-feed-error">
                        {error}
                    </InlineNotice>
                )}
                {said && (
                    <InlineNotice variant={said.tone} id="erp-bank-feed-said">
                        {said.text}
                    </InlineNotice>
                )}
                {canConnect && (
                    <Button variant="primary" icon={<Plus />} onClick={() => setConnecting(true)} id="erp-bank-feed-connect">
                        {t('erp.bank.feed.add')}
                    </Button>
                )}
                {!feed && <InlineEmptyState title={t('erp.bank.feed.emptyTitle')} description={t('erp.bank.feed.emptyDesc')} />}
            </div>
            {feed && (
                <>
                    {gap && feed.can.settleGap && (
                        <InlineNotice variant="error" id="erp-bank-feed-gap">
                            <span className="flex flex-col gap-compact">
                                <span>{t('erp.bank.feed.gapBody', { day: formatDate(gap.throughDay), amount: bankAmountText(gap.gap, account.currency, locale) })}</span>
                                {(can.manage || can.approve) && (
                                    <span className="flex flex-wrap gap-tight">
                                        {can.manage && (
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                onClick={() => void settle('rollBack', target?.id ?? null)}
                                                loading={busy === 'rollBack'}
                                                disabled={busy !== null}
                                                id="erp-bank-feed-roll-back"
                                            >
                                                {target ? t('erp.bank.feed.rollBackTo', { day: formatDate(target.throughDay) }) : t('erp.bank.feed.rollBackToStart')}
                                            </Button>
                                        )}
                                        {can.approve && (
                                            <Button variant="secondary" size="sm" onClick={() => void settle('accept')} loading={busy === 'accept'} disabled={busy !== null} id="erp-bank-feed-accept-gap">
                                                {t('erp.bank.feed.acceptGap')}
                                            </Button>
                                        )}
                                    </span>
                                )}
                            </span>
                        </InlineNotice>
                    )}
                    <section className="space-y-default" aria-labelledby="erp-bank-feed-heading">
                        <div className="flex flex-wrap items-center gap-compact">
                            <Heading level={3} id="erp-bank-feed-heading">
                                {t('erp.bank.feed.consentHeading')}
                            </Heading>
                            <FeedBadge feed={feed} />
                        </div>
                        <dl className="grid gap-compact text-sm md:grid-cols-[auto_1fr]" id="erp-bank-feed-facts">
                            <dt className="text-content-muted">{t('erp.bank.feed.provider')}</dt>
                            <dd>{t('erp.bank.feed.providerSynthetic')}</dd>
                            <dt className="text-content-muted">{t('erp.bank.feed.scope')}</dt>
                            <dd>{t('erp.bank.feed.scopeRead')}</dd>
                            <dt className="text-content-muted">{t('erp.bank.feed.consentReference')}</dt>
                            <dd className="break-words">{feed.consent.reference}</dd>
                            <dt className="text-content-muted">{t('erp.bank.feed.consentExpires')}</dt>
                            <dd>{formatDate(feed.consent.expiresOn)}</dd>
                            <dt className="text-content-muted">{t('erp.bank.feed.lastSuccess')}</dt>
                            <dd>{feed.lastSuccessAt ? formatDateTime(feed.lastSuccessAt) : t('erp.bank.feedState.NEVER_READ')}</dd>
                            {/* A reading that did not succeed is told too, or the date above would read as the last try. */}
                            {feed.lastRead && feed.lastRead.outcome && feed.lastRead.at !== feed.lastSuccessAt && (
                                <>
                                    <dt className="text-content-muted">{t('erp.bank.feed.lastTry')}</dt>
                                    <dd id="erp-bank-feed-last-try">
                                        {formatDateTime(feed.lastRead.at)}. {t(`erp.bank.feed.outcome.${feed.lastRead.outcome}`)}
                                    </dd>
                                </>
                            )}
                        </dl>
                        {live && can.manage && (
                            <div className="flex flex-wrap gap-tight">
                                {feed.can.read && (
                                    <Button variant="secondary" onClick={() => void readNow()} loading={busy === 'read'} disabled={busy !== null} id="erp-bank-feed-read">
                                        {t('erp.bank.feed.readNow')}
                                    </Button>
                                )}
                                {feed.can.pause && (
                                    <Button variant="secondary" onClick={() => void pause(true)} loading={busy === 'pause'} disabled={busy !== null} id="erp-bank-feed-pause">
                                        {t('erp.bank.feed.pause')}
                                    </Button>
                                )}
                                {feed.can.resume && (
                                    <Button variant="secondary" onClick={() => void pause(false)} loading={busy === 'pause'} disabled={busy !== null} id="erp-bank-feed-resume">
                                        {t('erp.bank.feed.resume')}
                                    </Button>
                                )}
                                {feed.can.revoke && (
                                    <Button variant="destructive" onClick={() => setRevoking(true)} disabled={busy !== null} id="erp-bank-feed-revoke">
                                        {t('erp.bank.feed.revokeConfirm')}
                                    </Button>
                                )}
                            </div>
                        )}
                    </section>
                    <section className="space-y-default" aria-labelledby="erp-bank-checkpoints-heading">
                        <div className="space-y-tight">
                            <Heading level={3} id="erp-bank-checkpoints-heading">
                                {t('erp.bank.feed.checkpointsHeading')}
                            </Heading>
                            <p className="max-w-2xl text-sm text-content-muted">{t('erp.bank.feed.checkpointsBody')}</p>
                        </div>
                        {feed.checkpoints.length === 0 ? (
                            <p className="text-sm text-content-muted">{t('erp.bank.feed.checkpointsNone')}</p>
                        ) : (
                            <CheckpointsTable rows={feed.checkpoints} currency={account.currency} rollBack={live && can.manage && busy === null ? (id) => void settle('rollBack', id) : undefined} />
                        )}
                    </section>
                    <RevokeFeedDialog open={revoking} setOpen={setRevoking} onConfirm={revoke} />
                </>
            )}
            <ConnectFeedModal
                bankAccountId={account.id}
                open={connecting}
                onClose={() => setConnecting(false)}
                onConnected={(next) => {
                    setConnecting(false);
                    setError(null);
                    setSaid(null);
                    onFeed(next);
                }}
            />
        </div>
    );
}

/** One badge for the feed: ended, stopped at a gap, paused, out of consent, or reading. */
function FeedBadge({ feed }: { feed: BankFeedWire }) {
    const t = useTranslations('modules');
    const [variant, key] = feed.revoked
        ? (['neutral', 'REVOKED'] as const)
        : feed.gapCheckpointId
          ? (['error', 'GAP'] as const)
          : feed.paused
            ? (['warning', 'PAUSED'] as const)
            : feed.consent.expired
              ? (['error', 'CONSENT_EXPIRED'] as const)
              : (['success', 'READ'] as const);
    return (
        <StatusBadge variant={variant} size="sm">
            {t(`erp.bank.feedState.${key}`)}
        </StatusBadge>
    );
}
