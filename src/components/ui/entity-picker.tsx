'use client';

/**
 * PR-D — `<EntityPicker>` — drop-in replacement for the canonical
 * "paste an entity ID here" `<input>`.
 *
 * Several legacy link forms (task → entity link, vendor → entity
 * link, vendor → subprocessor) asked the operator to TYPE the
 * target entity's cuid by hand. Users never know their cuids,
 * forcing them to open a second tab + copy the URL fragment.
 * This primitive fetches the candidate set for the given
 * entity-type and surfaces it through the standard
 * `<Combobox>` — typeahead by name/code/title, no IDs to copy.
 *
 * Per-tenant fetch — the candidate API is `/api/t/{slug}/{type}`
 * with a tight `select` shape the server already exposes for the
 * list pages. The hook caches per-type per-tenant with SWR (using
 * an in-memory map; sessionStorage would over-cache stale data).
 *
 * The supported types cover the union of task-link and vendor-link
 * targets — every `TaskLinkEntityType` the generic API accepts (never a
 * module's own record: CRM's and ERP's are attached by their modules)
 * EXCEPT `FILE`,
 * which has no list endpoint (only `/files/{fileName}` by-name fetch and
 * a per-evidence download), so it is not offered as a link target:
 *
 *   • CONTROL                — code/annexId + name
 *   • RISK                   — key (RSK-N) + title
 *   • ASSET                  — name
 *   • EVIDENCE               — title
 *   • VENDOR                 — name
 *   • ISSUE                  — title (legacy task-compat alias)
 *   • POLICY                 — title
 *   • AUDIT_PACK             — name (fetched from /audits/packs)
 *   • INCIDENT               — reference (INC-N) + title
 *   • FRAMEWORK_REQUIREMENT  — code + title (per-framework fetch)
 *
 * Adding a new type is one branch in `ENTITY_TYPE_FETCHERS` —
 * the consumer surface (`<EntityPicker entityType="X">`) stays
 * stable.
 *
 * Failure-soft — a failed candidate fetch surfaces an empty
 * dropdown + an inline "load failed" message. The submit button
 * the picker's value drives stays clickable IF the caller wants
 * to fall back to a paste workflow (most don't), but the picker
 * itself never blocks the rest of the form.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { useContentText } from '@/lib/content-i18n/use-content-text';

// Combobox's `buttonProps` is typed against `ButtonProps`, which
// extends `React.ButtonHTMLAttributes<HTMLButtonElement>` via VariantProps
// rather than directly — so the React `data-*` attribute escape hatch
// doesn't propagate cleanly. The intersection below adds the testid slot
// without an untyped escape (preserves the project's no-explicit-any
// ratchet count).
type ComboboxButtonProps = ComponentProps<typeof Combobox>['buttonProps'] & {
    'data-testid'?: string;
};

export type EntityPickerKind =
    | 'CONTROL'
    | 'RISK'
    | 'ASSET'
    | 'EVIDENCE'
    | 'VENDOR'
    | 'ISSUE'
    | 'POLICY'
    | 'AUDIT_PACK'
    | 'INCIDENT'
    | 'FRAMEWORK_REQUIREMENT';

interface CandidateRow {
    id: string;
    /** The label as stored: what a search for the stored text matches. */
    label: string;
    /**
     * For a kind whose name can come from a catalogue (a control, risk, task,
     * policy or requirement installed from a template), the name alone and the
     * code before it, so the picker can show the name in the reader's
     * language (#5996) and keep the code as stored.
     */
    prefix?: string;
    text?: string;
}

export interface FetchedCandidate {
    id: string;
    [k: string]: unknown;
}

