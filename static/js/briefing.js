import * as D from './docs.js';
import { collectAnswerLeads } from './entities.js';
import { idbGet } from './store.js';
import { csvCell, download, esc, ext, num, safeUrl, slug } from './utils.js';
import { cur, modelLabel } from './state.js';
import { keyHTML } from './views.js';

export function citeText(r, md) {
  if (!r) return '';
  if (r.u) return md ? `[${r.label}](${r.u})` : r.label;
  return `(${r.label})`;
}

export function turnTitle(t, i) {
  if (i === 0 && t.kind === 'docs') return '';
  if (t.kind === 'web') return `Open web: “${t.q}”`;
  if (t.kind === 'subagents') return `Subagents: “${t.q}”`;
  return `Follow-up: ${t.q}`;
}

export function briefThreads(c) {
  return c.threads
    .filter(th => th.brief !== false && th.turns.some(t => t.state === 'done' && t.ps?.length))
    .slice()
    .reverse();
}

export function briefHTML(c) {
  const web = c.sources.filter(s => s.u);
  const docs = c.sources.filter(s => s.kind === 'doc');
  const d = c.docs;
  const ths = briefThreads(c);
  const chip = r => r ? (r.u ? `<a class="pg" href="${esc(safeUrl(r.u))}" target="_blank" rel="noopener noreferrer">${esc(r.label)}</a>` : `<span class="pg">${esc(r.label)}</span>`) : '';
  const paras = t => (t.ps || []).map(p => `<p>${esc(p.t).replace(/\[\[(\d+)\]\]/g, (_, i) => chip(t.refs[+i]) + ' ').replace(/\s+([.,;:])/g, '$1')}${p.chk ? ' <span class="flag">Check against source</span>' : ''}</p>`).join('');
  return `<div class="tools"><button class="btn sm" data-copymd>Copy as Markdown</button><button class="btn sm" data-dlmd>Download Markdown</button><button class="btn sm" data-dlcsv>Export sources CSV</button><button class="btn sm" data-print>Print or save as PDF</button><span class="sp" style="flex:1"></span><button class="btn sm ghost" data-close>Close</button></div><div class="small muted">Briefing generated ${new Date().toLocaleString()}</div><h1>${esc(c.topic || 'Untitled investigation')}</h1>
  <p class="small muted">${d ? `${num(d.n)} PDF${d.n > 1 ? 's' : ''}, ${num(d.pages)} pages read on this device. ` : ''}${ths.length} question${ths.length === 1 ? '' : 's'} answered, ${c.sources.length} source${c.sources.length === 1 ? '' : 's'} cited. Model: ${esc(modelLabel())}. Every answer was written by a language model from the cited pages: check each citation before publishing.</p>
  ${ths.map(th => `<article class="ans"><h4>${esc(th.q)}</h4>${th.turns.filter(t => t.state === 'done' && t.ps?.length).map((t, i) => `${turnTitle(t, i) ? `<div class="turnq">${esc(turnTitle(t, i))}</div>` : ''}${t.warn ? `<p class="small warn">${esc(t.warn)}</p>` : ''}${paras(t)}${t.keys?.length ? keyHTML(t, false) : ''}`).join('')}</article>`).join('') || '<p class="muted">No answers included yet. Ask a question, or tick “In briefing” on an answer.</p>'}
  ${c.findings.length ? `<h2>Earlier findings</h2><ul>${c.findings.map(x => `<li>${esc(x.t)}${x.w ? ` <span class="who">Attributed to: ${esc(x.w)}.</span>` : ''} <span class="sr">${x.u ? ext(x.u, x.s) : esc(x.s || '')}</span></li>`).join('')}</ul>` : ''}
  <h2>Sources consulted</h2><ul>${web.map(s => `<li>${ext(s.u, s.t)} <span class="sr">${esc(s.d)}${s.date ? ', ' + esc(s.date) : ''}</span></li>`).join('')}${docs.map(s => `<li>${esc(s.t)} <span class="sr">on this device, doc pages ${esc(s.pages.map(num).join(', '))}</span></li>`).join('') || (web.length ? '' : '<li class="muted">None yet.</li>')}</ul>`;
}

