import * as L from './llm.js';
import * as D from './docs.js';
import { idbPut } from './store.js';
import { clip, esc, newId, num, plain, safeUrl, toast } from './utils.js';
import { cfg, cur, docsDone, log, modelReady, runtime, save } from './state.js';
import { ANSWER_RULES, ECHO, TOO_LONG, WARN, judge, keyLines, toParas } from './verify.js';
import { ensureIndex } from './cases.js';
import { dispatchSubagentJob, parseSitesInput, pollSubagentJob, summarizeSubagentsStatus } from './subagents.js';

export const SYS = 'You help an investigative journalist read large archives and news coverage. Use only the material in the message. Never invent names, dates, figures, quotes or links. Say who concluded, alleged or denied something ("the inspectors found", "she told the tribunal", "the Irish Times reported"). Being named in a document is not evidence of wrongdoing. Be direct and specific: lead with the answer, then the facts that support it. Write in clear, neutral English.';
export const DEPTH = { browser: [18, 40], local: [30, 80], cloud: [60, 150] };

export function thread(c, id) {
  return c.threads.find(x => x.id === id);
}

function setTurn(t, status) {
  t.status = status;
  const el = document.querySelector(`[data-tstatus="${t.id}"]`);
  if (el) el.textContent = status;
}

function prevContext(th, upto) {
  const done = th.turns.slice(0, upto).filter(t => t.state === 'done' && t.ps?.length);
  return done
    .slice(-2)
    .map(t => `${t.kind === 'web' ? 'From the web' : 'From the documents'} (asked: ${t.q}):\n` + clip(t.ps.map(p => plain(p.t)).join('\n'), 1800))
    .join('\n\n');
}

async function fitChat(conf, signal, maxTokens, build) {
  let scale = 1;
  for (let i = 0; ; i++) {
    try {
      return await L.chat(conf, { system: SYS, signal, maxTokens, user: build(scale) });
    } catch (e) {
      if (e.name === 'AbortError' || i >= 2 || !TOO_LONG.test(e.message || '')) throw e;
      scale *= 0.6;
    }
  }
}

export function ask(kind, text, threadId, hooks) {
  const c = cur();
  if (!c) return;
  if (!modelReady()) {
    toast('Set up a model first');
    runtime.ui.t[1] = true;
    hooks.render();
    hooks.goStep(1);
    return;
  }
  if (kind === 'docs' && !docsDone(c)) {
    toast('Load documents first');
    return;
  }
  if (kind === 'subagents' && !runtime.subagents.roles.length) {
    toast('Select at least one subagent role');
    return;
  }
  let th = threadId && thread(c, threadId);
  const q = (text || '').trim() || (th ? th.q : '');
  if (!q) {
    toast('Type a question first');
    return;
  }
  if (!th) {
    th = { id: newId('t'), q, at: Date.now(), turns: [], brief: true };
    c.threads.unshift(th);
  }
  const t = {
    id: newId('u'),
    kind,
    q,
    depth: runtime.ui.deep ? 1 : 0,
    state: 'busy',
    status: 'Starting',
    ps: [],
    refs: [],
    read: [],
    at: Date.now(),
  };
  th.turns.push(t);
  c.draft = '';
  if (threadId) runtime.ui.fu[threadId] = '';
  log(
    c,
    kind === 'web'
      ? `You searched the open web for "${q}".`
      : kind === 'subagents'
        ? `You deployed ${runtime.subagents.roles.length} subagent${runtime.subagents.roles.length === 1 ? '' : 's'} for "${q}".`
        : `You asked the documents: "${q}".`
  );
  save();
  hooks.render();
  runTurn(c, th, t, hooks);
}

