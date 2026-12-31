'use client';

/**
 * The first ten rows as the import would read them (Infleqt Audit 6b), through
 * the job's own code. A row that would be refused shows what the file says and
 * why; cards on a phone.
 */
import { useMemo } from 'react';

import { FormSection } from '@/components/ui/form-section';
import { useMediaQuery } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { DataTable, createColumns } from '@/components/ui/table';
import type { DatasetPreview } from '@/app-layer/usecases/audit-dataset-import';
import { declarationOf, sampleLines, type ImportDraft, type SampleLine } from '@/lib/audit-datasets/import-draft';
import { DATASET_KIND_SPECS } from '@/lib/audit-datasets/kinds';
import { columnNoOf } from '@/lib/audit-datasets/read-line';
import { presentColumnsOf } from '@/lib/audit-datasets/reading';

import { useDatasetWords } from '../_components/dataset-ui';
import { useDatasetCell } from '../_components/dataset-cell';

const SAMPLE_LINES = 10;
/** On a phone each is a card, and the button stands under them. */
const PHONE_LINES = 3;

export function SampleSection({ draft, preview }: { draft: ImportDraft; preview: DatasetPreview }) {
    const words = useDatasetWords();
    const { t } = words;
    const cellText = useDatasetCell();
    const lines = useMemo(() => sampleLines(draft, preview, SAMPLE_LINES), [draft, preview]);
    const refused = lines.filter(({ read }) => 'refusals' in read).length;
    const { isMobile } = useMediaQuery();
    const shown = useMemo(() => {
        if (!isMobile) return lines;
        const first = [...lines.filter(({ read }) => 'refusals' in read), ...lines.filter(({ read }) => !('refusals' in read))].slice(0, PHONE_LINES);
        return first.sort((a, b) => a.line - b.line);
    }, [lines, isMobile]);

    const columns = useMemo(() => {
        const declaration = declarationOf(draft, preview);
        if (!declaration) return [];
        const all = DATASET_KIND_SPECS[declaration.kind].columns;
        const present = presentColumnsOf(declaration.kind, declaration.mapping);
        const why = ({ read }: SampleLine): string[] =>
            'refusals' in read
                ? read.refusals.map(({ fieldKey, code }) => `${fieldKey ? `${words.field(fieldKey, declaration.kind)}: ` : ''}${t(`refusals.codes.${code}`)}`)
                : 'leftOut' in read
                  ? [t('new.sampleLeftOut')]
                  : [];
        return createColumns<SampleLine>([
            { id: 'line', header: t('new.sampleRow'), accessorFn: ({ line }) => line, cell: ({ row }) => <span className="tabular-nums text-content-subtle">{words.number(row.original.line)}</span> },
            ...(lines.some((line) => !('values' in line.read))
                ? [
                      {
                          id: 'why',
                          header: t('refusals.problem'),
                          accessorFn: (line: SampleLine) => why(line).join(' '),
                          cell: ({ row }: { row: { original: SampleLine } }) => (
                              <ul className="space-y-tight">
                                  {why(row.original).map((sentence) => (
                                      <li key={sentence} className={'refusals' in row.original.read ? 'text-content-error' : 'text-content-muted'}>
                                          {sentence}
                                      </li>
                                  ))}
                              </ul>
                          ),
                      },
                  ]
                : []),
            ...present.map((column) => ({
                id: column,
                header: words.field(column, declaration.kind),
                accessorFn: ({ read, cells }: SampleLine) => {
                    if ('values' in read) return cellText(column, read.values[all.indexOf(column)] ?? null);
                    const at = columnNoOf(declaration, column);
                    return at === null ? '' : (cells[at - 1] ?? '').trim();
                },
                cell: ({ getValue, row }: { getValue: () => unknown; row: { original: SampleLine } }) => (
                    <span className={'values' in row.original.read ? 'wrap-anywhere text-content-default' : 'wrap-anywhere text-content-muted'}>{(getValue() as string) || '—'}</span>
                ),
            })),
        ]);
    }, [draft, preview, lines, words, t, cellText]);

    return (
        <FormSection title={t('new.sampleSection')} description={lines.length > 0 ? t('new.sampleHint') : undefined} data-testid="client-data-sample-section">
            {lines.length === 0 ? (
                <p className="text-sm text-content-muted" id="client-data-sample-waits">
                    {t('new.sampleWaits')}
                </p>
            ) : (
                <>
                    {refused > 0 && (
                        <InlineNotice variant="warning" id="client-data-sample-refused">
                            {t('new.sampleRefused', { count: refused })}
                        </InlineNotice>
                    )}
                    <DataTable
                        data={shown}
                        columns={columns}
                        getRowId={({ line }) => String(line)}
                        selectionEnabled={false}
                        resourceName={() => t('new.sampleTable')}
                        data-testid="client-data-sample"
                    />
                </>
            )}
        </FormSection>
    );
}
