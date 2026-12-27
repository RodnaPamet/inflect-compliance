'use client';

/**
 * IMPORT A CLIENT'S FILE (Infleqt Audit 6b): one page, top to bottom. The file
 * is opened on the server and its first rows come here; what the auditor
 * answers is worked out against them in the browser, with the code the import
 * itself reads the rest with. Nothing is stored until "Check and import".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import type { DatasetPreview, DatasetRefusalsView } from '@/app-layer/usecases/audit-dataset-import';
import { apiGet, apiPost } from '@/lib/api-client';
import {
    draftFromEarlier,
    eitherFields,
    emptyDraft,
    missingAnswer,
    onAnotherLook,
    startBody,
    withAnswers,
    withColumn,
    withFlowBy,
    withKind,
    withTypes,
    type FoundLater,
    type ImportDraft,
    type MissingAnswer,
} from '@/lib/audit-datasets/import-draft';
import { isDatasetKind } from '@/lib/audit-datasets/kinds';
import { suggestFlow } from '@/lib/audit-datasets/sample-reading';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';

import { DATASETS_ENDPOINT, datasetHref, datasetPath, datasetsHref, mayPass, refusedBecause, useDatasetWords, type RefusedBecause } from '../_components/dataset-ui';
import { ColumnsSection } from './ColumnsSection';
import { FileSection, type Look } from './FileSection';
import { ReadingSection } from './ReadingSection';
import { SampleSection } from './SampleSection';
import { WhatSection } from './WhatSection';

/** Another person's workbook takes a second or two to open. */
const BUSY_TRIES = 5;
const BUSY_WAIT_MS = 2_000;

interface Opened {
    preview: DatasetPreview;
    draft: ImportDraft;
}

