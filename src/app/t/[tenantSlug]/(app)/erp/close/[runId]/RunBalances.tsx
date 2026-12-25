'use client';

/**
 * The balances ERP does not keep itself (Inflect Business P18): the bank's,
 * the payroll's and the store's, each stated from its own system as of the
 * last day of the month, and compared with the ledger only once a second
 * person approved it. Bank accounts whose statements are in ERP, and the
 * payroll of a month ERP pays, are read from ERP, so nobody states them.
 */
import Link from 'next/link';
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { ERP_CLOSE_PENDING_CODES } from '@/lib/erp/close/codes';
import { ERP_EXTERNAL_CLOSE_SOURCES, type ErpExternalCloseSourceCode } from '@/lib/erp/close/contract';
import {
    CLOSE_CLOSED_CODES,
    CLOSE_IMPORT_VARIANT,
    accountsReadFromBank,
    closeBase,
    closeCodeKey,
    closeMoney,
    closeVariant,
    isWorkingClose,
    type CloseImportRow,
    type CloseImportsWire,
    type ClosePeriod,
    type CloseRights,
    type CloseRunWire,
} from '@/lib/erp/close/close-ui';
import { DecisionModal, type CloseDecisionStep } from '../DecisionModal';
import { ImportModal } from './ImportModal';
import type { ClosePersonName } from '../use-people';

