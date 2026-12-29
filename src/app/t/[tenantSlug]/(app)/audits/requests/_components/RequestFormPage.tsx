'use client';

/**
 * CREATE OR EDIT AN EVIDENCE REQUEST, ON ITS OWN PAGE (#6039; Infleqt Audit
 * 4Uc, #6446; owner decisions 10 and 109-111).
 *
 * `/audits/requests/new` and `/audits/requests/:id/edit`, one form in
 * sections: the request (which audit, title, description, due date, checklist
 * item), its template files for the client (4Uf), the audit firm's fields
 * (4Ug), and its people (who asks, who is asked). Each page file draws the
 * header (its smart back link, its breadcrumbs) above this form.
 *
 * Template files are sent after the request is saved (decision 121). A new
 * request that is asked of the client with templates chosen is saved as a
 * draft first, its files attached, and only then opened, so nobody is told of
 * a request whose files are still on their way. A file that does not go
 * through is named, and the person is taken to the request's page, where the
 * same section offers it again.
 *
 * Creating offers two endings: **Save as draft** (nobody is told; only people
 * doing audit fieldwork see it) and **Request** (it goes to the people asked,
 * after the email question). Either returns to where the person started (the
 * `back` address, held to this workspace), unless "Add another after saving"
 * is ticked: then the audit and the people stay and the rest is cleared, for
 * entering a year's list quickly (decision 110). Editing saves the changed
 * fields and returns.
 *
 * The pickers keep the rules the server holds: at most five on each side, and
 * nobody on both. The caller is always a requester on a new request, so the
 * requester picker offers up to four more. Whether each person may stand on
 * their side is the server's question, and its answer is shown if it refuses.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { UserCombobox } from '@/components/ui/user-combobox';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { unwrapCappedList, type CappedList } from '@/lib/list-backfill-cap';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { useCurrentUserId, useTenantApiUrl } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';
import { checklistPromptText } from '@/app/t/[tenantSlug]/(app)/audits/_lib/checklist-prompt';

import { EmailChoiceModal } from './EmailChoiceModal';
import { ReleaseFields, type ReleaseValue } from './ReleaseFields';
import {
    NO_FIRM_FIELD_PICKS,
    RequestFormFirmFields,
    firmFieldsBody,
    type FirmFieldPicks,
} from './RequestFormFirmFields';
import { RequestFormTags } from './RequestTagsField';
import { RestrictionChoices } from './RequestRestrictions';
import { sharedRequestRow, useAuditRequestFeatures } from '@/components/evidence-requests/use-audit-request-features';
import {
    NO_RESTRICTIONS,
    REQUEST_RESTRICTIONS,
    type RequestRestrictions,
} from '@/lib/audit-evidence-requests/restrictions';
import type { FirmFieldDefinition } from '@/lib/audit-evidence-requests/firm-fields-shape';
import {
    NO_TEMPLATE_CHANGES,
    RequestFormTemplates,
    applyTemplateChanges,
    hasTemplateChanges,
    type TemplateChanges,
} from './RequestFormTemplates';
import { EVIDENCE_REQUESTS_ENDPOINT, MAX_PEOPLE_PER_SIDE, WHOLE_CHOICE, refusalOf, type EvidenceRequestRow } from './request-types';

interface AuditChoice {
    id: string;
    title: string;
    status: string;
    createdAt?: string;
}

/** The audits a new request may belong to: open ones, newest first. */
export function openAuditChoices(audits: readonly AuditChoice[]): AuditChoice[] {
    return audits
        .filter((a) => !isAuditReadOnly(a.status))
        .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

/**
 * Where the page returns to: the `back` address when it is a page of this
 * workspace, the request list otherwise. Never another site, another
 * workspace or a protocol-relative address. Exported for tests.
 */
export function safeBackHref(tenantSlug: string, back: string | null | undefined): string {
    const fallback = `/t/${tenantSlug}/audits/requests`;
    if (!back) return fallback;
    // The workspace's own prefix (spelled out, not as a page path).
    const prefix = '/t/' + tenantSlug + '/';
    if (!back.startsWith(prefix) || back.startsWith('//') || back.includes('\\') || /[\u0000-\u001f]/.test(back)) {
        return fallback;
    }
    return back;
}

/** The address of the form page, for a link to it. */
export function requestFormHref(
    tenantSlug: string,
    { requestId, auditId, back }: { requestId?: string; auditId?: string; back?: string },
): string {
    const base = requestId
        ? `/t/${tenantSlug}/audits/requests/${encodeURIComponent(requestId)}/edit`
        : `/t/${tenantSlug}/audits/requests/new`;
    const qs = new URLSearchParams();
    if (auditId) qs.set('audit', auditId);
    if (back) qs.set('back', back);
    const s = qs.toString();
    return s ? `${base}?${s}` : base;
}

interface FormState {
    title: string;
    description: string;
    dueDate: string;
    requesterIds: string[];
    requesteeIds: string[];
    /** Each side's primary (4Ui); '' or somebody no longer on the side reads as its first person. */
    primaryRequesterId: string;
    primaryRequesteeId: string;
    auditChecklistItemId: string;
    /** The audit firm's request fields (4Ug): a value id per slot, '' for none. */
    firmValues: FirmFieldPicks;
    /** Tags typed or picked for a new request (4Uh); an edit changes them on the request page. */
    tags: string[];
    /** A draft's release date (4Uj): the day it opens by itself; none while `on` is null. */
    release: ReleaseValue;
    /** The firm's restrictions on the client (4Ul); all off on a new request. */
    restrictions: RequestRestrictions;
}

const EMPTY: FormState = {
    title: '',
    description: '',
    dueDate: '',
    requesterIds: [],
    requesteeIds: [],
    primaryRequesterId: '',
    primaryRequesteeId: '',
    auditChecklistItemId: '',
    firmValues: NO_FIRM_FIELD_PICKS,
    tags: [],
    release: { on: null, notifyByEmail: true },
    restrictions: NO_RESTRICTIONS,
};

/**
 * What a save sends for the release date (4Uj): a new draft its chosen day;
 * an edited draft only a change (a new day, a new email choice, or none), so
 * saving an unrelated change leaves the schedule, and who made it, alone.
 * Exported for tests.
 */
export function releaseBody(
    form: ReleaseValue,
    existing: { status: string; release?: { on: string; notifyByEmail: boolean } | null } | null,
): { release?: { on: string; notifyByEmail: boolean } | null } {
    const chosen = form.on ? { on: form.on, notifyByEmail: form.notifyByEmail } : null;
    if (!existing) return chosen ? { release: chosen } : {};
    if (existing.status !== 'DRAFT') return {};
    const before = existing.release ?? null;
    if (!chosen) return before ? { release: null } : {};
    if (before && before.on === chosen.on && before.notifyByEmail === chosen.notifyByEmail) return {};
    return { release: chosen };
}

/**
 * What a save sends for the restrictions (4Ul): a new request the ones turned
 * on; an edited one only the switches that changed, so an unrelated save never
 * writes them. Nothing outside the audit edition. Exported for tests.
 */
export function restrictionsBody(
    form: RequestRestrictions,
    existing: { clientRestrictions?: { set: RequestRestrictions } } | null,
    offered: boolean,
): { restrictions?: Partial<RequestRestrictions> } {
    if (!offered) return {};
    if (!existing) {
        const on = REQUEST_RESTRICTIONS.filter((k) => form[k]);
        return on.length > 0 ? { restrictions: Object.fromEntries(on.map((k) => [k, true])) } : {};
    }
    const before = existing.clientRestrictions?.set;
    if (!before) return {};
    const changed = REQUEST_RESTRICTIONS.filter((k) => form[k] !== before[k]);
    return changed.length > 0 ? { restrictions: Object.fromEntries(changed.map((k) => [k, form[k]])) } : {};
}

/** The request's own values as the form holds them. */
function formOf(r: EvidenceRequestRow): FormState {
    return {
        title: r.title,
        description: r.description ?? '',
        dueDate: r.dueDate ? r.dueDate.slice(0, 10) : '',
        requesterIds: r.requesters.map((p) => p.id),
        requesteeIds: r.requestees.map((p) => p.id),
        primaryRequesterId: r.requesters.find((p) => p.primary)?.id ?? '',
        primaryRequesteeId: r.requestees.find((p) => p.primary)?.id ?? '',
        auditChecklistItemId: r.checklistItem?.id ?? '',
        firmValues: picksOf(r),
        tags: [],
        release: r.release ? { on: r.release.on, notifyByEmail: r.release.notifyByEmail } : { on: null, notifyByEmail: true },
        restrictions: r.clientRestrictions?.set ?? NO_RESTRICTIONS,
    };
}

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * What saving an edit sends (4UH): only what the person changed, measured
 * against the request the form was FILLED from (`filledFrom`), never the row
 * the page has read since. Measured against a newer row, a colleague's change
 * would look like this person undoing it: a restriction lifted, a release date
 * put back, a client's colleague removed. `expectedUpdatedAt` has the server
 * refuse the save when the request changed since. `offered` names what the form
 * showed: a side's primary moves by itself when its first person is taken off,
 * and a form that shows no primaries must not send that. Null when nothing
 * changed. Exported for tests.
 */
export function editBody(
    form: FormState,
    filledFrom: EvidenceRequestRow,
    firmFields: readonly FirmFieldDefinition[],
    offered: { restrictions: boolean; primaries: boolean },
): Record<string, unknown> | null {
    const before = formOf(filledFrom);
    const requesters = !sameIds(form.requesterIds, before.requesterIds);
    const requestees = !sameIds(form.requesteeIds, before.requesteeIds);
    const primaryRequester = offered.primaries ? effectivePrimary(form.primaryRequesterId, form.requesterIds) : null;
    const primaryRequestee = offered.primaries ? effectivePrimary(form.primaryRequesteeId, form.requesteeIds) : null;
    const firm = firmFieldsBody(firmFields, form.firmValues, before.firmValues);
    const changes: Record<string, unknown> = {
        ...(form.title.trim() !== before.title ? { title: form.title.trim() } : {}),
        ...(form.description.trim() !== before.description.trim() ? { description: form.description.trim() || null } : {}),
        ...(form.dueDate !== before.dueDate ? { dueDate: form.dueDate || null } : {}),
        ...(form.auditChecklistItemId !== before.auditChecklistItemId
            ? { auditChecklistItemId: form.auditChecklistItemId || null }
            : {}),
        ...(requesters ? { requesterIds: form.requesterIds } : {}),
        ...(requestees ? { requesteeIds: form.requesteeIds } : {}),
        ...(primaryRequester && primaryRequester !== effectivePrimary(before.primaryRequesterId, before.requesterIds)
            ? { primaryRequesterId: primaryRequester }
            : {}),
        ...(primaryRequestee && primaryRequestee !== effectivePrimary(before.primaryRequesteeId, before.requesteeIds)
            ? { primaryRequesteeId: primaryRequestee }
            : {}),
        ...(firm ? { firmFields: firm } : {}),
        ...releaseBody(form.release, filledFrom),
        ...restrictionsBody(form.restrictions, filledFrom, offered.restrictions),
    };
    return Object.keys(changes).length > 0 ? { ...changes, expectedUpdatedAt: filledFrom.updatedAt } : null;
}

/** A request's field values as the form holds them. */
function picksOf(r: EvidenceRequestRow): FirmFieldPicks {
    const picks = { ...NO_FIRM_FIELD_PICKS };
    for (const f of r.firmFields ?? []) picks[String(f.slot) as '1' | '2' | '3'] = f.value?.id ?? '';
    return picks;
}

/** What "Add another" keeps: the people and their primaries; everything about the request itself is cleared. */
export function nextRequestForm(previous: FormState): FormState {
    return {
        ...EMPTY,
        requesterIds: previous.requesterIds,
        requesteeIds: previous.requesteeIds,
        primaryRequesterId: previous.primaryRequesterId,
        primaryRequesteeId: previous.primaryRequesteeId,
    };
}

/** A side's primary as the form will send it (4Ui): the one chosen while on the side, else its first person. */
export function effectivePrimary(chosen: string, side: readonly string[]): string | null {
    return chosen && side.includes(chosen) ? chosen : (side[0] ?? null);
}

export function RequestFormPage({
    tenantSlug,
    requestId,
    initialAuditId,
    initialText,
    back,
}: {
    tenantSlug: string;
    /** Editing this request; absent, a new one is created. */
    requestId?: string;
    /** A new request's audit when the person started from one. */
    initialAuditId?: string;
    /** A new request's title and description when the page it started from knows what to ask for. */
    initialText?: { title: string; description: string };
    back?: string;
}) {
    const t = useTranslations('audits');
    const tTemplates = useTranslations('requestTemplates');
    const tc = useContentText();
    const apiUrl = useTenantApiUrl();
    const me = useCurrentUserId();
    const push = useGuardedPush();
    const router = useRouter();
    const toast = useToast();
    const editing = requestId !== undefined;
    const backHref = safeBackHref(tenantSlug, back);

    const existingQuery = useTenantSWR<EvidenceRequestRow>(
        editing ? `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}` : null,
    );
    // Tags, templates, primaries, the release date, firm fields and the
    // restrictions are the audit edition's only (decision 168): elsewhere the
    // form shows none, sends none and asks for none.
    const auditFeatures = useAuditRequestFeatures();
    const asShown = useCallback((row: EvidenceRequestRow) => (auditFeatures ? row : sharedRequestRow(row)), [auditFeatures]);
    const existing = useMemo(() => existingQuery.data && asShown(existingQuery.data), [existingQuery.data, asShown]);
    const auditsQuery = useTenantSWR<CappedList<AuditChoice> | AuditChoice[]>(editing ? null : CACHE_KEYS.audits.list());
    const auditOptions = useMemo<ComboboxOption[] | undefined>(() => {
        if (!auditsQuery.data) return undefined;
        return openAuditChoices(unwrapCappedList(auditsQuery.data)).map((a) => ({ value: a.id, label: a.title }));
    }, [auditsQuery.data]);

    const [auditId, setAuditId] = useState<string>(initialAuditId ?? '');
    const effectiveAuditId = editing ? (existing?.auditId ?? '') : auditId;
    const auditQuery = useTenantSWR<{ id: string; title: string; checklist?: Array<{ id: string; prompt: string }> }>(
        effectiveAuditId ? `/audits/${encodeURIComponent(effectiveAuditId)}` : null,
    );
    const checklistItems = useMemo(() => auditQuery.data?.checklist ?? [], [auditQuery.data]);

    const [form, setForm] = useState<FormState>(() => ({ ...EMPTY, ...initialText }));
    // The request the form was filled from: what a save is measured against (4UH).
    const [filledFrom, setFilledFrom] = useState<EvidenceRequestRow | null>(null);
    // The save was refused because somebody changed the request meanwhile.
    const [stale, setStale] = useState(false);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [askEmail, setAskEmail] = useState(false);
    const [addAnother, setAddAnother] = useState(false);
    const [templates, setTemplates] = useState<TemplateChanges>(NO_TEMPLATE_CHANGES);
    const [pickerKey, setPickerKey] = useState(0);
    const titleRef = useRef<HTMLInputElement>(null);

    const fill = useCallback((row: EvidenceRequestRow) => {
        setFilledFrom(row);
        setForm(formOf(row));
        setStale(false);
    }, []);

    /** The request as the server holds it now; null when it cannot be read. */
    async function readLatest(): Promise<EvidenceRequestRow | null> {
        try {
            const res = await fetch(apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId ?? '')}`));
            return res.ok ? asShown((await res.json()) as EvidenceRequestRow) : null;
        } catch {
            return null;
        }
    }

    async function loadLatest() {
        setError('');
        // Read here rather than through the cache, whose re-read answers with
        // the row it already had when the read fails.
        const latest = await readLatest();
        if (!latest) {
            setError(t('evidenceRequests.form.loadLatestFailed'));
            return;
        }
        fill(latest);
        void existingQuery.mutate(latest, { revalidate: false });
    }

    const update = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

    // The firm's named fields and their lists (4Ug); none outside an audit firm.
    const firmFieldsQuery = useTenantSWR<{ fields: FirmFieldDefinition[] }>(
        auditFeatures ? `${EVIDENCE_REQUESTS_ENDPOINT}/firm-fields` : null,
    );
    const firmFields = firmFieldsQuery.data?.fields ?? [];
    // Restrictions on the client (4Ul): an audit firm's client workspace only;
    // an edit shows them while the server says the caller may change them.
    const restrictionsOffered = editing ? filledFrom?.clientRestrictions?.editable === true : auditFeatures;
    const offered = { restrictions: restrictionsOffered, primaries: auditFeatures };

    // Fill the form from the request being edited. The page's cached copy can
    // be old, so a newer read replaces it while nothing was typed; once
    // something was, what was typed stays and the person is told at once.
    const untouched = editing && filledFrom !== null && editBody(form, filledFrom, firmFields, offered) === null;
    useEffect(() => {
        if (!existing || busy) return;
        if (filledFrom?.id !== existing.id) {
            fill(existing);
            return;
        }
        const newer = existing.updatedAt > filledFrom.updatedAt;
        const fuller = existing.updatedAt === filledFrom.updatedAt && !!existing.clientRestrictions && !filledFrom.clientRestrictions;
        if ((newer || fuller) && untouched) fill(existing);
        else if (newer) setStale(true);
    }, [existing, filledFrom, untouched, busy, fill]);

    const checklistOptions = useMemo<ComboboxOption[]>(
        () => [
            { value: '', label: t('evidenceRequests.form.none') },
            ...checklistItems.map((i) => ({ value: i.id, label: checklistPromptText(i.prompt, tc) })),
        ],
        [checklistItems, t, tc],
    );

    // On a new request the caller is a requester already; the picker holds the others.
    const otherRequesterCap = editing ? MAX_PEOPLE_PER_SIDE : MAX_PEOPLE_PER_SIDE - 1;
    const requesterPicks = editing ? form.requesterIds : form.requesterIds.filter((id) => id !== me);
    const allRequesters = editing ? form.requesterIds : [me, ...requesterPicks];
    const primaryRequester = effectivePrimary(form.primaryRequesterId, allRequesters);
    const primaryRequestee = effectivePrimary(form.primaryRequesteeId, form.requesteeIds);

    const canSave =
        form.title.trim().length > 0 && !busy && !!effectiveAuditId && (!editing || (!!filledFrom && form.requesterIds.length > 0));

    /** What creating a request sends. */
    function createBody(extra: Record<string, unknown>) {
        return {
            title: form.title.trim(),
            description: form.description.trim() || null,
            dueDate: form.dueDate || null,
            auditChecklistItemId: form.auditChecklistItemId || null,
            requesteeIds: form.requesteeIds,
            requesterIds: requesterPicks,
            ...(auditFeatures && primaryRequester ? { primaryRequesterId: primaryRequester } : {}),
            ...(auditFeatures && primaryRequestee ? { primaryRequesteeId: primaryRequestee } : {}),
            firmFields: firmFieldsBody(firmFields, form.firmValues, null),
            ...(form.tags.length > 0 ? { tags: form.tags } : {}),
            // A release date belongs to a draft (4Uj): never sent with "Request", which opens it now.
            ...(extra.open === true ? {} : releaseBody(form.release, null)),
            ...restrictionsBody(form.restrictions, null, restrictionsOffered),
            ...extra,
        };
    }

    async function send(extra: Record<string, unknown>) {
        setBusy(true);
        setError('');
        setStale(false);
        // Asked of the client with files to attach: save as a draft, attach, then open.
        const openAfterFiles = !editing && extra.open === true && templates.pending.length > 0;
        const createExtra = openAfterFiles ? { open: false } : extra;
        try {
            let row: { id: string; label: string };
            // An edit's saved request, kept as the page's own copy of it.
            let saved: EvidenceRequestRow | null = null;
            const changes = editing && filledFrom ? editBody(form, filledFrom, firmFields, offered) : null;
            if (editing && filledFrom && !changes) {
                // Nothing of the request changed; its files may have.
                row = filledFrom;
            } else {
                const res = editing
                    ? await fetch(apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}`), {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify(changes),
                      })
                    : await fetch(apiUrl(EVIDENCE_REQUESTS_ENDPOINT), {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify(createBody({ auditId: effectiveAuditId, ...createExtra })),
                      });
                setAskEmail(false);
                if (!res.ok) {
                    const refusal = await refusalOf(res, t('evidenceRequests.form.failed'));
                    if (refusal.reason !== 'EVIDENCE_REQUEST_CHANGED') {
                        setError(refusal.message);
                        return;
                    }
                    // Changed since, perhaps by this person's own save whose
                    // answer was lost: with nothing left to change, it is done.
                    const latest = await readLatest();
                    if (!latest || editBody(form, latest, firmFields, offered)) {
                        // What was typed stays; the person chooses when to load the newer request.
                        setStale(true);
                        return;
                    }
                    saved = latest;
                    row = latest;
                } else {
                    const answered = (await res.json()) as EvidenceRequestRow;
                    if (editing) saved = asShown(answered);
                    row = answered;
                }
            }
            const { failed, sending } = hasTemplateChanges(templates)
                ? await applyTemplateChanges(apiUrl, row.id, templates, existing?.templates ?? [])
                : { failed: [], sending: false };
            if (editing && filledFrom) {
                // So the request's page, and the next edit, start from what was saved.
                const current = saved ?? filledFrom;
                setFilledFrom(current);
                void existingQuery.mutate(current, { revalidate: hasTemplateChanges(templates) });
            }
            let openFailed = false;
            if (openAfterFiles) {
                const opened = await fetch(apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/open`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ requestIds: [row.id], notifyByEmail: extra.notifyByEmail === true }),
                }).catch(() => null);
                openFailed = !opened?.ok;
            }
            toast.success(editing ? t('evidenceRequests.form.updated') : t('evidenceRequests.form.created', { label: row.label }));
            if (sending) toast.info(tTemplates('sendingLarge'));
            setTemplates(NO_TEMPLATE_CHANGES);
            setPickerKey((k) => k + 1);
            if (failed.length > 0 || openFailed) {
                if (failed.length > 0) toast.error(tTemplates('formFailed', { names: failed.join(', ') }));
                if (openFailed) toast.error(tTemplates('openFailed', { label: row.label }));
                push(`/t/${tenantSlug}/audits/requests/${encodeURIComponent(row.id)}`);
                router.refresh();
                return;
            }
            if (!editing && addAnother) {
                setForm((f) => nextRequestForm(f));
                titleRef.current?.focus();
                router.refresh();
                return;
            }
            push(backHref);
            // After the push, so the page gone back to is read again: it may be one kept from before.
            router.refresh();
        } catch {
            setError(t('evidenceRequests.form.failed'));
            setAskEmail(false);
        } finally {
            setBusy(false);
        }
    }

    function submit(e: FormEvent) {
        e.preventDefault();
        if (!canSave) return;
        if (editing) void send({});
        else void send({ open: false });
    }

    function request() {
        if (!canSave) return;
        if (form.requesteeIds.length === 0) {
            setError(t('evidenceRequests.form.needRequestee'));
            return;
        }
        setAskEmail(true);
    }

    const lockedAudit = editing || !!initialAuditId;
    const editRefused = editing && existing && !existing.actions.edit;
    const notFound = editing && (existingQuery.error as { status?: number } | undefined)?.status === 404;

    return (
        <div className="space-y-section" id="evidence-request-form-page">
            {notFound || editRefused ? (
                <InlineNotice variant="warning" id="evidence-request-form-unavailable">
                    {notFound ? t('evidenceRequests.detail.notFound') : t('evidenceRequests.form.notEditable')}
                </InlineNotice>
            ) : (
                <form id="evidence-request-form" onSubmit={submit} className="space-y-section">
                    {/* `min-w-0`: a fieldset is as wide as its widest line, so one long name pushed the form off a phone. */}
                    <fieldset disabled={busy || (editing && !filledFrom)} className="m-0 min-w-0 space-y-section border-0 p-0">
                        <FormSection eyebrow={t('evidenceRequests.form.sectionRequest')} data-testid="evidence-request-form-request">
                            {lockedAudit ? (
                                <FormField label={t('evidenceRequests.form.labelAudit')}>
                                    <p className="text-sm text-content-default" id="evidence-request-audit-fixed">
                                        {existing?.auditTitle ?? auditQuery.data?.title ?? '…'}
                                    </p>
                                </FormField>
                            ) : auditOptions && auditOptions.length === 0 ? (
                                <InlineNotice variant="info" id="evidence-requests-new-no-audit">
                                    {t('evidenceRequests.chooseAudit.none')}
                                </InlineNotice>
                            ) : (
                                <FormField label={t('evidenceRequests.form.labelAudit')} required>
                                    <Combobox
                                        id="evidence-requests-new-audit"
                                        options={auditOptions}
                                        selected={auditOptions?.find((o) => o.value === auditId) ?? null}
                                        setSelected={(o) => {
                                            setAuditId(o?.value ?? '');
                                            update('auditChecklistItemId', '');
                                        }}
                                        placeholder={t('evidenceRequests.chooseAudit.placeholder')}
                                        matchTriggerWidth
                                        forceDropdown
                                        {...WHOLE_CHOICE}
                                        caret
                                    />
                                </FormField>
                            )}
                            <FormField label={t('evidenceRequests.form.labelTitle')} required>
                                <Input
                                    ref={titleRef}
                                    id="evidence-request-title"
                                    value={form.title}
                                    maxLength={200}
                                    placeholder={t('evidenceRequests.form.placeholderTitle')}
                                    onChange={(e) => update('title', e.target.value)}
                                    autoComplete="off"
                                    required
                                />
                            </FormField>
                            <FormField label={t('evidenceRequests.form.labelDescription')}>
                                <Textarea
                                    id="evidence-request-description"
                                    rows={5}
                                    maxLength={5000}
                                    value={form.description}
                                    placeholder={t('evidenceRequests.form.placeholderDescription')}
                                    onChange={(e) => update('description', e.target.value)}
                                />
                            </FormField>
                            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                                <FormField label={t('evidenceRequests.form.labelDue')}>
                                    <DatePicker
                                        id="evidence-request-due"
                                        value={parseYMD(form.dueDate)}
                                        onChange={(next) => update('dueDate', toYMD(next) ?? '')}
                                        clearable
                                    />
                                </FormField>
                                {checklistItems.length > 0 && (
                                    <FormField label={t('evidenceRequests.form.labelChecklistItem')}>
                                        <Combobox
                                            id="evidence-request-checklist-item"
                                            options={checklistOptions}
                                            selected={checklistOptions.find((o) => o.value === form.auditChecklistItemId) ?? null}
                                            setSelected={(o) => update('auditChecklistItemId', o?.value ?? '')}
                                            matchTriggerWidth
                                            forceDropdown
                                            buttonProps={{ className: 'w-full' }}
                                            caret
                                        />
                                    </FormField>
                                )}
                            </div>
                        </FormSection>

                        {auditFeatures && (
                            <RequestFormTemplates
                                existing={existing?.templates ?? []}
                                changes={templates}
                                onChange={setTemplates}
                                pickerKey={pickerKey}
                                onPicked={() => setPickerKey((k) => k + 1)}
                            />
                        )}

                        <RequestFormFirmFields
                            fields={firmFields}
                            picks={form.firmValues}
                            onChange={(next) => update('firmValues', next)}
                        />

                        {auditFeatures && !editing && (
                            <FormSection eyebrow={t('evidenceRequests.tags.formSection')} data-testid="evidence-request-form-tags">
                                <RequestFormTags labels={form.tags} onChange={(next) => update('tags', next)} />
                            </FormSection>
                        )}

                        {/* A release date (4Uj): for a new request saved as a draft, or a draft. */}
                        {auditFeatures && (!editing || existing?.status === 'DRAFT') && (
                            <FormSection eyebrow={t('evidenceRequests.release.formSection')} data-testid="evidence-request-form-release">
                                <ReleaseFields
                                    idPrefix="evidence-request-form-release"
                                    value={form.release}
                                    onChange={(next) => update('release', next)}
                                    hint={editing ? undefined : t('evidenceRequests.release.formHint')}
                                    clearable
                                />
                            </FormSection>
                        )}

                        {restrictionsOffered && (
                            <FormSection
                                eyebrow={t('evidenceRequests.restrictions.formSection')}
                                data-testid="evidence-request-form-restrictions"
                            >
                                <RestrictionChoices
                                    idPrefix="evidence-request-form-restrictions"
                                    value={form.restrictions}
                                    onChange={(next) => update('restrictions', next)}
                                />
                            </FormSection>
                        )}

                        <FormSection eyebrow={t('evidenceRequests.form.sectionPeople')} data-testid="evidence-request-form-people">
                            <FormField label={t('evidenceRequests.form.labelRequesters')} hint={t('evidenceRequests.form.requestersHint')}>
                                <UserCombobox
                                    id="evidence-request-requesters"
                                    tenantSlug={tenantSlug}
                                    multiple
                                    selectedIds={requesterPicks}
                                    placeholder={t('evidenceRequests.form.requestersPlaceholder')}
                                    maxSelected={otherRequesterCap}
                                    // Nobody stands on both sides; on a new request the caller is implied.
                                    filter={(m) => !form.requesteeIds.includes(m.id) && (editing || m.id !== me)}
                                    onChange={(ids) => update('requesterIds', ids)}
                                    forceDropdown
                                    matchTriggerWidth
                                />
                            </FormField>
                            <FormField label={t('evidenceRequests.form.labelRequestees')} hint={t('evidenceRequests.form.requesteesHint')}>
                                <UserCombobox
                                    id="evidence-request-requestees"
                                    tenantSlug={tenantSlug}
                                    // Only the people a request may be asked of: in an
                                    // audit firm's client workspace, its Clients (3d).
                                    audience="evidence-requestee"
                                    multiple
                                    selectedIds={form.requesteeIds}
                                    placeholder={t('evidenceRequests.form.requesteesPlaceholder')}
                                    maxSelected={MAX_PEOPLE_PER_SIDE}
                                    filter={(m) => !allRequesters.includes(m.id)}
                                    onChange={(ids) => update('requesteeIds', ids)}
                                    forceDropdown
                                    matchTriggerWidth
                                />
                            </FormField>
                            {/* Each side's primary (4Ui), once there is a choice to make. */}
                            {auditFeatures && allRequesters.length > 1 && (
                                <FormField label={t('evidenceRequests.form.labelPrimaryRequester')} hint={t('evidenceRequests.form.primaryHint')}>
                                    <UserCombobox
                                        id="evidence-request-primary-requester"
                                        tenantSlug={tenantSlug}
                                        selectedId={primaryRequester}
                                        filter={(m) => allRequesters.includes(m.id)}
                                        onChange={(id) => update('primaryRequesterId', id ?? '')}
                                        forceDropdown
                                        matchTriggerWidth
                                    />
                                </FormField>
                            )}
                            {auditFeatures && form.requesteeIds.length > 1 && (
                                <FormField label={t('evidenceRequests.form.labelPrimaryRequestee')} hint={t('evidenceRequests.form.primaryHint')}>
                                    <UserCombobox
                                        id="evidence-request-primary-requestee"
                                        tenantSlug={tenantSlug}
                                        audience="evidence-requestee"
                                        selectedId={primaryRequestee}
                                        filter={(m) => form.requesteeIds.includes(m.id)}
                                        onChange={(id) => update('primaryRequesteeId', id ?? '')}
                                        forceDropdown
                                        matchTriggerWidth
                                    />
                                </FormField>
                            )}
                        </FormSection>
                    </fieldset>

                    {/* Beside the buttons: the form is long, and a notice above it is off screen when Save is pressed. */}
                    {error && (
                        <InlineNotice variant="error" id="evidence-request-form-error">
                            {error}
                        </InlineNotice>
                    )}
                    {stale && (
                        <InlineNotice variant="warning" id="evidence-request-form-stale">
                            <p>{t('evidenceRequests.form.stale')}</p>
                            <Button type="button" variant="secondary" size="sm" className="mt-tight" onClick={() => void loadLatest()} id="evidence-request-form-load-latest">
                                {t('evidenceRequests.form.loadLatest')}
                            </Button>
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-default border-t border-border-subtle pt-default">
                        {!editing ? (
                            <label className="flex items-center gap-tight text-sm text-content-default" htmlFor="evidence-request-add-another">
                                <Checkbox
                                    id="evidence-request-add-another"
                                    checked={addAnother}
                                    onCheckedChange={(v) => setAddAnother(v === true)}
                                />
                                {t('evidenceRequests.form.addAnother')}
                            </label>
                        ) : (
                            <span />
                        )}
                        <div className="flex flex-wrap items-center gap-tight">
                            <Link href={backHref} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }))} id="evidence-request-cancel">
                                {t('evidenceRequests.form.cancel')}
                            </Link>
                            {!editing && (
                                <Button type="submit" variant="secondary" size="sm" disabled={!canSave} id="evidence-request-save-draft">
                                    {t('evidenceRequests.form.saveDraft')}
                                </Button>
                            )}
                            {/* One primary: Save when editing, Request when creating. */}
                            <Button
                                type={editing ? 'submit' : 'button'}
                                variant="primary"
                                size="sm"
                                // A new request with a release date is saved as a draft (4Uj).
                                disabled={!canSave || (!editing && !!form.release.on)}
                                onClick={editing ? undefined : request}
                                id={editing ? 'evidence-request-save' : 'evidence-request-request'}
                            >
                                {busy
                                    ? t('evidenceRequests.form.saving')
                                    : editing
                                      ? t('evidenceRequests.form.save')
                                      : t('evidenceRequests.form.request')}
                            </Button>
                        </div>
                    </div>
                </form>
            )}
            <EmailChoiceModal
                open={askEmail}
                count={1}
                busy={busy}
                onChoose={(notifyByEmail) => void send({ open: true, notifyByEmail })}
                onClose={() => setAskEmail(false)}
            />
        </div>
    );
}
