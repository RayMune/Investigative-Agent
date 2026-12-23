const ROMAN = '[IVXLC]{1,7}';
const HEAD = [
  [new RegExp(`^(?:APPENDIX|Appendix)\\s+(?:VOLUME|Volume|VOL\\.?|Vol\\.?)\\s+(\\d{1,3}|${ROMAN})\\b`), 'vol', m => 'Vol. ' + m[1]],
  [new RegExp(`^(?:VOLUME|Volume|VOL\\.?|Vol\\.?)\\s+(\\d{1,3}|${ROMAN})\\b`), 'vol', m => 'Vol. ' + m[1]],
  [new RegExp(`^(?:APPENDIX|Appendix)\\s+(\\d{1,3}|[A-Z]|${ROMAN})\\b`), 'vol', m => 'Appendix ' + m[1]],
  [new RegExp(`^(?:PART|Part)\\s+(\\d{1,3}|${ROMAN}|[A-Z])\\b`), 'vol', m => 'Part ' + m[1]],
  [new RegExp(`^(?:CHAPTER|Chapter)\\s+(\\d{1,3}|${ROMAN}|[A-Z][a-z]+)\\b`), 'chap', m => 'Chapter ' + m[1]],
  [/^(?:SCHEDULE|Schedule)\s+(\d{1,3}|[A-Z])\b/, 'chap', m => 'Schedule ' + m[1]],
  [/^(?:INDEX|Index)$/, 'chap', () => 'Index'],
];
const PNUM = [
  /^(?:page|p\.)?\s*[-–—]?\s*(\d{1,4})\s*[-–—]?$/i,
  /^(\d{1,4})\s*[|·]/,
  /[|·]\s*(\d{1,4})$/,
  /^page\s+(\d{1,4})\s+of\s+\d+$/i,
];

export function annotate(chunks) {
  let file = null;
  let vol = '';
  let chap = '';
  let i = 0;
  while (i < chunks.length) {
    const f = chunks[i].f;
    const p = chunks[i].p;
    let j = i;
    let text = '';
    while (j < chunks.length && chunks[j].f === f && chunks[j].p === p) {
      text += '\n' + chunks[j].t;
      j++;
    }
    if (f !== file) {
      file = f;
      vol = '';
      chap = '';
    }
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const found = [];
    for (const l of lines.slice(0, 40)) {
      if (l.length > 70) continue;
      for (const [re, lvl, mk] of HEAD) {
        const m = l.match(re);
        if (m) {
          found.push([lvl, mk(m)]);
          break;
        }
      }
    }
    if (new Set(found.map(x => x[1])).size <= 2) {
      for (const [lvl, name] of found) {
        if (lvl === 'vol') {
          if (name !== vol) {
            vol = name;
            chap = '';
          }
        } else {
          chap = name;
        }
      }
    }
    let n = '';
    const edge = [...lines.slice(-3).reverse(), ...lines.slice(0, 3)];
    for (const l of edge) {
      for (const re of PNUM) {
        const m = l.match(re);
        if (m && +m[1] > 0 && +m[1] <= p) {
          n = m[1];
          break;
        }
      }
      if (n) break;
    }
    const sec = chap || vol;
    for (let k = i; k < j; k++) {
      chunks[k].s = sec;
      chunks[k].n = n;
    }
    i = j;
  }
  return chunks;
}

export function label(c, multiFile) {
  const parts = [];
  if (multiFile) parts.push(c.f.replace(/^.*\//, '').replace(/\.pdf$/i, ''));
  if (c.s) parts.push(c.s);
  if (c.n && String(c.n) !== String(c.p)) parts.push('p. ' + c.n);
  const doc = Number(c.p).toLocaleString('en-US');
  if (c.s || (c.n && String(c.n) !== String(c.p))) return parts.join(', ') + ` (doc page ${doc})`;
  return (parts.length ? parts.join(', ') + ', ' : '') + 'p. ' + doc;
}
