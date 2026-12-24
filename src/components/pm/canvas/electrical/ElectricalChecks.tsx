'use client';

/**
 * An electrical design canvas's checks (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/ElectricalChecks.tsx`, sub-phase 4.6c, same
 * licensor; its owner decisions 406 and 407; its `docs/electrical.md`,
 * "Checks"), in the side panel beside the canvas:
 *
 *   - the fixed notice (decision 407), heading the checks wherever they show;
 *   - the design basis: the drawing's temperatures and voltage drop limits,
 *     held on the canvas's document record, typed like the inspector's values
 *     and changed only while the person may edit the canvas;
 *   - each result, warnings first, worded "Within limits", "Warning" or "Not
 *     checked" (never by colour alone), with what it is about, its inputs,
 *     what it computed, its limit, what it lacks, its formula and the
 *     standard and edition it follows; "Show on the canvas" selects its
 *     shapes.
 *
 * The results come from `runElectricalChecks` (`src/lib/pm/electrical/checks/`),
 * computed by the editor on every change and never stored. No tldraw here.
 * SI units (decision 403).
 */
import { useFormatter, useTranslations } from 'next-intl';
import { useId } from 'react';

import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { CHECK_STATUSES, ELECTRICAL_CHECKS, type CheckStatus, type CheckValue, type ElectricalCheckResult } from '@/lib/pm/electrical/checks/catalogue';
import type { ElectricalChecksReport } from '@/lib/pm/electrical/checks/run';
import { terminalLabel } from '@/lib/pm/electrical/multi-line';
import { DESIGN_BASIS_FIELDS, type DesignBasis, type DesignBasisFieldName } from '@/lib/pm/electrical/spec';
import { Heading } from '@inflect/ui/components/ui/typography';

import { NumberValue } from './ElectricalFields';

export interface ElectricalChecksProps {
    report: ElectricalChecksReport | null;
    basis: DesignBasis;
    /** May the person change the canvas now (the design basis is the drawing's)? */
    editable: boolean;
    onBasisChange: (name: DesignBasisFieldName, value: number | undefined) => void;
    onShow: (shapeIds: string[]) => void;
}

const STATUS_CLASS: Record<CheckStatus, string> = {
    warning: 'bg-bg-warning text-content-warning',
    notChecked: 'bg-bg-subtle text-content-muted',
    withinLimits: 'bg-bg-success text-content-success',
};
const DESIGN_BASIS_NAMES = Object.keys(DESIGN_BASIS_FIELDS) as DesignBasisFieldName[];

export function ElectricalChecks({ report, basis, editable, onBasisChange, onShow }: ElectricalChecksProps) {
    const tChecks = useTranslations('modules.pm.electrical.checks');
    const tBasis = useTranslations('modules.pm.electrical.designBasis');
    const headingId = useId();
    const basisId = useId();
    return (
        <section aria-labelledby={headingId} className="space-y-default p-3" data-testid="electrical-checks">
            <Heading level={3} id={headingId}>
                {tChecks('heading')}
            </Heading>
            <p className="rounded-md border border-border-subtle bg-bg-subtle p-2 text-xs text-content-default" data-testid="electrical-checks-notice">
                {tChecks('notice')}
            </p>
            <section aria-labelledby={basisId} className="space-y-tight" data-testid="electrical-design-basis">
                <Heading level={3} as="h4" id={basisId}>
                    {tBasis('heading')}
                </Heading>
                <p className="text-xs text-content-muted">{tBasis('hint')}</p>
                {DESIGN_BASIS_NAMES.map((name) => (
                    <NumberValue
                        key={name}
                        id={`electrical-design-basis-${name}`}
                        label={tBasis(name)}
                        description={tBasis(`${name}Hint`)}
                        spec={DESIGN_BASIS_FIELDS[name]}
                        value={basis[name]}
                        editable={editable}
                        onCommit={(value) => onBasisChange(name, value)}
                    />
                ))}
            </section>
            {!report || report.results.length === 0 ? (
                <p className="text-xs text-content-muted">{tChecks('empty')}</p>
            ) : (
                <>
                    <p role="status" className="text-xs text-content-muted" data-testid="electrical-checks-counts">
                        {tChecks('counts', report.counts)}
                    </p>
                    {CHECK_STATUSES.map((status) => {
                        const results = report.results.filter((r) => r.status === status);
                        if (results.length === 0) return null;
                        return <ResultGroup key={status} status={status} results={results} report={report} onShow={onShow} />;
                    })}
                </>
            )}
        </section>
    );
}