export function briefMD(c) {
  const ths = briefThreads(c);
  let m = `# ${c.topic || 'Untitled investigation'}\n\n_Briefing generated ${new Date().toLocaleString()}. ${ths.length} questions answered, ${c.sources.length} sources cited. Answers were written by a language model (${modelLabel()}) from the cited pages: check each citation before publishing._\n`;
  for (const th of ths) {
    m += `\n## ${th.q}\n`;
    th.turns.filter(t => t.state === 'done' && t.ps?.length).forEach((t, i) => {
      if (turnTitle(t, i)) m += `\n### ${turnTitle(t, i)}\n`;
      if (t.warn) m += `\n_${t.warn}_\n`;
      for (const p of t.ps) {
        m += '\n' + p.t.replace(/\[\[(\d+)\]\]/g, (_, k) => citeText(t.refs[+k], true)).replace(/\s+([.,;:])/g, '$1') + (p.chk ? ' **[check against source]**' : '') + '\n';
      }
      if (t.keys?.length) m += '\n' + t.keys.map(k => `> “${k.t}” ${citeText(t.refs[k.r], true)}`).join('\n>\n') + '\n';
    });
  }
  if (c.findings.length) {
    m += '\n## Earlier findings\n\n' + c.findings.map(x => `- ${x.t}${x.w ? ` _Attributed to: ${x.w}._` : ''} (${x.u ? `[${x.s}](${x.u})` : x.s || ''})`).join('\n') + '\n';
  }
  m += '\n## Sources consulted\n\n' + (c.sources.map(s => s.u ? `- [${s.t}](${s.u}), ${s.d}${s.date ? ', ' + s.date : ''}` : `- ${s.t}, on this device, doc pages ${(s.pages || []).join(', ')}`).join('\n') || '_None yet._') + '\n';
  return m;
}

export function sourcesCSV(c) {
  const rows = [['Type', 'Title', 'Location', 'Date', 'URL', 'Cited Pages', 'Archived URL', 'First Used For']];
  for (const s of c.sources) {
    rows.push([
      s.kind,
      s.t,
      s.d,
      s.date || '',
      s.u || '',
      (s.pages || []).join(' '),
      s.archived || '',
      s.by || '',
    ]);
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}

export function entitiesCSV(c) {
  const leads = collectAnswerLeads(c.threads, 200);
  const rows = [['Name', 'Type', 'Question Count', 'Questions']];
  for (const lead of leads) {
    rows.push([lead.n, lead.t, lead.w.size, [...lead.w].join(' | ')]);
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}

export function downloadSourcesCSV(c) {
  download(sourcesCSV(c), slug(c.topic) + '-sources.csv', 'text/csv;charset=utf-8');
}

export function downloadEntitiesCSV(c) {
  download(entitiesCSV(c), slug(c.topic) + '-entities.csv', 'text/csv;charset=utf-8');
}

export async function passageModalHTML(cid) {
  const c = cur();
  if (!c) return '';
  const ch = await D.getChunk(c.id, cid).catch(() => null);
  return ch
    ? `<div class="tools"><span class="sp" style="flex:1"></span><button class="btn sm ghost" data-close>Close</button></div><div class="small muted">Passage from your documents</div><h1 style="font-size:24px">${esc(D.label(ch, (c.docs?.files || []).length > 1))}</h1><p class="small muted">${esc(ch.f)}, doc page ${num(ch.p)}</p><pre class="txt">${esc(ch.t)}</pre>`
    : '<p>This passage is no longer in the index.</p><button class="btn" data-close>Close</button>';
}

export async function sourceTextModalHTML(sid) {
  const c = cur();
  const s = c?.sources.find(x => x.id === sid);
  if (!s) return '';
  const t = await idbGet('texts', c.id + ':' + sid).catch(() => null);
  return `<div class="tools">${s.u ? ext(s.u, 'Open the original') : ''}<span class="sp" style="flex:1"></span><button class="btn sm ghost" data-close>Close</button></div><div class="small muted">Text the model read, saved when the page was fetched</div><h1 style="font-size:24px">${esc(s.t)}</h1><pre class="txt">${esc(t || 'The saved text is not available in this browser.')}</pre>`;
}
