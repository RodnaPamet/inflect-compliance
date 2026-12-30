'use client';

/**
 * One line of the results, beside them (Infleqt Audit 7b-2): the book and the count,
 * what the auditor decides of the difference, everything that was recorded of it by
 * everybody, and its evidence. Another count of it is asked for here too.
 */
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { DecisionView, ResultEntry, ResultLine } from '@/app-layer/usecases/audit-inventory-count-results';
import { apiPost } from '@/lib/api-client';
import { wayOf, withoutSign } from '@/lib/audit-inventory/result-groups';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { ANSWER_MS, countPath, lineHref, useCountWords } from '../../_components/count-ui';
import { AttachEvidence, AttachmentList } from './Attachments';
import { DecisionForm } from './DecisionForm';
import { DifferenceSaid } from './ResultLines';
import type { ResultsAt } from './use-act';

function Decided({ decision, unit, left }: { decision: DecisionView; unit: string | null; /** What of the difference stays an error, for the decision that stands. */ left?: string | null }) {
    const { t, tData, moment, pieces } = useCountWords();
    const { about, explained, code, note, by, at } = decision;
    return (
        <div className="space-y-1 text-sm">
            <p className="text-content-emphasis">
                {t(`results.decision.${code}`)}
                {code !== 'ERROR' && `: ${t(about === explained ? 'results.explainedAll' : 'results.explainedPart', { quantity: pieces(withoutSign(explained), unit), all: pieces(withoutSign(about), unit) })}`}
            </p>
            {left && <p className="text-content-emphasis">{t('results.leftAsError', { said: left })}</p>}
            <p className="whitespace-pre-line text-content-default wrap-anywhere">{note}</p>
            <p className="text-xs text-content-muted">{t('results.decidedBy', { name: by.name ?? tData('someone'), at: moment(at), difference: `${pieces(about, unit)}, ${t(`results.way.${wayOf(about)}`)}` })}</p>
        </div>
    );
}

function Entry({ entry, unit, correctedBy }: { entry: ResultEntry; unit: string | null; correctedBy: ResultEntry | undefined }) {
    const words = useCountWords();
    const { t, tData, moment, pieces, decimal } = words;
    const { kind, quantity, counts } = entry;
    const by = correctedBy && { name: correctedBy.by.name ?? tData('someone'), at: moment(correctedBy.at) };
    /** Why it no longer counts. */
    const gone = !by ? t('results.replacedByCount') : correctedBy!.quantity === null ? t('results.correctedToNone', by) : t('results.correctedBy', { ...by, quantity: pieces(correctedBy!.quantity, unit) });
    const parts = [
        entry.typedAs && t('results.typedAs', { sum: entry.typedAs }),
        entry.notClients !== '0' && `${t('enter.detail.notClients')}: ${decimal(entry.notClients)}`,
        entry.damaged !== '0' && `${t('enter.detail.damaged')}: ${decimal(entry.damaged)}`,
        entry.cameIn !== '0' && `${t(`enter.detail.cameIn.${entry.countMoment}`)}: ${decimal(entry.cameIn)}`,
        entry.wentOut !== '0' && `${t(`enter.detail.wentOut.${entry.countMoment}`)}: ${decimal(entry.wentOut)}`,
        entry.spot,
        entry.remarkCode && t(`remark.${entry.remarkCode}`),
        entry.note,
        entry.fromPaper && t('enter.fromPaper'),
    ].filter((part): part is string => typeof part === 'string' && part !== '');
    return (
        <div className="space-y-1 text-sm">
            <p className={counts || quantity === null ? 'text-content-emphasis' : 'text-content-muted line-through'}>
                {t(`enter.recorded.${kind}`)}
                {quantity !== null && <span className="tabular-nums">: {pieces(quantity, unit)}</span>}
            </p>
            {quantity !== null && !counts && <p className="text-xs text-content-muted">{gone}</p>}
            {parts.length > 0 && <p className="text-content-default wrap-anywhere">{parts.join('. ')}</p>}
            <p className="text-xs text-content-muted">
                {t('place.recordedBy', { name: entry.by.name ?? tData('someone'), at: moment(entry.at) })}
                {kind !== 'ASKED_AGAIN' && kind !== 'WITHDRAWN' && `. ${t(entry.dayCorrected ? 'results.forDayCorrected' : 'results.forDay', { day: words.dayAnd(entry) })}`}
            </p>
        </div>
    );
}

