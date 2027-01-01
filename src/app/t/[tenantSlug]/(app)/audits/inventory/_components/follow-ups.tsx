'use client';

/**
 * Raise a finding or ask the client about exceptions of the inventory work (Infleqt
 * Audit 7f). The rows a table chose are raised as one finding, or as one draft request
 * that opens next so its people are named and it is sent. The proposed text is a
 * start: its title names the kind and how many, never an item, because the title is
 * read in lists; the items go in the description. The same act goes out with the same
 * key until something in it changes, so sending it again after a lost answer makes
 * nothing twice.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import type { FollowUpsView, FollowUpView, RaisedFollowUpView } from '@/app-layer/usecases/audit-inventory-follow-ups';
import { apiPost } from '@/lib/api-client';
import { FOLLOW_UP_TEXT_MAX, FOLLOW_UP_TITLE_MAX, FOLLOW_UPS_PER_ACT, RAISABLE_OUTCOMES, keyOf, type FollowUpKey, type FollowUpKind } from '@/lib/audit-inventory/follow-ups';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';

import { refusedBecause, wholeChoice } from '../../datasets/_components/dataset-ui';

export const FOLLOW_UPS_PATH = '/audits/inventory/follow-ups';
const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
const TYPES = ['OBSERVATION', 'NONCONFORMITY', 'OPPORTUNITY'] as const;
const REFUSALS = ['ALREADY_RAISED', 'NOT_AN_EXCEPTION', 'NAMED_TWICE', 'AUDIT_CLOSED', 'COUNT_SET_ASIDE', 'RUN_SET_ASIDE', 'CUTOFF_SET_ASIDE', 'CALCULATION_WAITS', 'COMMAND_KEY_REUSED', 'TITLE_NEEDED', 'NOT_IN_EDITION'];

/** What a table chose, as the act names it and as the description lists it. */
export type FollowUpAsk =
    | { source: 'COUNT_LINE'; countId: string; rows: Array<{ lineId: string; line: string }> }
    | { source: 'RESULT'; runId: string; rows: Array<{ outcome: string; rank: number; line: string }> }
    | { source: 'ITEM'; datasetId: string; rows: Array<{ code: string; line: string }> }
    | { source: 'LEDGER'; balanceId: string; rows: Array<{ line: string }> }
    | { source: 'CUTOFF'; testId: string; rows: Array<{ docNo: string; flow: string; bookedOn: string | null; line: string }> };

/** The key of what a follow-up names, as the server keys it. */
export function keyOfView(one: FollowUpView): FollowUpKey {
    switch (one.source) {
        case 'COUNT_LINE':
            return { source: 'COUNT_LINE', countId: one.countId!, lineId: one.lineId! };
        case 'RESULT':
            return { source: 'RESULT', runId: one.runId!, outcome: one.outcome!, rank: one.rank! };
        case 'ITEM':
            return { source: 'ITEM', datasetId: one.datasetId!, code: one.itemCode! };
        case 'LEDGER':
            return { source: 'LEDGER', balanceId: one.balanceId! };
        case 'CUTOFF':
            return { source: 'CUTOFF', testId: one.testId!, docNo: one.docNo!, flow: one.flow!, bookedOn: one.bookedOn };
    }
}

/** What the act sends for what was chosen: the exceptions by key, never their text. */
function exceptionsOf(ask: FollowUpAsk) {
    switch (ask.source) {
        case 'COUNT_LINE':
            return { source: ask.source, countId: ask.countId, lineIds: ask.rows.map(({ lineId }) => lineId) };
        case 'RESULT':
            return { source: ask.source, runId: ask.runId, rows: ask.rows.map(({ outcome, rank }) => ({ outcome, rank })) };
        case 'ITEM':
            return { source: ask.source, datasetId: ask.datasetId, codes: ask.rows.map(({ code }) => code) };
        case 'LEDGER':
            return { source: ask.source, balanceId: ask.balanceId };
        case 'CUTOFF':
            return { source: ask.source, testId: ask.testId, documents: ask.rows.map(({ docNo, flow, bookedOn }) => ({ docNo, flow, bookedOn })) };
    }
}

