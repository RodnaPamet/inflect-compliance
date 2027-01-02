'use client';

/**
 * One employment (Inflect Business P22.1/P22.2): what is in force and whether
 * the person may start, every contract version, what the register was told,
 * the pay for somebody who may read it, and what is still to do.
 *
 * Every act is offered as the server's `can` says and names the version on
 * screen. Nothing here touches the HRIS record or a directory account.
 */
import { useCallback, useState } from 'react';
import { EntityDetailLayout, type EntityDetailTab } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Heading } from '@/components/ui/typography';
import { ApiClientError } from '@/lib/api-client';
import type { ContractVersionView, EmploymentDetail, HrAccess } from '@/lib/erp/hr/wire';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts } from '../Facts';
import { EMPLOYMENT_STATUS_VARIANT, employmentPath } from '../hr-ui';
import { LeavePanel } from '../attendance/LeavePanel';
import { useHrT } from '../use-hr-ui';
import { ContractChangeModal } from './ContractChangeModal';
import { contractFacts, ContractsPanel } from './ContractsPanel';
import { AccountModal, ConfirmedActModal, StartModal, TerminationModal, type ConfirmedAct } from './EmploymentActModals';
import { PayPanel } from './PayPanel';
import { RegisterPanel } from './RegisterPanel';
import { StepsPanel } from './StepsPanel';
import { EMPLOYMENT_TABS, type EmploymentTab } from './tabs';

type OpenAct = { act: 'start' | 'amend' | 'terminate' | 'account' | ConfirmedAct } | { act: 'correct'; version: ContractVersionView } | null;

export function EmploymentClient({ employmentId, access, initialTab }: { employmentId: string; access: HrAccess; initialTab: EmploymentTab }) {
    const t = useHrT();
    const { data: detail, error, isLoading, mutate } = useTenantSWR<EmploymentDetail>(employmentPath(employmentId));
    const [chosenTab, setChosenTab] = useState<EmploymentTab>(initialTab);
    const [open, setOpen] = useState<OpenAct>(null);
    const tenantHref = useTenantHref();

    const setTab = useCallback((next: EmploymentTab) => {
        setChosenTab(next);
        const url = new URL(window.location.href);
        if (next === 'overview') url.searchParams.delete('tab');
        else url.searchParams.set('tab', next);
        window.history.replaceState(window.history.state, '', url.toString());
    }, []);

    const reread = () => void mutate();
    const close = () => setOpen(null);
    const act = {
        onDone: () => {
            close();
            reread();
        },
        onReread: reread,
        onClose: close,
    };
    const mayReadPay = detail?.can.readPay === true;
    const tab: EmploymentTab = chosenTab === 'pay' && !mayReadPay ? 'overview' : chosenTab;
    const tabs: EntityDetailTab<EmploymentTab>[] = EMPLOYMENT_TABS.filter((key) => key !== 'pay' || mayReadPay).map((key) => ({ key, label: t(`erp.hr.tab.${key}`) }));
    const missing = error instanceof ApiClientError && error.status === 404;
    const title = detail ? (detail.employeeName ?? t('erp.hr.common.nameUnknown')) : t('erp.hr.title');

    return (
        <EntityDetailLayout<EmploymentTab>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.hr.title'), href: tenantHref('/erp/hr') }, { label: title }]}
            title={title}
            meta={
                detail && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('erp.hr.col.status'), value: t(`erp.hr.status.${detail.status}`), variant: EMPLOYMENT_STATUS_VARIANT[detail.status] },
                            { label: t('erp.hr.record.employmentNumber'), value: detail.employmentNumber },
                            { label: t('erp.hr.col.position'), value: detail.positionTitle ?? t('erp.hr.common.notSet') },
                            { label: t('erp.hr.col.start'), value: formatDate(detail.actualStartOn ?? detail.scheduledStartOn) },
                            ...(detail.endedOn ? [{ label: t('erp.hr.field.endedOn'), value: formatDate(detail.endedOn) }] : []),
                        ]}
                    />
                )
            }
            actions={detail && <Actions detail={detail} onAct={(next) => setOpen({ act: next })} />}
            loading={isLoading && !detail}
            error={error && !detail && !missing ? { message: t('erp.hr.common.loadFailed'), onRetry: reread } : null}
            empty={missing && !detail ? { message: t('erp.hr.notFound') } : null}
            tabs={tabs}
            activeTab={tab}
            onTabChange={setTab}
        >
            {detail && (
                <div className="space-y-default">
                    {detail.own && (
                        <InlineNotice variant="info" id="erp-hr-own" title={t('erp.hr.ownNotice.title')}>
                            {t('erp.hr.ownNotice.body')}
                        </InlineNotice>
                    )}
                    {detail.restricted && (
                        <InlineNotice variant="info" id="erp-hr-restricted" title={t('erp.hr.restrictedNotice.title')}>
                            {t(`erp.hr.restrictedNotice.${detail.restrictionBasis ?? 'HR_REQUEST'}`)}
                        </InlineNotice>
                    )}
                    {tab === 'overview' && <OverviewPanel detail={detail} />}
                    {tab === 'contracts' && <ContractsPanel detail={detail} onCorrect={(version) => setOpen({ act: 'correct', version })} />}
                    {tab === 'register' && <RegisterPanel detail={detail} access={access} onReread={reread} />}
                    {tab === 'pay' && <PayPanel detail={detail} access={access} onReread={reread} />}
                    {tab === 'leave' && <LeavePanel employmentId={detail.id} mayRecordOpening={access.manage && !detail.own && detail.status !== 'CANCELLED'} />}
                    {tab === 'steps' && <StepsPanel key={detail.version} employmentId={detail.id} />}
                </div>
            )}
            {detail && open?.act === 'start' && <StartModal detail={detail} {...act} />}
            {detail && open?.act === 'terminate' && <TerminationModal detail={detail} {...act} />}
            {detail && open?.act === 'account' && <AccountModal detail={detail} {...act} />}
            {detail && open?.act === 'amend' && <ContractChangeModal detail={detail} corrects={null} {...act} />}
            {detail && open?.act === 'correct' && <ContractChangeModal detail={detail} corrects={open.version} {...act} />}
            {detail && (open?.act === 'restrict' || open?.act === 'end' || open?.act === 'cancel') && <ConfirmedActModal detail={detail} act={open.act} {...act} />}
        </EntityDetailLayout>
    );
}