function rowsFromResponse(
    kind: EntityPickerKind,
    rows: ReadonlyArray<FetchedCandidate>,
    untitled: string,
): CandidateRow[] {
    switch (kind) {
        case 'CONTROL':
            return rows.map((r) => {
                const prefix = (r.code as string) || (r.annexId as string) || '';
                const name = (r.name as string) || untitled;
                return {
                    id: r.id,
                    label: prefix ? `${prefix}: ${name}` : name,
                    prefix,
                    text: name,
                };
            });
        case 'RISK':
            return rows.map((r) => {
                const key = (r.key as string) || '';
                const title = (r.title as string) || untitled;
                return {
                    id: r.id,
                    label: key ? `${key}: ${title}` : title,
                    prefix: key,
                    text: title,
                };
            });
        case 'ASSET':
            return rows.map((r) => ({
                id: r.id,
                label: (r.name as string) || untitled,
            }));
        case 'EVIDENCE':
            return rows.map((r) => ({
                id: r.id,
                label: (r.title as string) || untitled,
            }));
        case 'VENDOR':
            return rows.map((r) => ({
                id: r.id,
                label: (r.name as string) || untitled,
            }));
        case 'ISSUE':
        case 'POLICY':
            return rows.map((r) => {
                const title = (r.title as string) || untitled;
                return { id: r.id, label: title, text: title };
            });
        case 'AUDIT_PACK':
            return rows.map((r) => ({
                id: r.id,
                label: (r.name as string) || untitled,
            }));
        case 'INCIDENT':
            // `reference` is the tenant-scoped human key (INC-2026-001) —
            // same shape as RISK's `key: title`.
            return rows.map((r) => {
                const reference = (r.reference as string) || '';
                const title = (r.title as string) || untitled;
                return {
                    id: r.id,
                    label: reference ? `${reference}: ${title}` : title,
                };
            });
        case 'FRAMEWORK_REQUIREMENT':
            // FRAMEWORK_REQUIREMENT is the only type whose canonical
            // list lives behind a per-framework URL. The picker
            // shape stays the same; the consumer is expected to
            // pass `frameworkKey` in `extraQuery` so the URL builds
            // correctly. When the candidate set is empty the
            // dropdown is still usable — just empty.
            return rows.map((r) => {
                const code = (r.code as string) || '';
                const title = (r.title as string) || untitled;
                return {
                    id: r.id,
                    label: code ? `${code}: ${title}` : title,
                    prefix: code,
                    text: title,
                };
            });
        default:
            return rows.map((r) => ({ id: r.id, label: r.id }));
    }
}

/**
 * The parts of a framework tree node (`FrameworkTreeNode` in
 * `@/lib/framework-tree/types`) the picker reads, declared structurally so
 * this shared-UI file takes no import from the domain layer.
 */
export interface TreeNodeLike {
    id: string;
    kind: string;
    label: string;
    code?: string;
    title: string;
    children?: readonly TreeNodeLike[];
}

/**
 * Every `requirement` node of a framework tree, depth first, as picker
 * rows. Section nodes are synthesised groupings with no
 * `FrameworkRequirement` row, so they are never offered.
 */
export function requirementRowsOf(nodes: readonly TreeNodeLike[]): FetchedCandidate[] {
    const out: FetchedCandidate[] = [];
    const walk = (list: readonly TreeNodeLike[]) => {
        for (const n of list) {
            if (n.kind === 'requirement') {
                out.push({ id: n.id, code: n.code ?? n.label, title: n.title });
            }
            if (n.children?.length) walk(n.children);
        }
    };
    walk(nodes);
    return out;
}

/**
 * Per-type fetch routine. Resolves to the `FetchedCandidate` rows and
 * whether the load FAILED — a non-2xx (a refusal, a server error) or a
 * network failure — which is not the same as a type with no rows, and the
 * picker says so (#5309). Callers needn't know which API path is
 * involved — the picker hides that detail.
 */
