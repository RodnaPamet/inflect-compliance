'use client';

/**
 * Import evidence requests from a CSV (#6039, 10b; owner decisions 10,
 * 2026-12-01).
 *
 * Choose the audit, choose the file, read the preview, then either **Import as
 * drafts** (nobody is told; only people doing fieldwork see them) or **Import
 * and request** (they go to the people asked, after the same "email them?"
 * question as one request). The server checks every row on its own: a refused
 * row is listed with its reason and never stops the others, and a title the
 * audit already holds is skipped, so importing the same file twice is harmless.
 */
import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { BackAffordance } from '@/components/nav/BackAffordance';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { cardVariants } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { DataTable, createColumns } from '@/components/ui/table';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import type { CappedList } from '@/lib/list-backfill-cap';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { EmailChoiceModal } from '../_components/EmailChoiceModal';
import { EVIDENCE_REQUESTS_ENDPOINT, WHOLE_CHOICE, refusalMessage } from '../_components/request-types';
import { IMPORT_MAX_ROWS, importTemplateCsv, parseRequestCsv, type ParsedRequestFile, type ParsedRequestRow } from './import-csv';

interface AuditChoice {
    id: string;
    title: string;
    status: string;
}

/** The refusal codes `importEvidenceRequests` reports per row. */
export const IMPORT_ROW_REASONS = [
    'TITLE_REQUIRED',
    'TITLE_TOO_LONG',
    'DESCRIPTION_TOO_LONG',
    'DUE_DATE_INVALID',
    'CONTROL_NOT_FOUND',
    'CONTROL_AMBIGUOUS',
    'UNKNOWN_PERSON',
    'NO_REQUESTEE',
    'TOO_MANY_REQUESTERS',
    'TOO_MANY_REQUESTEES',
    'ON_BOTH_SIDES',
    'REQUESTER_NOT_ELIGIBLE',
    'REQUESTEE_NOT_ELIGIBLE',
] as const;
type RowReason = (typeof IMPORT_ROW_REASONS)[number];

interface ImportOutcome {
    created: number;
    skipped: Array<{ row: number; title: string }>;
    errors: Array<{ row: number; title: string; reason: string }>;
}

type Result = { kind: 'done'; outcome: ImportOutcome; opened: boolean } | { kind: 'failed'; message: string };

const PREVIEW_ROWS = 20;