export function ImportDataClient({ tenantSlug, itemId, fromDatasetId }: { tenantSlug: string; itemId: string; fromDatasetId?: string }) {
    const words = useDatasetWords();
    const { t, field: fieldName, problem: problemText } = words;
    const ta = useTranslations('audits');
    const apiUrl = useTenantApiUrl();
    const push = useGuardedPush();

    const [opened, setOpened] = useState<Opened | null>(null);
    const [look, setLook] = useState<Look>({});
    const [opening, setOpening] = useState(true);
    const [problem, setProblem] = useState<RefusedBecause | null>(null);
    const [touched, setTouched] = useState(false);
    const [starting, setStarting] = useState(false);
    const [startProblem, setStartProblem] = useState<RefusedBecause | null>(null);
    // Only the answer to the last question counts.
    const asked = useRef(0);

    const ask = useCallback(
        async (next: Look, from: string | undefined): Promise<DatasetPreview> => {
            for (let tried = 1; ; tried++) {
                try {
                    return await apiPost<DatasetPreview>(apiUrl(`${DATASETS_ENDPOINT}/preview`), { itemId, ...next, ...(from ? { fromDatasetId: from } : {}) });
                } catch (err) {
                    if (refusedBecause(err)?.reason !== 'PREVIEW_BUSY' || tried === BUSY_TRIES) throw err;
                    await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
                }
            }
        },
        [apiUrl, itemId],
    );

    const openFirst = useCallback(async () => {
        const turn = ++asked.current;
        try {
            const preview = await ask({}, fromDatasetId).catch((err: unknown) => {
                // The earlier try's sheet or header row is not in the file: it is opened as a new one.
                if (fromDatasetId && refusedBecause(err)?.reason.startsWith('TABULAR_')) return ask({}, undefined);
                throw err;
            });
            const draft = await firstDraft(preview, fromDatasetId, (id) => apiGet<DatasetRefusalsView>(apiUrl(`${datasetPath(id)}/refusals`)));
            if (turn !== asked.current) return;
            setOpened({ preview, draft });
            setProblem(null);
        } catch (err) {
            if (turn === asked.current) setProblem(refusedBecause(err) ?? { reason: '' });
        } finally {
            if (turn === asked.current) setOpening(false);
        }
    }, [ask, apiUrl, fromDatasetId]);

    useEffect(() => {
        void openFirst();
    }, [openFirst]);

    /** The same file looked at another way; what was answered is kept where it still fits. */
    async function lookAgain(change: Look) {
        if (!opened) return;
        const { preview } = opened;
        const next: Look = {
            sheet: preview.sheet ?? undefined,
            encoding: look.encoding ?? preview.csv?.encoding,
            delimiter: look.delimiter,
            ...change,
        };
        // Another sheet, other letters or another separator move the header.
        if (!('headerLine' in change)) delete next.headerLine;
        const turn = ++asked.current;
        setOpening(true);
        setProblem(null);
        try {
            const seen = await ask(JSON.parse(JSON.stringify(next)) as Look, undefined);
            if (turn !== asked.current) return;
            setLook(next);
            setOpened((now) => now && { preview: { ...seen, earlier: null }, draft: onAnotherLook(now.draft, seen) });
        } catch (err) {
            if (turn === asked.current) setProblem(refusedBecause(err) ?? { reason: '' });
        } finally {
            if (turn === asked.current) setOpening(false);
        }
    }

    const change = (next: (draft: ImportDraft, preview: DatasetPreview) => ImportDraft) => {
        setStartProblem(null);
        setOpened((now) => now && { ...now, draft: next(now.draft, now.preview) });
    };

    async function start() {
        if (!opened || missing) return;
        setStarting(true);
        setStartProblem(null);
        try {
            const { preview, draft } = opened;
            const { id } = await apiPost<{ id: string }>(apiUrl(DATASETS_ENDPOINT), startBody(draft, preview, { itemId, sheet: preview.sheet }));
            push(datasetHref(tenantSlug, id));
        } catch (err) {
            setStartProblem(refusedBecause(err) ?? { reason: '' });
            setStarting(false);
        }
    }

    // The longest form there is, and none of it is stored until it is sent.
    const answered = opened !== null && opened.draft.kind !== null && !starting;
    useUnsavedChangesWarning(answered);
    useUnsavedNavigationGuard(answered, t('new.leaveConfirm'));

    const missing = opened ? missingAnswer(opened.draft, opened.preview) : null;
    const auditId = opened?.preview.audit.id;
    const suggestion = opened?.preview.suggestions.find(({ datasetKind }) => datasetKind === opened.draft.kind);

    return (
        <div className="space-y-section" id="client-data-import-page">
            <PageHeader
                back={{ smart: true }}
                breadcrumbs={[
                    { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('title'), href: datasetsHref(tenantSlug, auditId) },
                    { label: t('new.crumb') },
                ]}
                title={opened ? <span className="wrap-anywhere">{t('new.title', { name: opened.preview.file.name })}</span> : t('choose.title')}
                description={opened?.preview.audit.title}
            />
            {!opened && opening && (
                <div className="space-y-default" aria-busy="true">
                    <p className="text-sm text-content-muted" role="status">
                        {t('new.reading')}
                    </p>
                    <Skeleton className="h-40" />
                    <Skeleton className="h-40" />
                </div>
            )}
            {!opened && problem && (
                <InlineNotice variant="error" id="client-data-problem">
                    <p>{problemText(problem.reason, problem)}</p>
                    <div className="mt-tight flex flex-wrap gap-tight">
                        {mayPass(problem) && (
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                    setOpening(true);
                                    setProblem(null);
                                    void openFirst();
                                }}
                            >
                                {t('retry')}
                            </Button>
                        )}
                        {problem.request && (
                            <Link href={`/t/${tenantSlug}/audits/requests/${encodeURIComponent(problem.request.id)}`} className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))} id="client-data-to-request">
                                {t('new.toRequest', { number: problem.request.number })}
                            </Link>
                        )}
                        <Link href={`/t/${tenantSlug}/audits/datasets/new`} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }))}>
                            {t('new.another')}
                        </Link>
                    </div>
                </InlineNotice>
            )}
            {opened && (
                <form
                    className="space-y-section"
                    aria-busy={opening}
                    onSubmit={(e) => {
                        e.preventDefault();
                        void start();
                    }}
                >
                    {/* `min-w-0`: a fieldset is as wide as its widest line, so one long header pushed the form off a phone. */}
                    <fieldset disabled={starting} className="min-w-0 space-y-section border-0 p-0">
                        <FileSection tenantSlug={tenantSlug} preview={opened.preview} onLook={(next) => void lookAgain(next)} />
                        {problem && (
                            <InlineNotice variant="error" id="client-data-look-problem" onDismiss={() => setProblem(null)}>
                                {problemText(problem.reason, problem)}
                            </InlineNotice>
                        )}
                        <WhatSection
                            draft={opened.draft}
                            onKind={(kind) => {
                                setTouched(false);
                                change((draft, preview) => withKind(draft, kind, preview));
                            }}
                            onChange={(part) => change((draft, preview) => withAnswers(draft, part, preview))}
                        />
                        {opened.draft.kind && (
                            <>
                                <ColumnsSection
                                    draft={opened.draft}
                                    preview={opened.preview}
                                    suggestedFrom={touched || opened.preview.earlier ? null : (suggestion?.from ?? null)}
                                    onColumn={(field, column) => {
                                        setTouched(true);
                                        change((draft, preview) => withColumn(draft, field, column, preview));
                                    }}
                                    onFlowBy={(by) => change((draft, preview) => withFlowBy(draft, by, preview))}
                                />
                                <ReadingSection draft={opened.draft} preview={opened.preview} again={fromDatasetId !== undefined} onChange={(part) => change((draft, preview) => withAnswers(draft, part, preview))} />
                                <SampleSection draft={opened.draft} preview={opened.preview} />
                            </>
                        )}
                    </fieldset>
                    {/* Beside the button: the form is long, and a notice above it is off screen when it is pressed. */}
                    {startProblem && (
                        <InlineNotice variant="error" id="client-data-start-problem">
                            {problemText(startProblem.reason, startProblem)}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-default border-t border-border-subtle pt-default">
                        <p className="min-w-0 flex-1 text-sm text-content-muted max-md:basis-full" id="client-data-missing" role="status">
                            {missing ? t('new.stillNeeded', { what: missingText(missing) }) : t('new.ready')}
                        </p>
                        <Button type="submit" variant="primary" size="sm" disabled={missing !== null || opening} loading={starting} id="client-data-start">
                            {t('new.start')}
                        </Button>
                    </div>
                </form>
            )}
        </div>
    );

    function missingText({ code, field }: MissingAnswer): string {
        const kind = opened?.draft.kind ?? null;
        // Either of two would do: the sentence names both.
        if (code === 'FIELD_NOT_MAPPED' && field === eitherFields(kind)[0]?.[0]) return t(`new.missing.EITHER.${kind}`);
        return t.has(`new.missing.${code}`) ? t(`new.missing.${code}`, { field: field ? fieldName(field, kind) : '' }) : t('new.missing.OTHER');
    }
}

