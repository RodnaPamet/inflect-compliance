'use client';

/**
 * Who has signed these statements, and the packages made to publish them
 * (Inflect Business P18.3). Inflect files nothing: a package is what a
 * person takes to the registry, and its number and day are recorded here
 * afterwards. A channel or a last day nobody has confirmed says so.
 */
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle2, PenLine, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CopyText } from '@/components/ui/copy-text';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { OMISSION_CODES, REPORTING_COMPONENTS, SIGNER_ROLES } from '@/lib/erp/statements/profile';
import {
    PUBLICATION_VARIANT,
    STATEMENT_CLOSED_CODES,
    statementCodeKey,
    type PublicationRow,
    type PublicationsWire,
    type SignersWire,
    type StatementSetWire,
    statementStatusVariant,
    statementStatusKey,
} from '@/lib/erp/statements/statements-ui';
import { Fact, Section } from '../fields';

function Checksum({ value, label }: { value: string; label: string }) {
    return (
        <CopyText value={value} label={label}>
            <span className="break-all font-mono text-xs">{value}</span>
        </CopyText>
    );
}

function PackageCard({ made, thisSet, onFiled, onWithdraw }: { made: PublicationRow; thisSet: boolean; onFiled: () => void; onWithdraw: () => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    return (
        <ShadedRow as="li" className="space-y-compact" data-testid={`erp-statement-package-${made.packageNo}`}>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <span className="font-medium text-content-emphasis">{t('publication.packageNo', { number: made.packageNo })}</span>
                <StatusBadge variant={statementStatusVariant(PUBLICATION_VARIANT, made.packageStatus)}>{t(`publicationStatus.${statementStatusKey(PUBLICATION_VARIANT, made.packageStatus)}`)}</StatusBadge>
            </div>
            {made.integrity !== 'VERIFIED' && <InlineNotice variant="error">{t('publication.altered')}</InlineNotice>}
            {!thisSet && <p className="text-content-muted">{t('publication.otherSet', { revision: made.manifest.statements.revision })}</p>}
            {made.closedCode && <p className="text-content-muted">{t(`closed.${statementCodeKey(STATEMENT_CLOSED_CODES, made.closedCode)}`)}</p>}
            <dl className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                <Fact label={t('publication.preparedOn')} value={formatDate(made.createdAt)} />
                <Fact label={t('publication.adoptedOn')} value={formatDate(made.manifest.adoption.adoptedOn)} />
                {made.manifest.route && <Fact label={t('publication.route')} value={t(`publication.routeOf.${made.manifest.route}`)} />}
                {made.manifest.activityReport && <Fact label={t('publication.report')} value={made.manifest.activityReport.incomingNumber} />}
                {made.externalReference && <Fact label={t('filed.reference')} value={made.externalReference} />}
                {made.filedOn && <Fact label={t('filed.day')} value={formatDate(made.filedOn)} />}
            </dl>
            <ul className="space-y-tight">
                {made.manifest.components.map((c) => (
                    <li key={c.component} className="flex flex-wrap justify-between gap-x-compact text-content-default">
                        <span className="min-w-0">{t(`component.${statementCodeKey(REPORTING_COMPONENTS, c.component)}`)}</span>
                        <span className="break-words text-content-muted">
                            {c.source === 'STATEMENT_SET'
                                ? t('publication.fromSet')
                                : c.source === 'ATTACHMENT'
                                  ? t('publication.attached', { ref: c.evidenceReference ?? '' })
                                  : t('publication.omitted', { ground: t(`omission.${statementCodeKey(OMISSION_CODES, c.omissionCode)}`) })}
                        </span>
                    </li>
                ))}
            </ul>
            <div className="flex flex-wrap items-center gap-tight text-content-muted">
                <span className="text-xs">{t('publication.checksum')}</span>
                <Checksum value={made.manifestHash} label={t('publication.copyChecksum')} />
            </div>
            {(made.can.recordFiled || made.can.withdraw) && (
                <div className="flex flex-wrap gap-compact">
                    {made.can.recordFiled && (
                        <Button variant="secondary" size="sm" icon={<CheckCircle2 />} id={`erp-statement-package-${made.packageNo}-filed`} onClick={onFiled}>
                            {t('filed.action')}
                        </Button>
                    )}
                    {made.can.withdraw && (
                        <Button variant="secondary" size="sm" icon={<XCircle />} id={`erp-statement-package-${made.packageNo}-withdraw`} onClick={onWithdraw}>
                            {t('publication.withdraw')}
                        </Button>
                    )}
                </div>
            )}
        </ShadedRow>
    );
}

export function SigningPanel({
    set,
    signers,
    publications,
    canSign,
    onSign,
    onFiled,
    onWithdraw,
}: {
    set: StatementSetWire;
    signers: SignersWire;
    publications: PublicationsWire;
    canSign: boolean;
    onSign: () => void;
    onFiled: (made: PublicationRow) => void;
    onWithdraw: (made: PublicationRow) => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const { facts, items } = publications;
    const ready = set.setStatus === 'APPROVED' && set.statementBasis === 'FINAL';
    return (
        <div className="space-y-section">
            <Section
                id="erp-statement-signers"
                title={t('sign.heading')}
                description={ready ? t(signers.complete ? 'sign.complete' : 'sign.waiting') : t('sign.notYet')}
                action={
                    canSign ? (
                        <Button variant="secondary" icon={<PenLine />} id="erp-statement-sign-open" onClick={onSign}>
                            {t('sign.action')}
                        </Button>
                    ) : undefined
                }
            >
                <ul className="space-y-compact text-sm">
                    {signers.signers.map((s) => (
                        <ShadedRow as="li" key={s.signerRole} className="space-y-tight">
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <span className="font-medium text-content-emphasis">{t(`signer.${statementCodeKey(SIGNER_ROLES, s.signerRole)}`)}</span>
                                <StatusBadge variant={s.signature ? 'success' : 'neutral'}>{t(s.signature ? 'sign.signed' : 'sign.unsigned')}</StatusBadge>
                            </div>
                            {s.signature && (
                                <>
                                    <p className="break-words text-content-default">
                                        {t('sign.signedOn', { day: formatDate(s.signature.signedOn), ref: s.signature.evidenceReference })}
                                    </p>
                                    <Checksum value={s.signature.evidenceSha256} label={t('publication.copyChecksum')} />
                                </>
                            )}
                        </ShadedRow>
                    ))}
                </ul>
            </Section>
            <Section id="erp-statement-publication" title={t('publication.heading')} description={t('publication.description')}>
                {facts ? (
                    <dl className="grid grid-cols-1 gap-default sm:grid-cols-2" id="erp-statement-publication-facts">
                        <Fact label={t('publication.where')} value={t(`publication.channel.${facts.channel}`)} />
                        <Fact label={t('publication.deadline')} value={facts.deadline ? t('publication.deadlineToConfirm', { day: formatDate(facts.deadline) }) : t('publication.deadlineUnknown')} />
                        {facts.channel === 'SINGLE_ENTRY_POINT' && <Fact label={t('publication.report')} value={publications.activityReport ? publications.activityReport.incomingNumber : t('publication.noReport')} />}
                    </dl>
                ) : (
                    <InlineNotice variant="warning">{t('publication.factsMissing', { year: String(set.fiscalYear) })}</InlineNotice>
                )}
                {!publications.active && <InlineNotice variant="warning">{t('publication.paused')}</InlineNotice>}
                {items.length === 0 ? (
                    <p className="text-sm text-content-muted">{`${t('publication.noPackages')}. ${t('publication.packagesWhen')}`}</p>
                ) : (
                    <ul className="space-y-default text-sm">
                        {items.map((made) => (
                            <PackageCard key={made.id} made={made} thisSet={made.setId === set.id} onFiled={() => onFiled(made)} onWithdraw={() => onWithdraw(made)} />
                        ))}
                    </ul>
                )}
                {publications.truncated && <p className="text-sm text-content-muted">{t('publication.newestOnly', { count: new Intl.NumberFormat(locale).format(items.length) })}</p>}
            </Section>
        </div>
    );
}
