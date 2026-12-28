// What the four load scripts of the project module share (Islestone module H8):
// the sign-in, the seeded records they ask about, and a request that counts only
// when its answer holds what it was asked for. Their limits are the budgets of
// the nightly latency run (`scripts/pm-perf/budgets.json`), which measures one
// person at a time: these ask whether they still hold with several.
import http from 'k6/http';
import { check } from 'k6';
import { textSummary } from '../vendor/k6-summary.js';
import { login } from './auth.js';
import { limitOf, targetOf, thresholdsFor } from './pm-target.js';

export const target = targetOf(__ENV);
const budgets = JSON.parse(open('../../../scripts/pm-perf/budgets.json'));

/** States a list on screen shows. */
export const OPEN_STATES = 'BACKLOG,UNSTARTED,STARTED';

/** The options of a script whose requests are the scenarios `ids` of the budget file. */
export function optionsFor(ids, moreThresholds = {}) {
    return {
        scenarios: {
            people: {
                executor: 'ramping-vus',
                startVUs: 0,
                stages: [
                    { duration: target.rampUp, target: target.vus },
                    { duration: target.duration, target: target.vus },
                    { duration: target.rampDown, target: 0 },
                ],
                gracefulRampDown: '30s',
                gracefulStop: '30s',
            },
        },
        thresholds: { ...thresholdsFor(budgets, target.shape, ids), ...moreThresholds },
        summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
    };
}

/** The limit of a time a script measures itself (`board-load`: the page and its columns). */
export const limit = (id) => limitOf(budgets, target.shape, id);

export const api = (path) => `${target.baseUrl}/api/t/${target.tenant}/pm${path}`;

/** A request's parameters: the session, and the tags its thresholds name. */
export function asked(data, id, headers = {}) {
    return {
        headers: { Cookie: data.cookie, Origin: target.baseUrl, 'Accept-Encoding': 'gzip', ...headers },
        tags: { endpoint: id },
    };
}

export function bodyOf(res) {
    try {
        return res.json();
    } catch (_e) {
        return null;
    }
}

/** Whether an answer is what was asked for. A signed-out or empty answer is quick, and no measurement. */
export function answers(res, id, status, holds) {
    const body = bodyOf(res);
    return check(res, { [`${id}: ${status}`]: (r) => r.status === status, [`${id}: its answer holds`]: () => body !== null && Boolean(holds(body)) }, { probe: id });
}

export const hasRows = (body) => Array.isArray(body.items) && body.items.length > 0;

/**
 * k6's `setup`: signs in once, so that no password check stands in the figures,
 * and finds the seeded records as a person's screens do. The session goes to
 * every VU: the seed has one account that signs in.
 */
export function openWorkspace() {
    if (!login(target)) throw new Error(`could not sign in at ${target.baseUrl}: is the ${target.shape} scale seed behind it (scripts/pm-seed-scale), with the seed's DATA_ENCRYPTION_KEY?`);
    const jar = http.cookieJar().cookiesForURL(`${target.baseUrl}/`);
    const cookie = Object.keys(jar)
        .filter((name) => name.includes('next-auth.session-token'))
        .map((name) => `${name}=${jar[name][0]}`)
        .join('; ');
    const data = { cookie };
    const read = (path) => {
        const res = http.get(api(path), asked(data, 'setup'));
        if (res.status !== 200) throw new Error(`GET ${path} answered ${res.status}: does MODULE_PREVIEW_PM_TENANTS name ${target.tenant}?`);
        return res.json();
    };
    const projects = read('/projects');
    // The seed's first two projects, as the latency run reads them: the board's and the one it writes in.
    const board = projects.find((p) => p.keyPrefix === 'AA');
    const own = projects.find((p) => p.keyPrefix === 'AB');
    if (!board || !own) throw new Error('the seeded projects AA and AB are missing');
    const states = (project) => read(`/teams/${project.teamId}/workflow-states`).map(({ id, category }) => ({ id, category }));
    const rowsOf = (answer, key) => (Array.isArray(answer) ? answer : answer.items || answer[key]);
    return {
        ...data,
        projectIds: projects.map((p) => p.id),
        board: { id: board.id, keyPrefix: board.keyPrefix, stateIds: states(board).map((s) => s.id) },
        own: {
            id: own.id,
            states: states(own),
            fieldId: rowsOf(read(`/projects/${own.id}/custom-fields`), 'fields').find((f) => f.name === 'Stage').id,
            itemIds: read(`/work-items?projectId=${own.id}&stateCategory=${OPEN_STATES}&order=manual&limit=100`).items.map((x) => x.id),
        },
        typeId: rowsOf(read('/work-item-types'), 'types')[0].id,
    };
}

/** k6's `handleSummary`: the text on screen, and the JSON that `scripts/k6-summary-gate.mjs` reads. */
export const summaryOf = (name) => (data) => ({
    stdout: textSummary(data, { indent: ' ', enableColors: true }),
    [`tests/load/results/${name}-summary.json`]: JSON.stringify(data, null, 2),
});