export function LineSheet({ tenantSlug, line, currency, at, onClose, onAsked }: { tenantSlug: string; line: ResultLine; currency: string | null; at: ResultsAt; onClose: () => void; /** The line is among those to count again. */ onAsked: () => void }) {
    const words = useCountWords();
    const { t, pieces, money, cents } = words;
    const apiUrl = useTenantApiUrl();
    const { results } = at;
    const [touched, setTouched] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [deciding, setDeciding] = useState(false);
    const [asking, setAsking] = useState(false);
    const [askError, setAskError] = useState<string | null>(null);
    const sent = useRef<{ round: number; parts: number; key: string } | null>(null);
    const name = line.name ?? line.code ?? '';
    const last = line.decisions.at(-1);
    const earlier = line.decisions.slice(0, line.decision === 'STANDS' ? -1 : undefined).reverse();
    const left = line.error === null || line.error === '0' || last?.code === 'ERROR' ? null : [pieces(withoutSign(line.error), line.unit), line.errorValue && cents(withoutSign(line.errorValue), currency)].filter(Boolean).join(', ');
    /** What was typed stays on the screen whatever a colleague does to the line. */
    const writing = touched || (line.canDecide && (deciding || line.decision !== 'STANDS'));
    const mayAskAgain = results.can.record && (line.state === 'COUNTED' || line.state === 'NOT_COUNTED');
    const others = [...new Set(line.entries.filter(({ counts }) => counts).map(({ by }) => by.name ?? words.tData('someone')))].join(', ');

    async function askAgain() {
        const { round, parts } = line;
        if (sent.current?.round !== round || sent.current.parts !== parts) sent.current = { round, parts, key: crypto.randomUUID() };
        setAskError(null);
        try {
            await apiPost(apiUrl(`${countPath(results.count.id)}/entries`), { lineId: line.id, kind: 'ASKED_AGAIN', round, knownParts: parts, countedOn: results.count.countedOn, commandKey: sent.current.key }, undefined, { signal: AbortSignal.timeout(ANSWER_MS) });
            onAsked();
        } catch (err) {
            setAskError(words.refusal(err));
        }
        at.readAgain();
    }

    const facts: { label: string; value: string; note?: string | null }[] = [
        ...(line.bookQuantity === null ? [] : [{ label: t('lines.bookQuantity'), value: pieces(line.bookQuantity, line.unit) }]),
        ...(line.bookValue === null ? [] : [{ label: t('lines.bookValue'), value: money(line.bookValue, currency) }]),
        { label: t('results.counted'), value: line.state === 'COUNTED' ? pieces(line.counted!, line.unit) : t(`lineState.${line.state}`), note: line.notClients === '0' ? null : t('results.withoutNotClients', { quantity: pieces(line.notClients, line.unit) }) },
        ...(line.damaged === '0' ? [] : [{ label: t('results.damaged'), value: pieces(line.damaged, line.unit), note: t('results.damagedNote') }]),
        { label: words.field('warehouse'), value: words.place(line.place) },
        { label: t('lines.basis'), value: t(`basis.${line.basis}`), note: line.basis === 'FLOOR' && line.inList !== 'NO_LIST' ? t(`inList.${line.inList}`) : null },
        ...(line.projected === null || line.projected === '0' ? [] : [{ label: t('results.standsFor'), value: cents(line.projected, currency), note: line.basis === 'CERTAIN' ? t('results.standsForItself') : t(line.hits === 2 ? 'results.standsForTwoSteps' : 'results.standsForStep', { step: cents(results.draw?.interval ?? '0', currency) }) }]),
    ];
    return (
        <Sheet open onOpenChange={(next) => !next && (touched ? setLeaving(true) : onClose())} size="lg" title={name}>
            <Sheet.Header title={name} description={line.name && line.code ? line.code : undefined} />
            <Sheet.Body tabIndex={0} role="region" aria-label={name}>
                <div className="space-y-section" id="count-line">
                    <dl className="grid grid-cols-2 gap-default text-sm wrap-anywhere sm:grid-cols-3">
                        {facts.map(({ label, value, note }) => (
                            <div key={label} className="min-w-0">
                                <dt className="text-xs text-content-muted">{label}</dt>
                                <dd className="tabular-nums text-content-default">
                                    {value}
                                    {note && <span className="block text-xs text-content-muted">{note}</span>}
                                </dd>
                            </div>
                        ))}
                    </dl>

                    <section className="space-y-default" aria-labelledby="count-line-difference">
                        <Heading level={3} id="count-line-difference">
                            {t('results.difference')}
                        </Heading>
                        <p id="count-line-said">
                            <DifferenceSaid line={line} currency={currency} />
                        </p>
                        {line.state === 'NOT_COUNTED' && (
                            <InlineNotice variant="info" id="count-line-not-counted">
                                {t('results.notCountedText')}
                                {results.can.record && (
                                    <>
                                        {' '}
                                        <TextLink href={lineHref(tenantSlug, results.count.id, line.code ?? name)}>{t('results.checkOtherwise')}</TextLink>
                                    </>
                                )}
                            </InlineNotice>
                        )}
                        {last && line.decision === 'STANDS' && (
                            <ShadedRow id="count-line-decision">
                                <Decided decision={last} unit={line.unit} left={left} />
                            </ShadedRow>
                        )}
                        {last && line.decision === 'OUT_OF_DATE' && line.state !== 'TO_COUNT' && (
                            <InlineNotice variant="warning" id="count-line-decision-old">
                                {t('results.outOfDateText')}
                            </InlineNotice>
                        )}
                        {writing ? (
                            <DecisionForm line={line} at={at} onTouched={setTouched} onDecided={() => setDeciding(false)} />
                        ) : (
                            line.canDecide && (
                                <Button variant="secondary" size="sm" onClick={() => setDeciding(true)} id="count-decide-again">
                                    {t('results.decideAgain')}
                                </Button>
                            )
                        )}
                        {earlier.length > 0 && (
                            <div className="space-y-tight" id="count-line-earlier-decisions">
                                <Heading level={3} className="text-sm">
                                    {t('results.earlierDecisions')}
                                </Heading>
                                <ul className="space-y-tight">
                                    {earlier.map((decision) => (
                                        <ShadedRow as="li" key={decision.ordinal}>
                                            <Decided decision={decision} unit={line.unit} />
                                        </ShadedRow>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </section>

                    <section className="space-y-default" aria-labelledby="count-line-entries-heading">
                        <Heading level={3} id="count-line-entries-heading">
                            {t('results.recorded')}
                        </Heading>
                        {line.entries.length === 0 && <p className="text-sm text-content-muted">{t('results.nothingRecorded')}</p>}
                        <ul className="space-y-tight" id="count-line-entries">
                            {line.entries.map((entry, i) => (
                                <ShadedRow as="li" key={entry.id} className="space-y-tight">
                                    {line.round > 1 && entry.round !== line.entries[i - 1]?.round && <p className="text-xs font-medium text-content-muted">{t('results.round', { number: entry.round })}</p>}
                                    <Entry entry={entry} unit={line.unit} correctedBy={line.entries.find(({ replacesEntryId }) => replacesEntryId === entry.id)} />
                                    <AttachmentList at={at} attachments={results.attachments.filter(({ entryId, takenOff }) => entryId === entry.id && takenOff === null)} />
                                    {entry.quantity !== null && <AttachEvidence at={at} entryId={entry.id} id={`count-attach-${entry.ordinal}`} />}
                                </ShadedRow>
                            ))}
                        </ul>
                        {line.askedAgain && line.state === 'TO_COUNT' && (
                            <StatusBadge size="sm" variant="info">
                                {t('results.askedAgain')}
                            </StatusBadge>
                        )}
                        {askError && (
                            <InlineNotice variant="error" id="count-ask-again-error">
                                {askError}
                            </InlineNotice>
                        )}
                        {mayAskAgain && (
                            <Button variant="secondary" size="sm" onClick={() => setAsking(true)} id="count-ask-again">
                                {t('enter.askAgain')}
                            </Button>
                        )}
                    </section>
                </div>
                <ConfirmDialog
                    showModal={asking}
                    setShowModal={setAsking}
                    tone="warning"
                    title={t('enter.askAgainTitle', { name })}
                    description={[t('enter.askAgainText'), others && t('enter.stopsOthers', { names: others }), touched && t('results.askAgainDiscards')].filter(Boolean).join(' ')}
                    confirmLabel={t('enter.askAgain')}
                    cancelLabel={t('enter.cancel')}
                    onConfirm={askAgain}
                />
                <ConfirmDialog
                    showModal={leaving}
                    setShowModal={setLeaving}
                    tone="danger"
                    title={t('results.leaveTitle')}
                    description={t('results.leaveText')}
                    confirmLabel={t('results.leaveConfirm')}
                    cancelLabel={t('results.leaveCancel')}
                    onConfirm={async () => onClose()}
                />
            </Sheet.Body>
        </Sheet>
    );
}
