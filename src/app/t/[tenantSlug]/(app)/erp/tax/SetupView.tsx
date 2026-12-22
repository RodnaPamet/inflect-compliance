'use client';

/**
 * What the month's return rests on (Inflect Business P17): the VAT rules this
 * build knows and who approved them, whether returns need a second person, the
 * person named in the files, and the yearly share of partial credit. Each is changed by its own dialog, offered
 * as the server decides it.
 */
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useToast } from '@/components/ui/hooks';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { TaxApproverSettingWire, TaxCoefficientsWire, TaxFilerWire } from '@/lib/erp/tax-ui';
import { ApproverModal } from './ApproverModal';
import { CoefficientModal } from './CoefficientModal';
import { FilerModal } from './FilerModal';
import { RulesReviewModal } from './RulesReviewModal';
import type { TaxViewProps } from './TaxClient';

function SetupSection({ id, title, description, action, children }: { id: string; title: string; description: string; action?: ReactNode; children: ReactNode }) {
    return (
        <Card className="space-y-default" data-testid={id}>
            <div className="flex flex-wrap items-start justify-between gap-compact">
                <div className="space-y-tight">
                    <Heading level={2}>{title}</Heading>
                    <p className="text-sm text-content-muted">{description}</p>
                </div>
                {action}
            </div>
            {children}
        </Card>
    );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div>
            <dt className="text-content-muted">{label}</dt>
            <dd className="break-words text-content-default">{value}</dd>
        </div>
    );
}

const FACTS = 'grid grid-cols-1 gap-compact text-sm md:grid-cols-3';