/** What of an audit was raised before, live only: a finding in the bin or a cancelled request holds nothing. */
export function useFollowUps(auditId: string | null) {
    const read = useTenantSWR<FollowUpsView>(auditId ? `${FOLLOW_UPS_PATH}?auditId=${encodeURIComponent(auditId)}` : null);
    const { data, mutate } = read;
    const byKey = useMemo(() => {
        const map = new Map<string, FollowUpView[]>();
        const items = new Map<string, FollowUpView[]>();
        for (const one of data?.followUps ?? []) {
            if (!one.live) continue;
            const key = keyOf(keyOfView(one));
            map.set(key, [...(map.get(key) ?? []), one]);
            // The same item can come back from a count, a calculation and the register.
            if (one.itemCode !== null) items.set(one.itemCode, [...(items.get(one.itemCode) ?? []), one]);
        }
        return { map, items };
    }, [data]);
    return useMemo(
        () => ({ of: (key: FollowUpKey) => byKey.map.get(keyOf(key)) ?? [], ofItem: (code: string) => byKey.items.get(code) ?? [], readAgain: () => void mutate(), truncated: data?.truncated ?? false }),
        [byKey, mutate, data],
    );
}
export type FollowUps = ReturnType<typeof useFollowUps>;

/** Under a row: the finding or the request it was raised in, each a link. */
export function RaisedMark({ raised }: { raised: readonly FollowUpView[] }) {
    const tMark = useTranslations('auditInventoryExceptionLinks');
    const tenantHref = useTenantHref();
    const finding = raised.find(({ kind }) => kind === 'FINDING');
    const request = raised.find(({ kind }) => kind === 'REQUEST');
    if (!finding && !request) return null;
    return (
        <span className="block text-xs text-content-muted">
            {finding && (
                <Link className="text-content-info underline underline-offset-2" href={tenantHref(`/findings?finding=${encodeURIComponent(finding.findingId!)}`)} onClick={(e) => e.stopPropagation()}>
                    {tMark('raised.FINDING')}
                </Link>
            )}
            {finding && request && ' · '}
            {request && (
                <Link className="text-content-info underline underline-offset-2" href={tenantHref(`/audits/requests/${encodeURIComponent(request.requestId!)}`)} onClick={(e) => e.stopPropagation()}>
                    {tMark('raised.REQUEST', { number: request.requestNumber ?? 0 })}
                </Link>
            )}
        </span>
    );
}

/**
 * The two batch acts of a results table. `pick` turns the chosen rows into what can
 * be raised of them with the kind in mind: a row raised before of that kind is left out.
 */
export function useFollowUpActions<Row>({ enabled, pick, onAsk }: { enabled: boolean; pick: (rows: Row[], kind: FollowUpKind) => FollowUpAsk | null; onAsk: (kind: FollowUpKind, ask: FollowUpAsk) => void }) {
    const tActs = useTranslations('auditInventoryExceptionLinks');
    const toast = useToast();
    return useMemo(() => {
        if (!enabled) return undefined;
        const act = (kind: FollowUpKind) => (chosen: Array<{ original: Row }>) => {
            const ask = pick(chosen.map(({ original }) => original), kind);
            if (ask === null || ask.rows.length === 0) {
                toast.error(tActs('nothingToRaise'));
                return;
            }
            if (ask.rows.length > FOLLOW_UPS_PER_ACT) {
                toast.error(tActs('tooMany', { most: FOLLOW_UPS_PER_ACT }));
                return;
            }
            onAsk(kind, ask);
        };
        return [
            { label: tActs('raiseFinding'), onClick: act('FINDING') },
            { label: tActs('askClient'), onClick: act('REQUEST') },
        ];
    }, [enabled, pick, onAsk, tActs, toast]);
}

