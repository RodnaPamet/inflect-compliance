'use client';

/**
 * "Suggest with AI", under the buttons of an open request (roadmap 7.2b): an AI
 * model reads the request and fills in the "Accept" dialog, which the person
 * checks, changes and accepts as before. Only a click asks, because it is paid
 * for, and nothing of the request changes by it.
 *
 * The answer takes up to two minutes, and the page stays usable meanwhile. When
 * it comes the dialog opens; with another one open it waits for a click, so that
 * nothing a person is typing is covered. A request that was left takes its answer
 * with it: the server is told that nobody accepted from it.
 *
 * That a request is refused because it reads like an order is expected, and is
 * said as such: anybody with the form's link wrote it.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { LoadingSpinner } from '@inflect/ui/components/ui/icons/loading-spinner';
import { factsAtFault, modelQuestionMessage } from '@/components/pm/questions/refusal';
import { useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text-link';
import { ApiClientError, pmSend, refusalReasonOf } from '@/lib/pm/data/api-client';
import { suggestsSomething } from '@/lib/pm/intake/suggestion';
import type { IntakeSuggestion } from '@/lib/pm/intake/types';
import type { QuestionOffer } from '@/lib/pm/question-offer';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';

import { INTAKE_PATHS, intakeRefusal } from './data/intake-data';

/** Tell the server that nobody accepted from a suggestion. It is a note in a log, so a lost one is no error to show. */
function useDismissSuggestion(requestId: string): (answerId: string) => void {
    const apiUrl = useTenantApiUrl();
    return (answerId) => {
        void pmSend('POST', apiUrl(INTAKE_PATHS.dismissSuggestion(requestId)), { answerId }).catch(() => undefined);
    };
}

/**
 * The suggestion the "Accept" dialog is filled with, until the person accepts
 * from it or leaves it: closes the dialog, or the request.
 */
export function useFilledSuggestion(requestId: string) {
    const dismiss = useDismissSuggestion(requestId);
    const [filled, setFilled] = useState<IntakeSuggestion | null>(null);
    // Not read from the state: the dialog closes itself after an accept, from the render before it.
    const undecided = useRef<() => void>(undefined);
    useEffect(() => () => undecided.current?.(), []);
    return {
        filled,
        fill: (suggestion: IntakeSuggestion) => {
            undecided.current = () => dismiss(suggestion.answerId);
            setFilled(suggestion);
        },
        leave: (accepted: boolean) => {
            if (!accepted) undecided.current?.();
            undecided.current = undefined;
            setFilled(null);
        },
    };
}

/** The sentence for a refusal, in the reader's language. */
function useRefusal(): (err: unknown) => string {
    const tSuggest = useTranslations('modules.pm.intake.suggest');
    const tReason = useTranslations('modules.pm.modelQuestion');
    const { projectById, typeById, labelById } = useWorkConfig();
    return (err) => {
        const message = modelQuestionMessage(refusalReasonOf(err));
        if (message === null) return intakeRefusal(err, tSuggest('failed'));
        if (message !== 'order') return tReason(message);
        // By the ids `suggestionFacts` gave: `<kind>:<id>` is a choice of the workspace, anything else the request.
        const at = factsAtFault(err instanceof ApiClientError ? err.details : null).map((ref) => /^(project|type|label):(.+)$/.exec(ref));
        if (at.length === 0 || at.includes(null)) return tSuggest('readsAsOrder');
        const names = at.flatMap((m) => ({ project: projectById, type: typeById, label: labelById })[m![1] as 'project' | 'type' | 'label'].get(m![2]!)?.name ?? []);
        return names.length > 0 ? tReason('order', { items: names.join(', ') }) : tReason('orderUnnamed');
    };
}

export function SuggestAccept({
    requestId,
    offer,
    dialogOpen,
    onFill,
}: {
    requestId: string;
    offer: NonNullable<QuestionOffer>;
    /** Another dialog of the page is open: the answer waits. */
    dialogOpen: boolean;
    onFill: (suggestion: IntakeSuggestion) => void;
}) {
    const t = useTranslations('modules.pm.intake.suggest');
    const tModel = useTranslations('modules.pm.modelQuestion');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const refusal = useRefusal();
    const dismiss = useDismissSuggestion(requestId);
    const [asking, setAsking] = useState(false);
    const [ready, setReady] = useState<IntakeSuggestion | null>(null);
    const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
    // As they are when the answer comes, not when it was asked for.
    const now = useRef({ here: true, dialogOpen, ready, dismiss });
    useEffect(() => {
        now.current = { here: true, dialogOpen, ready, dismiss };
    });
    useEffect(
        () => () => {
            now.current.here = false;
            if (now.current.ready) now.current.dismiss(now.current.ready.answerId);
        },
        [],
    );

    if (!offer.ask) {
        return (
            <p className="text-sm text-content-muted">
                {tModel(offer.switchedOff === 'LOCAL_ONLY_RESIDENCY' ? 'localOnly' : 'workspaceOff')}{' '}
                <TextLink href={tenantHref('/admin/ai-features')} tone="underline">
                    {tModel('openSettings')}
                </TextLink>
            </p>
        );
    }

    const fill = (suggestion: IntakeSuggestion) => {
        setReady(null);
        onFill(suggestion);
    };
    const ask = async () => {
        if (asking) return;
        if (ready) dismiss(ready.answerId);
        setReady(null);
        setSaid(null);
        setAsking(true);
        try {
            const suggestion = await pmSend<IntakeSuggestion>('POST', apiUrl(INTAKE_PATHS.suggestion(requestId)));
            if (!now.current.here) return dismiss(suggestion.answerId);
            // The server has already noted an answer that holds nothing.
            if (!suggestsSomething(suggestion)) setSaid({ text: t('nothing'), failed: false });
            else if (now.current.dialogOpen) setReady(suggestion);
            else fill(suggestion);
        } catch (err) {
            if (now.current.here) setSaid({ text: refusal(err), failed: true });
        }
        if (now.current.here) setAsking(false);
    };

    let status: ReactNode = null;
    if (asking) status = t('asking');
    else if (ready) status = t('ready');
    else if (said && !said.failed) status = said.text;
    return (
        <div className="space-y-tight">
            <div className="flex flex-wrap items-center gap-tight">
                {/* Not disabled while it is asked: a disabled button drops the keyboard's place on the page. */}
                <Button variant="secondary" size="sm" icon={asking ? <LoadingSpinner className="h-4 w-4" /> : undefined} aria-disabled={asking} aria-describedby="pm-intake-suggest-hint" text={t('button')} onClick={() => void ask()} />
                {ready && <Button variant="primary" size="sm" text={t('open')} onClick={() => fill(ready)} />}
            </div>
            <p id="pm-intake-suggest-hint" className="text-xs text-content-muted">
                {t('hint')}
            </p>
            {/* There before there is anything to say, so that what comes into it is read out. */}
            <p role="status" className="text-sm text-content-default empty:hidden">
                {status}
            </p>
            {said?.failed && (
                <p role="alert" className="text-sm text-content-error">
                    {said.text}
                </p>
            )}
        </div>
    );
}
