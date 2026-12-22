'use client';

/**
 * "Add widget" and a widget's settings (Islestone module A23d; Islestone's
 * `components/analytics/dashboard/WidgetPicker.tsx`, sub-phase 3.6d, same
 * licensor; its owner decisions 327 and 328): the type (when adding), an
 * optional title, the window (the last 4, 8, 12, 26 or 52 weeks, or a team's
 * current cycle), the type's own choices (bins, the burn-up's measure, the
 * forecast's history, share and basis) and the scope, set with the list's own
 * filter toolbar; the filters every analytics read sets aside are not offered.
 * "Start from a view" copies a saved view's filters once: the widget never
 * follows the view afterwards. Nothing is written here: the page sends the
 * whole widget list.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState, type FormEvent } from 'react';

import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { useSavedViews } from '@/components/pm/work-items/data/use-saved-views';
import { useMembers, useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { buildWorkItemFilterDefs } from '@/components/pm/work-items/filter-defs';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ToggleGroup } from '@/components/ui/toggle-group';
import {
    DASHBOARD_LIMITS,
    DASHBOARD_WIDGET_TYPES,
    scopeFromView,
    type DashboardWidgetData,
    type DashboardWidgetTypeName,
    type WidgetScope,
    type WidgetShape,
    type WidgetWindow,
} from '@/lib/pm/analytics/dashboard';
import { defaultWidgetShape, defaultWidgetSize } from '@/lib/pm/analytics/default-dashboard';
import { ANALYTICS_SET_ASIDE_FILTERS, ANALYTICS_WINDOW_WEEKS } from '@/lib/pm/analytics/types';

const SET_ASIDE: readonly string[] = ANALYTICS_SET_ASIDE_FILTERS;
const NO_SCOPE = {};
const DEFAULT = 'default';
const HISTORY_WEEKS = [4, 8, 12, 26] as const;
const SHARES = [25, 50, 75, 100] as const;

/** The scope editor: the list's filter toolbar over its own state, reporting each change. */
function ScopeEditor({ initial, onChange }: { initial: WidgetScope; onChange: (scope: WidgetScope) => void }) {
    const tFields = useTranslations('modules.pm.analytics.dashboards.picker');
    const tDefs = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const { members } = useMembers();
    const defs = useMemo(() => buildWorkItemFilterDefs(config, members, NO_SCOPE, (k, v) => tDefs(k, v)), [config, members, tDefs]);
    const offered = useMemo(() => defs.filters.filter((d) => !SET_ASIDE.includes(d.key) && !d.key.startsWith('cf.')), [defs]);
    const ctx = useFilterContext(defs.filters, defs.filterKeys, { syncUrl: false, initialState: initial.filters });
    const { setSearch } = ctx;
    useEffect(() => {
        if (initial.q) setSearch(initial.q);
        // Once, as the editor mounts with this scope.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
        <FilterProvider value={ctx}>
            <ScopeReporter onChange={onChange} />
            <FilterToolbar filters={offered} searchId="pm-widget-scope-search" searchPlaceholder={tFields('searchPlaceholder')} />
        </FilterProvider>
    );
}

function ScopeReporter({ onChange }: { onChange: (scope: WidgetScope) => void }) {
    const { state, search } = useFilters();
    useEffect(() => {
        const filters: Record<string, string[]> = {};
        for (const [key, values] of Object.entries(state)) if (values.length > 0 && !key.startsWith('cf.')) filters[key] = [...values];
        onChange(search.trim() ? { filters, q: search.trim() } : { filters });
    }, [state, search, onChange]);
    return null;
}

/** A forecast's choice: the server's default, or one of the values. */
function ForecastChoice<T extends string | number>({ label, value, values, name, onChange }: { label: string; value: T | undefined; values: readonly T[]; name: (value: T) => string; onChange: (value: T | undefined) => void }) {
    const tCheck = useTranslations('modules.pm.analytics.dashboards.picker');
    return (
        <FormField label={label}>
            <ToggleGroup
                ariaLabel={label}
                options={[{ value: DEFAULT, label: tCheck('serverDefault') }, ...values.map((v) => ({ value: String(v), label: name(v) }))]}
                selected={value === undefined ? DEFAULT : String(value)}
                selectAction={(chosen) => onChange(values.find((v) => String(v) === chosen))}
            />
        </FormField>
    );
}

export interface WidgetPickerProps {
    /** The widget being changed, or null to add one. */
    editing: DashboardWidgetData | null;
    onClose: () => void;
    /** Answers the sentence to show when the write is refused, or null when it saved. */
    onSave: (widget: DashboardWidgetData) => Promise<string | null>;
}

export function WidgetPicker({ editing, onClose, onSave }: WidgetPickerProps) {
    const t = useTranslations('modules.pm.analytics.dashboards.picker');
    const tTypes = useTranslations('modules.pm.analytics.dashboards.types');
    const tWindow = useTranslations('modules.pm.analytics.window');
    const tForecast = useTranslations('modules.pm.analytics.forecast.controls');
    const config = useWorkConfig();
    const { views } = useSavedViews(undefined);
    // An unreadable widget starts again from its own type's defaults.
    const [shape, setShape] = useState<WidgetShape>(() => editing?.shape ?? defaultWidgetShape(editing?.type ?? 'THROUGHPUT'));
    const [title, setTitle] = useState(editing?.title ?? '');
    const [scope, setScope] = useState<WidgetScope>(shape.config.scope);
    // A new key remounts the scope editor over the filters copied from a view.
    const [copied, setCopied] = useState({ key: 0, leftOut: 0 });
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const typeOptions: ComboboxOption[] = DASHBOARD_WIDGET_TYPES.map((x) => ({ value: x, label: tTypes(x) }));
    const teamsWithCycles = useMemo(() => {
        const ids = new Set(config.cycles.map((c) => c.teamId));
        return config.teams.filter((team) => ids.has(team.id));
    }, [config]);
    const teamOptions: ComboboxOption[] = teamsWithCycles.map((team) => ({ value: team.id, label: team.name }));
    const viewOptions: ComboboxOption[] = views.map((v) => ({ value: v.id, label: v.project ? `${v.name} (${v.project.keyPrefix})` : v.name }));
    const window = 'window' in shape.config ? shape.config.window : null;

    const chooseType = (next: DashboardWidgetTypeName) => {
        const fresh = defaultWidgetShape(next);
        // The window carries over to the new type, as the scope does.
        setShape({ ...fresh, config: { ...fresh.config, ...(window && 'window' in fresh.config ? { window } : {}) } } as WidgetShape);
    };
    const setConfig = (patch: Record<string, unknown>) => setShape((s) => ({ ...s, config: { ...s.config, ...patch } }) as WidgetShape);
    const setWindow = (next: WidgetWindow) => setConfig({ window: next });

    const startFromView = (id: string) => {
        const view = views.find((v) => v.id === id);
        if (!view) return;
        const from = scopeFromView(view.config);
        setScope(from.scope);
        setCopied((c) => ({ key: c.key + 1, leftOut: from.leftOut.length }));
    };

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setSaving(true);
        setError(null);
        const refusal = await onSave({
            id: editing?.id ?? `new-${Date.now().toString(36)}`,
            type: shape.type,
            title: title.trim() || null,
            shape: { ...shape, config: { ...shape.config, scope } } as WidgetShape,
            position: editing?.position ?? { x: 0, y: 0 },
            size: editing?.size ?? defaultWidgetSize(shape.type),
        });
        setSaving(false);
        if (refusal) setError(refusal);
        else onClose();
    };

    const heading = editing ? t('editTitle') : t('addTitle');
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!(typeof v === 'function' ? v(true) : v)) onClose();
            }}
            title={heading}
            onClose={onClose}
        >
            <Modal.Header title={heading} description={t('description')} />
            <Modal.Form onSubmit={submit}>
                <Modal.Body>
                    <div className="space-y-default" data-testid="pm-widget-picker">
                        {!editing && (
                            <FormField label={t('type')}>
                                <Combobox
                                    id="pm-widget-type-input"
                                    selected={typeOptions.find((o) => o.value === shape.type) ?? null}
                                    setSelected={(o) => o && chooseType(o.value as DashboardWidgetTypeName)}
                                    options={typeOptions}
                                    hideSearch
                                    caret
                                />
                            </FormField>
                        )}
                        <FormField label={t('titleLabel')} description={t('titleHint', { name: tTypes(shape.type) })}>
                            <Input id="pm-widget-title-input" value={title} maxLength={DASHBOARD_LIMITS.titleLength} placeholder={tTypes(shape.type)} onChange={(e) => setTitle(e.target.value)} />
                        </FormField>
                        {window && (
                            <FormField label={tWindow('label')}>
                                <div className="space-y-tight">
                                    <ToggleGroup
                                        ariaLabel={tWindow('label')}
                                        options={[
                                            ...ANALYTICS_WINDOW_WEEKS.map((w) => ({ value: String(w), label: tWindow('weeks', { weeks: w }) })),
                                            ...(teamsWithCycles.length > 0 ? [{ value: 'cycle', label: t('currentCycle') }] : []),
                                        ]}
                                        selected={window.kind === 'cycle' ? 'cycle' : String(window.weeks)}
                                        selectAction={(v) => {
                                            const weeks = ANALYTICS_WINDOW_WEEKS.find((w) => String(w) === v);
                                            if (weeks) setWindow({ kind: 'weeks', weeks });
                                            else if (window.kind !== 'cycle') setWindow({ kind: 'cycle', teamId: teamsWithCycles[0]!.id });
                                        }}
                                    />
                                    {window.kind === 'cycle' && (
                                        <Combobox
                                            id="pm-widget-cycle-team-input"
                                            selected={teamOptions.find((o) => o.value === window.teamId) ?? null}
                                            setSelected={(o) => o && setWindow({ kind: 'cycle', teamId: o.value })}
                                            options={teamOptions}
                                            caret
                                            buttonProps={{ 'aria-label': t('cycleTeam') }}
                                        />
                                    )}
                                </div>
                            </FormField>
                        )}
                        {shape.type === 'THROUGHPUT' && (
                            <FormField label={t('bin')}>
                                <ToggleGroup
                                    ariaLabel={t('bin')}
                                    options={[
                                        { value: 'week', label: t('binWeek') },
                                        { value: 'day', label: t('binDay') },
                                    ]}
                                    selected={shape.config.bin}
                                    selectAction={(v) => setConfig({ bin: v === 'day' ? 'day' : 'week' })}
                                />
                            </FormField>
                        )}
                        {shape.type === 'BURN_UP' && (
                            <FormField label={t('measure')}>
                                <ToggleGroup
                                    ariaLabel={t('measure')}
                                    options={(['items', 'points', 'hours'] as const).map((m) => ({ value: m, label: t(`measures.${m}`) }))}
                                    selected={shape.config.measure}
                                    selectAction={(v) => setConfig({ measure: v })}
                                />
                            </FormField>
                        )}
                        {shape.type === 'FORECAST' && (
                            <>
                                <ForecastChoice label={tForecast('window')} value={shape.config.historyWeeks} values={HISTORY_WEEKS} name={(w) => tForecast('weeks', { weeks: w })} onChange={(v) => setConfig({ historyWeeks: v })} />
                                <ForecastChoice label={tForecast('share')} value={shape.config.share} values={SHARES} name={(s) => tForecast('sharePercent', { share: s })} onChange={(v) => setConfig({ share: v })} />
                                <ForecastChoice label={tForecast('basedOn')} value={shape.config.basedOn} values={['projects', 'team', 'workspace'] as const} name={(b) => t(`basedOnOptions.${b}`)} onChange={(v) => setConfig({ basedOn: v })} />
                            </>
                        )}
                        <FormField label={t('scope')} description={t('scopeHint')}>
                            <div className="space-y-tight">
                                <ScopeEditor key={copied.key} initial={scope} onChange={setScope} />
                                {viewOptions.length > 0 && (
                                    <Combobox
                                        id="pm-widget-from-view-input"
                                        selected={null}
                                        setSelected={(o) => o && startFromView(o.value)}
                                        options={viewOptions}
                                        placeholder={t('fromView')}
                                        caret
                                        buttonProps={{ 'aria-label': t('fromView') }}
                                    />
                                )}
                                {copied.leftOut > 0 && (
                                    <p role="status" className="text-xs text-content-muted">
                                        {t('leftOut', { count: copied.leftOut })}
                                    </p>
                                )}
                            </div>
                        </FormField>
                        {error && (
                            <p role="alert" className="text-sm text-content-error">
                                {error}
                            </p>
                        )}
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button type="button" variant="secondary" onClick={onClose} text={t('cancel')} />
                        <Button type="submit" variant="primary" loading={saving} text={editing ? t('save') : t('add')} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
