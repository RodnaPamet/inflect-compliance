'use client';

/**
 * The nine steps of the books' set-up (Inflect Business), in the order a new
 * company needs them. A step a person may not do is still shown, with who
 * does it. Nothing here is sent to НАП.
 */
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    authoritiesOf, currentOpening, latestRoute, monthText, nextMonthOf, openMonths, SETUP_STEPS,
    type SetupAuthority, type SetupCan, type SetupFacts, type SetupProgress, type SetupState, type SetupStep,
} from '@/lib/erp/setup-ui';
import { countryLabel } from '@/lib/erp/saft/saft-ui';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { addressLine } from '../filings/saft/AddressFields';
import { Facts } from '../_shared/RecordSheet';
import { useErpT } from '../_shared/use-erp-ui';
import { AuthorityRows, type AuthorityAct } from './AuthorityRows';
import { PolicyStep } from './PolicyStep';
import { StepSection } from './StepSection';

export interface StepProps {
    id: string;
    number: number;
    title: string;
    description: string;
    state: SetupState;
    next: boolean;
}

export type SetupDialog =
    | { kind: 'book' | 'month' | 'policy' | 'chart' | 'route' | 'company' | 'opening' | 'nap' }
    | { kind: 'decide'; decision: 'APPROVE' | 'REJECT' }
    | { kind: AuthorityAct; authority: SetupAuthority };