export function SetupView({ scope, filterDefs, strip, notice, rules, refresh, readsFiler }: TaxViewProps & { readsFiler: boolean }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const [dialog, setDialog] = useState<'rules' | 'approver' | 'filer' | 'coefficient' | null>(null);
    const book = scope ? encodeURIComponent(scope.bookId) : null;
    const coefficients = useTenantSWR<TaxCoefficientsWire>(book ? `/erp/tax/coefficients?bookId=${book}` : null);
    const approverRead = useTenantSWR<TaxApproverSettingWire>(book ? `/erp/tax/approver-setting?bookId=${book}` : null);
    const approver = approverRead.data ?? null;
    const filerRead = useTenantSWR<TaxFilerWire>(book && readsFiler ? `/erp/tax/filer-profile?bookId=${book}` : null);
    const filer = filerRead.data?.filer ?? null;
    const shares = coefficients.data?.rows ?? [];
    const done = (message: string, reread: () => unknown) => {
        setDialog(null);
        toast.success(message);
        void reread();
    };

    return (
        <EntityListPage
            header={{ title: t('erp.tax.title'), description: t('erp.tax.description') }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs }}
            body={
                !scope ? (
                    <InlineEmptyState title={t('erp.tax.noPeriods')} description={t('erp.tax.noPeriodsDesc')} />
                ) : (
                    <div className="space-y-section" id="erp-tax-setup">
                        {rules && (
                            <SetupSection
                                id="erp-tax-rules"
                                title={t('erp.tax.setup.rules')}
                                description={t('erp.tax.setup.rulesDesc')}
                                action={
                                    rules.can.review ? (
                                        <Button variant="secondary" onClick={() => setDialog('rules')} id="erp-tax-rules-review">
                                            {t('erp.tax.setup.review')}
                                        </Button>
                                    ) : undefined
                                }
                            >
                                {!rules.approved && <InlineNotice variant="warning">{t('erp.tax.setup.notApproved')}</InlineNotice>}
                                <dl className={FACTS}>
                                    <Fact label={t('erp.tax.setup.version')} value={rules.version} />
                                    <Fact label={t('erp.tax.setup.months')} value={t('erp.tax.setup.monthsRange', { from: rules.periodsFrom, to: rules.periodsTo })} />
                                    <Fact label={t('erp.tax.setup.readOn')} value={formatDate(rules.retrievedOn)} />
                                </dl>
                                <div className="space-y-compact">
                                    <Heading level={3}>{t('erp.tax.setup.openQuestions')}</Heading>
                                    <ul className="list-disc space-y-tight pl-4 text-sm text-content-default">
                                        {rules.openQuestions.map((q) => (
                                            <li key={q}>{t(`erp.tax.openQuestion.${q}`)}</li>
                                        ))}
                                    </ul>
                                </div>
                                <div className="space-y-compact">
                                    <Heading level={3}>{t('erp.tax.setup.sources')}</Heading>
                                    <ul className="list-disc space-y-tight pl-4 text-sm text-content-default">
                                        {rules.sources.map((source) => (
                                            <li key={source.title}>
                                                {source.title} <span className="text-content-muted">({t(`erp.tax.setup.confidence.${source.confidence}`)})</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                                <div className="space-y-compact">
                                    <Heading level={3}>{t('erp.tax.setup.codes')}</Heading>
                                    <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
                                        {rules.codes.map((rule) => (
                                            <Fact key={rule.code} label={rule.basis} value={t(`erp.tax.code.${rule.code}`)} />
                                        ))}
                                    </dl>
                                </div>
                                <div className="space-y-compact">
                                    <Heading level={3}>{t('erp.tax.setup.reviews')}</Heading>
                                    {rules.reviews.length === 0 ? (
                                        <InlineEmptyState title={t('erp.tax.setup.noReviews')} />
                                    ) : (
                                        <ul className="space-y-compact text-sm">
                                            {rules.reviews.map((review) => (
                                                <li key={review.id} className="flex flex-wrap items-center gap-compact">
                                                    <StatusBadge variant={review.reviewOutcome === 'APPROVED' ? 'success' : 'error'}>
                                                        {t(`erp.tax.reviewOutcome.${review.reviewOutcome}`)}
                                                    </StatusBadge>
                                                    <span className="text-content-default">{review.opinionRef}</span>
                                                    <span className="text-content-muted">{formatDate(review.createdAt)}</span>
                                                    {review.rulesetHash !== rules.hash && <span className="text-content-muted">{t('erp.tax.setup.otherRules')}</span>}
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                            </SetupSection>
                        )}

                        <SetupSection
                            id="erp-tax-approver"
                            title={t('erp.tax.setup.approver')}
                            description={t('erp.tax.setup.approverDesc')}
                            action={
                                approver?.can.change ? (
                                    <Button variant="secondary" onClick={() => setDialog('approver')} id="erp-tax-approver-edit">
                                        {t('erp.tax.setup.change')}
                                    </Button>
                                ) : undefined
                            }
                        >
                            {approverRead.error && <InlineNotice variant="error">{t('erp.tax.setup.approverFailed')}</InlineNotice>}
                            {approver && (
                                <>
                                    <div className="flex flex-wrap items-center gap-compact text-sm">
                                        <StatusBadge variant={approver.secondApprover ? 'success' : 'warning'}>
                                            {t(approver.secondApprover ? 'erp.tax.approver.two' : 'erp.tax.approver.one')}
                                        </StatusBadge>
                                        <span className="text-content-default">
                                            {t(approver.secondApprover ? 'erp.tax.approver.twoHint' : 'erp.tax.approver.oneHint')}
                                        </span>
                                    </div>
                                    {approver.history.length > 0 && (
                                        <ul className="space-y-tight text-sm text-content-muted">
                                            {approver.history.map((change) => (
                                                <li key={change.id}>
                                                    {t(change.secondApprover ? 'erp.tax.approver.turnedOn' : 'erp.tax.approver.turnedOff', { at: formatDateTime(change.createdAt) })}
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    {!approver.can.change && <p className="text-sm text-content-muted">{t('erp.tax.approver.ownerOnly')}</p>}
                                </>
                            )}
                        </SetupSection>

                        {readsFiler && (
                            <SetupSection
                                id="erp-tax-filer"
                                title={t('erp.tax.setup.filer')}
                                description={t('erp.tax.setup.filerDesc')}
                                action={
                                    filerRead.data?.can.edit && filerRead.data.bookVatNumber ? (
                                        <Button variant="secondary" onClick={() => setDialog('filer')} id="erp-tax-filer-edit">
                                            {filer ? t('erp.tax.setup.change') : t('erp.tax.setup.fillIn')}
                                        </Button>
                                    ) : undefined
                                }
                            >
                                {filerRead.error && <InlineNotice variant="error">{t('erp.tax.setup.filerFailed')}</InlineNotice>}
                                {filerRead.data && !filerRead.data.bookVatNumber && <InlineNotice variant="warning">{t('erp.tax.refusal.ERP_TAX_BOOK_VAT_NUMBER')}</InlineNotice>}
                                {filerRead.data && !filer && <InlineEmptyState title={t('erp.tax.setup.noFiler')} />}
                                {filer && (
                                    <dl className={FACTS}>
                                        <Fact label={t('erp.tax.filer.vatNumber')} value={filer.vatNumber} />
                                        <Fact label={t('erp.tax.filer.legalName')} value={filer.legalName} />
                                        <Fact label={t('erp.tax.filer.address')} value={filer.address} />
                                        <Fact label={t('erp.tax.filer.submitterName')} value={filer.submitterName} />
                                        <Fact label={t('erp.tax.filer.submitterId')} value={t('erp.tax.filer.idEnding', { digits: filer.submitterIdEnding })} />
                                        <Fact label={t('erp.tax.filer.submitterCapacity')} value={t(`erp.tax.filer.capacity.${filer.submitterCapacity}`)} />
                                        <Fact
                                            label={t('erp.tax.filer.submitterAddress')}
                                            value={`${filer.submitterPostcode} ${filer.submitterCity}, ${filer.submitterAddress}`}
                                        />
                                    </dl>
                                )}
                            </SetupSection>
                        )}

                        <SetupSection
                            id="erp-tax-coefficients"
                            title={t('erp.tax.setup.coefficients')}
                            description={t('erp.tax.setup.coefficientsDesc')}
                            action={
                                coefficients.data?.can.record ? (
                                    <Button variant="secondary" onClick={() => setDialog('coefficient')} id="erp-tax-coefficient-new">
                                        {t('erp.tax.setup.recordShare')}
                                    </Button>
                                ) : undefined
                            }
                        >
                            {coefficients.error && <InlineNotice variant="error">{t('erp.tax.setup.coefficientsFailed')}</InlineNotice>}
                            {coefficients.data && shares.length === 0 && <InlineEmptyState title={t('erp.tax.setup.noCoefficients')} />}
                            {shares.length > 0 && (
                                <ul className="space-y-compact text-sm">
                                    {shares.map((share) => (
                                        <li key={share.id} className="flex flex-wrap items-center gap-compact">
                                            <span className="font-medium text-content-emphasis">
                                                {t('erp.tax.setup.share', { year: String(share.taxYear), percent: share.coefficientBp / 100 })}
                                            </span>
                                            <span className="text-content-default">{share.calculationRef}</span>
                                            <span className="text-content-muted">
                                                {t('erp.tax.setup.shareRevision', { revision: share.revision, day: formatDate(share.createdAt) })}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </SetupSection>
                    </div>
                )
            }
        >
            {dialog === 'rules' && rules && scope && (
                <RulesReviewModal
                    scope={scope}
                    rules={rules}
                    onClose={() => setDialog(null)}
                    onDone={() => done(t('erp.tax.review.saved'), refresh)}
                    onChanged={() => {
                        setDialog(null);
                        toast.error(t('erp.tax.refusal.ERP_TAX_RULES_CHANGED'));
                        refresh();
                    }}
                />
            )}
            {dialog === 'approver' && approver && (
                <ApproverModal
                    setting={approver}
                    onClose={() => setDialog(null)}
                    onDone={() => done(t('erp.tax.approver.saved'), approverRead.mutate)}
                    onStale={() => {
                        setDialog(null);
                        toast.error(t('erp.tax.refusal.ERP_STALE_VERSION'));
                        void approverRead.mutate();
                    }}
                />
            )}
            {dialog === 'filer' && scope && (
                <FilerModal
                    bookId={scope.bookId}
                    filer={filer}
                    onClose={() => setDialog(null)}
                    onDone={() => done(t('erp.tax.filer.saved'), filerRead.mutate)}
                    onStale={() => {
                        setDialog(null);
                        toast.error(t('erp.tax.refusal.ERP_STALE_VERSION'));
                        void filerRead.mutate();
                    }}
                />
            )}
            {dialog === 'coefficient' && scope && (
                <CoefficientModal scope={scope} onClose={() => setDialog(null)} onDone={() => done(t('erp.tax.coefficient.saved'), coefficients.mutate)} />
            )}
        </EntityListPage>
    );
}
