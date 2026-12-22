'use client';

/**
 * One decision about what the company owes (Inflect Business P19): what was
 * stated, on which facts and document, what the rules answered then, and the
 * approval, offered as the server decides it.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CopyText } from '@/components/ui/copy-text';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { scopeVariant, type FilingScopeRowWire } from '@/lib/erp/filing/filing-ui';
import type { FilingScopeFacts, ScopeProposal } from '@/lib/erp/filing/scope-rules';
import { taxMoney } from '@/lib/erp/tax-ui';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useClosePeople } from '../close/use-people';
import { ScopeAnswer } from './ScopeAnswer';
import { ScopeDecisionModal, type ScopeOutcome } from './ScopeDecisionModal';
import { useFilingSpan } from './use-filing-words';

interface Fact {
    label: string;
    value: string;
}

function useFacts(): (facts: FilingScopeFacts) => Fact[] {
    const t = useTranslations('modules');
    const locale = useLocale();
    return (facts) => {
        if (facts.service === 'CIT_ANNUAL_RETURN') {
            return facts.years.map((y) => ({
                label: t('erp.filings.facts.activityIn', { year: String(y.year) }),
                value: t(`erp.filings.facts.activity.${y.hadActivity ? 'ACTIVE' : y.taxDue ? 'NONE_TAX_DUE' : 'NONE'}`),
            }));
        }
        return [
            { label: t('erp.filings.facts.vatRegistered'), value: t(facts.vatRegistered ? 'erp.filings.facts.yes' : 'erp.filings.facts.no') },
            ...(facts.foundedYear ? [{ label: t('erp.filings.facts.foundedYear'), value: String(facts.foundedYear) }] : []),
            ...(facts.exemptKind ? [{ label: t('erp.filings.facts.exemptKind'), value: t(`erp.filings.facts.exempt.${facts.exemptKind}`) }] : []),
            ...(facts.leftScopeOn ? [{ label: t('erp.filings.facts.leftScopeOn'), value: formatDate(facts.leftScopeOn) }] : []),
            ...facts.years.flatMap((y) => [
                { label: t('erp.filings.facts.sizeAt', { year: String(y.year) }), value: t(`erp.filings.facts.size.${y.size}`) },
                ...(y.netSalesMinor === null ? [] : [{ label: `${t('erp.filings.facts.netSales')}, ${y.year}`, value: taxMoney(y.netSalesMinor, 'EUR', locale) }]),
                ...(y.napReceiptsMinor === null ? [] : [{ label: `${t('erp.filings.facts.napReceipts')}, ${y.year}`, value: taxMoney(y.napReceiptsMinor, 'EUR', locale) }]),
            ]),
        ];
    };
}

export function ScopeSheet({
    scope,
    userId,
    onClose,
    onChanged,
}: {
    scope: FilingScopeRowWire;
    userId: string;
    onClose: () => void;
    /** Reads the decisions again; `message` is what the page says about it. */
    onChanged: (message: { ok: boolean; text: string }) => void;
}) {
    const t = useTranslations('modules');
    const nameOf = useClosePeople(userId);
    const span = useFilingSpan();
    const factsOf = useFacts();
    const [outcome, setOutcome] = useState<ScopeOutcome | null>(null);
    const stated = scope.stated as unknown as { facts: FilingScopeFacts; proposal: ScopeProposal };
    const waiting = scope.scopeStatus === 'PROPOSED';
    const title = t(`erp.filings.service.${scope.filingService}`);
    const facts: Fact[] = [
        { label: t('erp.filings.scope.basisLabel'), value: t(`erp.filings.scopeBasis.${scope.basisCode}`) },
        { label: t('erp.filings.scope.proofRef'), value: scope.proofRef },
        { label: t('erp.filings.scope.statedBy'), value: `${nameOf(scope.statedByUserId)}, ${formatDateTime(scope.createdAt)}` },
        ...(scope.decidedAt ? [{ label: t('erp.filings.scope.decidedBy'), value: `${nameOf(scope.decidedByUserId)}, ${formatDateTime(scope.decidedAt)}` }] : []),
    ];
    const list = (items: Fact[]) => (
        <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
            {items.map((f) => (
                <div key={f.label} className="min-w-0">
                    <dt className="text-content-muted">{f.label}</dt>
                    <dd className="break-words text-content-default">{f.value}</dd>
                </div>
            ))}
        </dl>
    );

    return (
        <Sheet open onOpenChange={(open) => !open && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={`${t(`erp.filings.decision.${scope.scopeDecision}`)}, ${span(scope.effectiveFrom, scope.effectiveTo)}`} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-scope-sheet">
                    <div className="flex flex-wrap items-center gap-compact">
                        <StatusBadge variant={scopeVariant(scope.scopeStatus)}>{t(`erp.filings.scopeStatus.${scope.scopeStatus}`)}</StatusBadge>
                        {scope.approvedAlone && <StatusBadge variant="warning">{t('erp.filings.approvedAlone')}</StatusBadge>}
                        {scope.can.approve && (
                            <Button variant="secondary" size="sm" icon={<CheckCircle2 />} onClick={() => setOutcome('APPROVED')} id="erp-scope-approve">
                                {t('erp.filings.scope.approve')}
                            </Button>
                        )}
                        {scope.can.decline && (
                            <Button variant="secondary" size="sm" icon={<XCircle />} onClick={() => setOutcome('DECLINED')} id="erp-scope-decline">
                                {t('erp.filings.scope.decline')}
                            </Button>
                        )}
                    </div>
                    {waiting && !scope.can.approve && (
                        <InlineNotice variant="info">{t(scope.statedByUserId === userId ? 'erp.filings.scope.waitsForOther' : 'erp.filings.scope.waitsForApprover')}</InlineNotice>
                    )}
                    {list(facts)}
                    <div className="space-y-tight text-sm">
                        <p className="text-content-muted">{t('erp.filings.scope.proofHash')}</p>
                        <CopyText value={scope.proofSha256} label={t('erp.filings.scope.proofHash')} className="break-all font-mono" />
                    </div>
                    <section className="space-y-default" aria-labelledby="erp-scope-facts">
                        <Heading level={2} id="erp-scope-facts">
                            {t('erp.filings.scope.factsTitle')}
                        </Heading>
                        {list(factsOf(stated.facts))}
                        <ScopeAnswer proposal={stated.proposal} />
                        {scope.basisCode === 'ADVISER_OPINION' && <InlineNotice variant="warning">{t('erp.filings.scope.againstRules')}</InlineNotice>}
                    </section>
                </div>
            </Sheet.Body>
            {outcome && (
                <ScopeDecisionModal
                    scope={scope}
                    outcome={outcome}
                    own={scope.statedByUserId === userId}
                    onClose={() => setOutcome(null)}
                    onStale={() => {
                        setOutcome(null);
                        onChanged({ ok: false, text: t('erp.filings.refusal.ERP_STALE_VERSION') });
                    }}
                    onDone={() => {
                        setOutcome(null);
                        onChanged({ ok: true, text: t(`erp.filings.scope.done.${outcome}`) });
                    }}
                />
            )}
        </Sheet>
    );
}
