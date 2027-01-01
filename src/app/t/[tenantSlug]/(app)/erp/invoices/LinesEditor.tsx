'use client';

/** The lines of an invoice or a note, with what they come to while they are typed. */
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Heading } from '@/components/ui/typography';
import { draftTotals, readableLines, type VatContext } from '@/lib/erp/invoices-ui';
import { useErpT } from '../_shared/use-erp-ui';
import { EuroTotals } from './EuroTotals';
import { WithProblem, type useFormProblem, type useLineDrafts } from './form-parts';
import { InvoiceTotals } from './InvoiceTotals';
import { LineFields } from './LineFields';

/** The most lines one document takes. */
const LINES_MAX = 200;

export function LinesEditor({ id, drafts, vat, currency, eurRate = null, problem }: {
    id: string;
    drafts: ReturnType<typeof useLineDrafts>;
    vat: VatContext;
    currency: string;
    /** The units of that currency per euro, where it is neither euro nor lev. */
    eurRate?: string | null;
    problem: ReturnType<typeof useFormProblem>;
}) {
    const t = useErpT();
    return (
        <section className="space-y-default" aria-labelledby={`${id}-lines-title`}>
            <div className="space-y-tight">
                <Heading level={2} id={`${id}-lines-title`}>{t('erp.invoices.form.linesTitle')}</Heading>
                <p className="text-sm text-content-muted">{t('erp.invoices.form.linesDesc', { currency })}</p>
            </div>
            <ol className="space-y-compact">
                {drafts.lines.map((line, i) => (
                    <LineFields
                        key={line.key}
                        id={id}
                        line={line}
                        lineNo={i + 1}
                        vat={vat}
                        currency={currency}
                        problemAt={problem.at}
                        onChange={(patch) => {
                            problem.clear();
                            drafts.change(line.key, patch);
                        }}
                        onRemove={drafts.lines.length > 1 ? () => { problem.clear(); drafts.remove(line.key); } : undefined}
                    />
                ))}
            </ol>
            <Button variant="secondary" size="sm" icon={<Plus />} onClick={drafts.add} disabled={drafts.lines.length >= LINES_MAX} id={`${id}-add-line`}>
                {t('erp.invoices.form.line')}
            </Button>
            <WithProblem problem={problem.at('total')}>
                <InvoiceTotals id={`${id}-totals`} sale={draftTotals(drafts.lines, vat)} currency={currency} />
            </WithProblem>
            <EuroTotals id={`${id}-euro`} lines={readableLines(drafts.lines, vat)} currency={currency} eurRate={eurRate} />
        </section>
    );
}
