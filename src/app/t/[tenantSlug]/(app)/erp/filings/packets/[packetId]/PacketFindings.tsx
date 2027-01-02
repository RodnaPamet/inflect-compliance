'use client';

/**
 * What the checks found in a packet (Inflect Business P19), what stops it
 * first. A finding is a sentence; the records and figures it is about follow
 * under it, and anything it does not name is counted.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { FilingFinding } from '@/lib/erp/filing/contract';
import type { FilingPacketWire } from '@/lib/erp/filing/filing-ui';
import { groupFindings, type FindingGroup } from '@/lib/erp/filing/finding-ui';
import { taxMoney } from '@/lib/erp/tax-ui';
import { CIT_ADVANCE_REGIMES } from '@/lib/erp/cit/contract';
import { useFilingPeriod } from '../../use-filing-words';

const MONTHS: readonly string[] = ['periodCode', 'vatPeriod'];
const SEVERITIES = ['BLOCKER', 'WARNING'] as const;
/** Enough to see what kind of records are meant; the rest is counted. */
const SHOWN = 8;

const ABOUT: Readonly<Record<string, 'asset' | 'year' | 'line' | 'annex'>> = {
    CIT_TAX_DEPRECIATION_DUE: 'asset', CIT_DISPOSAL_MONTH_CHARGED: 'asset', CIT_TAX_PLAN_GOES_ON: 'asset', CIT_CAR_RATE: 'asset',
    CIT_LOSS_DIFFERS_FROM_PRIOR: 'year', CIT_LOSS_EXPIRED: 'year', CIT_LOSS_RIGHT_LOST: 'year', CIT_LOSSES_CHANGE_RULES: 'year', CIT_FORM_NOT_PUBLISHED: 'year',
    CIT_ROW_TO_CONFIRM: 'line', CIT_CREDIT_ABOVE_TAX: 'line', CIT_REDUCTION_ABOVE_TAX: 'line', CIT_INTEREST_BOTH_RULES: 'line', CIT_ANNEX_NEEDED: 'annex',
};

/** What a finding is about, with a word in front of a bare number or a place in the file. */
function useSubject() {
    const t = useTranslations('modules');
    return (code: string, subject: string | null): string | null => {
        if (subject === null) return null;
        const about = ABOUT[code];
        if (about) return t(`erp.filings.findingSubject.${about}`, { value: subject });
        const regime = CIT_ADVANCE_REGIMES.find((r) => r === subject);
        if (regime) return t(`erp.corporateTax.advanceRegime.${regime}`);
        const journal = /^journal (.+)$/.exec(subject)?.[1];
        if (journal) return t('erp.filings.findingSubject.journal', { value: journal });
        return subject.startsWith('/AuditFile/') ? t('erp.filings.findingSubject.place', { value: subject.split('/').slice(3).join(' / ') }) : subject;
    };
}

function Finding({ group, accepted }: { group: FindingGroup; accepted: boolean }) {
    const t = useTranslations('modules');
    const subjectOf = useSubject();
    const period = useFilingPeriod();
    const left = group.more + Math.max(0, group.details.length - SHOWN);
    return (
        <ShadedRow as="li" padding="none">
            <div className="space-y-tight p-3" data-testid={`finding-${group.code}`}>
                <div className="flex flex-wrap items-start gap-compact">
                    <p className="min-w-0 flex-1 text-sm font-medium text-content-emphasis">{t(`erp.filings.finding.${group.key}`)}</p>
                    {accepted && <StatusBadge variant="success">{t('erp.filings.packet.warningAccepted')}</StatusBadge>}
                </div>
                {group.details.length > 0 && (
                    <ul className="space-y-tight text-sm text-content-muted">
                        {group.details.slice(0, SHOWN).map((d, i) => (
                            <li key={i} className="break-words">
                                {[subjectOf(group.code, d.subject), ...d.values.map((v) => `${t(`erp.filings.findingValue.${v.name}`)}: ${MONTHS.includes(v.name) ? period(v.text, true) : v.text}`)].filter(Boolean).join(', ')}
                            </li>
                        ))}
                    </ul>
                )}
                {left > 0 && <p className="text-sm text-content-muted">{t('erp.filings.packet.findingMore', { count: left })}</p>}
            </div>
        </ShadedRow>
    );
}

export function PacketFindings({ packet, currency }: { packet: FilingPacketWire; currency: string }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const groups = useMemo(() => groupFindings(packet.findings as FilingFinding[], (minor) => taxMoney(minor, currency, locale)), [packet.findings, currency, locale]);
    if (packet.packetStatus === 'BUILDING') return <InlineEmptyState title={t('erp.filings.packet.noContent')} description={t('erp.filings.packet.noContentHint')} />;
    if (groups.length === 0) return <InlineEmptyState title={t('erp.filings.packet.clean')} description={t('erp.filings.packet.cleanHint')} />;
    return (
        <div className="space-y-section" id="erp-packet-findings">
            {SEVERITIES.map((severity) => {
                const rows = groups.filter((g) => g.severity === severity);
                if (rows.length === 0) return null;
                return (
                    <section key={severity} className="space-y-default" aria-labelledby={`erp-packet-${severity}`}>
                        <div className="space-y-tight">
                            <Heading level={2} id={`erp-packet-${severity}`}>
                                {t(`erp.filings.packet.severity.${severity}`)}
                            </Heading>
                            <p className="text-sm text-content-muted">{t(`erp.filings.packet.severityHint.${severity}`)}</p>
                        </div>
                        <ul className="space-y-compact">
                            {rows.map((g) => (
                                <Finding key={g.code} group={g} accepted={severity === 'WARNING' && packet.packetStatus === 'APPROVED' && packet.acceptedWarnings.includes(g.code)} />
                            ))}
                        </ul>
                    </section>
                );
            })}
        </div>
    );
}
