// What the project module's load scripts may be pointed at, and how long an
// answer may take (Islestone module H8). Nothing of k6 is imported here, so
// `tests/unit/pm/load-scripts.test.ts` holds it in Node.
//
// ONE WORKSPACE, OF THE SCALE SEED. The scripts sign in as the owner that
// `scripts/pm-seed-scale` gives a throwaway password, in the workspace it fills,
// and take no other account: a deployment without that seed refuses them at the
// sign-in. And they ask no host but this machine's own unless it is named twice
// (`BASE_URL` and `PM_LOAD_HOST`), so that an address left in the environment
// starts nothing. Never name production: one of the four writes.

/** The seed's shapes that have a budget (`scripts/pm-perf/budgets.json`). */
export const SHAPES = ['10k', '100k'];

/** The seed's password for its one account that signs in (`scripts/pm-seed-scale/sign-in.ts`, held equal by the test). */
export const SEED_PASSWORD = 'pm-perf-disposable-2027'; // pragma: allowlist secret

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** An address's host. k6 has no `URL`; an address with an account, a path or a query is refused. */
function hostOf(baseUrl) {
    const m = /^https?:\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d+)?$/i.exec(baseUrl);
    if (!m) throw new Error(`BASE_URL must be http(s)://host[:port], not "${baseUrl}"`);
    return m[1].toLowerCase();
}

/** Where the load goes and how much of it, from the environment (`-e NAME=value`). */
export function targetOf(env) {
    const shape = env.PM_LOAD_SHAPE || '10k';
    if (!SHAPES.includes(shape)) throw new Error(`PM_LOAD_SHAPE must be one of ${SHAPES.join(', ')}`);
    const baseUrl = (env.BASE_URL || 'http://localhost:3006').replace(/\/+$/, '');
    const host = hostOf(baseUrl);
    if (!LOCAL_HOSTS.includes(host) && env.PM_LOAD_HOST !== host) {
        throw new Error(`refusing ${host}: a load on another machine names it in PM_LOAD_HOST too, and is never production`);
    }
    const tenant = `pm-perf-${shape}`;
    const pause = Number(env.THINK_SECONDS || '1');
    const vus = Number(env.VUS || '10');
    if (!Number.isInteger(vus) || vus < 1) throw new Error('VUS must be a whole number, 1 or more');
    if (!(pause >= 0)) throw new Error('THINK_SECONDS must be a number, 0 or more');
    return {
        shape,
        baseUrl,
        tenant,
        email: `pm-perf+${tenant}-0@example.invalid`,
        password: SEED_PASSWORD,
        vus,
        pause,
        duration: env.DURATION || '2m',
        rampUp: env.RAMP_UP || '15s',
        rampDown: env.RAMP_DOWN || '5s',
    };
}

/** The longest a scenario's 95th percentile may take, in ms: its budget and the budget file's own tolerance. */
export function limitOf(budgets, shape, id) {
    const p95 = budgets.scenarios[id] && budgets.scenarios[id].budgets[shape].p95;
    if (!(p95 > 0)) throw new Error(`budgets.json has no p95 for "${id}" at ${shape}`);
    return Math.round(p95 * (1 + budgets.tolerance));
}

/** k6's thresholds for requests tagged `endpoint:<id>` and checks tagged `probe:<id>`. */
export function thresholdsFor(budgets, shape, ids) {
    const thresholds = {};
    for (const id of ids) {
        thresholds[`http_req_duration{endpoint:${id}}`] = [`p(95)<${limitOf(budgets, shape, id)}`];
        thresholds[`http_req_failed{endpoint:${id}}`] = ['rate<0.01'];
        thresholds[`checks{probe:${id}}`] = ['rate>0.99'];
    }
    return thresholds;
}