const NOTHING = () => {};
/** What a calculation's table is given by a page whose viewer may raise. */
export interface RunRaise {
    runId: string;
    followUps: FollowUps;
    onAsk: (kind: FollowUpKind, ask: FollowUpAsk) => void;
}
const FOUND = new Set<string>(Object.values(RAISABLE_OUTCOMES).flat());

/** The batch acts of a calculation's table: only what it found is raised, and each once of a kind. */
export function useRunFollowUpActions<Row extends { outcome: string; rank: number }>(raise: RunRaise | undefined, lineOf: (row: Row) => string) {
    const pick = useCallback(
        (chosen: Row[], kind: FollowUpKind): FollowUpAsk | null =>
            raise
                ? {
                      source: 'RESULT',
                      runId: raise.runId,
                      rows: chosen
                          .filter((row) => FOUND.has(row.outcome) && !raise.followUps.of({ source: 'RESULT', runId: raise.runId, outcome: row.outcome, rank: row.rank }).some((one) => one.kind === kind))
                          .map((row) => ({ outcome: row.outcome, rank: row.rank, line: lineOf(row) })),
                  }
                : null,
        [raise, lineOf],
    );
    return useFollowUpActions<Row>({ enabled: raise !== undefined, pick, onAsk: raise?.onAsk ?? NOTHING });
}

export function RunRaisedMark({ raise, row }: { raise: RunRaise | undefined; row: { outcome: string; rank: number } }) {
    if (!raise) return null;
    return <RaisedMark raised={raise.followUps.of({ source: 'RESULT', runId: raise.runId, outcome: row.outcome, rank: row.rank })} />;
}

/** The page's half: the dialog and what its table is given. */
export function useRunFollowUps(auditId: string, runId: string, mayRaise: boolean) {
    const followUps = useFollowUps(auditId);
    const dialog = useFollowUpDialog();
    const raise = useMemo<RunRaise | undefined>(() => (mayRaise ? { runId, followUps, onAsk: dialog.ask } : undefined), [mayRaise, runId, followUps, dialog.ask]);
    return { raise, dialog, followUps };
}

/** A calculation's dialog, its title naming what was found and how many. */
export function RunFollowUpDialog({ at, outcomeWord }: { at: ReturnType<typeof useRunFollowUps>; outcomeWord: (outcome: string) => string }) {
    const tRun = useTranslations('auditInventoryExceptionLinks');
    const { open, close } = at.dialog;
    if (!open || open.ask.source !== 'RESULT') return null;
    const first = open.ask.rows[0];
    return <FollowUpDialog kind={open.kind} ask={open.ask} proposedTitle={tRun('proposed.RESULT', { outcome: first ? outcomeWord(first.outcome) : '', count: open.ask.rows.length })} onClose={close} onRaised={at.followUps.readAgain} />;
}

/** What the register's table is given by a page whose viewer may raise. */
export interface ItemRaise {
    datasetId: string;
    followUps: FollowUps;
    onAsk: (kind: FollowUpKind, ask: FollowUpAsk) => void;
}

/** The register's batch acts: an item that shows one of the register's looks, each once of a kind. */
export function useItemFollowUpActions<Row extends { code: string; looks: readonly string[] }>(raise: ItemRaise | undefined, lineOf: (row: Row) => string) {
    const pick = useCallback(
        (chosen: Row[], kind: FollowUpKind): FollowUpAsk | null =>
            raise
                ? {
                      source: 'ITEM',
                      datasetId: raise.datasetId,
                      rows: chosen
                          .filter((row) => row.looks.length > 0 && !raise.followUps.of({ source: 'ITEM', datasetId: raise.datasetId, code: row.code }).some((one) => one.kind === kind))
                          .map((row) => ({ code: row.code, line: lineOf(row) })),
                  }
                : null,
        [raise, lineOf],
    );
    return useFollowUpActions<Row>({ enabled: raise !== undefined, pick, onAsk: raise?.onAsk ?? NOTHING });
}

/** Under an item: whatever of this audit names it, from a count, a calculation or the register. */
export function ItemRaisedMark({ followUps, code }: { followUps: FollowUps | undefined; code: string }) {
    if (!followUps) return null;
    return <RaisedMark raised={followUps.ofItem(code)} />;
}

