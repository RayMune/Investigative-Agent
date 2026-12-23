export const $ = s => document.querySelector(s);
export const $$ = s => [...document.querySelectorAll(s)];
export const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const num = n => Number(n || 0).toLocaleString('en-US');
export const fmt = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
export const gb = mb => mb ? (mb / 1024).toFixed(1) + ' GB' : '';
export const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export const clip = (t, n) => t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + ' ...' : t;
export const plain = t => String(t || '').replace(/\[\[\d+\]\]/g, '').replace(/\s+/g, ' ').trim();
export const reEsc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';
export const ext = (u, label) => safeUrl(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label);
export const slug = s => (s || 'investigation').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'investigation';

let uidN = 0;
export const newId = (p = 'p') => p + (++uidN) + Date.now().toString(36);

let toastT;
export function toast(m) {
  let el = $('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = m;
  clearTimeout(toastT);
  toastT = setTimeout(() => el.remove(), 2600);
}

export function download(data, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function csvCell(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