/** What the form starts from: nothing said yet, or the earlier try with the movement types its check did not know. */
async function firstDraft(preview: DatasetPreview, fromDatasetId: string | undefined, readRefusals: (id: string) => Promise<DatasetRefusalsView>): Promise<ImportDraft> {
    const { earlier } = preview;
    if (!earlier || !fromDatasetId || !isDatasetKind(earlier.datasetKind)) return emptyDraft(preview.file.name);
    // A failed or removed try has no list; the form works without it.
    const refused = await readRefusals(fromDatasetId).catch(() => null);
    const numbers = (refused?.groups ?? []).flatMap(({ code, field }) => {
        if (code !== 'NUMBER_AMBIGUOUS' || !field) return [];
        // The first page of the list may not have one of this column.
        return [[field, refused!.refusals.find((r) => r.code === code && r.field === field)?.cellText ?? '1,234']];
    });
    const totals = (refused?.groups ?? []).some(({ code }) => code === 'LOOKS_LIKE_A_TOTAL');
    const draft = draftFromEarlier(earlier, earlier.datasetKind, preview, { numbers: Object.fromEntries(numbers) as FoundLater['numbers'], totals });
    if (draft.flowBy !== 'TYPE') return draft;
    const unknown = refused?.texts.find(({ code }) => code === 'MOVEMENT_TYPE_UNKNOWN')?.values ?? [];
    return withAnswers(draft, { types: withTypes(draft.types, unknown.map(({ text }) => ({ type: text, flow: suggestFlow(text) }))) }, preview);
}
