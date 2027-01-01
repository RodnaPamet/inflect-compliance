'use client';

/**
 * Where each part of a pay run is booked (Inflect Business P23.3). The whole
 * map is set at once, naming the one it replaces; an earlier run keeps the
 * accounts it was booked to.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import type { ErpAccountView } from '@/app-layer/usecases/erp/ledger-accounts';
import type { PostingMapView } from '@/app-layer/usecases/erp/hr/payroll/posting-maps';
import { PAYROLL_POSTING_ROLES, type PayrollPostingRole } from '@/lib/erp/payroll/posting';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { HrDialog } from '../../HrDialog';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { PAYROLL_PATH } from '../payroll-ui';

type Account = Pick<ErpAccountView, 'id' | 'code' | 'label' | 'kind'>;

export function AccountsPanel({ bookId }: { bookId: string }) {
    const t = useHrT();
    const { data, error, mutate } = useTenantSWR<PostingMapView>(`${PAYROLL_PATH}/posting-map?bookId=${bookId}`);
    const [setting, setSetting] = useState(false);
    if (error && !data) return <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>;
    if (!data) return <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>;
    const { accounts } = data;
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-payroll-accounts-heading" id="erp-payroll-accounts">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={2} id="erp-payroll-accounts-heading">
                    {t('erp.payroll.accounts.title')}
                </Heading>
                {data.can.set && (
                    <Button variant="secondary" size="sm" onClick={() => setSetting(true)} id="erp-payroll-accounts-open">
                        {t(accounts ? 'erp.payroll.accounts.change' : 'erp.payroll.accounts.set')}
                    </Button>
                )}
            </div>
            <p className="text-sm text-content-muted">{t('erp.payroll.accounts.intro')}</p>
            {!accounts && (
                <InlineNotice variant="warning" title={t('erp.payroll.accounts.missingTitle')}>
                    {t('erp.payroll.accounts.missing')}
                </InlineNotice>
            )}
            {accounts && data.restricted && (
                <InlineNotice variant="info" id="erp-payroll-accounts-second-person">
                    {t('erp.payroll.accounts.secondPerson')}
                </InlineNotice>
            )}
            {accounts && (
                <>
                    <Facts items={PAYROLL_POSTING_ROLES.map((role) => ({ label: t(`erp.payroll.role.${role}`), value: accounts[role] ? `${accounts[role].code} ${accounts[role].label}` : t('erp.payroll.accounts.notChosen') }))} />
                    {data.preparedAt && (
                        <p className="text-sm text-content-muted">
                            {t('erp.payroll.accounts.setBy', { name: data.preparedByName ?? t('erp.payroll.common.unknownPerson'), day: formatDate(data.preparedAt) })}
                        </p>
                    )}
                </>
            )}
            {setting && <AccountsModal bookId={bookId} map={data} onClose={() => setSetting(false)} onReread={() => void mutate()} />}
        </section>
    );
}

function AccountsModal({ bookId, map, onClose, onReread }: { bookId: string; map: PostingMapView; onClose: () => void; onReread: () => void }) {
    const t = useHrT();
    const send = useHrSend();
    const chart = useTenantSWR<{ items: Account[]; truncated: boolean }>(`/erp/books/${bookId}/accounts`);
    const [chosen, setChosen] = useState<Partial<Record<PayrollPostingRole, string>>>(() =>
        Object.fromEntries(PAYROLL_POSTING_ROLES.flatMap((role) => (map.accounts?.[role] ? [[role, map.accounts[role].accountId]] : []))),
    );
    const options = (chart.data?.items ?? []).filter((a) => a.kind === 'POSTING').map((a) => ({ value: a.id, label: `${a.code} ${a.label}` }));
    return (
        <HrDialog
            id="erp-payroll-accounts-set"
            title={t('erp.payroll.accounts.title')}
            description={t('erp.payroll.accounts.setDesc')}
            submitLabel={t('erp.payroll.accounts.submit')}
            size="lg"
            blocked={!map.can.set}
            version={map.mapNumber}
            send={(version) => {
                if (PAYROLL_POSTING_ROLES.some((role) => !chosen[role])) return t('erp.payroll.accounts.incomplete');
                return send(`${PAYROLL_PATH}/posting-map`, { bookId, expectedMapNumber: version, accounts: chosen }, 'PUT');
            }}
            onDone={() => {
                onReread();
                onClose();
            }}
            onReread={onReread}
            onClose={onClose}
            refusalExtra={(details) => {
                const role = PAYROLL_POSTING_ROLES.find((r) => String(details?.field ?? '').endsWith(r));
                return role ? <p id="erp-payroll-accounts-refused">{t('erp.payroll.accounts.refusedFor', { role: t(`erp.payroll.role.${role}`) })}</p> : null;
            }}
        >
            {chart.error && !chart.data && <InlineNotice variant="error">{t('erp.payroll.accounts.chartFailed')}</InlineNotice>}
            {chart.data?.truncated && <InlineNotice variant="info">{t('erp.payroll.accounts.chartTruncated')}</InlineNotice>}
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                {PAYROLL_POSTING_ROLES.map((role) => (
                    <FormField key={role} label={t(`erp.payroll.role.${role}`)} required>
                        <Combobox
                            id={`erp-payroll-account-${role}`}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            options={options}
                            selected={options.find((o) => o.value === chosen[role]) ?? null}
                            setSelected={(option) => option && setChosen({ ...chosen, [role]: option.value })}
                            caret
                        />
                    </FormField>
                ))}
            </div>
        </HrDialog>
    );
}
