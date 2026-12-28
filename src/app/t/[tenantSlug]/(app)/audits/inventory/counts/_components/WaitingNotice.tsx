'use client';

/** How many numbers wait on this device: on every page of the count, until it is none (Infleqt Audit 7b). */
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TextLink } from '@/components/ui/text-link';

import { useCountWords } from './count-ui';
import type { Waiting } from './use-waiting';

export function WaitingNotice({ waiting, toCards }: { waiting: Waiting; /** Where those that were not accepted are answered, from another page. */ toCards?: string }) {
    const { t } = useCountWords();
    const { kept, onlyInPage, outcome, sending, send } = waiting;
    if (kept.length === 0) return null;
    const stopped = kept.filter(({ number, words }) => number.refused !== null || words === null).length;
    const waits = kept.length - stopped;
    const why = outcome === 'SIGNED_OUT' ? 'waiting.signedOut' : outcome === 'ANOTHER_PERSON' ? 'waiting.anotherPerson' : outcome === 'NO_ANSWER' ? 'waiting.offlineText' : null;
    return (
        <InlineNotice variant={stopped > 0 || onlyInPage ? 'warning' : 'info'} title={t('waiting.title', { count: kept.length })} id="count-waiting">
            <div className="space-y-tight">
                {onlyInPage && <p id="count-waiting-page">{t('waiting.keepOpen')}</p>}
                {waits > 0 && <p>{t(why ?? 'waiting.byThemselves')}</p>}
                {stopped > 0 && (
                    <p id="count-waiting-refused">
                        {t('waiting.refused', { count: stopped })}{' '}
                        {toCards && <TextLink href={toCards}>{t('waiting.toCards')}</TextLink>}
                    </p>
                )}
                {waits > 0 && (
                    <Button variant="secondary" size="sm" onClick={() => void send()} loading={sending} disabled={sending} id="count-waiting-send">
                        {t('waiting.send')}
                    </Button>
                )}
            </div>
        </InlineNotice>
    );
}
