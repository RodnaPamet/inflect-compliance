'use client';

/**
 * What an agent's answer rests on, as links (Islestone module 7.8a): one record
 * in the review, and under a comment that began as such a draft the records it
 * rests on. The server names only those the reader may open; of the others
 * there is a number.
 */
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { TextLink } from '@/components/ui/text-link';
import type { AnswerRecord, DraftedAnswer } from '@/lib/pm/answer/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { ItemLink } from '../status/StatusParts';

export function AnswerRecordLink({ record }: { record: AnswerRecord }) {
    const tRecord = useTranslations('modules.pm.answerProposal');
    const tenantHref = useTenantHref();
    if (record.key !== null) return <ItemLink item={{ workItemId: record.id, key: record.key, title: record.title }} />;
    return (
        <TextLink href={tenantHref(`/pm/pages/${record.id}`)} className="max-w-full text-sm wrap-anywhere">
            <span className="shrink-0 self-start text-content-muted">{tRecord('page')}</span> {record.title}
        </TextLink>
    );
}

/** Under a comment that its author posted from an agent's draft: whose draft it was, and what it rests on. */
export function DraftedLine({ drafted: { agent, records, unseen } }: { drafted: DraftedAnswer }) {
    const tDrafted = useTranslations('modules.pm.workItems.answer');
    const id = useId();
    return (
        <div data-testid="pm-drafted-answer" className="space-y-1 text-xs text-content-muted">
            <p className="wrap-anywhere">{agent ? tDrafted('drafted', { agent }) : tDrafted('draftedByAgent')}</p>
            <p id={id}>{tDrafted('restsOn')}</p>
            <ul aria-labelledby={id} className="list-disc space-y-1 pl-5">
                {records.map((record) => (
                    <li key={record.id}>
                        <AnswerRecordLink record={record} />
                    </li>
                ))}
                {unseen > 0 && <li>{tDrafted('unseen', { count: unseen })}</li>}
            </ul>
        </div>
    );
}
