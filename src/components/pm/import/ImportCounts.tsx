'use client';

/**
 * What an import will do or did, by kind and outcome, and how many rows each
 * code names (Islestone module A39b; Islestone's `ImportView.tsx`, sub-phase
 * 5.5a, same licensor).
 */
import { useTranslations } from 'next-intl';

import { isImportCode } from '@/lib/pm/import/codes';
import { IMPORT_ENTITY_KINDS, IMPORT_OUTCOMES, type ImportCounts } from '@/lib/pm/import/counts';

/** A code's sentence, or the code itself where the page has none. */
export function useImportCode() {
    const t = useTranslations('modules.pm.import');
    return (code: string) => (isImportCode(code) ? t(`code.${code}`) : code);
}

/** The keys whose CSV sentence speaks of a file and its rows; a Jira import says its own (`jira.say`). */
const JIRA_SAYS: ReadonlySet<string> = new Set(['keyPrefixHint', 'mappingSaved', 'peopleHint', 'peopleSaved', 'checking', 'notChecked', 'dryRunLine', 'willRefuse', 'notes', 'blocking', 'checkFile', 'progressLine', 'refused', 'downloadRefused', 'defaultTypeHint', 'defaultsHint']);

/** The message key of a sentence both sources' imports use. */
export const importKey = (jira: boolean, key: string) => (jira && JIRA_SAYS.has(key) ? `jira.say.${key}` : key);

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

export function CodeList({ codes, label }: { codes: Record<string, number>; label: string }) {
    const t = useTranslations('modules.pm.import');
    const say = useImportCode();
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