export async function runTurn(c, th, t, hooks) {
  const ctl = new AbortController();
  runtime.tasks.set(t.id, ctl);
  try {
    if (t.kind === 'web') await webTurn(c, th, t, ctl.signal);
    else if (t.kind === 'subagents') await subagentsTurn(c, th, t, ctl.signal);
    else await docsTurn(c, th, t, ctl.signal);
    t.state = 'done';
  } catch (e) {
    if (e.name === 'AbortError') {
      t.state = 'stopped';
      log(c, `Stopped: "${t.q}".`);
    } else {
      t.state = 'error';
      t.err = String(e?.message || e || '') || 'The model stopped without saying why. It may have run out of GPU memory.';
      log(c, `Failed: "${t.q}". ${t.err}`, 1);
      console.error(e);
    }
  }
  runtime.tasks.delete(t.id);
  t.status = '';
  save();
  hooks.render();
}

async function docsTurn(c, th, t, signal) {
  await ensureIndex(c);
  const conf = cfg();
  const b = L.budget(conf);
  const [std, deep] = DEPTH[conf.mode];
  const k = t.depth ? deep : std;
  setTurn(t, 'Searching all ' + num(c.docs.secs) + ' sections');
  const extra = th.turns.length > 1 ? [th.q] : [];
  const hits = D.search(c.id, t.q, k, extra);
  if (!hits.length) {
    t.warn = 'No passages in the documents matched these words. Try the names or terms the documents themselves use.';
    return;
  }
  const multi = (c.docs.files || []).filter(f => !f.err).length > 1;
  t.refs = hits.map(h => ({ cid: h.id, label: D.label(h, multi), f: h.f, p: h.p }));
  t.read = t.refs.map((_, i) => i);
  const text = hits.map(h => h.t);
  const tag = (i, sc = 1) => `[P${i + 1}] (${t.refs[i].label})\n${clip(text[i], Math.floor(1500 * sc))}`;
  const ctx = prevContext(th, th.turns.indexOf(t));
  const per = Math.floor(b.chars * 0.8);
  const batches = [];
  let curBatch = [];
  let used = 0;
  hits.forEach((_, i) => {
    const s = tag(i);
    if (used + s.length > per && curBatch.length) {
      batches.push(curBatch);
      curBatch = [];
      used = 0;
    }
    curBatch.push(i);
    used += s.length;
  });
  if (curBatch.length) batches.push(curBatch);
  const pages = new Set(hits.map(h => h.f + h.p)).size;
  log(c, `Matched ${hits.length} passages on ${pages} pages for "${t.q}".`);
  let material;
  if (batches.length === 1) {
    material = sc => 'PASSAGES FROM THE DOCUMENTS:\n' + batches[0].map(i => tag(i, sc)).join('\n\n');
  } else {
    const notes = [];
    for (let bi = 0; bi < batches.length; bi++) {
      const ids = batches[bi];
      setTurn(t, `Reading passages ${ids[0] + 1} to ${ids[ids.length - 1] + 1} of ${hits.length} (pass ${bi + 1} of ${batches.length})`);
      const out = await fitChat(
        conf,
        signal,
        Math.min(b.out, 900),
        sc => `QUESTION: ${t.q}\n\n${ids.map(i => tag(i, sc)).join('\n\n')}\n\nWrite notes on everything in these passages that helps answer the question: names and roles, dates, amounts, findings, who said what, and short exact quotes that matter. One note per line. Start each line with the tag of the passage it comes from, for example:\n[P${ids[0] + 1}] The inspectors found that ...\nIf none of these passages help, write only: NONE`
      );
      for (const line of out.replace(/<think>[\s\S]*?<\/think>/gi, '').split('\n')) {
        const m = line.trim().replace(/^[-*•]\s*/, '').match(/^\[?P(\d+)\]?[:.)\s-]+(.{15,})$/);
        if (m && +m[1] >= 1 && +m[1] <= hits.length && !ECHO.test(m[2])) {
          notes.push(`[P${m[1]}] (${t.refs[m[1] - 1].label}) ${m[2].trim()}`);
        }
      }
    }
    if (!notes.length) {
      material = sc => 'PASSAGES FROM THE DOCUMENTS:\n' + batches[0].map(i => tag(i, sc)).join('\n\n');
      log(c, 'The reading passes produced no usable notes, so the answer uses the best-matching passages only.', 1);
    } else {
      material = sc => {
        let s = '';
        for (const n of notes) {
          if (s.length + n.length > per * sc) break;
          s += n + '\n';
        }
        return 'NOTES FROM THE DOCUMENTS (each starts with the tag of its passage):\n' + s;
      };
    }
  }
  setTurn(t, 'Writing the answer');
  const reply = await fitChat(
    conf,
    signal,
    Math.min(b.out, 1500),
    sc => `QUESTION: ${t.q}\n${ctx ? '\nEARLIER IN THIS THREAD:\n' + ctx + '\n' : ''}\n${material(sc)}\n\n${ANSWER_RULES('P')}`
  );
  t.ps = toParas(reply, /\[\s*P\s*\d+(?:\s*[,;]\s*P?\s*\d+)*\s*\]/gi, n => n >= 1 && n <= hits.length ? n - 1 : null);
  const labels = [...new Set(t.refs.map(r => r.label))].sort((x, y) => y.length - x.length);
  for (const p of t.ps) {
    for (const l of labels) p.t = p.t.split('(' + l + ')').join('').split(l).join('');
    p.t = p.t.replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
  }
  t.ps = t.ps.filter(p => plain(p.t).length > 2);
  t.warn = WARN[judge(t.ps, text)] || '';
  const cited = new Set(t.ps.flatMap(p => p.cites));
  t.keys = keyLines(t.q, text, cited);
  for (const i of cited) {
    const r = t.refs[i];
    let s = c.sources.find(x => x.kind === 'doc' && x.t === r.f);
    if (!s) {
      s = { id: newId('s'), kind: 'doc', t: r.f, d: 'On this device', pages: [], by: t.q, at: Date.now() };
      c.sources.push(s);
    }
    if (!s.pages.includes(r.p)) {
      s.pages.push(r.p);
      s.pages.sort((a, b) => a - b);
    }
  }
  log(
    c,
    t.warn ? `Answer for "${t.q}" needs checking: ${t.warn}` : `Answered "${t.q}" from ${cited.size} cited passage${cited.size === 1 ? '' : 's'}.`,
    !!t.warn
  );
}