function ImportCard({ row, rights, open, fromPayRuns, nameOf, onStep }: { row: CloseImportRow; rights: CloseRights; open: boolean; fromPayRuns: boolean; nameOf: ClosePersonName; onStep: (step: CloseDecisionStep) => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const waiting = open && row.importStatus === 'PENDING_REVIEW';
    const own = row.preparedByUserId === rights.userId;
    const steps: CloseDecisionStep[] = waiting && rights.approve && (!own || rights.onePersonAllowed) ? (fromPayRuns ? ['reject'] : ['approve', 'reject']) : [];
    return (
        <ShadedRow as="li" className="space-y-compact text-sm" data-testid={`erp-close-import-${row.id}`}>
            <div className="flex flex-wrap items-center gap-compact">
                <StatusBadge variant={closeVariant(CLOSE_IMPORT_VARIANT, row.importStatus)}>{t(`erp.close.importStatus.${closeCodeKey(CLOSE_IMPORT_VARIANT, row.importStatus)}`)}</StatusBadge>
                {row.approvedAlone && <StatusBadge variant="warning">{t('erp.close.approvedAlone')}</StatusBadge>}
                <span className="text-content-muted">{t('erp.close.balances.statedBy', { name: nameOf(row.preparedByUserId, 'by'), when: formatDateTime(row.createdAt) })}</span>
                {steps.map((s) => (
                    <Button key={s} variant="secondary" size="sm" onClick={() => onStep(s)} id={`erp-close-import-${s}-${row.sourceCode}`}>
                        {t(`erp.close.step.${s}`)}
                    </Button>
                ))}
            </div>
            <dl className="grid grid-cols-1 gap-tight md:grid-cols-2">
                {row.balances.map((b) => (
                    <div key={b.accountCode} className="flex flex-wrap items-baseline justify-between gap-compact">
                        <dt className="font-mono text-content-muted">{b.accountCode}</dt>
                        <dd className="tabular-nums text-content-default">{closeMoney(b.balanceMinor, row.currency, locale)}</dd>
                    </div>
                ))}
            </dl>
            {row.pending.length > 0 && (
                <div className="space-y-tight">
                    <p className="text-content-default">{t('erp.close.balances.pendingList')}</p>
                    <ul className="list-disc space-y-tight pl-5 text-content-muted">
                        {row.pending.map((p, i) => (
                            <li key={`${p.pendingCode}:${p.reference}:${i}`} className="break-words">
                                {t(`erp.close.pendingCode.${closeCodeKey(ERP_CLOSE_PENDING_CODES, p.pendingCode)}`)}, {p.reference}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            <p className="break-words text-content-muted">{t('erp.close.evidenceNamed', { reference: row.evidenceReference })}</p>
            {waiting && steps.length === 0 && <p className="text-content-muted">{t(own && !rights.onePersonAllowed ? 'erp.close.waitsForOther' : 'erp.close.waitsForApprover')}</p>}
        </ShadedRow>
    );
}

export function RunBalances({
    run,
    imports,
    period,
    rights,
    nameOf,
    onStale,
    onDone,
}: {
    run: CloseRunWire;
    imports: CloseImportsWire;
    period: ClosePeriod;
    rights: CloseRights;
    nameOf: ClosePersonName;
    onStale: () => void;
    onDone: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const [stating, setStating] = useState<ErpExternalCloseSourceCode | null>(null);
    const [deciding, setDeciding] = useState<{ row: CloseImportRow; step: CloseDecisionStep } | null>(null);
    const open = isWorkingClose(run.closeStatus) && period.status === 'OPEN';
    return (
        <div className="space-y-default" id="erp-close-balances">
            <p className="text-sm text-content-muted">{t('erp.close.balances.intro', { day: formatDate(period.endsOn) })}</p>
            {imports.truncated && (
                <InlineNotice variant="warning" id="erp-close-balances-truncated">
                    {t('erp.close.truncated')}
                </InlineNotice>
            )}
            {ERP_EXTERNAL_CLOSE_SOURCES.map((source) => {
                const rows = imports.imports.filter((r) => r.sourceCode === source).sort((a, b) => b.revision - a.revision);
                const live = rows.filter((r) => r.importStatus === 'PENDING_REVIEW' || r.importStatus === 'APPROVED');
                const past = rows.filter((r) => !live.includes(r));
                const reading = run.items.find((i) => i.itemCode === source)?.reading;
                const applies = reading?.applies !== false;
                const fromBank = source === 'BANK' ? accountsReadFromBank(reading) : [];
                // Beside accounts read from their statements, a balance is asked for only where another account still needs one.
                const askable =
                    fromBank.length === 0 ||
                    (reading?.blockers ?? []).some((b) => b.code.startsWith('IMPORT_')) ||
                    live.some((r) => r.balances.some((b) => !fromBank.includes(b.accountCode)));
                // A month with a pay run in ERP is read from its runs; a balance entered before that no longer counts.
                const fromPayRuns = reading?.readFrom === 'PAY_RUNS';
                return (
                    <Card key={source} className="space-y-default" data-testid={`erp-close-balances-${source}`}>
                        <div className="flex flex-wrap items-center justify-between gap-compact">
                            <Heading level={2}>{t(`erp.close.item.${source}`)}</Heading>
                            {open && rights.prepare && askable && !fromPayRuns && (
                                <Button variant="secondary" size="sm" onClick={() => setStating(source)} id={`erp-close-import-new-${source}`}>
                                    {t(live.length > 0 ? 'erp.close.balances.stateAgain' : 'erp.close.balances.state')}
                                </Button>
                            )}
                        </div>
                        {fromBank.length > 0 && (
                            <p className="text-sm text-content-muted" data-testid="erp-close-balances-from-bank">
                                {t('erp.close.balances.fromBank', { accounts: fromBank.join(', ') })}{' '}
                                <Link href={`/t/${tenantSlug}/erp/bank?book=${encodeURIComponent(run.bookId)}`} prefetch={false} className="text-content-emphasis underline">
                                    {t('erp.close.place.bank')}
                                </Link>
                            </p>
                        )}
                        {fromPayRuns && <p className="text-sm text-content-default">{t('erp.close.balances.fromPayRuns')}</p>}
                        {live.length === 0 && (!askable || fromPayRuns) ? null : live.length === 0 ? (
                            <InlineEmptyState
                                title={t('erp.close.balances.noBalances')}
                                description={t(applies ? 'erp.close.balances.noBalancesDesc' : 'erp.close.balances.notNeeded')}
                            />
                        ) : (
                            <ul className="space-y-compact">
                                {live.map((row) => (
                                    <ImportCard key={row.id} row={row} rights={rights} open={open} fromPayRuns={fromPayRuns} nameOf={nameOf} onStep={(step) => setDeciding({ row, step })} />
                                ))}
                            </ul>
                        )}
                        {past.length > 0 && (
                            <ul className="space-y-tight text-xs text-content-muted">
                                {past.map((row) => (
                                    <li key={row.id}>
                                        {t('erp.close.balances.past', {
                                            when: formatDateTime(row.createdAt),
                                            name: nameOf(row.preparedByUserId),
                                            outcome: t(`erp.close.closed.${closeCodeKey(CLOSE_CLOSED_CODES, row.closedCode ?? '')}`),
                                        })}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </Card>
                );
            })}
            {stating && (
                <ImportModal
                    bookId={run.bookId}
                    period={period}
                    source={stating}
                    leaveOut={stating === 'BANK' ? accountsReadFromBank(run.items.find((i) => i.itemCode === 'BANK')?.reading) : []}
                    onClose={() => setStating(null)}
                    onStale={onStale}
                    onDone={() => {
                        setStating(null);
                        onDone(t('erp.close.balances.done'));
                    }}
                />
            )}
            {deciding && (
                <DecisionModal
                    subject="import"
                    step={deciding.step}
                    path={`${closeBase(run.bookId)}/imports/${deciding.row.id}`}
                    version={deciding.row.version}
                    own={deciding.row.preparedByUserId === rights.userId}
                    onClose={() => setDeciding(null)}
                    onStale={() => {
                        setDeciding(null);
                        onStale();
                    }}
                    onDone={() => {
                        setDeciding(null);
                        onDone(t(`erp.close.decide.import.${deciding.step}.done`));
                    }}
                />
            )}
        </div>
    );
}