async function fetchCandidates(
    tenantSlug: string,
    kind: EntityPickerKind,
    extraQuery?: Record<string, string>,
): Promise<{ rows: FetchedCandidate[]; failed: boolean }> {
    const base = `/api/t/${tenantSlug}`;
    const qs = extraQuery
        ? '?' +
          Object.entries(extraQuery)
              .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
              .join('&')
        : '';
    let url: string;
    switch (kind) {
        case 'CONTROL':
            url = `${base}/controls${qs}`;
            break;
        case 'RISK':
            url = `${base}/risks${qs}`;
            break;
        case 'ASSET':
            url = `${base}/assets${qs}`;
            break;
        case 'EVIDENCE':
            url = `${base}/evidence${qs}`;
            break;
        case 'VENDOR':
            url = `${base}/vendors${qs}`;
            break;
        case 'ISSUE':
            // `ISSUE` is the link-graph's name for a Task. The `/issues` API
            // was a parallel surface over the same `Task` rows and has been
            // retired, so the picker reads the canonical one. The entity-type
            // token stays `ISSUE` because it is persisted on existing
            // `EntityLink` rows — and `LINK_ENTITY_HREF.ISSUE` in the vendor
            // detail page already resolved to `/tasks/${id}`, so the picker
            // was the only half still pointing at the old path.
            url = `${base}/tasks${qs}`;
            break;
        case 'POLICY':
            url = `${base}/policies${qs}`;
            break;
        case 'AUDIT_PACK':
            // Audit packs live under the audits tree, not a top-level
            // `/audit-packs` route.
            url = `${base}/audits/packs${qs}`;
            break;
        case 'INCIDENT':
            // NOTE: `/issues` is a DEPRECATED compat route that forwards to
            // the Task usecases — it serves Tasks, not Incidents. INCIDENT
            // must resolve against the real `/incidents` endpoint, otherwise
            // the picker would offer Tasks and silently mint a TaskLink whose
            // entityType says INCIDENT but whose entityId is a Task.
            url = `${base}/incidents${qs}`;
            break;
        case 'FRAMEWORK_REQUIREMENT': {
            // The framework requirement list lives behind
            // `/frameworks/{frameworkKey}/tree` today; a single
            // global "all requirements" endpoint doesn't exist.
            // The consumer must pass `frameworkKey` in extraQuery.
            const frameworkKey = extraQuery?.frameworkKey;
            if (!frameworkKey) return { rows: [], failed: false };
            url = `${base}/frameworks/${frameworkKey}/tree`;
            break;
        }
        default:
            return { rows: [], failed: false };
    }
    try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) return { rows: [], failed: true };
        const json = await res.json();
        // Tenant list APIs return `{ rows }`. The framework tree returns a
        // `FrameworkTreePayload` (`{ framework, nodes, totals }`) with the
        // requirements nested in `nodes`. This read a top-level
        // `requirements` the route never sends, so the list was always
        // empty (#5129).
        if (kind === 'FRAMEWORK_REQUIREMENT') {
            return {
                rows: json && Array.isArray(json.nodes)
                    ? requirementRowsOf(json.nodes as TreeNodeLike[])
                    : [],
                failed: false,
            };
        }
        if (Array.isArray(json)) return { rows: json as FetchedCandidate[], failed: false };
        if (json && Array.isArray(json.rows)) {
            return { rows: json.rows as FetchedCandidate[], failed: false };
        }
        return { rows: [], failed: false };
    } catch {
        return { rows: [], failed: true };
    }
}

/**
 * The label the picker would show for ONE entity, or `null` when it cannot
 * be resolved (the fetch failed, the id is not in the candidate set, or the
 * type needs an `extraQuery` the caller does not have).
 *
 * For a caller that holds an id without the picker's selection — the task
 * form's preset link, staged by the page it was opened from — so it can
 * show the record's name instead of its id.
 */
export async function fetchEntityLabel(
    tenantSlug: string,
    kind: EntityPickerKind,
    entityId: string,
    untitled: string,
    extraQuery?: Record<string, string>,
): Promise<string | null> {
    const { rows } = await fetchCandidates(tenantSlug, kind, extraQuery);
    return (
        rowsFromResponse(kind, rows, untitled).find((r) => r.id === entityId)
            ?.label ?? null
    );
}

