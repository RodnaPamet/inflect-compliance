/**
 * Pure helpers for CRM's pipeline stage settings (Inflect Business P04.2c):
 * the wire shape the settings routes answer, and the orders and choices the
 * screen offers. No React, so each is unit-tested on its own.
 */

export type CrmStageKindValue = 'OPEN' | 'WON' | 'LOST';

export interface PipelineStage {
    id: string;
    name: string;
    kind: CrmStageKindValue;
    /** An open stage's place, from 1; null for Won and Lost. */
    position: number | null;
    /** ISO time, or null while the stage is live. */
    retiredAt: string | null;
}

export interface PipelineSettings {
    id: string;
    name: string;
    isDefault: boolean;
    /** The version every change names; a stale one is refused with 409. */
    version: number;
    /** Live stages in board order: open stages by position, then Won, then Lost. */
    stages: PipelineStage[];
    /** Retired open stages, newest first. */
    retiredStages: PipelineStage[];
}

/** A server view (dates as `Date`) as the routes answer it (dates as text). */
export function pipelineSettingsOf(view: {
    id: string;
    name: string;
    isDefault: boolean;
    version: number;
    stages: ReadonlyArray<{ id: string; name: string; kind: CrmStageKindValue; position: number | null; retiredAt: Date | string | null }>;
    retiredStages: ReadonlyArray<{ id: string; name: string; kind: CrmStageKindValue; position: number | null; retiredAt: Date | string | null }>;
}): PipelineSettings {
    const stage = (s: (typeof view.stages)[number]): PipelineStage => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        position: s.position,
        retiredAt: s.retiredAt === null ? null : typeof s.retiredAt === 'string' ? s.retiredAt : s.retiredAt.toISOString(),
    });
    return {
        id: view.id,
        name: view.name,
        isDefault: view.isDefault,
        version: view.version,
        stages: view.stages.map(stage),
        retiredStages: view.retiredStages.map(stage),
    };
}

/** The pipeline's live open stages, in order. */
export function openStagesOf(pipeline: PipelineSettings): PipelineStage[] {
    return pipeline.stages.filter((s) => s.kind === 'OPEN');
}

/** Its live outcomes, Won then Lost. */
export function outcomeStagesOf(pipeline: PipelineSettings): PipelineStage[] {
    return pipeline.stages.filter((s) => s.kind !== 'OPEN');
}

/**
 * The open stages' ids with `stageId` moved one place up (`-1`) or down
 * (`1`), or null when it cannot move that way (already first or last, or not
 * an open stage). The result names every open stage once, as the order route
 * requires.
 */
export function movedStageOrder(open: readonly PipelineStage[], stageId: string, delta: -1 | 1): string[] | null {
    const ids = open.map((s) => s.id);
    const from = ids.indexOf(stageId);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return null;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    return ids;
}

/**
 * Where a retired stage's deals go unless the manager chooses otherwise: the
 * open stage before it, else the one after it. Null when it is the only open
 * stage, which the server refuses to retire anyway.
 */
export function defaultRetireDestination(open: readonly PipelineStage[], stageId: string): string | null {
    const at = open.findIndex((s) => s.id === stageId);
    if (at < 0) return null;
    return open[at - 1]?.id ?? open[at + 1]?.id ?? null;
}

/** The pipeline with `next` in place of its old copy, the rest untouched. */
export function replacePipeline(list: readonly PipelineSettings[], next: PipelineSettings): PipelineSettings[] {
    const at = list.findIndex((p) => p.id === next.id);
    if (at < 0) return [...list, next];
    return list.map((p, i) => (i === at ? next : p));
}
