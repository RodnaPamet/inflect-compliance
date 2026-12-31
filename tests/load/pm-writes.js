// k6: people who make and move work items at the same time (Islestone module H8).
//
//   k6 run tests/load/pm-writes.js
//
// Each turn makes an item, changes its title, moves it to another column and
// puts it beside another. Everybody works in ONE project, which is the hard
// case: the numbers of its keys are given out one after another. Nobody touches
// another's item, so a refusal is a fault and not two people's quarrel.
//
// IT WRITES, and removes nothing: run it against a database you will drop.
// Needs the scale seed: tests/load/README.md, "The project module".
import http from 'k6/http';
import { sleep } from 'k6';
import { answers, api, asked, bodyOf, openWorkspace, optionsFor, summaryOf, target } from './lib/pm.js';

export const options = optionsFor(['create', 'edit', 'move', 'reorder']);
export const setup = openWorkspace;
export const handleSummary = summaryOf('pm-writes');

const json = { 'Content-Type': 'application/json' };

export default function writes(data) {
    const send = (id, method, path, body, status, holds, headers = {}) => {
        const res = http.request(method, api(path), JSON.stringify(body), asked(data, id, { ...json, ...headers }));
        return answers(res, id, status, holds) ? bodyOf(res) : null;
    };
    const { own } = data;
    const title = `Load ${__VU}-${__ITER}`;
    const made = send('create', 'POST', '/work-items', { projectId: own.id, typeId: data.typeId, title, description: 'Задачата на проекта and a description to index.' }, 201, (b) => b.title === title);
    if (made) {
        const at = `/work-items/${made.id}`;
        send('edit', 'PATCH', at, { title: `${title}, edited` }, 200, (b) => b.version > made.version, { 'If-Match': `"${made.version}"` });
        const started = own.states.find((s) => s.category === 'STARTED').id;
        send('move', 'POST', `${at}/move`, { stateId: started }, 200, () => true);
        send('reorder', 'POST', `${at}/move`, { position: { afterId: own.itemIds[(__VU - 1) % own.itemIds.length] } }, 200, () => true);
    }
    sleep(target.pause);
}
