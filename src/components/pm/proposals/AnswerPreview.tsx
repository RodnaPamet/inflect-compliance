'use client';

/**
 * A drafted answer as the person who decides it reads it (Islestone module
 * 7.8a): the question, the text that would be posted, and what it rests on, each
 * source with a way to open it and the line it is quoted for. What speaks
 * against approving stands above the part it is about.
 *
 * Of a source this reader cannot see they are told that it is there, and nothing
 * it says: the server sent no more. Every other text here is an agent's or a
 * record's, so it is plain text and never markup.
 */
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { InlineNotice } from '@/components/ui/inline-notice';
import type { AnswerShownTo } from '@/lib/pm/answer/types';

import { AnswerRecordLink } from '../answers/AnswerRecords';
import { ItemLink } from '../status/StatusParts';

const SMALL_HEADING = 'block text-xs font-medium text-content-subtle';
const TEXT = 'whitespace-pre-wrap wrap-anywhere text-sm text-content-default';

export function AnswerPreview({ answer }: { answer: AnswerShownTo }) {
    const tAnswer = useTranslations('modules.pm.answerProposal');
    const restsOnId = useId();
    const { workItem, draft, nowhere, question, sources } = answer;
    const unseen = sources.filter((s) => s.seen === null).length;
    return (
        <section aria-label={tAnswer('label')} data-testid="pm-answer" className="space-y-default rounded border border-border-subtle p-3">
            <div className="space-y-1">
                <p className={SMALL_HEADING}>{tAnswer('question')}</p>
                {question === 'UNSEEN' ? (
                    <p className={TEXT}>
                        {workItem.key} {workItem.title}
                    </p>
                ) : (
                    <ItemLink item={{ workItemId: workItem.id, key: workItem.key, title: workItem.title }} />
                )}
            </div>
            {question !== 'OPEN' && <InlineNotice variant="warning">{tAnswer(`standing.${question}`)}</InlineNotice>}
            <div className="space-y-1">
                <p className={SMALL_HEADING}>{tAnswer('text')}</p>
                <p className={TEXT}>{draft}</p>
            </div>
            {nowhere.length > 0 && (
                <InlineNotice variant="warning" data-testid="pm-answer-nowhere">
                    {tAnswer('nowhere', { said: nowhere.join(', ') })}
                </InlineNotice>
            )}
            <div className="space-y-tight">
                <p id={restsOnId} className={SMALL_HEADING}>
                    {tAnswer('restsOn')}
                </p>
                {sources.some((s) => !s.stands) && <InlineNotice variant="warning">{tAnswer('changed')}</InlineNotice>}
                {unseen > 0 && <InlineNotice variant="warning">{tAnswer('unseen', { count: unseen })}</InlineNotice>}
                {/* Numbered, because a refusal names a source by its place. */}
                <ol aria-labelledby={restsOnId} className="list-decimal space-y-tight pl-5 text-sm text-content-default">
                    {sources.map(({ seen, stands }, at) => (
                        <li key={at} data-testid={`pm-answer-source-${at + 1}`}>
                            {seen ? <AnswerRecordLink record={seen.record} /> : <span className="text-content-muted">{tAnswer('unseenSource')}</span>}
                            {seen && <p className="wrap-anywhere">{tAnswer('quoted', { line: seen.line })}</p>}
                            {seen?.comment && <p className="text-xs text-content-muted">{tAnswer('fromComment')}</p>}
                            {!stands && <p className="text-xs text-content-warning">{tAnswer('changedSource')}</p>}
                        </li>
                    ))}
                </ol>
            </div>
        </section>
    );
}
