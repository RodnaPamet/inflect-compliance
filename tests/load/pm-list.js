// k6: the lists of work items, asked by several people at once (Islestone module H8).
//
//   k6 run tests/load/pm-list.js            ten people, two minutes
//   k6 run -e VUS=50 tests/load/pm-list.js  fifty
//
// Each turn asks one of four lists and then waits, as somebody who reads it:
// a project's (each of the seed's projects in turn), the workspace's with two
// filters by due date, one sorted by a custom field, and one with words.
// Needs the scale seed: tests/load/README.md, "The project module".
import http from 'k6/http';
import { sleep } from 'k6';
import { answers, api, asked, hasRows, OPEN_STATES, openWorkspace, optionsFor, summaryOf, target } from './lib/pm.js';

const LISTS = ['list-project', 'list-workspace-due', 'list-custom-field-sort', 'list-q'];
const WORDS = ['задачата проекта', 'invoice', 'договор', 'release'];

export const options = optionsFor(LISTS);
export const setup = openWorkspace;
export const handleSummary = summaryOf('pm-list');

export default function lists(data) {
    const turn = __VU + __ITER;
    const id = LISTS[turn % LISTS.length];
    const round = Math.floor(turn / LISTS.length);
    const query = {
        'list-project': `projectId=${data.projectIds[round % data.projectIds.length]}&order=manual`,
        'list-workspace-due': `stateCategory=${OPEN_STATES}&priority=HIGH,URGENT&order=due`,
        'list-custom-field-sort': `projectId=${data.own.id}&order=cf:${data.own.fieldId}`,
        'list-q': `q=${encodeURIComponent(WORDS[round % WORDS.length])}&order=manual`,
    }[id];
    answers(http.get(api(`/work-items?${query}&limit=50`), asked(data, id)), id, 200, hasRows);
    sleep(target.pause);
}
