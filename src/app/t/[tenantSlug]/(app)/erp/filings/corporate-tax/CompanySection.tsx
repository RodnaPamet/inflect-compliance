'use client';

/** The company's own details for НАП's file (Inflect Business P35.2). A personal number is shown by its last four digits. */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { CitPageProps } from './CorporateTaxClient';
import { Fact, Section } from './fields';

export function CompanySection({ data, canManage, open }: CitPageProps) {
    const t = useTranslations('modules.erp.corporateTax');
    const { value, savedAt, taxpayerId, revision } = data.profile;
    return (
        <Section
            id="erp-cit-company"
            title={t('company.title')}
            description={t('company.desc')}
            action={
                canManage ? (
                    <Button variant="secondary" size="sm" onClick={() => open({ kind: 'company' })} id="erp-cit-company-change" aria-label={t('facts.changeNamed', { part: t('company.title') })}>
                        {value ? t('facts.change') : t('facts.stateIt')}
                    </Button>
                ) : undefined
            }
        >
            {value ? (
                <>
                    <dl className="grid grid-cols-1 gap-default sm:grid-cols-2 md:grid-cols-3">
                        <Fact label={t('company.name')} value={value.companyName} />
                        <Fact label={t('company.number')} value={taxpayerId} />
                        <Fact label={t('company.kind')} value={t(`company.kindOf.${value.entityKind}`)} />
                        <Fact label={t('company.address')} value={[value.address.postalCode, value.address.city, value.address.street].filter(Boolean).join(', ')} />
                        <Fact label={t('company.representatives')} value={value.representatives.map((p) => `${p.name}, ${p.personalNumber}`).join('; ')} />
                        <Fact label={t('company.accountant')} value={`${value.accountant.name}, ${value.accountant.kind === 'FIRM' ? value.accountant.companyNumber : value.accountant.personalNumber}`} />
                        <Fact label={t('company.activity')} value={`${value.activityCode} · ${value.activityName}`} />
                        <Fact label={t('company.refund')} value={value.refund ? `${value.refund.bankName}, ${value.refund.iban}` : t('facts.notStated')} />
                    </dl>
                    {savedAt && <p className="text-sm text-content-muted">{t('company.saved', { revision, day: formatDate(savedAt) })}</p>}
                </>
            ) : (
                <InlineEmptyState title={t('facts.notStated')} description={t('company.notStatedHint')} />
            )}
        </Section>
    );
}
