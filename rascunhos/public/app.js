// Drafts page: lists /api/rascunhos and posts aprovar/deletar to the same origin.
(() => {
  const root = document.documentElement;
  const THEME = 'lp-theme';
  const applyTheme = () => root.classList.toggle('lp-light', localStorage.getItem(THEME) === 'light');
  applyTheme();

  const $ = (s) => document.querySelector(s);
  const msg = $('[data-msg]');
  const say = (text) => { msg.textContent = text; msg.hidden = !text; };
  const LABEL = { aprovar: ['aprovando…', 'aprovado ✓'], deletar: ['deletando…', 'deletado'] };
  const KIND = { loop: 'GIF', video: 'VÍDEO', youtube: 'YOUTUBE' };

  function fmtDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  let pending = 0;
  function updateCount() {
    $('[data-count]').textContent = pending === 1 ? '1 rascunho esperando aprovação' : `${pending} rascunhos esperando aprovação`;
    $('[data-empty]').hidden = pending > 0;
  }

  function card(d) {
    const el = $('template[data-card]').content.firstElementChild.cloneNode(true);
    const media = el.querySelector('.lp-card__media');
    const src = d.kind === 'image' ? d.media : d.poster;
    if (src) {
      const img = document.createElement('img');
      img.src = src;
      img.alt = d.title;
      img.loading = 'lazy';
      img.decoding = 'async';
      if (d.width && d.height) { img.width = d.width; img.height = d.height; }
      media.prepend(img);
      media.href = d.media || src;
    } else if (d.media) {
      const v = document.createElement('video');
      Object.assign(v, { src: d.media, muted: true, loop: true, playsInline: true, controls: true, preload: 'metadata' });
      media.prepend(v);
      media.removeAttribute('href');
    }
    const badge = media.querySelector('.lp-badge');
    if (KIND[d.kind]) { badge.textContent = KIND[d.kind]; badge.hidden = false; }
    el.querySelector('.lp-card__title').textContent = d.title;
    el.querySelector('.lp-rasc__tags').textContent = d.tags.map((t) => `#${t}`).join(' ');
    const problems = el.querySelector('.lp-rasc__problems');
    for (const [list, cls] of [[d.errors, 'is-error'], [d.warnings, 'is-warn']]) {
      for (const p of list) {
        const li = document.createElement('li');
        li.className = cls;
        li.textContent = p;
        problems.append(li);
      }
    }
    const time = el.querySelector('time');
    if (d.date) { time.dateTime = d.date; time.textContent = fmtDate(d.date); }
    const ok = el.querySelector('[data-action="aprovar"]');
    if (d.errors.length) { ok.disabled = true; ok.title = 'corrija os erros antes de aprovar'; }
    el.querySelectorAll('[data-action]').forEach((btn) => btn.addEventListener('click', () => act(btn, el, d)));
    return el;
  }

  async function act(btn, el, d) {
    const action = btn.dataset.action;
    if (action === 'deletar' && !confirm(`Deletar "${d.slug}"? Vai pra .trash (some de vez em 7 dias).`)) return;
    if (action === 'aprovar' && !dry && !confirm(`Publicar "${d.title}"? Sobe a mídia pro R2 e faz o commit no GitHub.`)) return;
    const buttons = el.querySelectorAll('[data-action]');
    const idle = btn.textContent;
    buttons.forEach((b) => { b.disabled = true; });
    btn.textContent = LABEL[action][0];
    say('');
    let res, data = {};
    try {
      res = await fetch(`/api/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: d.slug }),
      });
      data = await res.json().catch(() => ({}));
    } catch (e) {
      say(`o servidor não respondeu (${e.message})`);
    }
    if (res && res.ok && data.ok) {
      btn.textContent = data.dryRun ? 'simulado ✓' : LABEL[action][1];
      if (data.dryRun) {
        say(`simulação de ${d.slug}: ${data.actions.join(' · ')}`);
        buttons.forEach((b) => { b.disabled = false; });
        btn.textContent = idle;
        return;
      }
      el.classList.add(action === 'aprovar' ? 'is-approved' : 'is-deleted');
      if (action === 'aprovar') say(`publicado: ${data.url} (o Pages leva ~1 min pra buildar)`);
      pending--;
      updateCount();
      if (action === 'deletar') setTimeout(() => el.remove(), 600);
    } else {
      if (res) say(`não deu pra ${action} ${d.slug}: ${data.error || res.status}`);
      buttons.forEach((b) => { b.disabled = false; });
      if (d.errors.length) el.querySelector('[data-action="aprovar"]').disabled = true;
      btn.textContent = idle;
    }
  }

  let dry = false;
  async function load() {
    try {
      const res = await fetch('/api/rascunhos', { cache: 'no-store' });
      const data = await res.json();
      dry = data.dryRun;
      $('[data-dry]').hidden = !dry;
      const list = $('[data-list]');
      list.replaceChildren(...data.drafts.map(card));
      pending = data.drafts.length;
      updateCount();
    } catch (e) {
      $('[data-count]').textContent = `não consegui carregar os rascunhos (${e.message})`;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('[data-theme-toggle]').addEventListener('click', () => {
      localStorage.setItem(THEME, root.classList.contains('lp-light') ? 'dark' : 'light');
      applyTheme();
    });
    load();
  });
})();
