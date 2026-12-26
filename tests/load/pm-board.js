// k6: a project's board, opened by several people at once (Islestone module H8).
//
//   k6 run tests/load/pm-board.js
//
// Each turn opens the board as a browser does: the page, then the first cards of
// every column together. `pm_board_load` is what the person waits for, from the
// page's request to the last column. Needs the scale seed: tests/load/README.md,
// "The project module".
import http from 'k6/http';
import { sleep } from 'k6';
import { Trend } from 'k6/metrics';
import { answers, api, asked, limit, openWorkspace, optionsFor, summaryOf, target } from './lib/pm.js';

const boardLoad = new Trend('pm_board_load', true);

export const options = optionsFor(['board-column'], {
    pm_board_load: [`p(95)<${limit('board-load')}`],
    'http_req_failed{endpoint:board-page}': ['rate<0.01'],
});
export const setup = openWorkspace;
export const handleSummary = summaryOf('pm-board');

export default function board(data) {
    const started = Date.now();
    const page = http.get(`${target.baseUrl}/t/${target.tenant}/pm/projects/${data.board.keyPrefix}`, { ...asked(data, 'board-page'), redirects: 0 });
    const columns = http.batch(data.board.stateIds.map((stateId) => ['GET', api(`/work-items?projectId=${data.board.id}&stateId=${stateId}&order=manual&limit=50`), null, asked(data, 'board-column')]));
    const took = Date.now() - started;
    // A column may be empty, so an answer that is a list is one.
    const good = columns.map((res) => answers(res, 'board-column', 200, (body) => Array.isArray(body.items)));
    // A board that did not open has no time.
    if (page.status === 200 && good.every(Boolean)) boardLoad.add(took);
    sleep(target.pause);
}
