/** What a person has to state for the activity report, grouped under the total it belongs to (Inflect Business P35.1). Pure. */
import type { ActivityForm, ActivityRow } from '@/lib/erp/activity-report/form-2026';
import type { ActivityColumn, ActivityFigure } from '@/lib/erp/activity-report/worksheet';

export interface ActivityGroup {
    readonly parent: ActivityFigure;
    readonly rows: readonly ActivityRow[];
    /** The rows add up to the total. The others are each a part of it and need not be stated. */
    readonly adds: boolean;
}

/** Only totals that are not zero: nothing is asked about what the company does not have. */
export function activityGroups(form: ActivityForm, figures: readonly ActivityFigure[]): ActivityGroup[] {
    const at = new Map(figures.map((f) => [f.code, f]));
    const rules = new Map(form.rows.map((r) => [r.code, r.rule]));
    // A part of a part is asked beside it: both are bounded by the total the statements give.
    const totalOf = (code: string): string => {
        const rule = rules.get(code);
        return rule?.by === 'WITHIN' ? totalOf(rule.within) : code;
    };
    const groups = new Map<string, { parent: ActivityFigure; rows: ActivityRow[]; adds: boolean }>();
    for (const r of form.rows) {
        if (r.rule.by !== 'SHARE' && r.rule.by !== 'WITHIN') continue;
        const adds = r.rule.by === 'SHARE';
        const parent = at.get(r.rule.by === 'SHARE' ? r.rule.splits : totalOf(r.rule.within));
        if (!parent || (parent.now === '0' && parent.before === '0')) continue;
        const id = `${parent.code}:${adds}`;
        const group = groups.get(id);
        if (group) group.rows.push(r);
        else groups.set(id, { parent, rows: [r], adds });
    }
    return [...groups.values()];
}

/** What of a total nobody stated yet, in whole thousands. */
export function groupLeft(group: ActivityGroup, column: ActivityColumn, stated: (code: string) => string | null): string {
    return group.rows.reduce((left, r) => left - BigInt(stated(r.code) ?? '0'), BigInt(group.parent[column])).toString();
}
