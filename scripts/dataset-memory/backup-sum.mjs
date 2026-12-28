/** How far continuous backup fell behind in one run of machine.sh: `node backup-sum.mjs <run's directory>`. */
import { readFileSync } from 'node:fs';

const lines = (name) => readFileSync(`${process.argv[2]}/${name}`, 'utf8').trim().split('\n').map((line) => line.split(' '));
const looks = lines('backup.log').map(([time, ...figures]) => [time, ...figures.map((f) => (/^\d+$/.test(f) ? Number(f) : f))]).filter((look) => typeof look[1] === 'number');
const steps = lines('import.log');
const from = steps.find(([, status]) => status === 'CHECKING')?.[0] ?? looks[0][0];
const during = looks.filter(([time]) => time >= from);
const most = (at) => Math.max(...during.map((look) => look[at]).filter((n) => typeof n === 'number'));
console.log(JSON.stringify({
    logWrittenMb: during.at(-1)[1] - during[0][1],
    slotMb: { most: most(2), cap: 4096, watchFaultsAt: 1024, states: [...new Set(during.map((look) => look[3]))] },
    spoolMb: { most: most(4), cap: 2048, segments: most(5) },
    oldestWaitedS: most(6),
    /** The backup's own alarm asks this, and faults at 600. */
    newestInBucketS: most(7),
    allSentAt: during.at(-1)[0],
}, null, 1));
