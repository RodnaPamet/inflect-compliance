'use client';

/**
 * The customers and contacts an answer of the assistant names (#6958), each as
 * the reader may see it now. The assistant sends ids alone; the rest comes from
 * CRM's own lists, read as the reader (`GET /crm/accounts?ids=`,
 * `/crm/people?ids=`). A record that is gone and one the reader may no longer
 * see say the same.
 *
 * A contact's telephone number and e-mail address are shown here and nowhere
 * else in the assistant: this read is the browser's, so they reach the person
 * and never the AI provider.
 */
import { useTranslations } from 'next-intl';

import { AnswerLink, type LinkedRecord, type ModuleRecordsProps } from '@/components/assistant/answer-links';
import { TEXT_LINK_HIT_AREA, TextLink } from '@/components/ui/text-link';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

const LIST = 'divide-y divide-border-subtle rounded-md border border-border-subtle text-sm';
const idsOf = (records: readonly LinkedRecord[]) => records.map((r) => r.id).join(',');

interface Contact {
    id: string;
    fullName: string;
    phoneNumber: string | null;
    emailAddress: string | null;
}

function Missing({ text, waiting }: { text: string; waiting: boolean }) {
    return (
        <li className="px-3 py-2 text-content-muted" data-access={waiting ? 'loading' : 'none'}>
            {text}
        </li>
    );
}

function Accounts({ records, onFollow }: ModuleRecordsProps) {
    const t = useTranslations('modules.crm.assistant.records');
    const { data, error } = useTenantSWR<{ items: Array<{ id: string; name: string }> }>(`/crm/accounts?limit=100&ids=${idsOf(records)}`);
    return (
        <ul aria-label={t('accounts')} className={LIST} data-testid="crm-answer-records">
            {records.map((record) => {
                const account = data?.items.find((a) => a.id === record.id);
                return account ? (
                    <li key={record.id} className="px-3 py-3" data-access="read">
                        {/* A line of its own, so a finger gets the area a stand-alone link has. */}
                        <AnswerLink href={record.href} onFollow={onFollow} className={`block ${TEXT_LINK_HIT_AREA}`}>
                            {account.name}
                        </AnswerLink>
                    </li>
                ) : (
                    <Missing key={record.id} waiting={!data && !error} text={data ? t('cannotOpen') : error ? t('failed') : t('loading')} />
                );
            })}
        </ul>
    );
}

/** The address whole, each side of its last `@` encoded, so nothing in it can add a recipient or a subject. */
function mailTo(address: string): string {
    const at = address.lastIndexOf('@');
    return `mailto:${encodeURIComponent(address.slice(0, at))}@${encodeURIComponent(address.slice(at + 1))}`;
}

function Contacts({ records, onFollow }: ModuleRecordsProps) {
    const t = useTranslations('modules.crm.assistant.records');
    const { data, error } = useTenantSWR<{ items: Contact[] }>(`/crm/people?limit=100&ids=${idsOf(records)}`);
    return (
        <ul aria-label={t('people')} className={LIST} data-testid="crm-answer-contacts">
            {records.map((record) => {
                const person = data?.items.find((p) => p.id === record.id);
                if (!person) return <Missing key={record.id} waiting={!data && !error} text={data ? t('cannotOpenPerson') : error ? t('failedPerson') : t('loading')} />;
                const { phoneNumber: phone, emailAddress: email } = person;
                return (
                    <li key={record.id} className="space-y-tight px-3 py-3" data-access="read">
                        <AnswerLink href={record.href} onFollow={onFollow} className={`block ${TEXT_LINK_HIT_AREA}`}>
                            {person.fullName}
                        </AnswerLink>
                        {phone && (
                            <TextLink external href={`tel:${phone.replace(/[^\d+]/g, '')}`} className="block break-words">
                                {phone}
                            </TextLink>
                        )}
                        {email && (
                            <TextLink external href={mailTo(email)} className="block break-all">
                                {email}
                            </TextLink>
                        )}
                        {!phone && !email && <p className="text-content-muted">{t('noDetails')}</p>}
                    </li>
                );
            })}
        </ul>
    );
}

export function AnswerRecords({ records, onFollow }: ModuleRecordsProps) {
    const people = records.filter((r) => r.kind === 'person');
    const accounts = records.filter((r) => r.kind === 'account');
    return (
        <>
            {people.length > 0 && <Contacts records={people} onFollow={onFollow} />}
            {accounts.length > 0 && <Accounts records={accounts} onFollow={onFollow} />}
        </>
    );
}
