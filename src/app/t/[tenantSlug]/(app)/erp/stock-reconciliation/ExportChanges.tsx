'use client';

/**
 * How a revision differs from the one before it, in words (Inflect Business
 * P26): what was booked since, which rows of each file came, went or changed,
 * and every total that moved.
 */
import { useLocale, useTranslations } from 'next-intl';
import { ShadedRow } from '@/components/ui/shaded-row';
import { controlText, exportEffectKey, exportMoney, exportUnchanged, stockControlKey, type StockExportChangesWire } from '@/lib/erp/costing/check-ui';
import { SheetSection } from '../_shared/RecordSheet';

type FileChange = StockExportChangesWire['files'][number];
const MOVES = ['added', 'removed', 'changed'] as const;
const COUNT = { added: 'rows_added', removed: 'rows_removed', changed: 'rows_changed' } as const;

/** A row is named by its key, whose parts are easier to read apart. */
const rowName = (key: string) => key.split('|').join(' / ');

function FileRows({ file }: { file: FileChange }) {
    const t = useTranslations('modules');
    return (
        <ShadedRow as="li" className="space-y-tight text-sm">
            <p className="text-content-emphasis">{t(`erp.stockCheck.file.${file.kind}`)}</p>
            {!file.rows_compared ? (
                <p className="text-content-muted">{t('erp.stockCheck.changes.notCompared')}</p>
            ) : (
                MOVES.filter((move) => file[COUNT[move]] > 0).map((move) => (
                    <p key={move} className="break-words text-content-muted">
                        {t(`erp.stockCheck.changes.${move}`, { count: file[COUNT[move]] })}
                        {file[move].length > 0 && `: ${file[move].map(rowName).join(', ')}`}
                        {file[COUNT[move]] > file[move].length && ` ${t('erp.stockCheck.more', { count: file[COUNT[move]] - file[move].length })}`}
                    </p>
                ))
            )}
        </ShadedRow>
    );
}

export function ExportChanges({ changes }: { changes: StockExportChangesWire }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const files = changes.files.filter((f) => !f.rows_compared || f.rows_added + f.rows_removed + f.rows_changed > 0);
    const revision = changes.compared_revision;
    return (
        <SheetSection id="erp-stock-export-changes" title={t('erp.stockCheck.changes.title', { revision })}>
            {exportUnchanged(changes) ? (
                <p className="text-sm text-content-muted">{t('erp.stockCheck.changes.unchanged', { revision })}</p>
            ) : (
                <div className="space-y-default">
                    {changes.entries_since.length > 0 && (
                        <ul className="space-y-tight text-sm text-content-default" id="erp-stock-export-changes-entries">
                            {changes.entries_since.map((e) => (
                                <li key={`${e.effect}:${e.booked}`}>
                                    {t(e.booked === 'by_period_end' ? 'erp.stockCheck.changes.bookedInPeriod' : 'erp.stockCheck.changes.bookedAfter', {
                                        effect: t(`erp.stockCheck.effect.${exportEffectKey(e.effect)}`), count: e.entries, amount: exportMoney(e.value_change, locale),
                                    })}
                                </li>
                            ))}
                        </ul>
                    )}
                    {files.length > 0 && (
                        <ul className="space-y-compact">
                            {files.map((f) => (
                                <FileRows key={f.kind} file={f} />
                            ))}
                        </ul>
                    )}
                    {changes.controls.length > 0 && (
                        <ul className="space-y-tight text-sm text-content-default" id="erp-stock-export-changes-totals">
                            {changes.controls.map((c) => (
                                <li key={`${c.kind}:${c.control}`}>
                                    {t('erp.stockCheck.changes.total', {
                                        file: t(`erp.stockCheck.file.${c.kind}`), control: t(`erp.stockCheck.control.${stockControlKey(c.control)}`),
                                        before: controlText(c.control, c.before, locale), after: controlText(c.control, c.after, locale),
                                    })}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </SheetSection>
    );
}
