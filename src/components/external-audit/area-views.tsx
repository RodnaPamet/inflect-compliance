'use client';

/**
 * What each External auditor area shows (#6043, auditor step 14b): the list's
 * columns and the side sheet's fields, over the rows the namespace's reads
 * return (`usecases/external-audit-reads.ts`). Those reads select no person,
 * so nothing here can name one; this module only lays out what came back.
 *
 * Stored codes (statuses, types) are shown humanised rather than translated
 * one by one: the namespace shows another workspace's registers read-only,
 * and a code it does not know still reads as words.
 */
import type { ReactNode } from 'react';
import type { ColumnDef } from '@/components/ui/table';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { humanizeSnakeCase } from '@/lib/audit/activity-humanize';
import type { ExternalAuditAreaName } from '@/lib/external-audit/areas';

/** A row as the read returned it. The shape differs per area. */
export type ExternalAuditRow = { id: string } & Record<string, unknown>;

type T = (key: string, values?: Record<string, string | number>) => string;

function get(row: unknown, path: string): unknown {
    return path.split('.').reduce<unknown>(
        (v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined),
        row,
    );
}

function text(v: unknown): string {
    if (v === null || v === undefined || v === '') return '—';
    return String(v);
}

function code(v: unknown): ReactNode {
    if (typeof v !== 'string' || !v) return '—';
    return <StatusBadge variant="neutral">{humanizeSnakeCase(v)}</StatusBadge>;
}

function date(v: unknown): string {
    return typeof v === 'string' || v instanceof Date ? formatDate(v) : '—';
}

function yesNo(t: T, v: unknown): string {
    if (v === true) return t('yes');
    if (v === false) return t('no');
    return '—';
}

function controlCodes(v: unknown): string {
    if (!Array.isArray(v) || v.length === 0) return '—';
    return v
        .map((c) => (c && typeof c === 'object' ? ((c as { code?: string; name?: string }).code ?? (c as { name?: string }).name) : null))
        .filter(Boolean)
        .join(', ');
}

/** Only http(s) is a link; anything else is shown as text. */
export function safeHttpUrl(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    try {
        const url = new URL(v);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
    } catch {
        return null;
    }
}

interface ColumnSpec {
    id: string;
    header: string;
    value: (row: ExternalAuditRow) => ReactNode;
    /** The plain text the column sorts and searches by. */
    sortText?: (row: ExternalAuditRow) => string;
}

