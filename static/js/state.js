import * as L from './llm.js';
import { newId, toast } from './utils.js';
import { ECHO, WARN } from './verify.js';

export const STORAGE_KEY = 'ija.v3';
export const KEYS_STORAGE_KEY = 'ija.keys';

export const DEFAULT_MODEL = {
  mode: 'browser',
  browser: L.DEFAULT_BROWSER,
  custom: { id: '', url: '', lib: '', ctx: 4096 },
  endpoint: 'http://localhost:11434/v1',
  localModel: '',
  provider: 'anthropic',
  cloudModel: { ...L.CLOUD_DEFAULTS },
};

let parsed = null;
try {
  parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
} catch { }

export const S = parsed || { cases: {}, cur: null };
S.model = { ...DEFAULT_MODEL, ...(S.model || {}) };
S.model.cloudModel = { ...L.CLOUD_DEFAULTS, ...(S.model.cloudModel || {}) };
S.model.custom = { ...DEFAULT_MODEL.custom, ...(S.model.custom || {}) };
S.ok = S.ok || {};
S.model.hf = S.model.hf || {};
L.setHFModels(S.model.hf);

export const keys = { anthropic: '', openai: '', google: '' };
try {
  Object.assign(keys, JSON.parse(sessionStorage.getItem(KEYS_STORAGE_KEY) || '{}'));
} catch { }

export const runtime = {
  rememberKeys: !!sessionStorage.getItem(KEYS_STORAGE_KEY),
  conn: { local: null, cloud: null },
  localModels: [],
  cloudModels: { anthropic: [], openai: [], google: [] },
  lc: { s: 'idle', t: '' },
  cc: { s: 'idle', t: '' },
  ms: { s: 'idle', p: 0, t: '' },
  loadTok: 0,
  tp: { s: 'idle', reply: '', err: '' },
  catalog: null,
  cacheState: {},
  ing: null,
  docMsg: '',
  ocrOn: true,
  ui: { t: {}, cases: false, flash: false, fu: {}, deep: false },
  backend: { ok: null },
  tasks: new Map(),
  hf: { q: 'LFM', res: null, s: 'idle', t: '', repo: '', alt: null },
  subagentRoles: [],
  subagents: {
    roles: ['web_scout', 'news_monitor', 'fact_checker'],
    entity: '',
    sites: '',
    timelimit: 'm',
    maxPages: 3,
  },
};

export function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
  } catch {
    toast('Could not save: browser storage is full');
  }
}

export function storeKeys() {
  if (runtime.rememberKeys) sessionStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(keys));
  else sessionStorage.removeItem(KEYS_STORAGE_KEY);
}

export const cur = () => S.cases[S.cur];
export const docsDone = c => !!(c && c.docs && c.docs.n);
export const catRow = id => (runtime.catalog || []).find(x => x.id === id);

export function log(c, message, isError) {
  c.log.unshift({
    t: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    m: message,
    e: isError ? 1 : 0,
  });
  if (c.log.length > 300) c.log.length = 300;
}

export function fixCase(c) {
  for (const k of ['threads', 'sources', 'findings', 'log']) c[k] = c[k] || [];
  if (c.answers?.length) {
    for (const a of c.answers) {
      const refs = [];
      const ps = (a.ps || []).map(p => {
        const cites = (p.cites || []).map(x => {
          refs.push({ cid: x.cid, u: x.u, label: x.label });
          return refs.length - 1;
        });
        return { t: String(p.text || '') + ' ' + cites.map(i => `[[${i}]]`).join(''), cites };
      });
      const bad = ps.some(p => ECHO.test(p.t));
      c.threads.push({
        id: newId('t'),
        q: a.q,
        at: Date.now(),
        brief: !bad,
        turns: [{ id: newId('u'), kind: 'docs', q: a.q, state: 'done', ps, refs, read: refs.map((_, i) => i), warn: bad ? WARN.echo : '' }],
      });
    }
  }
  delete c.answers;
  delete c.pending;
  delete c.done;
  delete c.review;
  delete c.questions;
  delete c.planning;
  delete c.planned;
  delete c.docPlanned;
  for (const th of c.threads) {
    for (const t of th.turns) {
      if (t.state === 'busy') {
        t.state = 'stopped';
        t.status = '';
      }
    }
  }
}

export function modelReady() {
  const m = S.model;
  if (m.mode === 'browser') return L.loadedBrowserModel() === m.browser;
  if (m.mode === 'local') return runtime.conn.local === m.endpoint && !!m.localModel;
  return runtime.conn.cloud === m.provider && !!keys[m.provider] && !!m.cloudModel[m.provider];
}

export function cfg() {
  const m = S.model;
  if (m.mode === 'browser') return { mode: 'browser', browser: m.browser, ctx: catRow(m.browser)?.ctx || 4096 };
  if (m.mode === 'local') return { mode: 'local', endpoint: m.endpoint, model: m.localModel };
  return { mode: 'cloud', provider: m.provider, model: m.cloudModel[m.provider], key: keys[m.provider] };
}

export function modelLabel() {
  const m = S.model;
  if (m.mode === 'browser') return L.prettyName(m.browser) + ' in this browser';
  if (m.mode === 'local') return (m.localModel || 'local model') + ' at ' + m.endpoint;
  return L.PROVIDER_NAME[m.provider] + ' ' + (m.cloudModel[m.provider] || '');
}

export function infLoc() {
  const m = S.model;
  if (m.mode === 'browser') return 'This browser tab, ' + L.prettyName(m.browser) + (modelReady() ? ' (loaded)' : ' (not loaded)');
  if (m.mode === 'local') return m.endpoint + (m.localModel ? ', ' + m.localModel : '') + (modelReady() ? ' (connected)' : ' (not connected)');
  return L.PROVIDER_NAME[m.provider] + ', ' + (m.cloudModel[m.provider] || 'no model chosen') + (modelReady() ? ' (key accepted)' : ' (key not verified)');
}
