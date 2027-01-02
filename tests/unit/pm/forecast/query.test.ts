/**
 * The analytics reads' query strings (Islestone modules A22 and A23a): the
 * list's filters and the window beside each read's own parameters, the
 * forecast's without a window, and a parameter none of them knows refused.
 */
import { FlowQuerySchema, parseAnalyticsQuery, parseForecastQuery } from '@/app-layer/schemas/pm/analytics.schemas';

const params = (q: string) => new URLSearchParams(q);

describe("the forecast's query string", () => {
    it("reads the list's filters and the forecast's own choices", () => {
        expect(parseForecastQuery(params('projectId=p1&cf.f1=x&historyWeeks=26&share=75&basedOn=projects&historyProjectIds=p1,p2&order=due&limit=5'))).toEqual({
            projectId: 'p1',
            includeArchived: false,
            customFields: { f1: 'x' },
            historyWeeks: 26,
            share: 75,
            basedOn: 'projects',
            historyProjectIds: ['p1', 'p2'],
            record: true,
        });
        expect(parseForecastQuery(params(''))).toEqual({ includeArchived: false, customFields: {}, record: true });
        // A page of an earlier release does not name it, and shows the record: it is left out only when somebody says so.
        expect(parseForecastQuery(params('record=0'))).toMatchObject({ record: false });
        expect(parseForecastQuery(params('record=1'))).toMatchObject({ record: true });
    });
    it.each(['share=33', 'historyWeeks=13', 'basedOn=people', 'historyProjectIds=p1,', 'from=2026-01-01', 'to=2026-01-01', 'seed=7', 'record=yes'])('refuses %s', (q) => {
        expect(() => parseForecastQuery(params(q))).toThrow();
    });
});

describe("a measure's query string", () => {
    it('reads the window and its own parameters, and refuses one of neither', () => {
        const { filters, own } = parseAnalyticsQuery(params('teamId=t&from=2026-01-01&to=2026-02-01&burnUp=1'), FlowQuerySchema);
        expect(filters).toEqual({ teamId: 't', includeArchived: false, customFields: {}, from: '2026-01-01', to: '2026-02-01' });
        expect(own).toEqual({ burnUp: '1' });
        expect(() => parseAnalyticsQuery(params('teamId=t'), FlowQuerySchema)).toThrow();
        expect(() => parseAnalyticsQuery(params('from=2026-01-01&to=2026-02-01&share=50'), FlowQuerySchema)).toThrow();
    });
});