function Actions({ detail, onAct }: { detail: EmploymentDetail; onAct: (act: 'start' | 'amend' | 'terminate' | 'account' | ConfirmedAct) => void }) {
    const t = useHrT();
    const later = [
        { act: 'account', may: detail.can.linkAccount },
        { act: 'restrict', may: detail.can.restrict },
        { act: 'terminate', may: detail.can.terminate },
        { act: 'end', may: detail.can.end },
    ] as const;
    return (
        <>
            {later
                .filter((a) => a.may)
                .map(({ act }) => (
                    <OverflowAction key={act} label={t(`erp.hr.${act}.open`)} onSelect={() => onAct(act)}>
                        <Button variant="secondary" size="sm" onClick={() => onAct(act)} id={`erp-hr-open-${act}`}>
                            {t(`erp.hr.${act}.open`)}
                        </Button>
                    </OverflowAction>
                ))}
            {detail.can.cancel && (
                <Button variant="destructive" size="sm" onClick={() => onAct('cancel')} id="erp-hr-open-cancel">
                    {t('erp.hr.cancel.submit')}
                </Button>
            )}
            {detail.can.amend && (
                <OverflowAction label={t('erp.hr.contract.amend')} onSelect={() => onAct('amend')}>
                    <Button variant="secondary" size="sm" onClick={() => onAct('amend')} id="erp-hr-open-amend">
                        {t('erp.hr.contract.amend')}
                    </Button>
                </OverflowAction>
            )}
            {detail.can.start && (
                <PrimaryAction>
                    <Button variant="primary" size="sm" onClick={() => onAct('start')} id="erp-hr-open-start">
                        {t('erp.hr.start.open')}
                    </Button>
                </PrimaryAction>
            )}
        </>
    );
}

/** Whether the person may start, with the reason when not. Asked only before the start. */
function Readiness({ detail }: { detail: EmploymentDetail }) {
    const t = useHrT();
    if (detail.status !== 'PREPARING' && detail.status !== 'READY_TO_START') return null;
    if (detail.startBlocker) {
        return (
            <InlineNotice variant="warning" title={t('erp.hr.readiness.blocked')} id="erp-hr-start-blocker">
                {t(`erp.hr.startBlocker.${detail.startBlocker}`)}
            </InlineNotice>
        );
    }
    return (
        <InlineNotice variant="success" title={t('erp.hr.readiness.ready')} id="erp-hr-start-ready">
            {t('erp.hr.readiness.readyHint', { day: formatDate(detail.registeredStartOn ?? detail.scheduledStartOn) })}
        </InlineNotice>
    );
}

function OverviewPanel({ detail }: { detail: EmploymentDetail }) {
    const t = useHrT();
    const inForce = detail.contracts.find((c) => c.inForce);
    return (
        <div className="space-y-default">
            <Readiness detail={detail} />
            <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-hr-terms-heading">
                <Heading level={2} id="erp-hr-terms-heading">
                    {t('erp.hr.overview.terms')}
                </Heading>
                {inForce ? <Facts items={contractFacts(t, inForce)} /> : <p className="text-sm text-content-muted">{t('erp.hr.overview.termsMissing')}</p>}
            </section>
            <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-hr-dates-heading">
                <Heading level={2} id="erp-hr-dates-heading">
                    {t('erp.hr.overview.record')}
                </Heading>
                <Facts
                    items={[
                        { label: t('erp.hr.field.scheduledStartOn'), value: formatDate(detail.scheduledStartOn) },
                        { label: t('erp.hr.field.registeredStartOn'), value: detail.registeredStartOn ? formatDate(detail.registeredStartOn) : t('erp.hr.common.notYet') },
                        { label: t('erp.hr.field.actualStartOn'), value: detail.actualStartOn ? formatDate(detail.actualStartOn) : t('erp.hr.common.notYet') },
                        { label: t('erp.hr.field.timeZone'), value: detail.timeZone },
                        { label: t('erp.hr.field.account'), value: detail.accountName ?? t('erp.hr.common.notLinked') },
                        { label: t('erp.hr.statutory.title'), value: t(detail.hasStatutoryRecord ? 'erp.hr.statutory.recorded' : 'erp.hr.statutory.notRecorded') },
                    ]}
                />
            </section>
        </div>
    );
}
