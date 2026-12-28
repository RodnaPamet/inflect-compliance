'use client';

/**
 * "Draft the text" on a status report's draft (Islestone module 7.4d): asking, what is
 * said while and after it, and taking it back. What a drafted text does to the fields
 * is `./text-draft.ts`; who is offered it, the server says.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { modelQuestionMessage } from '@/components/pm/questions/refusal';
import { ApiClientError, refusalReasonOf } from '@/lib/pm/data/api-client';
import type { StatusReportData, StatusReportTextDraft } from '@/lib/pm/status/report-types';

import { inUse, takeBack, takeIn, type Work } from './text-draft';

export type Says = { tone: 'done'; filled: number; waits: number } | { tone: 'gone'; kept: string[] } | { tone: 'refused'; text: string } | null;

/** The titles a refusal names, when it names some. */
function itemsOf(err: unknown): string[] {
    const items = err instanceof ApiClientError ? (err.details as { items?: unknown } | undefined)?.items : undefined;
    return Array.isArray(items) ? items.filter((i): i is string => typeof i === 'string') : [];
}

/** A refusal of the question in this page's language; null for any other failure. */
function useQuestionRefusalText(): (err: unknown) => string | null {
    const t = useTranslations('modules.pm.modelQuestion');
    return (err) => {
        const message = modelQuestionMessage(refusalReasonOf(err));
        if (message !== 'order') return message && t(message);
        const items = itemsOf(err);
        return items.length > 0 ? t('order', { items: items.join(', ') }) : t('orderUnnamed');
    };
}

interface Asks {
    ask: (version: number) => Promise<StatusReportTextDraft>;
    tellTakenBack: (answerId: string) => Promise<unknown>;
    /** What a refusal that is not the question's says; it reads the report again where somebody else changed it. */
    otherRefusal: (err: unknown) => Promise<string>;
}

export function useTextDraft(report: StatusReportData | undefined, work: Work, setWork: (work: Work) => void, { ask, tellTakenBack, otherRefusal }: Asks) {
    const [asking, setAsking] = useState(false);
    const [says, setSays] = useState<Says>(null);
    const refusalText = useQuestionRefusalText();
    // The answer comes up to two minutes later, onto whatever the person has written by then.
    const latest = useRef({ report, work });
    useEffect(() => {
        latest.current = { report, work };
    });

    /** The log hears of a draft that nobody kept anything of. It is told once and by the way: a failure of it is no news to the person. */
    const settle = (before: Work, after: Work) => {
        const { draft } = before;
        if (draft && !draft.saved && !inUse(after, draft.answerId)) void tellTakenBack(draft.answerId).catch(() => undefined);
    };

    return {
        asking,
        says,
        draftText: async () => {
            if (!report) return;
            setAsking(true);
            setSays(null);
            try {
                const answer = await ask(work.edits?.version ?? report.version);
                const now = latest.current;
                const next = takeIn(now.report ?? report, now.work, answer);
                settle(now.work, next);
                setWork(next);
                const filled = answer.texts.filter(({ key }) => next.draft?.before[key]?.by === answer.answerId).length;
                setSays({ tone: 'done', filled, waits: answer.texts.length - filled });
            } catch (err) {
                setSays({ tone: 'refused', text: refusalText(err) ?? (await otherRefusal(err)) });
            }
            setAsking(false);
        },
        takeDraftBack: () => {
            if (!report) return;
            const back = takeBack(report, work);
            settle(work, back.work);
            setWork(back.work);
            setSays({ tone: 'gone', kept: back.kept });
        },
    };
}
