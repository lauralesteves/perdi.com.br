// le-perdi: theme behaviour. No dependencies.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- top bar date ----------
const today = $('[data-today]');
if (today) {
  today.textContent = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

// ---------- light / dark ----------
$$('[data-theme-toggle]').forEach((btn) => btn.addEventListener('click', () => {
  const light = document.documentElement.classList.toggle('lp-light');
  try { localStorage.setItem('lp-theme', light ? 'light' : 'dark'); } catch { /* private mode */ }
}));

// ---------- mobile menu ----------
const menuBtn = $('[data-menu-toggle]');
const menu = $('#lp-menu');
if (menuBtn && menu) {
  const setMenu = (open) => {
    menu.classList.toggle('is-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
  };
  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(!menu.classList.contains('is-open')); });
  menu.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  document.addEventListener('click', (e) => { if (menu.classList.contains('is-open') && !menu.contains(e.target)) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
}

// ---------- loops play only on screen ----------
const loops = $$('video[data-loop]');
if ('IntersectionObserver' in window && !reducedMotion) {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) e.target.play().catch(() => {});
      else e.target.pause();
    }
  }, { threshold: 0.25 });
  loops.forEach((v) => io.observe(v));
} else {
  // Reduced motion: show the poster; a click plays it.
  loops.forEach((v) => v.addEventListener('click', () => (v.paused ? v.play() : v.pause())));
}

// ---------- masonry ----------
// Each card spans as many 4px rows as its height, so columns pack tight while order stays left to right.
function layoutMasonry(grid) {
  grid.classList.add('is-masonry');
  const rowH = 4;
  const gap = parseFloat(getComputedStyle(grid).getPropertyValue('--lp-gap')) || 24;
  for (const card of grid.children) {
    card.style.gridRowEnd = '';
    const h = card.getBoundingClientRect().height;
    card.style.gridRowEnd = `span ${Math.ceil((h + gap) / rowH)}`;
  }
}

$$('[data-masonry]').forEach((grid) => {
  const relayout = () => requestAnimationFrame(() => layoutMasonry(grid));
  relayout();
  $$('img, video', grid).forEach((m) => {
    m.addEventListener(m.tagName === 'IMG' ? 'load' : 'loadedmetadata', relayout, { once: true });
  });
  new ResizeObserver(relayout).observe(grid);
});

// ---------- slider ----------
$$('[data-slider]').forEach((slider) => {
  const track = $('[data-slider-track]', slider);
  const slides = [...track.children];
  const dots = $$('[data-slider-dots] button', slider);
  if (slides.length < 2) return;

  let index = 0;
  const go = (i) => {
    index = (i + slides.length) % slides.length;
    track.scrollTo({ left: slides[index].offsetLeft, behavior: reducedMotion ? 'auto' : 'smooth' });
  };

  // Keep the dots in step with swipes too.
  track.addEventListener('scroll', () => {
    const i = Math.round(track.scrollLeft / track.clientWidth);
    if (i !== index) index = i;
    dots.forEach((d, n) => d.setAttribute('aria-current', String(n === index)));
  }, { passive: true });

  $('[data-slider-prev]', slider)?.addEventListener('click', () => go(index - 1));
  $('[data-slider-next]', slider)?.addEventListener('click', () => go(index + 1));
  dots.forEach((d, n) => d.addEventListener('click', () => go(n)));

  if (!reducedMotion) {
    let timer = setInterval(() => go(index + 1), 6000);
    const stop = () => clearInterval(timer);
    const start = () => { stop(); timer = setInterval(() => go(index + 1), 6000); };
    slider.addEventListener('mouseenter', stop);
    slider.addEventListener('mouseleave', start);
    slider.addEventListener('focusin', stop);
    slider.addEventListener('touchstart', stop, { passive: true });
  }
});

// ---------- share ----------
function toast(text) {
  const el = document.createElement('div');
  el.className = 'lp-toast';
  el.setAttribute('role', 'status');
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 1800);
}

document.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-share]');
  if (!btn) return;
  const { share: url, title } = btn.dataset;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title, url }); } catch { /* cancelled */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('link copiado 📋');
  } catch {
    window.open(`https://wa.me/?text=${encodeURIComponent(`${title} ${url}`)}`, '_blank', 'noopener');
  }
});

// ---------- index (random + search) ----------
let indexPromise;
const loadIndex = () => (indexPromise ??= fetch('/index.json').then((r) => r.json()).then((d) => d.memes));

$$('[data-random]').forEach((btn) => btn.addEventListener('click', async () => {
  const memes = await loadIndex();
  const others = memes.filter((m) => m.u !== location.pathname);
  if (others.length) location.href = others[Math.floor(Math.random() * others.length)].u;
}));

// ---------- 404 ----------
const lostPath = $('[data-lost-path]');
if (lostPath && !location.pathname.endsWith('/404.html')) {
  let path = location.pathname;
  try { path = decodeURIComponent(path); } catch { /* malformed: show it raw */ }
  $('code', lostPath).textContent = path;
  lostPath.hidden = false;
}

