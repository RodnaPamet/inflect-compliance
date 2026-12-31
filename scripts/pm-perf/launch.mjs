#!/usr/bin/env node
/**
 * A launch day in small: many people at once, in many workspaces, each doing what a person
 * does (Islestone module, `docs/pm/launch-checklist.md`, part 5).
 *
 *   node scripts/pm-perf/launch.mjs [--base-url URL] [--workspaces 50] [--people 200]
 *       [--minutes 5] [--arrive 300] [--think 10] [--enforce] [--out DIR]
 *
 * Against the BUILT app and the scale seed's shape `launch` (`npm run seed:pm-scale --
 * --shape launch`), whose slugs `MODULE_PREVIEW_PM_TENANTS` must name. People arrive over
 * `--arrive` seconds. Each signs in with an account of their own, opens My Work, keeps the
 * stream open that tells an open page of changes, and then takes a turn and looks at it,
 * again and again (`TURNS` in `launch-lib.mjs`), asking what a browser asks (`screens.mjs`).
 * When a colleague changes an item, every open page of that workspace reads it again, as the
 * module's pages do.
 *
 * Two hundred arrive over five minutes. A sign-in checks the password twice on purpose
 * (`src/lib/auth/passwords.ts`), close to half a second of a processor, so two hundred in one
 * minute take a processor and a half for themselves: `--arrive 60` shows that rush.
 *
 * The turns count from when everybody is there. Everything runs on one machine: the server,
 * its database and these people. So a slow figure here is an upper bound for a server
 * that does not carry the people too, and says nothing of the network.
 *
 * Exits 1 when the answers were not what was asked for, and with `--enforce` when they came
 * too late; 2 on a usage error.
 *
 * NEVER AT PRODUCTION: it writes, and it knows no account but the seed's.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';

import { changedItem, renderLaunch, rowsOf, seatOf, thinkMs, turnAt, verdictOf } from './launch-lib.mjs';
import { call, findWorld, openStream, PM_PERF_PASSWORD, runners, signIn } from './run.mjs';

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
/** A burst of changes is one read, as on the module's pages (`live-updates.tsx`). */
const GATHER_MS = 500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function usage(message) {
    process.stderr.write(`pm-launch: ${message}\n`);
    process.exit(2);
}

const busy = () => os.cpus().reduce((sum, { times: t }) => ({ idle: sum.idle + t.idle, all: sum.all + t.user + t.nice + t.sys + t.irq + t.idle }), { idle: 0, all: 0 });

/** One person: signs in, follows changes, and takes turns until `until()`. */
async function person(ctx, i) {
    const { base, think, workspaces, take, until, streams, worlds } = ctx;
    const seat = seatOf(i, workspaces);
    const slug = `pm-perf-launch-${seat.workspace}`;
    const api = (p) => `/api/t/${slug}/pm${p}`;
    let s;
    await take('sign-in', async () => {
        const started = performance.now();
        s = await signIn(base, `pm-perf+${slug}-${seat.member}@example.invalid`, PM_PERF_PASSWORD);
        return { ok: true, status: 200, ms: performance.now() - started };
    });
    if (!s) return;

    const heard = new Set();
    let gathering = null;
    const hear = (block) => {
        const id = changedItem(block);
        if (id === null) return false;
        heard.add(id);
        gathering ??= setTimeout(() => {
            gathering = null;
            const ids = [...heard].slice(0, 50);
            heard.clear();
            if (until()) return;
            void take('heard-change', async () => {
                const r = await call(s, 'GET', api(`/work-items/rows?ids=${ids.map(encodeURIComponent).join(',')}`));
                return { ok: r.status === 200, status: r.status, ms: r.ms };
            });
        }, GATHER_MS);
        // Never the block that is waited for: this one listens to all of them.
        return false;
    };
    const follow = async () => {
        const stream = await openStream(s, api('/change-notices'), () => {
            if (until()) return;
            streams.reopened += 1;
            void follow();
        });
        if (stream.status !== 200) {
            streams.refused += 1;
            return;
        }
        streams.open += 1;
        ctx.closers.push(stream.close);
        void stream.waitFor(hear, ctx.lastsMs);
    };
    await follow();

    // Each person works on items of their own, so that nobody edits what a colleague holds.
    const world = worlds.get(slug);
    const from = seat.member * 20;
    const mine = { ...world, items: [...world.items.slice(from), ...world.items.slice(0, from)] };
    // They arrive at a page of its own; from then on the pages open inside the app.
    await take('my-work', () => runners(s, mine, api, slug)['my-work']());
    const run = runners(s, mine, api, slug, { inside: true });
    for (let turn = i; !until(); turn += 1) {
        await sleep(thinkMs(think, Math.random()));
        if (until()) break;
        const id = turnAt(Math.random());
        await take(id, () => run[id](turn));
    }
}

