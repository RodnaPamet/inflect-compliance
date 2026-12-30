'use client';

/**
 * The customers an answer of the assistant names (#6958), each as the reader
 * may see it now. The assistant sends ids alone; the name comes from CRM's own
 * list, read as the reader (`GET /crm/accounts?ids=`). A customer that is gone
 * and one the reader may no longer see say the same.
 */
import { useTranslations } from 'next-intl';

import { AnswerLink, type ModuleRecordsProps } from '@/components/assistant/answer-links';
import { TEXT_LINK_HIT_AREA } from '@/components/ui/text-link';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

export function AnswerRecords({ records, onFollow }: ModuleRecordsProps) {
    const t = useTranslations('modules.crm.assistant.records');
    const accounts = records.filter((r) => r.kind === 'account');
    const ids = accounts.map((r) => r.id).join(',');
    const { data, error } = useTenantSWR<{ items: Array<{ id: string; name: string }> }>(ids ? `/crm/accounts?limit=100&ids=${ids}` : null);
    if (accounts.length === 0) return null;
    return (
        <ul aria-label={t('accounts')} className="divide-y divide-border-subtle rounded-md border border-border-subtle text-sm" data-testid="crm-answer-records">
            {accounts.map((record) => {
                const account = data?.items.find((a) => a.id === record.id);
                return account ? (
                    <li key={record.id} className="px-3 py-3" data-access="read">
                        {/* A line of its own, so a finger gets the area a stand-alone link has. */}
                        <AnswerLink href={record.href} onFollow={onFollow} className={`block ${TEXT_LINK_HIT_AREA}`}>
                            {account.name}
                        </AnswerLink>
                    </li>
                ) : (
                    <li key={record.id} className="px-3 py-2 text-content-muted" data-access={data || error ? 'none' : 'loading'}>
                        {data ? t('cannotOpen') : error ? t('failed') : t('loading')}
                    </li>
                );
            })}
        </ul>
    );
}