// The drop is lost too: poke it and it falls (and complains).
const lostDrop = $('[data-lost-drop]');
if (lostDrop) {
  const moans = ['ei, para de cutucar a gota 💧', 'ela também tá perdida, tá?', 'agora ela ficou tonta 😵‍💫', 'tá, já entendeu que é 404'];
  let pokes = 0;
  lostDrop.addEventListener('click', () => {
    toast(moans[pokes++ % moans.length]);
    if (reducedMotion) return;
    lostDrop.classList.remove('is-falling');
    void lostDrop.offsetWidth; // restart the animation
    lostDrop.classList.add('is-falling');
  });
  lostDrop.addEventListener('animationend', (e) => {
    if (e.animationName === 'lp-lost-fall') lostDrop.classList.remove('is-falling');
  });
}

// Swap the latest memes (server-rendered fallback) for 4 random ones.
const lostMemes = $('[data-lost-memes]');
if (lostMemes) {
  loadIndex().then((memes) => {
    const pool = [...memes];
    const pick = [];
    while (pick.length < 4 && pool.length) pick.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    if (!pick.length) return;
    lostMemes.replaceChildren(...pick.map((m) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = m.u;
      const thumb = document.createElement('span');
      thumb.className = 'lp-lost__thumb';
      if (m.i) {
        const img = document.createElement('img');
        img.src = m.i; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
        // The thumb got lost too: no broken image icon.
        img.addEventListener('error', () => {
          const ph = document.createElement('span');
          ph.className = 'lp-rank__ph'; ph.textContent = '🙈';
          img.replaceWith(ph);
        }, { once: true });
        thumb.append(img);
      } else {
        const ph = document.createElement('span');
        ph.className = 'lp-rank__ph'; ph.textContent = '▶';
        thumb.append(ph);
      }
      const title = document.createElement('span');
      title.className = 'lp-lost__title';
      title.textContent = m.t;
      a.append(thumb, title);
      li.append(a);
      return li;
    }));
  }).catch(() => { /* keep the server-rendered ones */ });
}

const search = $('[data-search]');
if (search) {
  const header = search.closest('.lp-header');
  const input = $('[data-search-input]', search);
  const toggle = $('[data-search-toggle]', search);
  const results = $('[data-search-results]', search);
  const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const item = (m) => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = m.u;
    if (m.i) {
      const img = document.createElement('img');
      img.src = m.i; img.alt = ''; img.loading = 'lazy';
      a.append(img);
    } else {
      const ph = document.createElement('span');
      ph.className = 'lp-rank__ph'; ph.textContent = '▶';
      a.append(ph);
    }
    const text = document.createElement('span');
    text.textContent = m.t;
    const tags = document.createElement('small');
    tags.textContent = m.g.map((g) => `#${g}`).join(' ');
    text.append(tags);
    a.append(text);
    li.append(a);
    return li;
  };

  const render = async () => {
    const q = norm(input.value.trim().replace(/^#/, ''));
    results.replaceChildren();
    results.hidden = !q;
    if (!q) return;
    const hits = (await loadIndex())
      .filter((m) => norm(m.t).includes(q) || m.g.some((g) => norm(g).includes(q)))
      .slice(0, 12);
    if (!hits.length) {
      const li = document.createElement('li');
      li.className = 'lp-hsearch__empty';
      li.textContent = 'Nada. Tenta outra palavra.';
      results.append(li);
      return;
    }
    hits.forEach((m) => results.append(item(m)));
  };

  const isOpen = () => header.classList.contains('is-searching');
  const open = () => {
    header.classList.add('is-searching');
    toggle.setAttribute('aria-expanded', 'true');
    toggle.setAttribute('aria-label', 'fechar busca');
    input.tabIndex = 0;
    input.focus();
    loadIndex();
  };
  const close = () => {
    header.classList.remove('is-searching');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'buscar');
    input.tabIndex = -1;
    input.value = '';
    results.hidden = true;
    results.replaceChildren();
  };

  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(render, 120); });
  toggle.addEventListener('click', () => (isOpen() ? close() : open()));
  $('[data-search-form]', search).addEventListener('submit', (e) => {
    e.preventDefault();
    const first = $('a', results);
    if (first) location.href = first.href;
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); toggle.focus(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); $('a', results)?.focus(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !isOpen() && !/input|textarea|select/i.test(document.activeElement.tagName)) {
      e.preventDefault();
      open();
    }
  });
  document.addEventListener('click', (e) => { if (isOpen() && !search.contains(e.target)) close(); });
}

// ---------- contact form ----------
const contactForm = $('[data-contact]');
if (contactForm) {
  const status = $('[data-contact-status]', contactForm);
  const say = (text, ok) => { status.textContent = text; status.className = `lp-form__status ${ok ? 'is-ok' : 'is-error'}`; };
  contactForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('button[type="submit"]', contactForm);
    btn.disabled = true;
    say('enviando…', true);
    try {
      const res = await fetch(contactForm.action, { method: 'POST', body: new FormData(contactForm) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Não deu pra enviar agora.');
      contactForm.reset();
      say('Mensagem enviada! Valeu 💜', true);
    } catch (err) {
      say(err.message || 'Não deu pra enviar agora. Tenta daqui a pouco.', false);
    } finally {
      btn.disabled = false;
      window.turnstile?.reset();
    }
  });
}
