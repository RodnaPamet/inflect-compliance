'use client';

/**
 * What the questions before something of an import goes say in the same words
 * (Infleqt Audit 6d). The client's file is not simply said to stay: the firm's
 * period may have deleted it already, or will.
 */
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { formatDate } from '@inflect/ui/lib/format-date';

import type { DatasetWords } from '../_components/dataset-ui';

/** What there is of the client's file to start over from. */
export function aboutTheFile(t: DatasetWords['t'], { sourceFile, can }: DatasetDetailView, gone: 'fileGone' | 'fileGoneRows'): string[] {
    if (sourceFile.deletedAt) return [t(`detail.${gone}`, { date: formatDate(sourceFile.deletedAt) })];
    return [can.import ? t('detail.fileStaysAgain') : t('detail.fileStays'), ...(sourceFile.keptYears === null ? [] : [t('detail.fileWillGo', { years: sourceFile.keptYears })])];
}

/**
 * A dialog's description is a paragraph itself. It scrolls: all of this on a
 * short phone would push the buttons out of a dialog that does not.
 */
export function Sentences({ of }: { of: readonly string[] }) {
    return (
        <span className="scrollbar-thin block max-h-[50dvh] overflow-y-auto">
            {of.map((sentence) => (
                <span key={sentence} className="block not-first:mt-2">
                    {sentence}
                </span>
            ))}
        </span>
    );
}