export function SetupSteps({ facts, progress, can, month, onOpen }: {
    facts: SetupFacts;
    progress: SetupProgress;
    /** What this person may do for this company; nothing for an archived one but reading. */
    can: SetupCan;
    /** The month whose VAT rules are shown. */
    month: string | null;
    onOpen: (dialog: SetupDialog) => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const href = useTenantHref();
    const { book } = facts;
    const step = (key: SetupStep): StepProps => ({
        id: `erp-setup-${key}`,
        number: SETUP_STEPS.indexOf(key) + 1,
        title: t(`erp.setup.steps.${key}.title`),
        description: t(`erp.setup.steps.${key}.description`),
        state: progress.states[key],
        next: progress.next === key,
    });
    const unread = (key: SetupStep) => progress.states[key] === 'UNKNOWN' && <p className="text-sm text-content-muted">{t('erp.setup.unread')}</p>;

    if (!book) {
        return (
            <>
                <StepSection
                    {...step('books')}
                    act={can.manage ? { label: t('erp.setup.book.start'), onClick: () => onOpen({ kind: 'book' }) } : undefined}
                    blocked={t('erp.setup.blocked.manage')}
                />
                {SETUP_STEPS.slice(1).map((key) => (
                    <StepSection key={key} {...step(key)} blocked={t('erp.setup.blocked.book')} />
                ))}
            </>
        );
    }

    const opened = openMonths(book);
    const following = nextMonthOf(book);
    const accounts = facts.accounts;
    const hasAccounts = Boolean(accounts && accounts.items.length > 0);
    const route = latestRoute(facts.routing);
    const native = route?.issuer === 'NATIVE_ERP';
    const profile = facts.company?.details?.profile ?? null;
    const opening = currentOpening(facts.opening);
    const authorities = authoritiesOf(facts.authorities, book.taxpayerId);
    const toConfirm = can.file ? authorities.find((a) => a.state === 'REQUESTED' && a.canActivate) ?? null : null;
    const inBook = `book=${encodeURIComponent(book.id)}`;

    return (
        <>
            <StepSection {...step('books')}>
                <Facts
                    id="erp-setup-book-facts"
                    rows={[
                        [t('erp.setup.book.entityLabel'), book.entityLabel],
                        [t('erp.setup.book.taxpayerId'), book.taxpayerId],
                        [t('erp.setup.book.vatNumber'), book.vatNumber ?? t('erp.setup.vatStatus.NOT_REGISTERED')],
                        [t('erp.setup.book.code'), book.code],
                    ]}
                />
            </StepSection>

            <StepSection
                {...step('months')}
                act={can.manage && following ? { label: t('erp.setup.month.start', { month: monthText(following, locale) }), onClick: () => onOpen({ kind: 'month' }) } : undefined}
                blocked={t('erp.setup.blocked.manage')}
            >
                <Facts
                    id="erp-setup-month-facts"
                    rows={[[t('erp.setup.month.open'), opened.length > 0 ? opened.map((m) => monthText(m, locale)).join(', ') : t('erp.setup.month.none')]]}
                />
            </StepSection>

            <PolicyStep step={step('policy')} book={book} can={can} onEdit={() => onOpen({ kind: 'policy' })} onDecide={(decision) => onOpen({ kind: 'decide', decision })} />

            <StepSection
                {...step('chart')}
                act={
                    hasAccounts
                        ? { label: t('erp.setup.chart.see'), href: href(`/erp/ledger?${inBook}`) }
                        : can.manage && accounts
                          ? { label: t('erp.setup.chart.start'), onClick: () => onOpen({ kind: 'chart' }) }
                          : undefined
                }
                blocked={t('erp.setup.blocked.manage')}
            >
                {hasAccounts && accounts && (
                    <p className="text-sm text-content-default" id="erp-setup-chart-count">
                        {t(accounts.truncated ? 'erp.setup.chart.countMore' : 'erp.setup.chart.count', { count: accounts.items.length })}
                    </p>
                )}
                {unread('chart')}
            </StepSection>

            <StepSection
                {...step('route')}
                act={can.approve && facts.routing && !native ? { label: t('erp.setup.route.start'), onClick: () => onOpen({ kind: 'route' }) } : undefined}
                blocked={t('erp.setup.blocked.approve')}
            >
                {route && (
                    <p className="text-sm text-content-default" id="erp-setup-route-now">
                        {t(native ? 'erp.setup.route.native' : 'erp.setup.route.outside', { date: formatDate(route.effectiveFrom) })}
                    </p>
                )}
                {unread('route')}
            </StepSection>

            <StepSection
                {...step('company')}
                act={
                    can.manage && facts.company?.can
                        ? { label: t(profile ? 'erp.setup.company.change' : 'erp.setup.company.start'), onClick: () => onOpen({ kind: 'company' }) }
                        : undefined
                }
                blocked={t('erp.setup.blocked.manage')}
            >
                {profile && (
                    <Facts
                        id="erp-setup-company-facts"
                        rows={[
                            [t('erp.setup.company.name'), profile.companyName],
                            [t('erp.setup.company.address'), addressLine(profile.address, countryLabel(profile.address.country, locale))],
                            [t('erp.setup.company.contact'), [profile.contact.telephone, profile.contact.email].filter(Boolean).join(', ') || '—'],
                            [t('erp.setup.company.ibans'), profile.ibans.join(', ') || t('erp.setup.company.noIban')],
                        ]}
                    />
                )}
                {unread('company')}
            </StepSection>

            <StepSection
                {...step('opening')}
                act={
                    opening
                        ? { label: t('erp.setup.opening.see'), href: href(`/erp/journals/${opening.id}`) }
                        : can.manage && facts.opening && hasAccounts
                          ? { label: t('erp.setup.opening.start'), onClick: () => onOpen({ kind: 'opening' }) }
                          : undefined
                }
                blocked={can.manage ? t('erp.setup.opening.chartFirst') : t('erp.setup.blocked.manage')}
            >
                {opening && (
                    <p className="text-sm text-content-default" id="erp-setup-opening-now">
                        {t(opening.status === 'POSTED' ? 'erp.setup.opening.posted' : 'erp.setup.opening.waits', { date: formatDate(opening.entryDate) })}
                    </p>
                )}
                {unread('opening')}
            </StepSection>

            <StepSection
                {...step('authority')}
                act={
                    toConfirm
                        ? { label: t('erp.setup.authority.activate'), onClick: () => onOpen({ kind: 'activate', authority: toConfirm }) }
                        : can.file && facts.authorities
                          ? { label: t('erp.setup.authority.start'), onClick: () => onOpen({ kind: 'nap' }) }
                          : undefined
                }
                blocked={t('erp.setup.blocked.file')}
            >
                {authorities.length > 0 && (
                    <AuthorityRows authorities={authorities} canFile={can.file} mainId={toConfirm?.id ?? null} onAct={(kind, authority) => onOpen({ kind, authority })} />
                )}
                {unread('authority')}
            </StepSection>

            <StepSection
                {...step('rules')}
                act={month ? { label: t('erp.setup.rules.see'), href: href(`/erp/tax?view=setup&${inBook}&period=${month}`) } : undefined}
                blocked={t('erp.setup.rules.monthFirst')}
            >
                {month && (
                    <p className="text-sm text-content-default" id="erp-setup-rules-now">
                        {t(facts.rules ? (facts.rules.approved ? 'erp.setup.rules.reviewed' : 'erp.setup.rules.notReviewed') : 'erp.setup.rules.unknown', { month: monthText(month, locale) })}
                    </p>
                )}
            </StepSection>
        </>
    );
}