/** What a cut-off test's table of documents is given by a page whose viewer may raise. */
export interface CutoffRaise {
    testId: string;
    followUps: FollowUps;
    onAsk: (kind: FollowUpKind, ask: FollowUpAsk) => void;
}
type CutoffDocumentRow = { docNo: string; flow: string; bookedOn: string | null };
const cutoffKey = (testId: string, row: CutoffDocumentRow): FollowUpKey => ({ source: 'CUTOFF', testId, docNo: row.docNo, flow: row.flow, bookedOn: row.bookedOn });

/** The cut-off test's batch acts: a document whose last check is an error, each once of a kind. */
export function useCutoffFollowUpActions<Row extends CutoffDocumentRow>(raise: CutoffRaise | undefined, isError: (row: Row) => boolean, lineOf: (row: Row) => string) {
    const pick = useCallback(
        (chosen: Row[], kind: FollowUpKind): FollowUpAsk | null =>
            raise
                ? {
                      source: 'CUTOFF',
                      testId: raise.testId,
                      rows: chosen
                          .filter((row) => isError(row) && !raise.followUps.of(cutoffKey(raise.testId, row)).some((one) => one.kind === kind))
                          .map((row) => ({ docNo: row.docNo, flow: row.flow, bookedOn: row.bookedOn, line: lineOf(row) })),
                  }
                : null,
        [raise, isError, lineOf],
    );
    return useFollowUpActions<Row>({ enabled: raise !== undefined, pick, onAsk: raise?.onAsk ?? NOTHING });
}

export function CutoffRaisedMark({ raise, row }: { raise: CutoffRaise | undefined; row: CutoffDocumentRow }) {
    if (!raise) return null;
    return <RaisedMark raised={raise.followUps.of(cutoffKey(raise.testId, row))} />;
}

/**
 * The dialog of the register, the accounts or a cut-off test, its title naming what
 * was found and how many: never an item or a document.
 */
export function SourceFollowUpDialog({ dialog, followUps }: { dialog: ReturnType<typeof useFollowUpDialog>; followUps: FollowUps }) {
    const tSource = useTranslations('auditInventoryExceptionLinks');
    const { open, close } = dialog;
    if (!open || (open.ask.source !== 'ITEM' && open.ask.source !== 'LEDGER' && open.ask.source !== 'CUTOFF')) return null;
    return <FollowUpDialog kind={open.kind} ask={open.ask} proposedTitle={tSource(`proposed.${open.ask.source}`, { count: open.ask.rows.length })} onClose={close} onRaised={followUps.readAgain} />;
}

