'use client';

/**
 * The figures only the employer knows (Inflect Business P23.1): its accident
 * rate, the insurance floor of each occupational group and the supplements it
 * pays. One person proposes a set for a month onwards and another approves it.
 */
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { EmployerProfilesView, EmployerProfileView } from '@/app-layer/usecases/erp/hr/payroll/profiles';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { HrDialog } from '../../HrDialog';
import { useHrSend } from '../../use-hr-ui';
import { nightRateText, PAYROLL_CURRENCY, PAYROLL_PATH, rateText } from '../payroll-ui';
import { usePayrollWords, type PayrollWords } from '../use-payroll';
import { ProposeProfileModal } from './ProposeProfileModal';

const STATUS_VARIANT: Readonly<Record<EmployerProfileView['status'], StatusBadgeVariant>> = { DRAFT: 'warning', APPROVED: 'success', REJECTED: 'neutral' };

const profileFacts = ({ t, locale }: PayrollWords, p: EmployerProfileView) => [
    { label: t('erp.payroll.profile.activityCode'), value: p.economicActivityCode },
    { label: t('erp.payroll.profile.workAccident'), value: rateText(p.workAccidentBp, locale) },
    { label: t('erp.payroll.profile.overtime'), value: rateText(p.overtimeBp, locale) },
    { label: t('erp.payroll.profile.holiday'), value: rateText(p.holidayBp, locale) },
    { label: t('erp.payroll.profile.night'), value: nightRateText(p.nightPerHourMilli, locale) },
    { label: t('erp.payroll.common.reference'), value: p.sourceReference },
];

export function EmployerPanel({ bookId, today }: { bookId: string; today: string }) {
    const words = usePayrollWords();
    const { t } = words;
    const { data, error, mutate } = useTenantSWR<EmployerProfilesView>(`${PAYROLL_PATH}/profiles?bookId=${bookId}`);
    const [proposing, setProposing] = useState(false);
    const [deciding, setDeciding] = useState<{ id: string; decision: 'APPROVED' | 'REJECTED' } | null>(null);
    if (error && !data) return <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>;
    if (!data) return <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>;
    const asked = data.profiles.find((p) => p.id === deciding?.id);
    return (
        <div className="space-y-section" id="erp-payroll-employer">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <p className="max-w-2xl text-sm text-content-muted">{t('erp.payroll.profile.intro')}</p>
                {data.can.propose && (
                    <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setProposing(true)} id="erp-payroll-profile-open">
                        {t('erp.payroll.profile.open')}
                    </Button>
                )}
            </div>
            {data.profiles.length === 0 && <EmptyState size="sm" title={t('erp.payroll.profile.emptyTitle')} description={t('erp.payroll.profile.emptyDesc')} />}
            {data.profiles.map((p) => (
                <ProfileCard key={p.id} words={words} profile={p} onDecide={(decision) => setDeciding({ id: p.id, decision })} />
            ))}
            {proposing && (
                <ProposeProfileModal
                    bookId={bookId}
                    today={today}
                    latest={data.profiles[0] ?? null}
                    onClose={() => setProposing(false)}
                    onReread={() => void mutate()}
                />
            )}
            {asked && deciding && (
                <DecideModal profile={asked} decision={deciding.decision} words={words} onClose={() => setDeciding(null)} onReread={() => void mutate()} />
            )}
        </div>
    );
}

function ProfileCard({ words, profile: p, onDecide }: { words: PayrollWords; profile: EmployerProfileView; onDecide: (decision: 'APPROVED' | 'REJECTED') => void }) {
    const { t } = words;
    const id = `erp-payroll-profile-${p.profileNumber}`;
    const unknown = t('erp.payroll.common.unknownPerson');
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby={id}>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <span className="flex flex-wrap items-center gap-compact">
                    <Heading level={2} id={id}>
                        {t('erp.payroll.profile.from', { month: formatMonthYear(`${p.effectiveFrom}-01`) })}
                    </Heading>
                    <StatusBadge variant={STATUS_VARIANT[p.status]} size="sm">
                        {t(`erp.payroll.profile.status.${p.status}`)}
                    </StatusBadge>
                </span>
                {p.can.decide && (
                    <span className="flex flex-wrap gap-compact">
                        <Button variant="secondary" size="sm" onClick={() => onDecide('REJECTED')} id={`${id}-reject`}>
                            {t('erp.payroll.profile.reject')}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => onDecide('APPROVED')} id={`${id}-approve`}>
                            {t('erp.payroll.profile.approve')}
                        </Button>
                    </span>
                )}
            </div>
            <p className="text-sm text-content-muted">
                {t('erp.payroll.profile.preparedBy', { name: p.preparedByName ?? unknown, day: formatDate(p.preparedAt) })}
                {p.decidedAt && ` ${t(`erp.payroll.profile.decidedBy.${p.status}`, { name: p.decidedByName ?? unknown, day: formatDate(p.decidedAt) })}`}
            </p>
            {p.status === 'DRAFT' && !p.can.decide && (
                <InlineNotice variant="info" id={`${id}-waiting`}>
                    {t('erp.payroll.profile.waiting', { name: p.preparedByName ?? unknown })}
                </InlineNotice>
            )}
            <Facts items={profileFacts(words, p)} />
            <Floors words={words} profile={p} />
        </section>
    );
}

function Floors({ words: { t, locale }, profile }: { words: PayrollWords; profile: EmployerProfileView }) {
    return (
        <div className="space-y-tight">
            <p className="text-xs text-content-muted">{t('erp.payroll.profile.floors')}</p>
            <ul className="grid grid-cols-1 gap-x-section gap-y-tight text-sm sm:grid-cols-2 lg:grid-cols-3">
                {Object.entries(profile.occupationFloors).map(([group, floor]) => (
                    <li key={group} className="flex justify-between gap-compact">
                        <span className="text-content-muted">{t('erp.payroll.profile.group', { group })}</span>
                        <span className="tabular-nums text-content-default">{ledgerAmountText(floor, PAYROLL_CURRENCY, locale)}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function DecideModal({ profile, decision, words, onClose, onReread }: { profile: EmployerProfileView; decision: 'APPROVED' | 'REJECTED'; words: PayrollWords; onClose: () => void; onReread: () => void }) {
    const { t } = words;
    const send = useHrSend();
    const approving = decision === 'APPROVED';
    return (
        <HrDialog
            id="erp-payroll-profile-decide"
            title={t(approving ? 'erp.payroll.profile.approveTitle' : 'erp.payroll.profile.rejectTitle')}
            description={t(approving ? 'erp.payroll.profile.approveDesc' : 'erp.payroll.profile.rejectDesc', { month: formatMonthYear(`${profile.effectiveFrom}-01`) })}
            submitLabel={t(approving ? 'erp.payroll.profile.approve' : 'erp.payroll.profile.rejectSubmit')}
            destructive={!approving}
            blocked={!profile.can.decide}
            version={profile.version}
            send={(version) => send(`${PAYROLL_PATH}/profiles/${profile.id}/decision`, { expectedVersion: version, decision })}
            onDone={() => {
                onReread();
                onClose();
            }}
            onReread={onReread}
            onClose={onClose}
        >
            <Facts items={profileFacts(words, profile)} />
            <Floors words={words} profile={profile} />
        </HrDialog>
    );
}
