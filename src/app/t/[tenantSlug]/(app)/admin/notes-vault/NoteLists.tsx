'use client';

/** Which notes were not kept and why, and which were kept without some passages. */
import { useTranslations } from 'next-intl';

import type { NoteAnswer } from '@/app-layer/usecases/notes-vault';
import { CopyButton } from '@/components/ui/copy-button';
import { Heading } from '@/components/ui/typography';

import { LEFT_OUT_KEY, type LeftOutReason } from './notes-vault-ui';

export interface LeftOutNote {
    readonly path: string;
    readonly reason: LeftOutReason;
}

interface Line {
    readonly path: string;
    /** Left out where the title says it. */
    readonly why?: string;
}

/** `notSent` are the notes this browser could not read, which the server never saw. */
export function NoteLists({ answers, notSent }: { readonly answers: readonly NoteAnswer[]; readonly notSent: readonly LeftOutNote[] }) {
    const t = useTranslations('admin');
    const refused: Line[] = [...notSent, ...answers.filter((a) => !a.accepted)].map((note) => ({
        path: note.path,
        why: t(LEFT_OUT_KEY[note.reason]),
    }));
    const shortened: Line[] = answers.flatMap((a) =>
        a.accepted && a.passagesLeftOut > 0 ? [{ path: a.path, why: t('notesVault.result.passages', { count: a.passagesLeftOut }) }] : [],
    );
    if (refused.length + shortened.length === 0) return null;
    return (
        <div className="space-y-default" data-testid="notes-import-lists">
            <div className="flex flex-wrap items-center gap-compact">
                <p className="min-w-0 text-sm text-content-muted">{t('notesVault.result.onlyHere')}</p>
                <CopyButton
                    value={[...refused, ...shortened].map(({ path, why }) => `${path}: ${why}`).join('\n')}
                    label={t('notesVault.result.copy')}
                />
            </div>
            <Lines id="notes-refused" title={t('notesVault.result.refusedTitle', { count: refused.length })} lines={refused} />
            <Lines id="notes-shortened" title={t('notesVault.result.shortenedTitle', { count: shortened.length })} lines={shortened} />
        </div>
    );
}

export function Lines({ id, title, lines }: { readonly id: string; readonly title: string; readonly lines: readonly Line[] }) {
    if (lines.length === 0) return null;
    return (
        <section className="space-y-tight" aria-labelledby={`${id}-title`}>
            <Heading level={3} id={`${id}-title`}>
                {title}
            </Heading>
            <ul
                className="max-h-80 space-y-tight overflow-y-auto text-sm"
                // A list that scrolls must be reachable with the keyboard.
                tabIndex={0}
                aria-labelledby={`${id}-title`}
                data-testid={id}
            >
                {lines.map(({ path, why }, i) => (
                    // A ZIP can hold two files with one name.
                    <li key={i} className="wrap-anywhere">
                        <span className="text-content-default">{path}</span>{' '}
                        {why !== undefined && <span className="block text-xs text-content-muted">{why}</span>}
                    </li>
                ))}
            </ul>
        </section>
    );
}
