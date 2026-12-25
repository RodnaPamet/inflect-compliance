'use client';

/**
 * What an import will do or did, by kind and outcome, and how many rows each
 * code names (Islestone module A39b; Islestone's `ImportView.tsx`, sub-phase
 * 5.5a, same licensor), and which of a sentence's versions an import of each source
 * takes (A39e, A40b).
 */
import { useTranslations } from 'next-intl';

import { isImportCode } from '@/lib/pm/import/codes';
import { IMPORT_ENTITY_KINDS, IMPORT_OUTCOMES, type ImportCounts } from '@/lib/pm/import/counts';
import type { WorkImportDto } from '@/lib/pm/import/types';

type SourceKind = WorkImportDto['sourceKind'];

/** The codes whose sentence names Jira or one of its words; a Linear import says its own (`linear.code`). */
const LINEAR_CODES: ReadonlySet<string> = new Set(['SOURCE_REFUSED', 'SOURCE_RATE_LIMITED', 'SOURCE_EGRESS_REFUSED', 'SOURCE_UNREACHABLE', 'SOURCE_NOT_FOUND', 'SOURCE_UNREADABLE', 'SOURCE_REMOVED', 'CYCLE_ENDED', 'CYCLE_OVERLAP']);

/** A code's sentence, or the code itself where the page has none. */
export function useImportCode(kind: SourceKind) {
    const t = useTranslations('modules.pm.import');
    return (code: string) => {
        if (!isImportCode(code)) return code;
        return t(kind === 'LINEAR' && LINEAR_CODES.has(code) ? `linear.code.${code}` : `code.${code}`);
    };
}

/** The keys whose CSV sentence speaks of a file and its rows; an import of issues says its own (`jira.say`). */
const ISSUES_SAY: ReadonlySet<string> = new Set(['keyPrefixHint', 'mappingSaved', 'peopleHint', 'peopleSaved', 'checking', 'notChecked', 'dryRunLine', 'willRefuse', 'notes', 'blocking', 'checkFile', 'progressLine', 'refused', 'downloadRefused', 'defaultTypeHint', 'defaultsHint']);

/** Of those, the ones that name Jira or what Linear has not. */
const LINEAR_SAYS: ReadonlySet<string> = new Set(['keyPrefixHint', 'peopleHint', 'defaultTypeHint', 'defaultsHint']);

/** The message key of a sentence every source's import uses. */
export function importKey(kind: SourceKind, key: string): string {
    if (kind === 'LINEAR' && LINEAR_SAYS.has(key)) return `linear.say.${key}`;
    return kind !== 'CSV' && ISSUES_SAY.has(key) ? `jira.say.${key}` : key;
}

export function CountsTable({ counts, caption }: { counts: ImportCounts; caption: string }) {
    const t = useTranslations('modules.pm.import');
    const kinds = IMPORT_ENTITY_KINDS.filter((k) => Object.values(counts[k] ?? {}).some((n) => n));
    const outcomes = IMPORT_OUTCOMES.filter((o) => kinds.some((k) => counts[k]?.[o]));
    if (kinds.length === 0) return <p className="text-sm text-content-muted">{t('nothingCounted')}</p>;
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="pm-import-counts">
                <caption className="sr-only">{caption}</caption>
                <thead>
                    <tr>
                        <th scope="col" className="py-1 text-left font-medium text-content-muted">
                            {t('kindColumn')}
                        </th>
                        {outcomes.map((o) => (
                            <th scope="col" key={o} className="py-1 text-right font-medium text-content-muted">
                                {t(`outcome.${o}`)}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {kinds.map((k) => (
                        <tr key={k}>
                            <th scope="row" className="py-1 text-left font-normal">
                                {t(`kind.${k}`)}
                            </th>
                            {outcomes.map((o) => (
                                <td key={o} className="py-1 text-right tabular-nums">
                                    {counts[k]?.[o] ?? 0}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export function CodeList({ kind, codes, label }: { kind: SourceKind; codes: Record<string, number>; label: string }) {
    const t = useTranslations('modules.pm.import');
    const say = useImportCode(kind);
    const entries = Object.entries(codes).filter(([, n]) => n > 0);
    if (entries.length === 0) return null;
    return (
        <div>
            <p className="text-sm font-medium">{label}</p>
            <ul className="list-disc pl-6 text-sm">
                {entries.map(([code, count]) => (
                    <li key={code}>{t('codeLine', { code: say(code), count })}</li>
                ))}
            </ul>
        </div>
    );
}
