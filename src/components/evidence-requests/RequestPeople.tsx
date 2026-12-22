'use client';

/**
 * THE PEOPLE ON ONE SIDE OF A REQUEST, PRIMARY FIRST (Infleqt Audit 4Ui,
 * #6452; owner decisions 132-135), in the request page's facts column on both
 * the firm's page and the client's.
 *
 * The primary is marked; it changes nothing else (decision 132). On the
 * firm's page, somebody who may edit the request's people moves the primary
 * with "Make primary" beside another name (decision 134); the client's page
 * passes no `onMakePrimary` and offers nothing.
 */
import { Star } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { IconAction } from '@/components/ui/icon-action';
import { StatusBadge } from '@/components/ui/status-badge';

export interface RequestPerson {
    id: string;
    name: string | null;
    primary?: boolean;
}

/** The side as shown: the primary first, the rest in the order given. Exported for tests. */
export function primaryFirst<T extends RequestPerson>(people: readonly T[]): T[] {
    return [...people.filter((p) => p.primary), ...people.filter((p) => !p.primary)];
}

export function RequestPeople({
    people,
    idPrefix,
    onMakePrimary,
    busy = false,
}: {
    people: readonly RequestPerson[];
    /** `evidence-request-requesters`, for example: every element's id starts with it. */
    idPrefix: string;
    /** Offered on the firm's page to whoever may edit the request's people. */
    onMakePrimary?: (person: RequestPerson) => void;
    busy?: boolean;
}) {
    const t = useTranslations('requestPeople');
    if (people.length === 0) return <span className="text-content-muted">{t('nobody')}</span>;
    return (
        <ul className="space-y-tight" id={idPrefix}>
            {primaryFirst(people).map((p) => {
                const name = p.name?.trim() || t('someone');
                return (
                    <li key={p.id} className="flex flex-wrap items-center gap-tight" id={`${idPrefix}-${p.id}`}>
                        <span>{name}</span>
                        {p.primary ? (
                            <StatusBadge variant="info" tone="subtle" icon={null} id={`${idPrefix}-${p.id}-primary`}>
                                {t('primary')}
                            </StatusBadge>
                        ) : (
                            onMakePrimary && (
                                <IconAction
                                    variant="ghost"
                                    icon={<Star className="size-3.5" aria-hidden />}
                                    label={t('makePrimary', { name })}
                                    onClick={() => onMakePrimary(p)}
                                    disabled={busy}
                                    id={`${idPrefix}-${p.id}-make-primary`}
                                />
                            )
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
