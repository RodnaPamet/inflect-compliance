/**
 * A lock and the word "Private" beside a project's name (Islestone module 8.4d): only
 * its people and the Owners see that project. The word is always there, so nobody has
 * to know what the lock means. {@link useProjectLabel} says the same where a name is
 * plain text, in a list one chooses a project from.
 */
import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, type ReactNode } from 'react';

export function PrivateMark() {
    const tMark = useTranslations('modules.pm.projectAccess');
    return (
        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-normal text-content-muted" data-testid="pm-private-mark">
            <Lock className="size-3" aria-hidden />
            {tMark('private')}
        </span>
    );
}

/** A project's name, with the mark where the project is private. */
export function ProjectName({ children, isPrivate }: { children: ReactNode; isPrivate?: boolean }) {
    if (!isPrivate) return <span>{children}</span>;
    return (
        <span className="inline-flex flex-wrap items-center gap-x-tight">
            <span className="wrap-anywhere">{children}</span>
            <PrivateMark />
        </span>
    );
}

/** A project as one line of text to choose it by: its name and key, and that it is private. */
export function useProjectLabel(): (project: { name: string; keyPrefix: string; isPrivate?: boolean }) => string {
    const tLabel = useTranslations('modules.pm.projectAccess');
    return useCallback((p) => (p.isPrivate ? tLabel('labelPrivate', { name: p.name, key: p.keyPrefix }) : `${p.name} (${p.keyPrefix})`), [tLabel]);
}
