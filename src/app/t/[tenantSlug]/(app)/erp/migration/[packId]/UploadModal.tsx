'use client';

/**
 * Upload the records of one kind (Inflect Business P27.1). The file is read
 * and checked in the browser: a wrong cell is named by its line and heading,
 * and nothing is sent until every line can be read. The records then go up in
 * pieces. An answer that never came is safe to ask for again: the server
 * answers a piece it already holds as it did the first time.
 */
import { useRef, useState } from 'react';
import { useLocale } from 'next-intl';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ProgressBar } from '@/components/ui/progress-bar';
import type { MigrationKind } from '@/lib/erp/cutover/migration';
import {
    asksDecimalSign,
    MIGRATION_CSV_COLUMNS,
    MIGRATION_CSV_MAX_BYTES,
    migrationChunks,
    migrationTemplateCsv,
    readMigrationCsv,
    type MigrationCsvChunk,
    type MigrationCsvProblem,
    type MigrationCsvResult,
    type MigrationCsvRow,
} from '@/lib/erp/cutover/migration-csv';
import { migrationRowsPath, type MigrationPackWire } from '@/lib/erp/cutover/migration-ui';
import { ActModal } from '../../_shared/ActModal';
import { SelectField } from '../../_shared/SelectField';
import { useErpT } from '../../_shared/use-erp-ui';
import { useMigrationSend } from '../use-migration-send';
import type { PackActs } from './PackClient';

type Place = 'next' | 'again';
type FileRead = { fileName: string } & ({ rows: readonly MigrationCsvRow[] } | { refused: Exclude<MigrationCsvResult, { ok: true }> | { reason: 'UNREADABLE' } });