/** The list's columns for one area. */
function columnSpecs(area: ExternalAuditAreaName, t: T): ColumnSpec[] {
    const c = (id: string, header: string, value: ColumnSpec['value']): ColumnSpec => ({ id, header, value });
    switch (area) {
        case 'CONTROLS':
            return [
                c('code', t('col.code'), (r) => text(r.code)),
                c('name', t('col.name'), (r) => <span className="font-medium">{text(r.name)}</span>),
                c('status', t('col.status'), (r) => code(r.status)),
                c('applicability', t('col.applicability'), (r) => code(r.applicability)),
                c('frameworks', t('col.frameworks'), (r) => controlCodes(r.frameworks)),
            ];
        case 'EVIDENCE':
            return [
                c('title', t('col.title'), (r) => <span className="font-medium">{text(r.title)}</span>),
                c('type', t('col.type'), (r) => code(r.type)),
                c('status', t('col.status'), (r) => code(r.status)),
                c('collected', t('col.collected'), (r) => date(r.dateCollected)),
                c('nextReview', t('col.nextReview'), (r) => date(r.nextReviewDate)),
            ];
        case 'POLICIES':
            return [
                c('title', t('col.title'), (r) => <span className="font-medium">{text(r.title)}</span>),
                c('status', t('col.status'), (r) => code(r.status)),
                c('category', t('col.category'), (r) => text(r.category)),
                c('version', t('col.version'), (r) => text(get(r, 'currentVersion.versionNumber'))),
                c('nextReview', t('col.nextReview'), (r) => date(r.nextReviewAt)),
            ];
        case 'RISKS':
            return [
                c('key', t('col.key'), (r) => text(r.key)),
                c('title', t('col.title'), (r) => <span className="font-medium">{text(r.title)}</span>),
                c('status', t('col.status'), (r) => code(r.status)),
                c('treatment', t('col.treatment'), (r) => code(r.treatment)),
                c('inherent', t('col.inherent'), (r) => text(r.inherentScore)),
                c('residual', t('col.residual'), (r) => text(r.residualScore)),
            ];
        case 'ASSETS':
            return [
                c('key', t('col.key'), (r) => text(r.key)),
                c('name', t('col.name'), (r) => <span className="font-medium">{text(r.name)}</span>),
                c('type', t('col.type'), (r) => code(r.type)),
                c('classification', t('col.classification'), (r) => code(r.classification)),
                c('criticality', t('col.criticality'), (r) => code(r.criticality)),
            ];
        case 'VENDORS':
            return [
                c('name', t('col.name'), (r) => <span className="font-medium">{text(r.name)}</span>),
                c('status', t('col.status'), (r) => code(r.status)),
                c('criticality', t('col.criticality'), (r) => code(r.criticality)),
                c('subprocessor', t('col.subprocessor'), (r) => yesNo(t, r.isSubprocessor)),
                c('country', t('col.country'), (r) => text(r.country)),
            ];
        case 'TESTS':
            return [
                c('name', t('col.name'), (r) => <span className="font-medium">{text(r.name)}</span>),
                c('control', t('col.control'), (r) => text(get(r, 'control.code') ?? get(r, 'control.name'))),
                c('frequency', t('col.frequency'), (r) => code(r.frequency)),
                c('lastResult', t('col.lastResult'), (r) => code(get(r, 'lastRun.result'))),
                c('lastRun', t('col.lastRun'), (r) => date(get(r, 'lastRun.executedAt'))),
            ];
        case 'FINDINGS':
            return [
                c('title', t('col.title'), (r) => <span className="font-medium">{text(r.title)}</span>),
                c('severity', t('col.severity'), (r) => code(r.severity)),
                c('type', t('col.type'), (r) => code(r.type)),
                c('status', t('col.status'), (r) => code(r.status)),
                c('control', t('col.control'), (r) => text(get(r, 'control.code') ?? get(r, 'control.name'))),
                c('audit', t('col.audit'), (r) => text(get(r, 'audit.title'))),
            ];
        case 'AUDITS':
            return [
                c('title', t('col.title'), (r) => <span className="font-medium">{text(r.title)}</span>),
                c('status', t('col.status'), (r) => code(r.status)),
                c('framework', t('col.framework'), (r) => text(r.frameworkKey)),
                c('cycle', t('col.cycle'), (r) => text(get(r, 'auditCycle.name'))),
            ];
        case 'AUDIT_PACKS':
            return [
                c('name', t('col.name'), (r) => <span className="font-medium">{text(r.name)}</span>),
                c('status', t('col.status'), (r) => code(r.status)),
                c('cycle', t('col.cycle'), (r) => text(get(r, 'cycle.name'))),
                c('frozen', t('col.frozen'), (r) => (typeof r.frozenAt === 'string' ? formatDateTime(r.frozenAt) : '—')),
            ];
    }
}

export function externalAuditColumns(area: ExternalAuditAreaName, t: T): ColumnDef<ExternalAuditRow>[] {
    return columnSpecs(area, t).map((spec) => ({
        id: spec.id,
        header: spec.header,
        accessorFn: (row: ExternalAuditRow) => spec.sortText?.(row) ?? '',
        cell: ({ row }: { row: { original: ExternalAuditRow } }) => spec.value(row.original),
        enableSorting: false,
    }));
}

/** One labelled value in the side sheet. */
export interface SheetField {
    label: string;
    value: ReactNode;
    /** Long text: shown below its label, wrapping. */
    block?: boolean;
}