function ResultGroup({ status, results, report, onShow }: { status: CheckStatus; results: ElectricalCheckResult[]; report: ElectricalChecksReport; onShow: (ids: string[]) => void }) {
    const tGroups = useTranslations('modules.pm.electrical.checks.groups');
    const headingId = useId();
    return (
        <section aria-labelledby={headingId} className="space-y-tight" data-testid={`electrical-checks-${status}`}>
            <Heading level={3} as="h4" id={headingId}>
                {tGroups(status)}
            </Heading>
            <ul className="space-y-tight">
                {results.map((result) => (
                    <ResultItem key={result.key} result={result} report={report} onShow={onShow} />
                ))}
            </ul>
        </section>
    );
}

function ResultItem({ result, report, onShow }: { result: ElectricalCheckResult; report: ElectricalChecksReport; onShow: (ids: string[]) => void }) {
    const tItem = useTranslations('modules.pm.electrical.checks');
    const tStatus = useTranslations('modules.pm.electrical.checks.status');
    const tCheck = useTranslations('modules.pm.electrical.checks.check');
    const tBasisWord = useTranslations('modules.pm.electrical.checks.basis');
    const tSymbol = useTranslations('modules.pm.electrical.symbols');
    const label = useValueLabel();
    const title = tCheck(`${result.check}.title`);
    const names = result.subjects.map((id) => {
        const name = report.names[id];
        if (!name) return id;
        const what = name.symbol === 'conductor' ? tItem('conductor') : tSymbol(name.symbol);
        return name.designation ? `${name.designation} (${what})` : what;
    });
    const explanation =
        result.reason && tCheck.has(`${result.check}.reason.${result.reason}`)
            ? tCheck(`${result.check}.reason.${result.reason}`)
            : tCheck.has(`${result.check}.explain`)
              ? tCheck(`${result.check}.explain`)
              : null;
    const basis = ELECTRICAL_CHECKS[result.check].basis;
    return (
        <ShadedRow as="li" padding="sm" className="space-y-1 text-xs" data-testid="electrical-check" data-check={result.check} data-status={result.status}>
            <div className="flex items-start justify-between gap-1">
                <span className="font-medium text-content-emphasis">{title}</span>
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_CLASS[result.status]}`}>{tStatus(result.status)}</span>
            </div>
            <p className="text-content-default">{tItem('about', { names: names.join(', ') })}</p>
            {result.terminalId && <p className="text-content-muted">{tItem('terminal', { terminal: terminalLabel(result.terminalId) })}</p>}
            {explanation && <p className="text-content-default">{explanation}</p>}
            <Values heading={tItem('inputs')} values={result.inputs} label={label} />
            <Values heading={tItem('computed')} values={result.figures} label={label} />
            <Values heading={tItem('limits')} values={result.limits} label={label} />
            {result.missing.length > 0 && <p className="text-content-default">{tItem('needs', { list: result.missing.map((m) => label(m)).join(', ') })}</p>}
            {tCheck.has(`${result.check}.formula`) && <p className="font-mono text-xs text-content-muted">{tCheck(`${result.check}.formula`)}</p>}
            <p className="text-content-muted">{basis.kind === 'standard' ? tBasisWord('standard', { reference: basis.reference }) : tBasisWord(basis.kind)}</p>
            <Button variant="secondary" size="sm" text={tItem('show')} aria-label={tItem('showLabel', { title })} onClick={() => onShow(result.subjects)} />
        </ShadedRow>
    );
}

/** A value's name in words: a symbol's or conductor's field, a design basis value, a computed figure, or a part the drawing lacks. */
function useValueLabel(): (name: string) => string {
    const tFields = useTranslations('modules.pm.electrical.fields');
    const tBasisName = useTranslations('modules.pm.electrical.designBasis');
    const tValues = useTranslations('modules.pm.electrical.checks.values');
    const tPart = useTranslations('modules.pm.electrical.checks.part');
    return (name) => {
        if (tFields.has(name)) return tFields(name);
        if (name in DESIGN_BASIS_FIELDS) return tBasisName(name);
        if (tValues.has(name)) return tValues(name);
        if (tPart.has(name)) return tPart(name);
        return name;
    };
}

function Values({ heading, values, label }: { heading: string; values: readonly CheckValue[]; label: (name: string) => string }) {
    const tUnits = useTranslations('modules.pm.electrical.units');
    const format = useFormatter();
    if (values.length === 0) return null;
    return (
        <div>
            <p className="text-content-muted">{heading}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-tight text-content-default">
            {values.map((v, i) => (
                <div key={`${v.name}-${i}`} className="contents">
                    <dt>{label(v.name)}</dt>
                    <dd className="text-right tabular-nums">
                        {typeof v.value === 'number' ? format.number(v.value, { maximumFractionDigits: 10 }) : String(v.value)}
                        {v.unit && v.unit !== 'count' && v.unit !== 'ratio' ? ` ${tUnits(v.unit)}` : ''}
                    </dd>
                </div>
            ))}
            </dl>
        </div>
    );
}