function downloadTemplate(kind: MigrationKind, language: 'en' | 'bg', name: string) {
    const url = URL.createObjectURL(new Blob([migrationTemplateCsv(kind, language)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

export function UploadModal({ pack, acts, onClose }: { pack: MigrationPackWire; acts: PackActs; onClose: () => void }) {
    const t = useErpT();
    const language = useLocale() === 'bg' ? 'bg' : 'en';
    const act = useMigrationSend(acts.stale);
    const [kind, setKind] = useState<MigrationKind | null>(null);
    const [decimalSign, setDecimalSign] = useState<'' | ',' | '.'>('');
    const [place, setPlace] = useState<Place | ''>('');
    const [file, setFile] = useState<File | null>(null);
    const [read, setRead] = useState<FileRead | null>(null);
    // What is being sent, and how much of it the server has.
    const [sending, setSending] = useState<{ chunks: MigrationCsvChunk[]; at: number } | null>(null);
    const reading = useRef(0);

    // As the dialog opened: rows this upload adds must not move where it began.
    const [thereAtStart] = useState(() => new Map(pack.parts.map((p) => [p.rowKind, p.rowCount])));
    const there = kind ? thereAtStart.get(kind) ?? 0 : 0;
    const asksSign = kind !== null && asksDecimalSign(kind);
    const mayRead = kind !== null && (!asksSign || decimalSign !== '') && (there === 0 || place !== '');
    const columns = kind ? MIGRATION_CSV_COLUMNS[kind] : [];

    /** Reads the file as the answers above it say; the last answer wins. */
    async function readFile(next: { kind: MigrationKind | null; sign: '' | ',' | '.'; file: File | null }) {
        const turn = ++reading.current;
        setRead(null);
        setSending(null);
        act.setError(null);
        if (!next.kind || !next.file || (asksDecimalSign(next.kind) && next.sign === '')) return;
        let result: FileRead;
        try {
            if (next.file.size > MIGRATION_CSV_MAX_BYTES) result = { fileName: next.file.name, refused: { ok: false, reason: 'TOO_LARGE' } };
            else {
                const parsed = readMigrationCsv(next.kind, new Uint8Array(await next.file.arrayBuffer()), { decimalSign: next.sign || '.' });
                result = parsed.ok ? { fileName: next.file.name, rows: parsed.rows } : { fileName: next.file.name, refused: parsed };
            }
        } catch {
            result = { fileName: next.file.name, refused: { reason: 'UNREADABLE' } };
        }
        if (turn === reading.current) setRead(result);
    }

    const rows = read && 'rows' in read ? read.rows : null;
    const nothingNew = rows !== null && place === 'again' && there > 0 && rows.length <= there && !sending;
    const total = sending?.chunks.reduce((n, c) => n + c.rows.length, 0) ?? 0;
    const sent = sending?.chunks.slice(0, sending.at).reduce((n, c) => n + c.rows.length, 0) ?? 0;

    async function upload() {
        if (!kind || !rows) return;
        const chunks = sending?.chunks ?? migrationChunks(rows, place === 'next' ? { firstLine: there + 1, there: 0 } : { firstLine: 1, there });
        // The piece that was not answered goes first, exactly as it was.
        for (let at = sending?.at ?? 0; at < chunks.length; at++) {
            setSending({ chunks, at });
            const done = await act.send(`${migrationRowsPath(pack.id, { rowKind: kind }).split('?')[0]}`, { rowKind: kind, fromLine: chunks[at].fromLine, rows: chunks[at].rows });
            if (!done.ok) {
                acts.reread();
                return;
            }
        }
        acts.done(t('erp.migration.pack.uploaded', { count: rows.length }));
    }

    const heading = (key: string) => columns.find((c) => c.key === key)?.[language] ?? key;
    const names = (needed: boolean) => columns.filter((c) => c.needed === needed).map((c) => c[language]).join(', ');
    const sentence = (p: MigrationCsvProblem) =>
        p.column === null
            ? t('erp.migration.cell.atLine', { line: p.line, problem: t(`erp.migration.cell.${p.problem}`) })
            : t('erp.migration.cell.at', { line: p.line, column: heading(p.column), problem: t(`erp.migration.cell.${p.problem}`) });
    const refused = read && 'refused' in read ? read.refused : null;
    const refusalValues = !refused ? {} : 'columns' in refused ? { names: refused.columns.map(heading).join(', ') } : 'headings' in refused ? { names: refused.headings.join(', ') } : 'count' in refused ? { count: refused.count } : {};

    return (
        <ActModal
            id="erp-migration-upload-dialog" size="lg" title={t('erp.migration.upload.title')} description={t('erp.migration.upload.description')}
            confirm={t(sending && !act.saving ? 'erp.migration.upload.again' : 'erp.migration.upload.confirm')} dismiss={t('erp.migration.action.close')}
            act={act} onConfirm={() => void upload()} onClose={onClose} disabled={!rows || !mayRead || nothingNew}
        >
            <SelectField
                id="erp-migration-upload-kind" label={t('erp.migration.upload.kind')} required value={kind ?? ''} disabled={act.saving}
                options={pack.can.stageKinds.map((k) => ({ value: k, label: t(`erp.migration.kind.${k}`) }))}
                onChange={(k) => {
                    const next = pack.can.stageKinds.find((x) => x === k) ?? null;
                    setKind(next);
                    setPlace('');
                    void readFile({ kind: next, sign: decimalSign, file });
                }}
            />
            {kind && (
                <>
                    <div className="space-y-tight text-sm text-content-muted" id="erp-migration-upload-columns">
                        <p>{t('erp.migration.upload.columns', { names: names(true) })}</p>
                        {columns.some((c) => !c.needed) && <p>{t('erp.migration.upload.optional', { names: names(false) })}</p>}
                        {columns.flatMap((c) => (c.choices ? [<p key={c.key}>{t('erp.migration.upload.choices', { column: c[language], names: Object.values(c.choices).map((w) => (language === 'bg' ? w[1] : undefined) ?? w[0]).join(', ') })}</p>] : []))}
                        {columns.filter((c) => c.read === 'flag').map((c) => <p key={c.key}>{t('erp.migration.upload.flag', { column: c[language] })}</p>)}
                        {columns.some((c) => c.read === 'day') && <p>{t('erp.migration.upload.days')}</p>}
                        {columns.some((c) => c.read === 'month') && <p>{t('erp.migration.upload.months')}</p>}
                        <Button type="button" variant="secondary" size="sm" icon={<Download />} onClick={() => downloadTemplate(kind, language, t(`erp.migration.kind.${kind}`))} id="erp-migration-upload-template">
                            {t('erp.migration.upload.template')}
                        </Button>
                    </div>
                    {asksSign && (
                        <SelectField
                            id="erp-migration-upload-decimal" label={t('erp.migration.upload.decimal')} hint={t('erp.migration.upload.decimalHint')} required value={decimalSign} disabled={act.saving}
                            options={[{ value: ',', label: t('erp.migration.upload.decimalComma') }, { value: '.', label: t('erp.migration.upload.decimalPoint') }]}
                            onChange={(v) => {
                                const sign = v === ',' || v === '.' ? v : '';
                                setDecimalSign(sign);
                                void readFile({ kind, sign, file });
                            }}
                        />
                    )}
                    {there > 0 && (
                        <SelectField
                            id="erp-migration-upload-place" label={t('erp.migration.upload.place', { count: there })} required value={place} disabled={act.saving}
                            options={[{ value: 'next', label: t('erp.migration.upload.placeNext') }, { value: 'again', label: t('erp.migration.upload.placeAgain') }]}
                            onChange={(v) => {
                                setPlace(v === 'next' || v === 'again' ? v : '');
                                setSending(null);
                                act.setError(null);
                            }}
                        />
                    )}
                    <FormField label={t('erp.migration.upload.file')} required>
                        <FilePicker
                            inputId="erp-migration-upload-file" accept=".csv,text/csv" disabled={act.saving} chooseLabel={t('erp.migration.upload.choose')}
                            onFileChange={(f) => {
                                setFile(f);
                                void readFile({ kind, sign: decimalSign, file: f });
                            }}
                        />
                    </FormField>
                </>
            )}
            {refused && (
                <InlineNotice variant="error" id="erp-migration-upload-refused">
                    <p>{t(`erp.migration.csv.${refused.reason}`, refusalValues)}</p>
                    {'problems' in refused && (
                        <ul className="max-h-60 list-disc space-y-tight overflow-y-auto pl-5">
                            {refused.problems.map((p, i) => <li key={`${p.line}:${p.column}:${i}`}>{sentence(p)}</li>)}
                        </ul>
                    )}
                    {'problems' in refused && refused.count > refused.problems.length && <p>{t('erp.migration.csv.shownOf', { shown: refused.problems.length })}</p>}
                </InlineNotice>
            )}
            {nothingNew && <InlineNotice variant="info" id="erp-migration-upload-nothing">{t('erp.migration.upload.nothingNew')}</InlineNotice>}
            {rows && !nothingNew && !sending && <InlineNotice variant="success" id="erp-migration-upload-ready">{t('erp.migration.upload.ready', { count: rows.length })}</InlineNotice>}
            {sending && (
                <div className="space-y-tight">
                    <ProgressBar value={sent} max={Math.max(total, 1)} aria-label={t('erp.migration.upload.progressAria')} />
                    <p className="text-sm text-content-muted" id="erp-migration-upload-progress">{t('erp.migration.upload.progress', { done: sent, count: total })}</p>
                </div>
            )}
        </ActModal>
    );
}