/** The side sheet's fields for one record (the area's detail read). */
export function externalAuditSheetFields(area: ExternalAuditAreaName, row: ExternalAuditRow, t: T): SheetField[] {
    const listFields = columnSpecs(area, t).map((spec) => ({ label: spec.header, value: spec.value(row) }));
    const long = (label: string, v: unknown): SheetField[] =>
        typeof v === 'string' && v.trim() ? [{ label, value: v, block: true }] : [];
    const controls: SheetField[] = 'controls' in row ? [{ label: t('field.controls'), value: controlCodes(row.controls) }] : [];

    switch (area) {
        case 'CONTROLS': {
            const requirements = Array.isArray(row.requirements) ? (row.requirements as Array<Record<string, unknown>>) : [];
            return [
                ...listFields,
                { label: t('field.lastTested'), value: date(row.lastTested) },
                ...long(t('field.objective'), row.objective),
                ...long(t('field.successCriteria'), row.successCriteria),
                ...long(t('field.testingMethodology'), row.testingMethodology),
                ...long(t('field.applicabilityJustification'), row.applicabilityJustification),
                {
                    label: t('field.requirements'),
                    block: true,
                    value:
                        requirements.length === 0 ? (
                            '—'
                        ) : (
                            <ul className="space-y-tight">
                                {requirements.map((q, i) => (
                                    <li key={`${text(q.code)}-${i}`}>
                                        <span className="font-medium tabular-nums">{text(q.code)}</span> {text(q.title)}
                                        <span className="text-content-subtle"> · {text(q.framework)}</span>
                                    </li>
                                ))}
                            </ul>
                        ),
                },
            ];
        }
        case 'EVIDENCE': {
            const content: SheetField[] = [];
            if (row.type === 'LINK') {
                const url = safeHttpUrl(row.content);
                content.push({
                    label: t('field.link'),
                    block: true,
                    value: url ? (
                        <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-content-info underline">
                            {url}
                        </a>
                    ) : (
                        text(row.content)
                    ),
                });
            } else if (row.type === 'TEXT') {
                content.push(...long(t('field.content'), row.content));
            }
            return [
                ...listFields,
                { label: t('field.file'), value: text(row.fileName) },
                ...long(t('field.description'), row.description),
                ...content,
                ...controls,
            ];
        }
        case 'RISKS':
            return [...listFields, ...long(t('field.description'), row.description), ...controls];
        case 'ASSETS':
            return [
                ...listFields,
                { label: t('field.confidentiality'), value: text(row.confidentiality) },
                { label: t('field.integrity'), value: text(row.integrity) },
                { label: t('field.availability'), value: text(row.availability) },
                ...controls,
            ];
        case 'VENDORS': {
            const url = safeHttpUrl(row.websiteUrl);
            return [
                ...listFields,
                {
                    label: t('field.website'),
                    value: url ? (
                        <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-content-info underline">
                            {url}
                        </a>
                    ) : (
                        text(row.websiteUrl)
                    ),
                },
                { label: t('field.dataAccess'), value: code(row.dataAccess) },
                { label: t('col.nextReview'), value: date(row.nextReviewAt) },
                ...long(t('field.description'), row.description),
            ];
        }
        case 'TESTS': {
            const runs = Array.isArray(row.runs) ? (row.runs as Array<Record<string, unknown>>) : [];
            return [
                ...listFields,
                ...long(t('field.description'), row.description),
                {
                    label: t('field.runs'),
                    block: true,
                    value:
                        runs.length === 0 ? (
                            '—'
                        ) : (
                            <ul className="space-y-tight">
                                {runs.map((run, i) => (
                                    <li key={i} className="flex flex-wrap items-center gap-tight">
                                        {code(run.result ?? run.status)}
                                        <span className="text-content-subtle">{date(run.executedAt ?? run.createdAt)}</span>
                                    </li>
                                ))}
                            </ul>
                        ),
                },
            ];
        }
        case 'FINDINGS':
            return [
                ...listFields,
                { label: t('field.dueDate'), value: date(row.dueDate) },
                { label: t('col.cycle'), value: text(get(row, 'auditCycle.name')) },
                ...long(t('field.description'), row.description),
            ];
        case 'AUDITS':
            return [
                ...listFields,
                { label: t('field.checklistCount'), value: text(get(row, '_count.checklist')) },
                { label: t('field.findingCount'), value: text(get(row, '_count.findings')) },
                ...long(t('field.scope'), row.auditScope),
                ...long(t('field.criteria'), row.criteria),
            ];
        case 'POLICIES':
            return [...listFields, ...long(t('field.description'), row.description), ...controls];
        case 'AUDIT_PACKS':
            return listFields;
    }
}

/** The name a record is titled by in its sheet. */
export function externalAuditRowTitle(row: ExternalAuditRow): string {
    const name = row.title ?? row.name;
    const prefix = row.code ?? row.key;
    return [prefix, name].filter((v) => typeof v === 'string' && v).join(' · ') || row.id;
}
