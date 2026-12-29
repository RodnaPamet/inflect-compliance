'use client';

/**
 * What of a count is on this device and not saved (Infleqt Audit 7b), in one sentence:
 * the most pressing one. On the page where people count it is a bar at the bottom of
 * the screen, so that no card moves under a thumb when it comes or goes.
 */
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TextLink } from '@/components/ui/text-link';

import { useCountWords } from './count-ui';
import type { Waiting } from './use-waiting';

const WHY = { DONE: 'waiting.title', NO_ANSWER: 'waiting.offline', BUSY: 'waiting.busy', SIGNED_OUT: 'waiting.signedOut', ANOTHER_PERSON: 'waiting.anotherPerson' } as const;

/** `toCards`: where they are answered, from another page. `onStopped`: to those that were not accepted, on that page itself. */
export function WaitingNotice({ waiting, ...to }: { waiting: Waiting } & ({ toCards: string } | { onStopped: () => void })) {
    const { t } = useCountWords();
    const { kept, typing, onlyInPage, outcome, sending, send } = waiting;
    if (kept.length + typing === 0) return null;
    const stopped = kept.filter(({ number, words }) => number.refused !== null || words === null).length;
    const waits = kept.length - stopped;
    const text = onlyInPage
        ? t('waiting.keepOpen', { count: kept.length + typing })
        : stopped > 0
          ? t('waiting.refused', { count: stopped })
          : waits > 0
            ? t(WHY[outcome], { count: waits })
            : t('waiting.typing', { count: typing });
    const said = <p id="count-waiting-text">{text}</p>;
    const now = waits > 0 && (
        <Button variant="secondary" size="sm" onClick={() => void send()} loading={sending} disabled={sending} id="count-waiting-send">
            {t('waiting.send')}
        </Button>
    );
    if ('toCards' in to) {
        return (
            <InlineNotice variant={stopped > 0 || onlyInPage ? 'warning' : 'info'} id="count-waiting">
                <div className="flex flex-wrap items-center gap-tight">
                    {said}
                    {(stopped > 0 || typing > 0) && <TextLink href={to.toCards}>{t('waiting.toCards')}</TextLink>}
                    {now}
                </div>
            </InlineNotice>
        );
    }
    return (
        <div
            id="count-waiting"
            role={kept.length > 0 ? 'status' : undefined}
            className="sticky bottom-0 z-10 flex items-center justify-between gap-compact border-t border-border-default bg-bg-elevated px-compact py-tight text-sm text-content-default max-md:bottom-[var(--uploads-panel-height,0px)]"
        >
            {said}
            {stopped > 0 && !onlyInPage ? (
                <Button variant="secondary" size="sm" onClick={to.onStopped} id="count-waiting-show">
                    {t('waiting.show')}
                </Button>
            ) : (
                now
            )}
        </div>
    );
}