async function webTurn(c, th, t, signal) {
  const conf = cfg();
  const b = L.budget(conf);
  const perSrc = Math.floor(b.chars * 0.85 / b.sources);
  let pages;
  let results = [];
  if (/^https?:\/\/\S+$/i.test(t.q)) {
    setTurn(t, 'Reading the page');
    pages = (await L.post('/api/read', { url: t.q, max_chars: perSrc * 2 }, signal)).pages || [];
  } else {
    setTurn(t, 'Searching the open web');
    const r = await L.post('/api/research', { query: t.q, max_results: 8, read: b.sources, max_chars: perSrc, skip_urls: [] }, signal);
    results = r.results || [];
    pages = r.pages || [];
    if (!results.length) throw new Error('The search returned no results. Try different wording.');
  }
  let ok = pages.filter(x => x.ok);
  t.failed = pages.filter(x => !x.ok).map(x => ({ site: x.site, err: (x.error || '').split(';')[0] }));
  if (!ok.length && results.length) {
    ok = results.slice(0, 5).map(x => ({ ok: true, url: x.url, site: x.site, title: x.title, text: x.snippet, snippet: true }));
    t.snippets = true;
  }
  if (!ok.length) throw new Error('No page could be read: ' + t.failed.map(f => f.site + ' ' + f.err).join('; '));
  ok = ok.slice(0, b.sources);
  t.results = results.slice(0, 8).map(x => ({ title: x.title, u: x.url, site: x.site }));
  t.refs = ok.map(pg => ({
    u: pg.url,
    label: pg.site + (pg.via === 'web.archive.org' ? ' (archived)' : ''),
    title: pg.title || pg.site,
    date: pg.date || '',
  }));
  t.read = t.refs.map((_, i) => i);
  log(c, `Read ${ok.length} page${ok.length > 1 ? 's' : ''}: ${ok.map(x => x.site).join(', ')}.` + (t.failed.length ? ` ${t.failed.length} could not be read.` : ''));
  for (const pg of ok) {
    if (c.sources.some(s => s.u === pg.url)) continue;
    const s = {
      id: newId('s'),
      kind: 'web',
      t: pg.title || pg.site,
      u: pg.url,
      d: pg.site + (pg.via === 'web.archive.org' ? ', archived copy' : ''),
      date: pg.date || '',
      by: t.q,
      at: Date.now(),
      archived: pg.archived || '',
    };
    c.sources.push(s);
    idbPut('texts', c.id + ':' + s.id, pg.text).catch(() => { });
  }
  setTurn(t, `Reading ${ok.length} page${ok.length > 1 ? 's' : ''}`);
  const ctx = prevContext(th, th.turns.indexOf(t));
  const block = sc => ok.map((pg, i) => `[S${i + 1}] ${pg.title || pg.site} | ${pg.site}${pg.date ? ' | ' + pg.date : ''}${pg.snippet ? ' | search snippet only' : ''}\n${clip(pg.text, Math.floor(perSrc * sc))}`).join('\n\n');
  const reply = await fitChat(
    conf,
    signal,
    Math.min(b.out, 1500),
    sc => `QUESTION: ${t.q}${t.q !== th.q ? `\n(This follows up the question: ${th.q})` : ''}\n${ctx ? '\nWHAT WE ALREADY KNOW (do not cite this):\n' + ctx + '\n' : ''}\nWEB SOURCES:\n${block(sc)}\n\n${ANSWER_RULES('S')}\n- Name the outlet or organisation behind each claim.${ctx ? ' Say where the sources confirm, add to or contradict what we already know.' : ''}`
  );
  t.ps = toParas(reply, /\[\s*S\s*\d+(?:\s*[,;]\s*S?\s*\d+)*\s*\]/gi, n => n >= 1 && n <= ok.length ? n - 1 : null);
  t.warn = WARN[judge(t.ps, ok.map(x => x.text))] || '';
  t.keys = keyLines(t.q, ok.map(x => x.text), new Set(t.ps.flatMap(p => p.cites)));
}

