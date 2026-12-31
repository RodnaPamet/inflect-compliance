// k6: a project's board, opened by several people at once (Islestone module H8).
//
//   k6 run tests/load/pm-board.js
//
// Each turn opens the board as a browser does: the page, then the first cards of
// every column in one request. `pm_board_load` is what the person waits for, from
// the page's request to the columns. Needs the scale seed: tests/load/README.md,
// "The project module".
import http from 'k6/http';
import { sleep } from 'k6';
import { Trend } from 'k6/metrics';
import { answers, api, asked, limit, openWorkspace, optionsFor, summaryOf, target } from './lib/pm.js';

const boardLoad = new Trend('pm_board_load', true);

export const options = optionsFor(['board-load'], {
    pm_board_load: [`p(95)<${limit('board-load')}`],
    'http_req_failed{endpoint:board-page}': ['rate<0.01'],
});
export const setup = openWorkspace;
export const handleSummary = summaryOf('pm-board');

export default function board(data) {
    const started = Date.now();
    const page = http.get(`${target.baseUrl}/t/${target.tenant}/pm/projects/${data.board.keyPrefix}`, { ...asked(data, 'board-page'), redirects: 0 });
    const reads = data.board.stateIds.map((stateId) => `read=${encodeURIComponent(`work-items?projectId=${data.board.id}&stateId=${stateId}&order=manual&limit=50`)}`);
    const columns = http.get(api(`/together?${reads.join('&')}`), asked(data, 'board-load'));
    const took = Date.now() - started;
    // A column may be empty, so an answer that is a list is one; a refused one has a status of its own.
    const good = answers(columns, 'board-load', 200, (body) => body.answers.length === reads.length && body.answers.every((column) => column?.status === 200 && Array.isArray(column.body.items)));
    // A board that did not open has no time.
    if (page.status === 200 && good) boardLoad.add(took);
    sleep(target.pause);
}
