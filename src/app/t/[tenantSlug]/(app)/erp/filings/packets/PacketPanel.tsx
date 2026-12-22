'use client';

/**
 * The filing packets of one period (Inflect Business P19): what was prepared,
 * where each stands, and preparing the next one. The corporate tax and SAF-T
 * pages both show it. A packet holds the figures and files exactly as they
 * were read, so a period keeps every version of its own.
 */
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { FileCheck, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { OPEN_PACKET_STATUSES, type ErpPacketService } from '@/lib/erp/filing/contract';
import { filingPacketsPath, PACKET_STATE_VARIANT, packetHref, packetState, type FilingPacketsWire } from '@/lib/erp/filing/filing-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { filingReadReason, useFilingRefusal } from '../use-filing-send';
import { BuildProgress } from './BuildProgress';
import { usePacketBuild } from './use-packet-build';

export interface PacketPanelProps {
    readonly tenantSlug: string;
    readonly bookId: string;
    readonly service: ErpPacketService;
    /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD..YYYY-MM-DD`. */
    readonly periodLabel: string;
    /** The page's own answer: a packet may be prepared now. */
    readonly canPrepare: boolean;
    /** Why not, when it may not. */
    readonly blockedNote?: string;
}

/** Keyed by the period, so a page that moves to another one never shows this one's progress. */
export function PacketPanel(props: PacketPanelProps) {
    return <Panel key={`${props.bookId}|${props.service}|${props.periodLabel}`} {...props} />;
}

function Panel({ tenantSlug, bookId, service, periodLabel, canPrepare, blockedNote }: PacketPanelProps) {
    const t = useTranslations('modules');
    const toast = useToast();
    const refusal = useFilingRefusal();
    const read = useTenantSWR<FilingPacketsWire>(filingPacketsPath(bookId, service, periodLabel));
    const { mutate } = read;
    // Kept until a packet was prepared, so a request that got no answer is not made twice.
    const [commandId, setCommandId] = useState(() => newErpCommandId('packet'));
    const build = usePacketBuild(
        useCallback(
            (packet) => {
                void mutate();
                if (!packet) return;
                setCommandId(newErpCommandId('packet'));
                toast.success(t(packet.packetStatus === 'INVALIDATED' ? 'erp.filings.build.outdated' : 'erp.filings.build.done'));
            },
            [mutate, t, toast],
        ),
    );
    const rows = read.data?.rows ?? [];
    const newest = rows[0] ?? null;
    const open = newest !== null && newest.settledOutcome === null && (OPEN_PACKET_STATUSES as readonly string[]).includes(newest.packetStatus);
    const mayPrepare = (read.data?.can.prepare ?? false) && canPrepare;
    const offerNew = mayPrepare && !open && newest?.settledOutcome !== 'ACCEPTED' && newest?.settledOutcome !== 'REJECTED';
    const unfinished = newest?.packetStatus === 'BUILDING' ? newest : null;

    return (
        <section className="space-y-default" data-testid="packet-panel" aria-labelledby="erp-packets-title">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <div className="min-w-0 flex-1 space-y-tight">
                    <Heading level={2} id="erp-packets-title">
                        {t('erp.filings.packets.title')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('erp.filings.packets.description')}</p>
                </div>
                {offerNew && (
                    <Button
                        variant="primary"
                        icon={<FileCheck />}
                        onClick={() => void build.run('/erp/filings/packets', { bookId, service, periodLabel, commandId })}
                        disabled={build.building}
                        id="erp-packet-prepare"
                    >
                        {t('erp.filings.packets.prepare')}
                    </Button>
                )}
                {unfinished && mayPrepare && (
                    <Button variant="secondary" icon={<Play />} onClick={() => void build.resume(unfinished)} disabled={build.building} id="erp-packet-continue">
                        {t('erp.filings.packets.continue')}
                    </Button>
                )}
            </div>
            {build.building && <BuildProgress steps={build.steps} />}
            {build.error && <InlineNotice variant="error">{build.error}</InlineNotice>}
            {!canPrepare && blockedNote && !open && <InlineNotice variant="info">{blockedNote}</InlineNotice>}
            {newest?.settledOutcome && <InlineNotice variant="info">{t(`erp.filings.packets.settled.${newest.settledOutcome}`)}</InlineNotice>}
            {read.error && !read.data && (
                <InlineNotice variant="error">{filingReadReason(read.error) ? refusal(filingReadReason(read.error)) : t('erp.filings.loadFailed')}</InlineNotice>
            )}
            {read.data && rows.length === 0 && !build.building && (
                <InlineEmptyState title={t('erp.filings.packets.none')} description={t('erp.filings.packets.noneHint')} />
            )}
            {rows.length > 0 && (
                <ul className="space-y-compact">
                    {rows.map((row) => {
                        const state = packetState(row);
                        return (
                            <ShadedRow as="li" key={row.id} padding="none">
                                <div className="flex flex-wrap items-center gap-x-default gap-y-tight p-3">
                                    <Link
                                        href={packetHref(tenantSlug, row.id)}
                                        prefetch={false}
                                        className="font-medium text-content-info hover:underline"
                                        id={`erp-packet-${row.revision}`}
                                    >
                                        {t('erp.filings.packets.version', { revision: row.revision })}
                                    </Link>
                                    <StatusBadge variant={PACKET_STATE_VARIANT[state] ?? 'neutral'}>{t(`erp.filings.packetState.${state}`)}</StatusBadge>
                                    <span className="text-sm text-content-muted">{t('erp.filings.packets.prepared', { at: formatDateTime(row.createdAt) })}</span>
                                    {row.blockerCount > 0 && (
                                        <span className="text-sm text-content-error">{t('erp.filings.packets.blockers', { count: row.blockerCount })}</span>
                                    )}
                                    {row.warningCount > 0 && (
                                        <span className="text-sm text-content-muted">{t('erp.filings.packets.warnings', { count: row.warningCount })}</span>
                                    )}
                                    {row.deadline && row === newest && !row.settledOutcome && (
                                        <span className="text-sm text-content-muted">{t('erp.filings.packets.due', { day: formatDate(row.deadline.dueDay) })}</span>
                                    )}
                                </div>
                            </ShadedRow>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
