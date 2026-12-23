import { norm } from './utils.js';

const ORG = /\b(Ltd|Limited|plc|PLC|Inc|Incorporated|LLC|LLP|Corp|Corporation|Company|Co\.|Bank|Trust|Trustees|Holdings|Group|Commission|Commissioners|Council|Ministry|Department|Authority|Agency|University|Court|Tribunal|Office|Board|Fund|Funds|Foundation|Association|Institute|Party|Police|Gardaí|Service|Services|Committee|Parliament|Assembly|Securities|Partners|Associates)\b\.?$/;
const STOP = new Set('The This That These Those There Then When Where Which What Who Why How Its It In On At By For From With Without Within And Or But If As Of To A An Mr Mrs Ms Dr Sir Page Chapter Section Appendix Volume Vol Table Figure January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday However Although Following During After Before Under Over Between Each Every All Any Some No Not Yes Also Further Accordingly Therefore Thus Report Summary Conclusion Conclusions Introduction Note Notes See Category Part Article Paragraph Schedule'.split(' '));

export function extractNames(chunks, limit = 200, min = 2) {
  const counts = new Map();
  const re = /\b((?:Mr|Mrs|Ms|Dr|Sir|Judge|Justice)\.?\s)?((?:[A-Z][a-zA-Z'’\-]+|[A-Z]{2,}|&|of|and|the|de|van|von|O’|Mac)(?:\s+(?:[A-Z][a-zA-Z'’\-]+|[A-Z]{2,}|&|of|and|the|de|van|von|\(?[A-Z][a-z]+\)?)){1,5})/g;
  for (const c of chunks) {
    for (const m of c.t.matchAll(re)) {
      let name = m[2].replace(/\s+(of|and|the|&|de|van|von)$/i, '').replace(/^(of|and|the|&)\s+/i, '').trim();
      const toks = name.split(/\s+/);
      while (toks.length && STOP.has(toks[0])) toks.shift();
      if (toks.length < 2 || toks.every(t => /^[A-Z]{2,}$/.test(t))) continue;
      if (toks.some(t => /^\d/.test(t)) || STOP.has(toks[toks.length - 1])) continue;
      name = toks.join(' ');
      if (toks.some(t => /['’]s$/.test(t)) || (/\s(and|&)\s/.test(name) && !ORG.test(name))) continue;
      if (name.length < 5 || name.length > 70) continue;
      const type = ORG.test(name) ? 'org' : (m[1] || toks.length <= 4) ? 'person' : 'other';
      const e = counts.get(name) || { n: 0, type };
      e.n++;
      counts.set(name, e);
    }
  }
  return [...counts.entries()]
    .filter(([, e]) => e.n >= min)
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, limit)
    .map(([name, e]) => [name, e.type, e.n]);
}

export function collectAnswerLeads(threads, limit = 40) {
  const texts = [];
  for (const th of threads) {
    for (const t of th.turns) {
      for (const p of t.ps || []) {
        texts.push({ t: String(p.t || '').replace(/\[\[\d+\]\]/g, '').replace(/\s+/g, ' ').trim(), q: th.q });
      }
    }
  }
  const map = {};
  for (const x of texts) {
    for (const [n, type] of extractNames([{ t: x.t }], 40, 1)) {
      const k = norm(n);
      (map[k] = map[k] || { n, t: type, w: new Set() }).w.add(x.q);
    }
  }
  return Object.values(map).sort((a, b) => b.w.size - a.w.size).slice(0, limit);
}