export function FollowUpDialog({ kind, ask, proposedTitle, onClose, onRaised }: { kind: FollowUpKind; ask: FollowUpAsk; proposedTitle: string; onClose: () => void; onRaised: () => void }) {
    const t = useTranslations('auditInventoryExceptionLinks');
    const tFinding = useTranslations('findings');
    const tc = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const router = useRouter();
    const toast = useToast();
    const lines = ask.rows.map(({ line }) => `- ${line}`).join('\n');
    const [title, setTitle] = useState(kind === 'FINDING' ? proposedTitle : t('request.proposedTitle', { count: ask.rows.length }));
    const [description, setDescription] = useState(kind === 'FINDING' ? lines : `${t('request.proposedText', { count: ask.rows.length })}\n\n${lines}`);
    // Chosen by the person every time: how serious it is is a judgement, not a default.
    const [severity, setSeverity] = useState<string | null>(null);
    const [type, setType] = useState<string>('OBSERVATION');
    const [missing, setMissing] = useState<ReadonlySet<'title' | 'severity'>>(new Set());
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);
    const severities = SEVERITIES.map((value) => ({ value, label: tFinding(`severityOptions.${value}`) }));
    const types = TYPES.map((value) => ({ value, label: tFinding(`typeOptions.${value}`) }));
    const chosenSeverity = severities.find(({ value }) => value === severity) ?? null;
    const chosenType = types.find(({ value }) => value === type) ?? null;

    async function save() {
        const lacks = new Set<'title' | 'severity'>([...(title.trim() === '' ? (['title'] as const) : []), ...(kind === 'FINDING' && severity === null ? (['severity'] as const) : [])]);
        setMissing(lacks);
        if (lacks.size > 0) return;
        const exceptions = exceptionsOf(ask);
        const asked = { ...exceptions, kind, title: title.trim(), description: description.trim(), ...(kind === 'FINDING' ? { severity, type } : { severity: null }) };
        const body = JSON.stringify(asked);
        if (sent.current?.body !== body) sent.current = { body, key: crypto.randomUUID() };
        setSaving(true);
        setError(null);
        try {
            const made = await apiPost<RaisedFollowUpView>(apiUrl(FOLLOW_UPS_PATH), { ...asked, commandKey: sent.current.key });
            onRaised();
            if (made.kind === 'REQUEST' && made.requestId) {
                // A draft: whom to ask and when are named on its own form, then it is sent.
                router.push(tenantHref(`/audits/requests/${encodeURIComponent(made.requestId)}/edit`));
                return;
            }
            toast.success(t('made.FINDING', { count: made.raised }));
            onClose();
        } catch (err) {
            const reason = refusedBecause(err)?.reason;
            setError(reason && REFUSALS.includes(reason) ? t(`refused.${reason}`) : t('refused.OTHER'));
            setSaving(false);
        }
    }

    const heading = t(`${kind === 'FINDING' ? 'finding' : 'request'}.title`);
    const intro = t(`${kind === 'FINDING' ? 'finding' : 'request'}.description`, { count: ask.rows.length });
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={heading} description={intro}>
            <Modal.Header title={heading} description={intro} />
            <Modal.Body>
                <div className="space-y-default" id="inventory-follow-up-form">
                    <FormField label={t('fields.title')} required description={kind === 'FINDING' ? t('fields.titleHint') : undefined} error={missing.has('title') ? t('need.title') : undefined}>
                        <Input id="inventory-follow-up-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={FOLLOW_UP_TITLE_MAX} />
                    </FormField>
                    {kind === 'FINDING' && (
                        <div className="grid gap-default md:grid-cols-2">
                            <FormField label={tFinding('severity')} required error={missing.has('severity') ? t('need.severity') : undefined}>
                                <Combobox id="inventory-follow-up-severity" options={severities} selected={chosenSeverity} setSelected={(option) => option && setSeverity(option.value)} matchTriggerWidth forceDropdown hideSearch {...wholeChoice(tFinding('severity'), chosenSeverity?.label)} caret />
                            </FormField>
                            <FormField label={tFinding('type')}>
                                <Combobox id="inventory-follow-up-type" options={types} selected={chosenType} setSelected={(option) => option && setType(option.value)} matchTriggerWidth forceDropdown hideSearch {...wholeChoice(tFinding('type'), chosenType?.label)} caret />
                            </FormField>
                        </div>
                    )}
                    <FormField label={t(kind === 'FINDING' ? 'fields.description' : 'fields.requestText')} description={t(kind === 'FINDING' ? 'fields.descriptionHint' : 'fields.requestTextHint')}>
                        <Textarea id="inventory-follow-up-description" value={description} onChange={(e) => setDescription(e.target.value)} rows={8} maxLength={FOLLOW_UP_TEXT_MAX} />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="inventory-follow-up-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {tc('cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="inventory-follow-up-save">
                        {t(kind === 'FINDING' ? 'finding.save' : 'request.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

/** Opens the dialog for what a table's batch act chose. */
export function useFollowUpDialog() {
    const [open, setOpen] = useState<{ kind: FollowUpKind; ask: FollowUpAsk } | null>(null);
    const ask = useCallback((kind: FollowUpKind, asked: FollowUpAsk) => setOpen({ kind, ask: asked }), []);
    const close = useCallback(() => setOpen(null), []);
    return { open, ask, close };
}