async function subagentsTurn(c, th, t, signal) {
  const conf = cfg();
  const b = L.budget(conf);
  const perSrc = Math.max(2000, Math.floor(b.chars * 0.85 / Math.max(2, b.sources)));
  const opts = runtime.subagents;
  const payload = {
    query: t.q,
    roles: [...opts.roles],
    entity: (opts.entity || '').trim() || undefined,
    sites: parseSitesInput(opts.sites),
    timelimit: opts.timelimit || undefined,
    max_results: 6,
    max_pages: Math.max(1, Number(opts.maxPages) || 3),
    max_chars: perSrc,
    archive: true,
  };
  setTurn(t, 'Launching subagents');
  const initialJob = await dispatchSubagentJob(payload, signal);
  t.jobId = initialJob.id;
  t.subagents = initialJob.subagents.map(s => ({
    id: s.id,
    role: s.role,
    label: s.label,
    effective_query: s.effective_query,
    status: s.status,
    duration_ms: 0,
    pages_ok: 0,
    results_count: 0,
    error: '',
    key_excerpts: [],
    sites: [],
  }));
  const job = await pollSubagentJob(initialJob.id, {
    signal,
    onUpdate: current => {
      t.subagents = (current.subagents || []).map(s => ({
        id: s.id,
        role: s.role,
        label: s.label,
        effective_query: s.effective_query,
        status: s.status,
        duration_ms: s.duration_ms || 0,
        pages_ok: (s.pages || []).filter(p => p.ok).length,
        results_count: (s.results || []).length,
        error: s.error || '',
        key_excerpts: s.key_excerpts || [],
        sites: (s.pages || []).filter(p => p.ok).map(p => ({ site: p.site, url: p.url, title: p.title || p.site })),
      }));
      setTurn(t, summarizeSubagentsStatus(current));
      const grid = document.querySelector(`[data-sagrid="${t.id}"]`);
      if (grid) {
        grid.innerHTML = t.subagents.map(s => {
          const cls = s.status === 'completed' ? 'ok' : s.status === 'failed' ? 'fail' : s.status === 'partial' ? 'part' : 'run';
          const meta = s.status === 'failed'
            ? (s.error || 'Failed')
            : `${s.pages_ok || 0} page${s.pages_ok === 1 ? '' : 's'} read${s.duration_ms ? ` · ${(s.duration_ms / 1000).toFixed(1)}s` : ''}`;
          const links = (s.sites || []).slice(0, 4).map(x => `<a class="pg" href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer" title="${esc(x.title)}">${esc(x.site)}</a>`).join('');
          return `<div class="sacard ${cls}"><div class="sahd"><b>${esc(s.label)}</b><span class="sast">${esc(s.status)}</span></div><div class="small muted">${esc(meta)}</div>${links ? `<div class="ents" style="margin-top:6px">${links}</div>` : ''}${s.error && s.status !== 'failed' ? `<div class="small warn" style="margin-top:4px">${esc(s.error)}</div>` : ''}</div>`;
        }).join('');
      }
    },
  });
  const ok = (job.unique_sources || []).slice(0, Math.max(b.sources, 6));
  const failedPages = [];
  for (const sa of job.subagents || []) {
    for (const p of sa.pages || []) {
      if (!p.ok) failedPages.push({ site: p.site, err: (p.error || '').split(';')[0] });
    }
  }
  t.failed = failedPages.slice(0, 8);
  if (!ok.length) {
    throw new Error('Subagents found no readable pages. Try different terms or broaden your filters.');
  }
  t.refs = ok.map(pg => ({
    u: pg.url,
    label: pg.site + (pg.via === 'web.archive.org' ? ' (archived)' : '') + (pg.role_labels?.length ? ' · ' + pg.role_labels.join('/') : ''),
    title: pg.title || pg.site,
    date: pg.date || '',
  }));
  t.read = t.refs.map((_, i) => i);
  for (const pg of ok) {
    if (c.sources.some(s => s.u === pg.url)) continue;
    const s = {
      id: newId('s'),
      kind: 'web',
      t: pg.title || pg.site,
      u: pg.url,
      d: pg.site + (pg.via === 'web.archive.org' ? ', archived copy' : '') + (pg.role_labels?.length ? ` (via ${pg.role_labels.join(', ')})` : ''),
      date: pg.date || '',
      by: t.q,
      at: Date.now(),
      archived: pg.archived || '',
    };
    c.sources.push(s);
    idbPut('texts', c.id + ':' + s.id, pg.text).catch(() => { });
  }
  log(
    c,
    `Subagents finished for "${t.q}": ${job.summary.completed} completed, ${job.summary.partial} partial, ${job.summary.failed} failed, ${ok.length} unique source${ok.length === 1 ? '' : 's'}.`,
    job.summary.failed > 0
  );
  setTurn(t, `Synthesizing findings from ${ok.length} source${ok.length === 1 ? '' : 's'}`);
  const ctx = prevContext(th, th.turns.indexOf(t));
  const block = sc => ok.map((pg, i) => `[S${i + 1}] ${pg.title || pg.site} | ${pg.site}${pg.date ? ' | ' + pg.date : ''} | Found by: ${(pg.role_labels || []).join(', ')}\n${clip(pg.text, Math.floor(perSrc * sc))}`).join('\n\n');
  const reply = await fitChat(
    conf,
    signal,
    Math.min(b.out, 1800),
    sc => `QUESTION: ${t.q}${t.q !== th.q ? `\n(This follows up the question: ${th.q})` : ''}\n${ctx ? '\nWHAT WE ALREADY KNOW (do not cite this):\n' + ctx + '\n' : ''}\nSUBAGENT SOURCES:\n${block(sc)}\n\n${ANSWER_RULES('S')}\n- Name the outlet or organisation behind each claim.${ctx ? ' Say where the subagents confirm, add to or contradict what we already know.' : ''}`
  );
  t.ps = toParas(reply, /\[\s*S\s*\d+(?:\s*[,;]\s*S?\s*\d+)*\s*\]/gi, n => n >= 1 && n <= ok.length ? n - 1 : null);
  t.warn = WARN[judge(t.ps, ok.map(x => x.text))] || '';
  t.keys = keyLines(t.q, ok.map(x => x.text), new Set(t.ps.flatMap(p => p.cites)), 6);
}
