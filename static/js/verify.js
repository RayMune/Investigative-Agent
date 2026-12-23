import * as D from './docs.js';
import { norm, plain, reEsc } from './utils.js';

export const ECHO = /a paragraph of|2 to 4 sentences|2 to 5 paragraphs|start every paragraph|NOTES FROM THE|QUESTION:|PASSAGES:|"answer"\s*:|"cites"\s*:/i;
export const TOO_LONG = /too long|context window|context_window|exceed|maximum context|prompt tokens|context length/i;

export const WARN = {
  empty: 'The model returned almost nothing.',
  echo: 'The model repeated its instructions instead of answering. It is too small for this task.',
  uncited: 'The model did not cite any passage, so nothing here can be checked.',
};

export const ANSWER_RULES = tag => `Answer the question using only the material above.
- Start with one or two sentences that answer the question directly.
- Then give the specifics that back it up: names and roles, dates, amounts, names of laws, policies or accounts, and short exact quotes. Put the tag of the source after each sentence, like [${tag}2].
- Report what the sources say. Do not comment on the sources themselves, and do not say what they "suggest", "imply" or "highlight".
- If the material does not answer the question, say so in one sentence, then give the closest facts it does contain.
- No headings and no bullet points. At most three short paragraphs.`;

const VSTOP = new Set('that this with from were have has had been their there which about would could should into also than then them they these those such said says other more most some when what where while after before over under between because being only very just much many does did will shall into onto upon found finds evidence documents passages pages'.split(' '));

export function toParas(text, tagRe, refIndex) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^\s*#+\s.*$/gm, '').replace(/\*\*/g, '').trim();
  const paras = s
    .split(/\n\s*\n|\n(?=\s*\[[PS]\d+)/)
    .map(x => x.replace(/^\s*[-*•]\s+/gm, '').replace(/\s*\n\s*/g, ' ').trim())
    .filter(x => x.length > 2);
  return paras.map(p => {
    const cites = [];
    const t = p.replace(tagRe, m => {
      const ids = m.match(/\d+/g).map(Number);
      return ids.map(n => {
        const i = refIndex(n);
        if (i == null) return '';
        cites.push(i);
        return `[[${i}]]`;
      }).join('');
    }).replace(/\s+([.,;:])/g, '$1').trim();
    return { t, cites: [...new Set(cites)] };
  });
}

export function supported(t, src) {
  if (!src) return false;
  const s = norm(src).replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  const quotes = [...t.matchAll(/[“"]([^”"]{12,})[”"]/g)].map(m =>
    norm(m[1]).replace(/[‘’]/g, "'").replace(/[.,;:]$/, '')
  );
  if (quotes.some(q => !s.includes(q))) return false;
  const words = norm(t).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(' ').filter(w => w.length > 3 && !VSTOP.has(w));
  if (!words.length) return true;
  return words.filter(w => s.includes(w)).length / words.length >= 0.5;
}

export function judge(paras, refsText) {
  const all = paras.map(p => p.t).join(' ');
  if (!paras.length || plain(all).length < 60) return 'empty';
  if (ECHO.test(all)) return 'echo';
  if (!paras.some(p => p.cites.length)) return 'uncited';
  for (const p of paras) {
    p.chk = p.cites.length ? !supported(plain(p.t), p.cites.map(i => refsText[i] || '').join(' ')) : false;
  }
  return '';
}

export function keyLines(q, texts, cited, n = 4) {
  const qt = [...new Set(D.terms(q).map(w => w.replace(/['’]s$/, '')).filter(w => w.length > 1))];
  if (!qt.length) return [];
  const res = qt.map(w => new RegExp('(^|[^\\p{L}\\p{N}])' + reEsc(w), 'iu'));
  const need = Math.max(1, Math.ceil(qt.length * 0.34));
  const cand = [];
  texts.forEach((tx, r) => {
    const sents = String(tx || '').replace(/\s+/g, ' ').split(/(?<=[.!?;])\s+(?=[A-Z0-9"“‘(])/);
    for (const x of sents) {
      const t = x.trim();
      if (t.length < 40 || t.length > 420) continue;
      const hit = res.filter(re => re.test(t)).length;
      if (hit < need) continue;
      cand.push({
        t,
        r,
        sc: hit + (/\d/.test(t) ? 0.4 : 0) + (cited.has(r) ? 0.6 : 0) + (/[A-Z][a-z]+ [A-Z][a-z]+/.test(t) ? 0.2 : 0),
      });
    }
  });
  cand.sort((a, b) => b.sc - a.sc);
  const out = [];
  const per = {};
  const seen = new Set();
  for (const k of cand) {
    const key = norm(k.t).slice(0, 60);
    if (seen.has(key) || (per[k.r] || 0) >= 2) continue;
    seen.add(key);
    per[k.r] = (per[k.r] || 0) + 1;
    out.push({ t: k.t, r: k.r });
    if (out.length >= n) break;
  }
  return out;
}