export function ImportRequestsClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const t = useTranslations('audits');
    const apiUrl = useTenantApiUrl();
    const fileRef = useRef<HTMLInputElement>(null);

    const auditsQuery = useTenantSWR<CappedList<AuditChoice>>(CACHE_KEYS.audits.list());
    // A completed or cancelled audit takes no new request (#4531).
    const audits = useMemo(
        () => (auditsQuery.data?.rows ?? []).filter((a) => !isAuditReadOnly(a.status)),
        [auditsQuery.data],
    );
    const auditOptions = useMemo<ComboboxOption[]>(() => audits.map((a) => ({ value: a.id, label: a.title })), [audits]);

    const router = useRouter();
    const [auditId, setAuditId] = useState(initialAuditId ?? '');
    const [fileName, setFileName] = useState('');
    const [parsed, setParsed] = useState<ParsedRequestFile | null>(null);
    const [readError, setReadError] = useState(false);
    const [busy, setBusy] = useState(false);
    const [askEmail, setAskEmail] = useState(false);
    const [result, setResult] = useState<Result | null>(null);

    const rows = useMemo(() => parsed?.rows ?? [], [parsed]);
    const overCap = rows.length > IMPORT_MAX_ROWS;
    const auditKnown = audits.some((a) => a.id === auditId);
    const canImport = auditKnown && rows.length > 0 && !overCap && !busy;

    const templateHref = useMemo(() => `data:text/csv;charset=utf-8,${encodeURIComponent(importTemplateCsv())}`, []);

    function onFile(e: ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) return;
        setResult(null);
        setReadError(false);
        setFileName(file.name);
        const reader = new FileReader();
        reader.onload = (ev) => setParsed(parseRequestCsv(String(ev.target?.result ?? '')));
        reader.onerror = () => {
            setParsed(null);
            setReadError(true);
        };
        reader.readAsText(file);
    }

    function reset() {
        setResult(null);
        setParsed(null);
        setFileName('');
        if (fileRef.current) fileRef.current.value = '';
    }

    async function runImport(mode: 'DRAFT' | 'OPEN', notifyByEmail: boolean) {
        if (!canImport) return;
        setBusy(true);
        try {
            const res = await fetch(apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/import`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    auditId,
                    mode,
                    notifyByEmail,
                    rows: rows.map((r: ParsedRequestRow) => ({
                        title: r.title,
                        description: r.description ?? null,
                        dueDate: r.dueDate ?? null,
                        controlCode: r.controlCode ?? null,
                        requesterEmails: r.requesterEmails,
                        requesteeEmails: r.requesteeEmails,
                    })),
                }),
            });
            if (!res.ok) {
                setResult({ kind: 'failed', message: await refusalMessage(res, '') });
                return;
            }
            const outcome = (await res.json()) as ImportOutcome;
            setResult({ kind: 'done', outcome, opened: mode === 'OPEN' });
            router.refresh();
        } catch {
            setResult({ kind: 'failed', message: '' });
        } finally {
            setBusy(false);
            setAskEmail(false);
        }
    }

    const reasonText = (reason: string) =>
        (IMPORT_ROW_REASONS as readonly string[]).includes(reason)
            ? t(`evidenceRequests.import.reason.${reason as RowReason}`)
            : t('evidenceRequests.import.reasonOther');

    const previewColumns = useMemo(
        () =>
            createColumns<ParsedRequestRow & { n: number }>([
                {
                    id: 'n',
                    header: '#',
                    accessorKey: 'n',
                    cell: ({ getValue }) => <span className="text-xs text-content-subtle">{getValue() as number}</span>,
                },
                {
                    accessorKey: 'title',
                    header: t('evidenceRequests.colTitle'),
                    cell: ({ getValue }) => <span className="text-sm wrap-anywhere">{getValue() as string}</span>,
                },
                {
                    id: 'due',
                    header: t('evidenceRequests.colDue'),
                    accessorFn: (r) => r.dueDate ?? '',
                    cell: ({ getValue }) => <span className="text-xs text-content-muted">{(getValue() as string) || '—'}</span>,
                },
                {
                    id: 'control',
                    header: t('evidenceRequests.import.colControl'),
                    accessorFn: (r) => r.controlCode ?? '',
                    cell: ({ getValue }) => <span className="text-xs text-content-muted">{(getValue() as string) || '—'}</span>,
                },
                {
                    id: 'requestees',
                    header: t('evidenceRequests.colRequestees'),
                    accessorFn: (r) => r.requesteeEmails.join('; '),
                    cell: ({ getValue }) => (
                        <span className="text-xs text-content-muted break-all">{(getValue() as string) || '—'}</span>
                    ),
                },
            ]),
        [t],
    );
    const previewData = useMemo(() => rows.slice(0, PREVIEW_ROWS).map((r, i) => ({ ...r, n: i + 1 })), [rows]);

    return (
        <div className="space-y-section animate-fadeIn max-w-4xl">
            <BackAffordance />
            <PageBreadcrumbs
                items={[
                    { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('evidenceRequests.crumb'), href: `/t/${tenantSlug}/audits/requests` },
                    { label: t('evidenceRequests.import.crumb') },
                ]}
            />
            <div>
                <Heading level={1}>{t('evidenceRequests.import.title')}</Heading>
                <p className="text-sm text-content-muted">{t('evidenceRequests.import.intro')}</p>
            </div>

            <div className={cn(cardVariants({ density: 'compact' }), 'space-y-tight')} id="evidence-request-import-format">
                <Heading level={3}>{t('evidenceRequests.import.formatTitle')}</Heading>
                {/* The column names are what the importer reads, literally, so they are code (#5924). */}
                <p className="text-xs text-content-muted">
                    {t.rich('evidenceRequests.import.formatDesc', {
                        max: IMPORT_MAX_ROWS,
                        code: (chunks) => <code className="font-mono">{chunks}</code>,
                    })}
                </p>
                <pre className="overflow-x-auto rounded bg-bg-page/50 p-2 text-xs text-content-subtle">
                    <code>{importTemplateCsv()}</code>
                </pre>
                <TextLink
                    external
                    tone="underline"
                    href={templateHref}
                    download="evidence-requests-template.csv"
                    className="text-xs text-content-info"
                    id="evidence-request-import-template"
                >
                    {t('evidenceRequests.import.template')}
                </TextLink>
            </div>

            {!result && (
                <div className={cn(cardVariants(), 'space-y-default')}>
                    <FormField label={t('evidenceRequests.import.labelAudit')} required>
                        <Combobox
                            id="evidence-request-import-audit"
                            options={auditOptions}
                            selected={auditOptions.find((o) => o.value === auditId) ?? null}
                            setSelected={(o) => setAuditId(o?.value ?? '')}
                            placeholder={t('evidenceRequests.import.chooseAudit')}
                            matchTriggerWidth
                            forceDropdown
                            {...WHOLE_CHOICE}
                            caret
                        />
                    </FormField>
                    {auditsQuery.data && audits.length === 0 && (
                        <InlineNotice variant="warning" data-testid="evidence-request-import-no-audit">
                            {t('evidenceRequests.import.auditsUnavailable')}
                        </InlineNotice>
                    )}
                    <input
                        type="file"
                        accept=".csv,text/csv"
                        ref={fileRef}
                        onChange={onFile}
                        className="hidden"
                        id="evidence-request-import-file"
                    />
                    <div className="flex flex-wrap items-center gap-compact">
                        <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} id="evidence-request-import-choose">
                            {t('evidenceRequests.import.chooseFile')}
                        </Button>
                        {fileName && <span className="text-xs text-content-muted break-all">{fileName}</span>}
                    </div>
                </div>
            )}

            {!result && readError && (
                <InlineNotice variant="error" data-testid="evidence-request-import-read-error">
                    {t('evidenceRequests.import.readError')}
                </InlineNotice>
            )}
            {!result && parsed?.missingTitleColumn && (
                <InlineNotice variant="error" data-testid="evidence-request-import-no-title-column">
                    {t('evidenceRequests.import.missingTitleColumn')}
                </InlineNotice>
            )}
            {!result && parsed && parsed.unknownColumns.length > 0 && (
                <InlineNotice variant="warning" data-testid="evidence-request-import-unknown-columns">
                    {t('evidenceRequests.import.unknownColumns', { columns: parsed.unknownColumns.join(', ') })}
                </InlineNotice>
            )}
            {!result && parsed && parsed.untitled > 0 && (
                <InlineNotice variant="warning" data-testid="evidence-request-import-untitled">
                    {t('evidenceRequests.import.untitled', { count: parsed.untitled })}
                </InlineNotice>
            )}
            {!result && parsed && !parsed.missingTitleColumn && rows.length === 0 && (
                <InlineNotice variant="warning" data-testid="evidence-request-import-empty">
                    {t('evidenceRequests.import.emptyFile')}
                </InlineNotice>
            )}
            {!result && overCap && (
                <InlineNotice variant="error" data-testid="evidence-request-import-over-cap">
                    {t('evidenceRequests.import.overCap', { count: rows.length, max: IMPORT_MAX_ROWS })}
                </InlineNotice>
            )}

            {!result && rows.length > 0 && (
                <div className={cn(cardVariants({ density: 'none' }), 'overflow-hidden')}>
                    <div className="flex flex-wrap items-center justify-between gap-compact border-b border-border-subtle p-3">
                        <span className="text-sm font-medium" id="evidence-request-import-count">
                            {t('evidenceRequests.import.toImport', { count: rows.length })}
                        </span>
                        {/* Two endings, as on one request; neither is the default. */}
                        <div className="flex flex-wrap gap-tight">
                            <Button
                                variant="secondary"
                                size="sm"
                                disabled={!canImport}
                                onClick={() => void runImport('DRAFT', false)}
                                id="evidence-request-import-drafts"
                            >
                                {t('evidenceRequests.import.asDrafts')}
                            </Button>
                            <Button
                                variant="secondary"
                                size="sm"
                                disabled={!canImport}
                                onClick={() => setAskEmail(true)}
                                id="evidence-request-import-request"
                            >
                                {t('evidenceRequests.import.andRequest')}
                            </Button>
                        </div>
                    </div>
                    {!auditKnown && (
                        <p className="px-3 pt-3 text-xs text-content-muted" id="evidence-request-import-needs-audit">
                            {t('evidenceRequests.import.needsAudit')}
                        </p>
                    )}
                    <DataTable
                        data={previewData}
                        columns={previewColumns}
                        getRowId={(r) => String(r.n)}
                        emptyState={t('evidenceRequests.import.emptyFile')}
                        resourceName={(plural) =>
                            plural ? t('evidenceRequests.resourcePlural') : t('evidenceRequests.resourceSingular')
                        }
                        data-testid="evidence-request-import-preview"
                    />
                    {rows.length > PREVIEW_ROWS && (
                        <p className="py-2 text-center text-xs text-content-subtle">
                            {t('evidenceRequests.import.moreRows', { count: rows.length - PREVIEW_ROWS })}
                        </p>
                    )}
                </div>
            )}

            {result?.kind === 'failed' && (
                <div className={cn(cardVariants(), 'space-y-default')} data-testid="evidence-request-import-failed">
                    <p className="text-lg font-semibold text-content-error">{t('evidenceRequests.import.failed')}</p>
                    {result.message && (
                        <p className="text-sm text-content-error" role="alert">
                            {result.message}
                        </p>
                    )}
                    <p className="text-sm text-content-muted">{t('evidenceRequests.import.failedNothingCreated')}</p>
                    <Button variant="secondary" size="sm" onClick={() => setResult(null)} id="evidence-request-import-back">
                        {t('evidenceRequests.import.backToPreview')}
                    </Button>
                </div>
            )}

            {result?.kind === 'done' && (
                <div className={cn(cardVariants(), 'space-y-default')} data-testid="evidence-request-import-done">
                    <p className="text-lg font-semibold text-content-emphasis" id="evidence-request-import-created">
                        {result.opened
                            ? t('evidenceRequests.import.createdOpen', { count: result.outcome.created })
                            : t('evidenceRequests.import.createdDraft', { count: result.outcome.created })}
                    </p>
                    {result.outcome.skipped.length > 0 && (
                        <div className="space-y-tight" id="evidence-request-import-skipped">
                            <p className="text-sm text-content-muted">
                                {t('evidenceRequests.import.skipped', { count: result.outcome.skipped.length })}
                            </p>
                            <ul className="list-disc pl-5 text-xs text-content-muted wrap-anywhere">
                                {result.outcome.skipped.map((s) => (
                                    <li key={`s-${s.row}`}>{t('evidenceRequests.import.rowLine', { row: s.row, title: s.title })}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {result.outcome.errors.length > 0 && (
                        <div className="space-y-tight" id="evidence-request-import-refused">
                            <p className="text-sm font-medium text-content-error">
                                {t('evidenceRequests.import.refused', { count: result.outcome.errors.length })}
                            </p>
                            <ul className="list-disc pl-5 text-xs text-content-error wrap-anywhere">
                                {result.outcome.errors.map((e) => (
                                    <li key={`e-${e.row}`}>
                                        {t('evidenceRequests.import.rowRefused', {
                                            row: e.row,
                                            title: e.title || '—',
                                            reason: reasonText(e.reason),
                                        })}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    <div className="flex flex-wrap gap-compact">
                        <Link
                            href={`/t/${tenantSlug}/audits/requests?audit=${encodeURIComponent(auditId)}`}
                            className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                            id="evidence-request-import-view"
                        >
                            {t('evidenceRequests.import.viewRequests')}
                        </Link>
                        <Button variant="ghost" size="sm" onClick={reset} id="evidence-request-import-again">
                            {t('evidenceRequests.import.importAnother')}
                        </Button>
                    </div>
                </div>
            )}

            <EmailChoiceModal
                open={askEmail}
                count={rows.length}
                busy={busy}
                onChoose={(notify) => void runImport('OPEN', notify)}
                onClose={() => setAskEmail(false)}
            />
        </div>
    );
}