export interface EntityPickerProps {
    /** Tenant slug — needed for the API URL. */
    tenantSlug: string;
    /** Which entity type the picker should fetch + render. */
    entityType: EntityPickerKind;
    /**
     * Currently-selected entity id, or empty string when nothing
     * is selected. The empty-string convention matches the legacy
     * `<input>` shape — callers don't have to change their state
     * type.
     */
    value: string;
    /**
     * Fires on selection. `''` when the user clears the picker. `label` is
     * the picked option's display text, for a caller that lists the
     * selection afterwards (it should show the name, not the id).
     */
    onChange: (entityId: string, label?: string) => void;
    /** Stable id for the trigger (used by tests + a11y). */
    id?: string;
    /** Stable testid prefix. Defaults to "entity-picker". */
    testId?: string;
    /** Placeholder copy. */
    placeholder?: string;
    /** Optional class applied to the trigger button wrapper. */
    className?: string;
    /**
     * Extra query string for the candidate fetch — used by
     * `FRAMEWORK_REQUIREMENT` to pass `frameworkKey`.
     */
    extraQuery?: Record<string, string>;
}

export function EntityPicker({
    tenantSlug,
    entityType,
    value,
    onChange,
    id,
    testId = 'entity-picker',
    placeholder: placeholderProp,
    className,
    extraQuery,
}: EntityPickerProps) {
    const t = useTranslations('common');
    const placeholder = placeholderProp ?? t('ui.select');
    // The kind's plural in the reader's language — never the enum with an
    // "s" on the end ("policys") or an English noun in a Bulgarian sentence.
    const entityWord = t(`ui.entityPlural.${entityType}`);
    const [candidates, setCandidates] = useState<CandidateRow[]>([]);
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState(false);
    const extraKey = useMemo(
        () => (extraQuery ? JSON.stringify(extraQuery) : ''),
        [extraQuery],
    );

    // Fetch candidates whenever the tenant / type / extra-query
    // changes. The picker is a sibling of the entity-type Combobox
    // on every consumer site; flipping the type re-fetches the
    // candidate set automatically.
    useEffect(() => {
        let cancelled = false;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setLoading(true);
        setFailed(false);
        void fetchCandidates(
            tenantSlug,
            entityType,
            extraQuery,
        )
            .then(({ rows, failed: loadFailed }) => {
                if (cancelled) return;
                setCandidates(rowsFromResponse(entityType, rows, t('ui.untitled')));
                setFailed(loadFailed);
            })
            .finally(() => {
                if (cancelled) return;
                setLoading(false);
            });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tenantSlug, entityType, extraKey]);

    const tc = useContentText();
    const options: ComboboxOption[] = useMemo(
        () =>
            candidates.map((c) =>
                c.text === undefined
                    ? { value: c.id, label: c.label }
                    : {
                          value: c.id,
                          label: c.prefix ? `${c.prefix}: ${tc(c.text)}` : tc(c.text),
                          keywords: [c.label],
                      },
            ),
        [candidates, tc],
    );

    return (
        <Combobox
            id={id}
            options={options}
            selected={options.find((o) => o.value === value) ?? null}
            setSelected={(opt) =>
                onChange(
                    opt?.value ?? '',
                    typeof opt?.label === 'string' ? opt.label : undefined,
                )
            }
            placeholder={
                loading
                    ? t('ui.loading')
                    : failed
                      ? t('ui.entitiesLoadFailed', { entity: entityWord })
                      : options.length === 0
                        ? t('ui.noEntitiesAvailable', { entity: entityWord })
                        : placeholder
            }
            emptyState={t('ui.noEntitiesMatch', { entity: entityWord })}
            matchTriggerWidth
            // Combobox doesn't accept `data-testid` directly — the
            // testid lands on the trigger button via `buttonProps`.
            // The local intersection type at the top of the file
            // widens `buttonProps` to accept `data-testid` without
            // an untyped escape.
            buttonProps={{
                className,
                'data-testid': testId,
            } as ComboboxButtonProps}
        />
    );
}
