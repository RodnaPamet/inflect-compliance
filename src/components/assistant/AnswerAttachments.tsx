'use client';

/**
 * The charts and files under an answer.
 *
 * The figures and the rows came from the server, which read them out of what
 * the tools returned (`ai/assistant/answer-attachments.ts`). What is said
 * below each one is the product's and not the model's: how many records it
 * rests on, and that there may be more.
 *
 * Loaded when the first one arrives, because the sheet is on every page and
 * most answers have neither. A file is written in the browser from rows it
 * already holds, and its writer loads on the press of the button.
 */
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';

import type { AnswerAttachment, ChartAttachment, ChartPoint, FileAttachment } from '@/app-layer/ai/assistant/attachment-types';
import { Button } from '@/components/ui/button';
import { LineChart } from '@/components/ui/charts';
import DonutChart from '@/components/ui/DonutChart';
import { ProgressBar } from '@/components/ui/progress-bar';
import { saveBlob } from '@/lib/save-blob';

import { useAssistantWords } from './use-assistant-words';

const SERIES = [1, 2, 3, 4, 5, 6] as const;
/** As many values as may stand open under a line without hiding what follows. */
const VALUES_OPEN = 12;

export function AnswerAttachments({ attachments }: { attachments: readonly AnswerAttachment[] }) {
    return (
        <div className="flex flex-col gap-compact" data-testid="assistant-attachments">
            {attachments.map((a, i) =>
                // One from a newer server that this build cannot draw is left out; the answer stands without it.
                a.type === 'chart' ? <AnswerChart key={i} chart={a} /> : a.type === 'file' ? <AnswerFile key={i} file={a} /> : null,
            )}
        </div>
    );
}

const CARD = 'flex min-w-0 flex-col gap-compact rounded-md border border-border-subtle bg-bg-subtle p-3';

/** What the figures rest on, and what they may lack. */
function Basis({ attachment, counted }: { attachment: AnswerAttachment; counted: string | null }) {
    const t = useTranslations('assistant.attachment');
    const words = useAssistantWords();
    const without = attachment.type === 'chart' ? attachment.without : 0;
    return (
        <div className="flex flex-col gap-1 text-xs text-content-muted">
            <p>{[counted, t('source', { tool: words.tool(attachment.source) }), attachment.filtered ? t('filtered') : null].filter(Boolean).join(' ')}</p>
            {without > 0 ? <p>{t('without', { count: without })}</p> : null}
            {attachment.partial ? (
                <p className="text-content-warning" data-testid="assistant-attachment-partial">
                    {t('partial')}
                </p>
            ) : null}
        </div>
    );
}

function AnswerChart({ chart }: { chart: ChartAttachment }) {
    const t = useTranslations('assistant.attachment');
    const labelOf = ({ label }: ChartPoint): string => {
        if (label === null) return t('notSet');
        if (chart.every === undefined) return label;
        const day = new Date(`${label}T12:00:00Z`);
        return chart.every === 'month' ? formatMonthYear(day) : formatDate(day);
    };
    const points = [
        ...chart.points.map((p, i) => ({ id: String(i), label: labelOf(p), value: p.value })),
        ...(chart.rest ? [{ id: 'rest', label: t('rest', { count: chart.rest.groups }), value: chart.rest.value }] : []),
    ];
    const counted = chart.measure === 'figures' ? null : t(chart.measure === 'sum' ? 'summed' : 'counted', { count: chart.records });
    return (
        <figure className={CARD} data-testid="assistant-chart" data-kind={chart.kind}>
            <figcaption className="break-words text-sm font-medium text-content-emphasis">{chart.title}</figcaption>
            {chart.kind === 'line' ? (
                <>
                    <LineChart
                        className="h-40"
                        seriesIndex={1}
                        ariaLabel={chart.title}
                        state={{ kind: 'ready', data: chart.points.map((p) => ({ date: new Date(`${p.label}T12:00:00Z`), value: p.value })) }}
                    />
                    {/* The same figures as text: the line has no scale, and a point on it is too small for a finger. */}
                    <details open={points.length <= VALUES_OPEN} className="text-xs text-content-default">
                        <summary className="cursor-pointer py-1 pointer-coarse:min-h-11 pointer-coarse:py-3">{t('values')}</summary>
                        <Values points={points} />
                    </details>
                </>
            ) : chart.kind === 'share' ? (
                <DonutChart
                    size={140}
                    segments={points.map((p, i) => ({ label: p.label, value: p.value, seriesIndex: SERIES[i % SERIES.length], color: 'var(--content-muted)' }))}
                />
            ) : (
                <Values points={points} bars />
            )}
            <Basis attachment={chart} counted={counted} />
        </figure>
    );
}

