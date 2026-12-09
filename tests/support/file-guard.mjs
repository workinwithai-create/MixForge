// The page's real "which file is this step for" guard (js/app-init.js), for tests that run a step outside the page.
import { readFileSync } from 'node:fs';

const init = readFileSync(new URL('../../js/app-init.js', import.meta.url), 'utf8');
const start = init.indexOf('function mfFileGuard(');
if (start < 0) throw new Error('js/app-init.js no longer defines mfFileGuard');
export const fileGuardSource = init.slice(start, init.indexOf('\n}\n', start) + 3);

// The guard reading a given state object.
export const makeFileGuard = (state) => new Function('state', `${fileGuardSource}; return mfFileGuard;`)(state);

// The guard reading globalThis.state, for tests that put the page's globals on globalThis.
export const installFileGuard = () => { globalThis.mfFileGuard = new Function(`${fileGuardSource}; return mfFileGuard;`)(); };
