'use client';

/**
 * What the checks found (Inflect Business P17): what stops the return first,
 * then what to look at, each in a plain sentence with the document it is
 * about.
 */
import { useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { TAX_LINE_PROBLEMS, taxFindingKey, type TaxPackageWire } from '@/lib/erp/tax-ui';
import { useDocumentNames } from './use-document-names';

/** Documents ERP knows of and did not count: their number, if any, is in the finding. */
const OUTSIDE = ['SALE_HELD', 'SALE_ISSUED_ELSEWHERE', 'BILL_NOT_APPROVED'];

export function PackageFindings({ made }: { made: TaxPackageWire }) {
    const t = useTranslations('modules');
    const nameOf = useDocumentNames(made);
    const files = new Set<string>(made.files.map((f) => f.fileKind));
    const findings = [...made.findings].sort((a, b) => a.severity.localeCompare(b.severity));

    function sentence(code: string, detail: string | null): string {
        if (code === 'ENTRY_BLOCKED' && detail) return t('erp.tax.entry.blocked', { reason: t(`erp.tax.block.${detail}`) });
        if ((TAX_LINE_PROBLEMS as readonly string[]).includes(code)) return t(`erp.tax.problem.${code}`);
        return t(`erp.taxPackage.finding.${taxFindingKey(code)}`);
    }
    /** What the finding is about: a file, a document, or the whole return. */
    function about(code: string, subject: string | null, detail: string | null): string | null {
        if (!subject) return null;
        if (OUTSIDE.includes(code)) return detail;
        if (files.has(subject)) return t(`erp.taxPackage.file.${subject}`);
        return nameOf(subject) ?? t('erp.taxPackage.aDocument');
    }

    if (findings.length === 0) return <InlineEmptyState title={t('erp.taxPackage.checksClean')} description={t('erp.taxPackage.checksCleanDesc')} />;
    return (
        <ul className="space-y-compact text-sm" id="erp-tax-package-findings">
            {findings.map((f, i) => {
                const subject = about(f.code, f.subject, f.detail);
                return (
                    <ShadedRow as="li" key={i} className="space-y-tight">
                        <div className="flex flex-wrap items-center gap-compact">
                            <StatusBadge variant={f.severity === 'BLOCKER' ? 'error' : 'warning'}>{t(`erp.taxPackage.severity.${f.severity}`)}</StatusBadge>
                            {subject && <span className="min-w-0 break-words text-content-muted">{subject}</span>}
                        </div>
                        <p className="text-content-default">{sentence(f.code, f.detail)}</p>
                    </ShadedRow>
                );
            })}
        </ul>
    );
}