/** Every label whole and every figure in the reader's own notation; a bar is as long as its figure is to the largest. */
function Values({ points, bars = false }: { points: readonly { id: string; label: string; value: number }[]; bars?: boolean }) {
    const locale = useLocale();
    const largest = Math.max(...points.map((p) => p.value));
    return (
        <dl className="flex flex-col gap-tight text-xs">
            {points.map((p) => (
                <div key={p.id} className="flex flex-col gap-1">
                    <div className="flex items-baseline justify-between gap-default">
                        <dt className="min-w-0 break-words text-content-default">{p.label}</dt>
                        <dd className="shrink-0 tabular-nums text-content-emphasis">{p.value.toLocaleString(locale)}</dd>
                    </div>
                    {bars ? (
                        <div aria-hidden="true">
                            <ProgressBar value={p.value} max={largest} />
                        </div>
                    ) : null}
                </div>
            ))}
        </dl>
    );
}

/** A title as a file name: what no system takes in one is a space. */
export function fileNameOf(title: string, extension: string): string {
    const name = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 80).trim();
    return `${name === '' ? 'inflect' : name}.${extension}`;
}

async function csvOf(file: FileAttachment, locale: string): Promise<Blob> {
    const { csvForLocale, toCsv } = await import('@/lib/csv/format-csv');
    const rows = [file.columns, ...file.rows].map((row) => row.map((cell) => (typeof cell === 'number' ? String(cell) : cell)));
    return new Blob([csvForLocale(toCsv(rows), locale)], { type: 'text/csv;charset=utf-8' });
}

async function workbookOf(file: FileAttachment): Promise<Blob> {
    const { writeXlsx, XLSX_CONTENT_TYPE } = await import('@/lib/xlsx/write-xlsx');
    const columns = file.columns.map((header) => ({ header, width: 24, wrap: true }));
    const bytes = await writeXlsx([{ name: file.title, columns, rows: file.rows }]);
    return new Blob([new Uint8Array(bytes)], { type: XLSX_CONTENT_TYPE });
}

function AnswerFile({ file }: { file: FileAttachment }) {
    const t = useTranslations('assistant.attachment');
    const locale = useLocale();
    const [failed, setFailed] = useState(false);
    const save = async (extension: 'xlsx' | 'csv') => {
        setFailed(false);
        try {
            saveBlob(extension === 'csv' ? await csvOf(file, locale) : await workbookOf(file), fileNameOf(file.title, extension));
        } catch {
            setFailed(true);
        }
    };
    return (
        <section className={CARD} aria-label={file.title} data-testid="assistant-file">
            <p className="break-words text-sm font-medium text-content-emphasis">{file.title}</p>
            <Basis attachment={file} counted={t('rows', { count: file.rows.length })} />
            <div className="flex flex-wrap gap-tight">
                <Button type="button" size="sm" variant="secondary" onClick={() => void save('xlsx')}>
                    {t('excel')}
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={() => void save('csv')}>
                    {t('csv')}
                </Button>
            </div>
            {failed ? (
                <p role="alert" className="text-xs text-content-error">
                    {t('failed')}
                </p>
            ) : null}
        </section>
    );
}
