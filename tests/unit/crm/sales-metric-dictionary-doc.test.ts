/**
 * The sales metric dictionary's prose (`docs/inflect-business/sales-metrics.md`)
 * says what the code computes (Inflect Business P11.1): each figure's table
 * there is read and compared with `CRM_SALES_METRIC_DICTIONARY`, field by
 * field, so neither can change without the other.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    CRM_SALES_METRIC_DICTIONARY,
    CRM_SALES_METRIC_DICTIONARY_VERSION,
    CRM_SALES_METRIC_IDS,
    type CrmSalesMetricDefinition,
} from '@/lib/crm/sales-metrics';

const doc = fs.readFileSync(path.join(process.cwd(), 'docs/inflect-business/sales-metrics.md'), 'utf8');

/** The table rows under the heading naming one metric, up to the next heading. */
function tableOf(id: string): Map<string, string> {
    const sections = doc.split(/^## /m);
    const section = sections.find((s) => s.split('\n')[0].endsWith(`(\`${id}\`)`));
    if (!section) throw new Error(`no section for ${id}`);
    const rows = new Map<string, string>();
    for (const line of section.split('\n')) {
        const m = /^\| ([A-Z][a-z ]+) \| (.+) \|$/.exec(line);
        if (m && m[1] !== 'Field') rows.set(m[1], m[2]);
    }
    return rows;
}

const codes = (cell: string | undefined): string[] => (cell ?? '').split(',').map((c) => c.trim().replace(/^`|`$/g, ''));

function prose(d: CrmSalesMetricDefinition): Record<string, string[]> {
    return {
        Unit: [d.unit],
        Owner: [d.owner],
        Scope: [d.scope],
        'Time basis': [d.timeBasis],
        Denominator: [d.denominator ?? 'none'],
        Excludes: [...d.exclusions],
        Freshness: [d.freshness],
        'Per currency': [d.perCurrency ? 'yes' : 'no'],
        Cash: [d.cash],
        Amounts: [d.amounts],
        Reopening: [d.reopening],
        'Late events': [d.lateEvents],
        Records: [d.records],
        Filters: [...d.filters],
    };
}

describe('the sales metric dictionary’s prose', () => {
    it.each(CRM_SALES_METRIC_IDS)('says what the code defines for %s', (id) => {
        const rows = tableOf(id);
        const expected = prose(CRM_SALES_METRIC_DICTIONARY[id]);
        expect([...rows.keys()].sort()).toStrictEqual(Object.keys(expected).sort());
        for (const [field, values] of Object.entries(expected)) {
            expect({ field, values: codes(rows.get(field)) }).toStrictEqual({ field, values });
        }
    });

    it('names the dictionary version the code carries', () => {
        expect(/^Dictionary version: `(\d+)`/m.exec(doc)?.[1]).toBe(String(CRM_SALES_METRIC_DICTIONARY_VERSION));
    });

    it('has a section for no figure the code does not define', () => {
        const named = [...doc.matchAll(/^## .*\(`([a-z_]+)`\)$/gm)].map((m) => m[1]);
        expect(named.sort()).toStrictEqual([...CRM_SALES_METRIC_IDS].sort());
    });
});