async function main() {
    const { values: args } = parseArgs({
        options: {
            'base-url': { type: 'string', default: 'http://localhost:3000' },
            workspaces: { type: 'string', default: '50' },
            people: { type: 'string', default: '200' },
            minutes: { type: 'string', default: '5' },
            arrive: { type: 'string', default: '300' },
            think: { type: 'string', default: '10' },
            enforce: { type: 'boolean', default: false },
            out: { type: 'string', default: 'pm-perf-report' },
        },
        strict: true,
    });
    const [workspaces, people, minutes, arrive, think] = ['workspaces', 'people', 'minutes', 'arrive', 'think'].map((key) => {
        const n = Number(args[key]);
        if (!(n > 0)) usage(`--${key} must be a number above 0`);
        return n;
    });
    const base = args['base-url'].replace(/\/$/, '');
    if (!LOCAL.has(new URL(base).hostname)) usage(`refusing ${base}: this writes, so it runs against this machine alone`);

    // What there is to open, found once a workspace by its owner.
    const worlds = new Map();
    for (let n = 1; n <= workspaces; n++) {
        const slug = `pm-perf-launch-${n}`;
        const owner = await signIn(base, `pm-perf+${slug}-0@example.invalid`, PM_PERF_PASSWORD);
        worlds.set(slug, await findWorld(owner, (p) => `/api/t/${slug}/pm${p}`));
    }

    const samples = [];
    const streams = { open: 0, reopened: 0, refused: 0 };
    const started = performance.now();
    const everybodyAt = started + arrive * 1000;
    const endsAt = everybodyAt + minutes * 60_000;
    const until = () => performance.now() >= endsAt;
    const take = async (id, runner) => {
        const at = performance.now();
        const sample = await runner().catch((err) => ({ ok: false, status: 'error', ms: NaN, problem: String(err?.message ?? err).slice(0, 120) }));
        // The arrival counts for the sign-ins alone.
        if (id === 'sign-in' || at >= everybodyAt) samples.push({ id, ok: sample.ok, status: sample.status, ms: sample.ms, problem: sample.problem ?? null });
    };
    const ctx = { base, think, workspaces, take, until, streams, worlds, closers: [], lastsMs: endsAt - started + 60_000 };
    const startedAt = new Date().toISOString();
    let before = busy();
    setTimeout(() => (before = busy()), arrive * 1000).unref();
    await Promise.all(
        Array.from({ length: people }, async (_, i) => {
            await sleep((arrive * 1000 * i) / people);
            await person(ctx, i);
        }),
    );
    const after = busy();
    for (const close of ctx.closers) close();

    const rows = rowsOf(samples);
    const turns = samples.filter((s) => s.id !== 'sign-in' && s.id !== 'heard-change').length;
    const report = { people, workspaces, minutes, think, startedAt, streams, perSecond: Math.round((turns / (minutes * 60)) * 10) / 10, cpu: Math.round(100 * (1 - (after.idle - before.idle) / (after.all - before.all))), rows, verdict: verdictOf(rows, { streams }) };
    const markdown = renderLaunch(report);
    fs.mkdirSync(args.out, { recursive: true });
    fs.writeFileSync(path.join(args.out, 'pm-launch.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(args.out, 'pm-launch.md'), markdown);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
    process.stdout.write(`${markdown}\n`);
    process.exit(report.verdict.wrong.length > 0 || (args.enforce && report.verdict.slow.length > 0) ? 1 : 0);
}

main().catch((err) => {
    process.stderr.write(`pm-launch: ${err?.stack ?? err}\n`);
    process.exit(2);
});
