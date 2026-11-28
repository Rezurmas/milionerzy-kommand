/* Droga do Miliona – panel organizatora (/admin). Bez frameworków.
   Widoki: logowanie, zestawy, edytor zestawu, nowa gra, lista gier, szczegóły gry. */
(function () {
  'use strict';

  const LETTERS = ['A', 'B', 'C', 'D'];
  const LEVELS = 12;
  const LIMITS = { name: 100, question: 300, answer: 120, note: 400 };
  const MAX_FILE = 1.5 * 1024 * 1024;
  const DEFAULT_LADDER = [
    [500, false], [1000, true], [2000, false], [5000, false], [10000, false], [20000, false],
    [40000, true], [75000, false], [125000, false], [250000, false], [500000, false], [1000000, false],
  ].map(([amount, safe]) => ({ amount, safe }));
  const DEFAULT_SETTINGS = {
    currency: 'zł', lifelines: ['fifty', 'audience', 'phone'], fffSeconds: 20, fffSingleSeconds: 12, fffRevealMs: 6000,
    audienceSeconds: 20, phoneSeconds: 30, audienceLive: true, revealDelayMs: 2500, suspenseByLevel: true, sounds: true,
  };
  const LIFELINE_NAMES = { fifty: '50:50', audience: 'Pytanie do publiczności', phone: 'Telefon do przyjaciela' };
  const PHASES = {
    LOBBY: 'Lobby', FFF_QUESTION: 'Eliminacje – pytanie', FFF_RESULTS: 'Eliminacje – wyniki', INTRO_PLAYER: 'Gracz w fotelu',
    Q_READY: 'Pytanie gotowe', Q_SHOWN: 'Pytanie', Q_ANSWERS: 'Odpowiedzi', Q_SELECTED: 'Zaznaczona odpowiedź',
    Q_LOCKED: 'Ostateczna odpowiedź', Q_REVEAL: 'Wynik', GAME_OVER: 'Koniec rundy', WIN: 'Wygrana', ENDED: 'Zakończona',
  };
  const REASONS = { wrong: 'błędna odpowiedź', walkAway: 'rezygnacja', win: 'wygrana' };

  const M = window.Milion || {
    store: { get: () => null, set: () => {}, del: () => {} },
    fmt: { money: (n, c) => String(n) + (c ? ' ' + c : '') },
  };

  const $view = document.getElementById('view');
  const $main = document.getElementById('main');
  const $nav = document.getElementById('nav');
  const $user = document.getElementById('user');
  const $userName = document.getElementById('user-name');
  const $toast = document.getElementById('toast');

  let me = null;               // { login } po zalogowaniu
  let editor = null;           // stan edytora, gdy otwarty
  let currentHash = '';
  const createdLinks = {};     // gameId → odpowiedź POST /api/games lub nowy link (tylko w pamięci karty)

  // ---------- Pomocnicze ----------
  let uidN = 0;
  const uid = (p) => (p || 'f') + '-' + (++uidN);

  // h('div', { class, onclick, ... }, dzieci…) – tekst zawsze jako textContent (bez innerHTML).
  function h(tag, props) {
    const el = document.createElement(tag);
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'indeterminate') el[k] = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    const kids = Array.prototype.slice.call(arguments, 2).flat(Infinity);
    for (const kid of kids) {
      if (kid === undefined || kid === null || kid === false) continue;
      el.append(kid instanceof Node ? kid : String(kid));
    }
    return el;
  }

  function plural(n, one, few, many) {
    const n10 = n % 10; const n100 = n % 100;
    if (n === 1) return one;
    if (n10 >= 2 && n10 <= 4 && !(n100 >= 12 && n100 <= 14)) return few;
    return many;
  }
  const countText = (n, one, few, many) => n + ' ' + plural(n, one, few, many);
  const qCount = (n) => countText(n, 'pytanie', 'pytania', 'pytań');
  const fCount = (n) => countText(n, 'eliminacja', 'eliminacje', 'eliminacji');

  function fmtDate(ts) {
    if (!ts) return '–';
    try { return new Date(ts).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }); } catch (e) { return new Date(ts).toISOString(); }
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  let toastTimer = null;
  function toast(msg, kind) {
    $toast.textContent = msg;
    $toast.className = 'toast' + (kind ? ' toast--' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $toast.className = 'toast hidden'; }, 4500);
  }

  function lockIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '18'); svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'ico');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M7 10V7a5 5 0 0 1 10 0v3h1.5c.8 0 1.5.7 1.5 1.5v9c0 .8-.7 1.5-1.5 1.5h-13C4.7 22 4 21.3 4 20.5v-9C4 10.7 4.7 10 5.5 10H7zm2 0h6V7a3 3 0 0 0-6 0v3z');
    p.setAttribute('fill', 'currentColor');
    svg.append(p);
    return svg;
  }

  async function copyText(text, btn) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const ta = h('textarea', { class: 'sr-only', 'aria-hidden': 'true' }); ta.value = text;
      document.body.append(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
    }
    if (btn) {
      const old = btn.textContent;
      btn.textContent = ok ? 'Skopiowano ✓' : 'Nie udało się';
      setTimeout(() => { btn.textContent = old; }, 1800);
    }
    if (!ok) toast('Nie udało się skopiować – zaznacz tekst i skopiuj ręcznie.', 'bad');
  }

  function download(name, text, type) {
    const blob = new Blob([text], { type });
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  // ---------- API ----------
  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: body !== undefined ? { 'content-type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      return { status: 0, ok: false, data: { ok: false, error: 'OFFLINE', message: 'Brak połączenia z serwerem.' } };
    }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!data) data = res.ok ? {} : { ok: false, error: 'HTTP_' + res.status, message: 'Błąd serwera (' + res.status + ').' };
    if (res.status === 401 && url !== '/api/login' && url !== '/api/me') {
      me = null;
      editor = null;
      showLogin('Sesja wygasła – zaloguj się ponownie.');
    }
    return { status: res.status, ok: res.ok, data };
  }

  // ---------- Szkielet widoku ----------
  function pageTitle(text, extra) {
    return h('div', { class: 'page-head' },
      h('div', { class: 'lz lz--sm page-title' }, h('div', { class: 'lz-in' }, h('h1', { tabindex: '-1', text }))),
      extra || null);
  }

  function render(nodes, navKey) {
    $view.replaceChildren(...[].concat(nodes).filter((n) => n !== null && n !== undefined && n !== false));
    for (const a of $nav.querySelectorAll('a')) {
      if (a.dataset.nav === navKey) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    const h1 = $view.querySelector('h1');
    if (h1) h1.focus({ preventScroll: true });
  }

  function errorBox(message, list) {
    return h('div', { class: 'alert alert--bad', role: 'alert' },
      h('p', { text: message }),
      list && list.length ? h('ul', null, list.map((e) => h('li', null, e.path ? h('strong', { text: e.path + ': ' }) : null, e.message))) : null);
  }

  function field(label, input, opts) {
    opts = opts || {};
    if (!input.id) input.id = uid('in');
    const hintId = opts.hint ? uid('hint') : null;
    if (hintId) input.setAttribute('aria-describedby', hintId);
    return h('div', { class: 'field' + (opts.class ? ' ' + opts.class : '') },
      h('label', { class: 'field__label', for: input.id, text: label }),
      input,
      opts.hint ? h('p', { class: 'field__hint', id: hintId, text: opts.hint }) : null);
  }

  // ---------- Logowanie ----------
  function showLogin(message) {
    $nav.classList.add('hidden');
    $user.classList.add('hidden');
    const login = h('input', { type: 'text', name: 'login', autocomplete: 'username', required: true, autocapitalize: 'none', spellcheck: 'false' });
    const pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
    const msg = h('div', { class: 'login-msg', 'aria-live': 'polite' }, message ? errorBox(message) : null);
    const btn = h('button', { type: 'submit', class: 'btn btn--primary btn--wide', text: 'Zaloguj' });
    const form = h('form', {
      class: 'card login-card', novalidate: true,
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!login.value.trim() || !pass.value) { msg.replaceChildren(errorBox('Podaj login i hasło.')); return; }
        btn.disabled = true;
        const r = await api('POST', '/api/login', { login: login.value.trim(), password: pass.value });
        btn.disabled = false;
        if (!r.ok) { msg.replaceChildren(errorBox(r.data.message || 'Nie udało się zalogować.')); pass.value = ''; pass.focus(); return; }
        setUser({ login: r.data.login });
        route();
      },
    },
    h('img', { src: '/assets/logo.svg', alt: 'Droga do Miliona', class: 'login-logo' }),
    h('h1', { class: 'login-title', tabindex: '-1', text: 'Panel organizatora' }),
    h('p', { class: 'muted', text: 'Tu przygotujesz pytania i utworzysz grę z linkiem dla prowadzącego.' }),
    msg,
    field('Login', login),
    field('Hasło', pass),
    btn);
    $view.replaceChildren(h('div', { class: 'login-wrap' }, form));
    login.focus();
  }

  function setUser(u) {
    me = u;
    $userName.textContent = u.login;
    $nav.classList.remove('hidden');
    $user.classList.remove('hidden');
  }

  document.getElementById('logout').addEventListener('click', async () => {
    if (editor && editor.dirty && !window.confirm('Masz niezapisane zmiany w zestawie. Wylogować mimo to?')) return;
    editor = null;
    await api('POST', '/api/logout', {});
    me = null;
    showLogin();
    toast('Wylogowano.');
  });

  // ---------- Lista zestawów ----------
  async function viewSets() {
    render([pageTitle('Zestawy pytań'), h('p', { class: 'adm-loading', text: 'Ładowanie…' })], 'sets');
    const r = await api('GET', '/api/sets');
    if (!me) return;
    if (!r.ok) { render([pageTitle('Zestawy pytań'), errorBox(r.data.message)], 'sets'); return; }
    const sets = r.data;

    const nameInput = h('input', { type: 'text', maxlength: String(LIMITS.name), placeholder: 'np. Biologia – klasa 7b', required: true });
    const createMsg = h('div', { 'aria-live': 'polite' });
    const createForm = h('form', {
      class: 'inline-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        const name = nameInput.value.trim();
        if (!name) { createMsg.replaceChildren(errorBox('Podaj nazwę zestawu.')); nameInput.focus(); return; }
        const res = await api('POST', '/api/sets', { name });
        if (!res.ok) { createMsg.replaceChildren(errorBox(res.data.message)); return; }
        location.hash = '#/set/' + res.data.id;
      },
    }, field('Nazwa nowego zestawu', nameInput, { class: 'grow' }), h('button', { type: 'submit', class: 'btn btn--primary', text: 'Utwórz zestaw' }));

    const fileInput = h('input', { type: 'file', accept: '.json,.csv,application/json,text/csv', class: 'sr-only', id: uid('file') });
    const importMsg = h('div', { 'aria-live': 'polite' });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      importMsg.replaceChildren(h('p', { class: 'muted', text: 'Importuję…' }));
      const res = await importFile(file);
      if (res.ok) {
        await viewSets();
        const box = document.getElementById('import-msg');
        if (box) {
          box.replaceChildren(h('div', { class: 'alert alert--ok', role: 'status' },
            h('p', null, h('strong', { text: 'Zaimportowano: ' }), qCount(res.data.questionCount) + ' i ' + fCount(res.data.fffCount) + '.'),
            h('p', { class: 'muted', text: 'Treść pytań nie jest pokazywana – możesz od razu utworzyć grę (import „na ślepo”).' })));
        }
      } else {
        importMsg.replaceChildren(errorBox(res.data.message || 'Import nie powiódł się.', res.data.errors));
      }
    });
    importMsg.id = 'import-msg';

    const tools = h('section', { class: 'card tools', 'aria-labelledby': 'tools-h' },
      h('h2', { id: 'tools-h', class: 'label', text: 'Dodaj zestaw' }),
      createForm, createMsg,
      h('div', { class: 'tools__row' },
        h('label', { class: 'btn', for: fileInput.id, tabindex: '0', role: 'button', onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } } }, 'Importuj plik .json / .csv'),
        fileInput,
        h('button', { type: 'button', class: 'btn btn--ghost', onclick: downloadTemplate, text: 'Pobierz szablon CSV' }),
        h('p', { class: 'field__hint', text: 'CSV: separator ; lub , – kolumny typ;poziom;pytanie;A;B;C;D;poprawna;usun5050;notatka. Import pokazuje tylko liczbę pytań.' })),
      importMsg);

    const list = sets.length ? h('ul', { class: 'set-list' }, sets.map(setItem)) :
      h('p', { class: 'card muted', text: 'Nie masz jeszcze żadnego zestawu. Utwórz nowy albo zaimportuj plik.' });

    render([pageTitle('Zestawy pytań'), tools, h('h2', { class: 'section-h', text: 'Twoje zestawy (' + sets.length + ')' }), list], 'sets');
  }

  function setItem(s) {
    const locked = s.locked;
    const ready = s.questionCount >= 12 && s.fffCount >= 1;
    const del = async () => {
      if (!window.confirm('Usunąć zestaw „' + s.name + '”? Tej operacji nie można cofnąć.')) return;
      const r = await api('DELETE', '/api/sets/' + encodeURIComponent(s.id));
      if (!r.ok) { toast(r.data.message, 'bad'); return; }
      toast('Usunięto zestaw.');
      viewSets();
    };
    const dup = async () => {
      const r = await api('POST', '/api/sets/' + encodeURIComponent(s.id) + '/duplicate', {});
      if (!r.ok) { toast(r.data.message, 'bad'); return; }
      toast('Utworzono kopię „' + r.data.name + '”.', 'ok');
      viewSets();
    };
    const exp = (fmt) => locked
      ? h('button', { type: 'button', class: 'btn btn--sm btn--ghost', disabled: true, text: 'Eksport ' + fmt.toUpperCase() })
      : h('a', { class: 'btn btn--sm btn--ghost', href: '/api/sets/' + encodeURIComponent(s.id) + '/export?format=' + fmt, download: '', text: 'Eksport ' + fmt.toUpperCase() });
    return h('li', { class: 'card set-item' + (locked ? ' is-locked' : '') },
      h('div', { class: 'set-item__main' },
        h('h3', { class: 'set-item__name' }, locked ? h('span', { class: 'lock-badge', title: 'Trwa gra na tym zestawie' }, lockIcon(), h('span', { class: 'sr-only', text: 'Zablokowany: ' })) : null, s.name),
        h('p', { class: 'set-item__meta' },
          h('span', { text: qCount(s.questionCount) }), ' · ', h('span', { text: fCount(s.fffCount) }), ' · ',
          h('span', { class: 'muted', text: 'zmieniono ' + fmtDate(s.updatedAt) })),
        locked ? h('p', { class: 'set-item__note warn', text: 'Trwa gra na tym zestawie – do jej zakończenia nie można go oglądać ani zmieniać.' })
          : (!ready ? h('p', { class: 'set-item__note muted', text: 'Do gry potrzeba co najmniej 12 pytań i 1 pytania eliminacyjnego.' }) : null)),
      h('div', { class: 'set-item__actions' },
        locked ? h('button', { type: 'button', class: 'btn btn--sm', disabled: true, text: 'Edytuj' })
          : h('a', { class: 'btn btn--sm', href: '#/set/' + encodeURIComponent(s.id), text: 'Edytuj' }),
        h('a', { class: 'btn btn--sm' + (ready && !locked ? ' btn--primary' : ''), href: '#/new/' + encodeURIComponent(s.id), 'aria-disabled': (!ready || locked) ? 'true' : null, text: 'Utwórz grę' }),
        h('button', { type: 'button', class: 'btn btn--sm btn--ghost', disabled: locked, onclick: dup, text: 'Duplikuj' }),
        exp('json'), exp('csv'),
        h('button', { type: 'button', class: 'btn btn--sm btn--ghost btn--del', disabled: locked, onclick: del, text: 'Usuń' })));
  }

  async function importFile(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const format = ext === 'csv' ? 'csv' : ext === 'json' ? 'json' : null;
    if (!format) return { ok: false, data: { message: 'Wybierz plik z rozszerzeniem .json albo .csv.' } };
    if (file.size > MAX_FILE) return { ok: false, data: { message: 'Plik jest za duży (najwyżej 1,5 MB).' } };
    const buf = await file.arrayBuffer();
    let text;
    // Excel w Polsce czasem zapisuje CSV w Windows-1250 – wtedy dekodujemy tak.
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) {
      try { text = new TextDecoder('windows-1250').decode(buf); } catch (e2) { text = new TextDecoder('utf-8').decode(buf); }
    }
    const name = file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim().slice(0, LIMITS.name);
    return api('POST', '/api/sets/import', { name, format, content: text });
  }

  function downloadTemplate() {
    const rows = [
      ['typ', 'poziom', 'pytanie', 'A', 'B', 'C', 'D', 'poprawna', 'usun5050', 'notatka'],
      ['pytanie', '1', 'Ile nóg ma pająk?', '6', '8', '10', '4', 'B', 'CD', 'Pająki to pajęczaki, nie owady.'],
      ['pytanie', '2', 'Stolica Polski to:', 'Kraków', 'Gdańsk', 'Warszawa', 'Poznań', 'C', '', ''],
      ['kolejnosc', '', 'Ułóż od najmniejszego:', 'Tkanka', 'Atom', 'Narząd', 'Komórka', 'BDAC', '', ''],
      ['eliminacja', '', 'Która planeta jest największa?', 'Mars', 'Jowisz', 'Ziemia', 'Wenus', 'B', '', ''],
    ];
    const q = (v) => (/[;"\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    download('szablon-pytan.csv', '﻿' + rows.map((r) => r.map(q).join(';')).join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
  }

  // ---------- Szacunek: na ilu graczy wystarczy zestaw ----------
  // Szczebel r z n → poziom round(1 + (r−1)·11/(n−1)) (PROTOKOL 10.3); brak pytań → najbliższy poziom.
  function stepLevel(r, n) { return n <= 1 ? 1 : Math.round(1 + (r - 1) * (LEVELS - 1) / (n - 1)); }
  function nearestLevel(counts, L) {
    for (let d = 0; d < LEVELS; d++) {
      if (counts[L - 1 - d] > 0) return L - d;
      if (counts[L - 1 + d] > 0) return L + d;
    }
    return null;
  }
  // → { players, weak: [poziomy, które ograniczają] }
  function estimatePlayers(counts, n) {
    const total = counts.reduce((a, b) => a + b, 0);
    if (!total || n < 1) return { players: 0, weak: [] };
    const need = {};
    for (let r = 1; r <= n; r++) {
      const L = nearestLevel(counts, stepLevel(r, n));
      need[L] = (need[L] || 0) + 1;
    }
    const caps = Object.keys(need).map((L) => ({ L: Number(L), cap: Math.floor(counts[L - 1] / need[L]) }));
    const byTotal = Math.floor(total / n);
    const players = Math.min(byTotal, ...caps.map((c) => c.cap));
    const weak = caps.filter((c) => c.cap === players && c.cap < byTotal).map((c) => c.L).sort((a, b) => a - b);
    return { players, weak };
  }
  function capacityNode(counts, n) {
    const est = estimatePlayers(counts, n);
    const txt = 'Zestaw wystarczy na ok. ' + countText(est.players, 'gracza', 'graczy', 'graczy') + ' bez powtórek pytań (drabinka: ' +
      countText(n, 'szczebel', 'szczeble', 'szczebli') + ').';
    const low = est.players < 3;
    return h('p', { class: 'capacity' + (low ? ' warn' : ''), role: low ? 'alert' : null },
      h('span', { text: (low ? '⚠ ' : '') + txt }),
      low ? h('span', { text: ' To mało na lekcję – dodaj pytania' + (est.weak.length ? ', zwłaszcza na ' + (est.weak.length === 1 ? 'poziomie ' : 'poziomach ') + est.weak.join(', ') : ' na wszystkich poziomach') + '.' }) : null,
      h('span', { class: 'capacity__note', text: ' Liczone tak, jakby każdy gracz doszedł do końca drabinki – w praktyce zwykle starczy na więcej.' }));
  }
  const ladderLength = () => loadGameConfig().ladder.length;

  // ---------- Edytor zestawu ----------
  const objIds = new WeakMap();
  const oid = (o) => { if (!objIds.has(o)) objIds.set(o, ++uidN); return objIds.get(o); };

  async function viewEditor(id) {
    render([pageTitle('Edycja zestawu'), h('p', { class: 'adm-loading', text: 'Ładowanie…' })], 'sets');
    const r = await api('GET', '/api/sets/' + encodeURIComponent(id));
    if (!me) return;
    if (!r.ok) {
      render([pageTitle('Edycja zestawu'), errorBox(r.data.message), h('a', { class: 'btn', href: '#/sets', text: '← Wróć do zestawów' })], 'sets');
      return;
    }
    editor = {
      id, name: r.data.name, questions: r.data.questions || [], fff: r.data.fff || [],
      dirty: false, saving: false, errs: new Map(), nameErr: null, general: [], focusEls: new Map(), cards: new Map(),
    };
    renderEditor();
  }

  function markDirty() {
    if (!editor) return;
    editor.dirty = true;
    const st = document.getElementById('ed-status');
    if (st) { st.textContent = 'Niezapisane zmiany'; st.className = 'ed-status is-dirty'; }
  }

  function errFor(obj, key) {
    const e = editor.errs.get(obj);
    return e && e[key] ? e[key] : null;
  }

  function errNode(msgs) {
    if (!msgs || !msgs.length) return null;
    return h('p', { class: 'err', id: uid('err') }, msgs.join(' '));
  }

  // Pole tekstowe z opisem błędu podpiętym przez aria-describedby.
  function edText(obj, key, label, opts) {
    opts = opts || {};
    const errKey = opts.errKey || key;
    const msgs = errFor(obj, errKey);
    const get = opts.get || (() => obj[key]);
    const set = opts.set || ((v) => { obj[key] = v; });
    const input = opts.multiline
      ? h('textarea', { rows: String(opts.rows || 2), maxlength: String(opts.max), placeholder: opts.placeholder || null })
      : h('input', { type: 'text', maxlength: String(opts.max), placeholder: opts.placeholder || null });
    input.value = get() || '';
    input.id = uid('ed');
    input.addEventListener('input', () => { set(input.value); markDirty(); });
    const err = errNode(msgs);
    if (err) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', err.id); }
    editor.focusEls.set(oid(obj) + ':' + errKey, input);
    return h('div', { class: 'field' + (msgs ? ' has-err' : '') + (opts.class ? ' ' + opts.class : '') },
      h('label', { class: 'field__label' + (opts.letter ? ' field__label--letter' : ''), for: input.id }, opts.letter ? h('span', { class: 'ans-letter', text: label + ':' }) : label),
      input, err);
  }

  // Grupa przycisków-pigułek (radio / checkbox).
  function pills(opts) {
    const name = uid('pill');
    const msgs = opts.errs;
    const err = errNode(msgs);
    const fs = h('fieldset', { class: 'pills' + (msgs ? ' has-err' : ''), 'aria-describedby': err ? err.id : null },
      h('legend', { class: 'field__label', text: opts.legend }),
      h('div', { class: 'pills__row' }, opts.items.map((it) => {
        const input = h('input', { type: opts.type, name, value: it.value, checked: !!it.checked, disabled: !!it.disabled, class: 'pill__input' });
        input.addEventListener('change', () => opts.onchange(it.value, input.checked, input));
        if (opts.focusKey) editor.focusEls.set(opts.focusKey + ':' + it.value, input);
        return h('label', { class: 'pill' + (it.cls ? ' ' + it.cls : '') }, input, h('span', { class: 'pill__face' }, it.label));
      })),
      opts.hint ? h('p', { class: 'field__hint', text: opts.hint }) : null,
      err);
    if (opts.focusKey) editor.focusEls.set(opts.focusKey, fs.querySelector('input'));
    return fs;
  }

  function emptyQuestion(level) {
    return { level, text: '', answers: { A: '', B: '', C: '', D: '' }, correct: null };
  }
  function emptyFff() {
    return { type: 'order', text: '', answers: { A: '', B: '', C: '', D: '' }, order: ['A', 'B', 'C', 'D'] };
  }

  function rerenderCard(obj, focusKey) {
    const old = editor.cards.get(obj);
    if (!old) return;
    const fresh = editor.questions.includes(obj) ? questionCard(obj) : fffCard(obj);
    old.replaceWith(fresh);
    if (focusKey) { const el = editor.focusEls.get(focusKey); if (el) el.focus(); }
  }

  function questionCard(q) {
    const id = oid(q);
    const sameLevel = editor.questions.filter((x) => x.level === q.level);
    const pos = sameLevel.indexOf(q) + 1;
    const levelSel = h('select', { id: uid('lvl') });
    for (let l = 1; l <= LEVELS; l++) levelSel.append(h('option', { value: String(l), selected: q.level === l, text: 'Poziom ' + l }));
    levelSel.addEventListener('change', () => {
      q.level = Number(levelSel.value); markDirty(); renderEditor({ focus: id + ':level', keepScroll: false });
    });
    editor.focusEls.set(id + ':level', levelSel);
    const lvlErr = errNode(errFor(q, 'level'));

    const fifty = q.fiftyRemove || [];
    const card = h('article', { class: 'card qcard', 'aria-label': 'Pytanie ' + pos + ' na poziomie ' + q.level },
      h('div', { class: 'qcard__head' },
        h('h4', { class: 'qcard__title', text: 'Pytanie ' + pos }),
        h('div', { class: 'qcard__level' }, h('label', { class: 'sr-only', for: levelSel.id, text: 'Poziom trudności' }), levelSel),
        h('div', { class: 'qcard__tools' },
          h('button', { type: 'button', class: 'btn btn--sm btn--ghost', onclick: () => duplicateItem('questions', q), text: 'Duplikuj' }),
          h('button', { type: 'button', class: 'btn btn--sm btn--ghost btn--del', onclick: () => removeItem('questions', q), text: 'Usuń' }))),
      lvlErr,
      generalErrs(q),
      edText(q, 'text', 'Treść pytania', { max: LIMITS.question, multiline: true, rows: 2 }),
      h('div', { class: 'ans-grid' + (errFor(q, 'answers') ? ' has-err' : '') }, LETTERS.map((L) => edText(q, L, L, {
        max: LIMITS.answer, letter: true, errKey: 'answers.' + L,
        class: q.correct === L ? 'is-correct' : (fifty.includes(L) ? 'is-fifty' : ''),
        get: () => q.answers[L], set: (v) => { q.answers[L] = v; },
      }))),
      errNode(errFor(q, 'answers')),
      h('div', { class: 'qcard__pills' },
        pills({
          legend: 'Poprawna odpowiedź', type: 'radio', focusKey: id + ':correct', errs: errFor(q, 'correct'),
          items: LETTERS.map((L) => ({ value: L, label: L, checked: q.correct === L, cls: 'pill--ok' })),
          onchange: (L) => {
            q.correct = L;
            if (q.fiftyRemove && q.fiftyRemove.includes(L)) { q.fiftyRemove = q.fiftyRemove.filter((x) => x !== L); if (!q.fiftyRemove.length) delete q.fiftyRemove; }
            markDirty(); rerenderCard(q, id + ':correct:' + L);
          },
        }),
        pills({
          legend: 'Usuń przy 50:50 (opcjonalnie)', type: 'checkbox', focusKey: id + ':fiftyRemove', errs: errFor(q, 'fiftyRemove'),
          hint: fifty.length === 2 ? 'Wybrane dwie błędne odpowiedzi.' : (fifty.length === 1 ? 'Zaznacz jeszcze jedną – albo żadnej (wtedy losowo).' : 'Brak wyboru = serwer wylosuje dwie błędne.'),
          items: LETTERS.map((L) => ({ value: L, label: L, checked: fifty.includes(L), disabled: q.correct === L || (fifty.length >= 2 && !fifty.includes(L)), cls: 'pill--gone' })),
          onchange: (L, on) => {
            let f = (q.fiftyRemove || []).filter((x) => x !== L);
            if (on) f.push(L);
            f = LETTERS.filter((x) => f.includes(x));
            if (f.length) q.fiftyRemove = f; else delete q.fiftyRemove;
            markDirty(); rerenderCard(q, id + ':fiftyRemove:' + L);
          },
        })),
      edText(q, 'note', 'Notatka / ciekawostka (opcjonalnie – prowadzący widzi ją po odkryciu)', { max: LIMITS.note, multiline: true, rows: 2 }));
    editor.cards.set(q, card);
    return card;
  }

  // Błędy całego pytania (bez konkretnego pola).
  function generalErrs(obj) {
    const m = errFor(obj, '_');
    return m ? h('p', { class: 'err', text: m.join(' ') }) : null;
  }

  function fffCard(f) {
    const id = oid(f);
    const pos = editor.fff.indexOf(f) + 1;
    const typeSel = h('select', { id: uid('typ') },
      h('option', { value: 'order', selected: f.type !== 'single', text: 'Ułóż w kolejności' }),
      h('option', { value: 'single', selected: f.type === 'single', text: 'Jedna poprawna (kto pierwszy)' }));
    typeSel.addEventListener('change', () => {
      f.type = typeSel.value;
      if (f.type === 'order' && (!Array.isArray(f.order) || f.order.length !== 4)) f.order = ['A', 'B', 'C', 'D'];
      if (f.type === 'single' && f.correct === undefined) f.correct = null;
      markDirty(); rerenderCard(f, id + ':type');
    });
    editor.focusEls.set(id + ':type', typeSel);

    let answerPart;
    if (f.type === 'single') {
      answerPart = pills({
        legend: 'Poprawna odpowiedź', type: 'radio', focusKey: id + ':correct', errs: errFor(f, 'correct'),
        items: LETTERS.map((L) => ({ value: L, label: L, checked: f.correct === L, cls: 'pill--ok' })),
        onchange: (L) => { f.correct = L; markDirty(); rerenderCard(f, id + ':correct:' + L); },
      });
    } else {
      if (!Array.isArray(f.order) || f.order.length !== 4) f.order = ['A', 'B', 'C', 'D'];
      const msgs = errFor(f, 'order');
      const err = errNode(msgs);
      const sels = f.order.map((L, i) => {
        const sel = h('select', { id: uid('ord'), 'aria-label': 'Miejsce ' + (i + 1) }, LETTERS.map((x) => h('option', { value: x, selected: x === L, text: x })));
        sel.addEventListener('change', () => {
          const j = f.order.indexOf(sel.value);
          const tmp = f.order[i]; f.order[i] = sel.value; if (j >= 0) f.order[j] = tmp;
          markDirty(); rerenderCard(f, id + ':order:' + i);
        });
        editor.focusEls.set(id + ':order:' + i, sel);
        if (i === 0) editor.focusEls.set(id + ':order', sel);
        return h('div', { class: 'order-slot' }, h('span', { class: 'order-slot__n', text: (i + 1) + '.' }), sel,
          h('span', { class: 'order-slot__txt', text: f.answers[L] || '…' }));
      });
      answerPart = h('fieldset', { class: 'order' + (msgs ? ' has-err' : '') },
        h('legend', { class: 'field__label', text: 'Poprawna kolejność (od pierwszego do ostatniego)' }),
        h('div', { class: 'order__row' }, sels),
        h('p', { class: 'field__hint', text: 'Kolejność: ' + f.order.join(' → ') + '. Wybranie litery zamienia ją miejscami z inną.' }),
        err);
    }

    const card = h('article', { class: 'card qcard qcard--fff', 'aria-label': 'Pytanie eliminacyjne ' + pos },
      h('div', { class: 'qcard__head' },
        h('h4', { class: 'qcard__title', text: 'Eliminacja ' + pos }),
        h('div', { class: 'qcard__level' }, h('label', { class: 'sr-only', for: typeSel.id, text: 'Typ eliminacji' }), typeSel),
        h('div', { class: 'qcard__tools' },
          h('button', { type: 'button', class: 'btn btn--sm btn--ghost', onclick: () => duplicateItem('fff', f), text: 'Duplikuj' }),
          h('button', { type: 'button', class: 'btn btn--sm btn--ghost btn--del', onclick: () => removeItem('fff', f), text: 'Usuń' }))),
      errNode(errFor(f, 'type')),
      generalErrs(f),
      edText(f, 'text', 'Treść pytania', { max: LIMITS.question, multiline: true, rows: 2, placeholder: f.type === 'single' ? null : 'np. Ułóż od najmniejszego:' }),
      h('div', { class: 'ans-grid' }, LETTERS.map((L) => edText(f, L, L, {
        max: LIMITS.answer, letter: true, errKey: 'answers.' + L,
        class: f.type === 'single' && f.correct === L ? 'is-correct' : '',
        get: () => f.answers[L], set: (v) => {
          f.answers[L] = v;
          const card2 = editor.cards.get(f);
          const idx = f.order ? f.order.indexOf(L) : -1;
          if (card2 && f.type !== 'single' && idx >= 0) { const t = card2.querySelectorAll('.order-slot__txt')[idx]; if (t) t.textContent = v || '…'; }
        },
      }))),
      errNode(errFor(f, 'answers')),
      answerPart);
    editor.cards.set(f, card);
    return card;
  }

  function duplicateItem(kind, obj) {
    const copy = clone(obj); delete copy.id;
    const arr = editor[kind];
    arr.splice(arr.indexOf(obj) + 1, 0, copy);
    markDirty();
    renderEditor({ focus: oid(copy) + ':text' });
    toast('Dodano kopię.');
  }

  function removeItem(kind, obj) {
    const empty = !obj.text && LETTERS.every((L) => !obj.answers[L]);
    if (!empty && !window.confirm(kind === 'fff' ? 'Usunąć to pytanie eliminacyjne?' : 'Usunąć to pytanie?')) return;
    const arr = editor[kind];
    arr.splice(arr.indexOf(obj), 1);
    editor.errs.delete(obj);
    markDirty();
    renderEditor();
    toast('Usunięto pytanie.');
  }

  function addQuestion(level) {
    const q = emptyQuestion(level);
    editor.questions.push(q);
    markDirty();
    renderEditor({ focus: oid(q) + ':text' });
  }

  function addFff() {
    const f = emptyFff();
    editor.fff.push(f);
    markDirty();
    renderEditor({ focus: oid(f) + ':text' });
  }

  function renderEditor(opts) {
    opts = opts || {};
    const ed = editor;
    const scrollY = window.scrollY;
    ed.focusEls = new Map();
    ed.cards = new Map();
    const byLevel = [];
    for (let l = 1; l <= LEVELS; l++) byLevel.push(ed.questions.filter((q) => q.level === l));
    const emptyLevels = byLevel.map((a, i) => (a.length ? 0 : i + 1)).filter(Boolean);
    const ready = ed.questions.length >= 12 && ed.fff.length >= 1;

    const nameInput = h('input', { type: 'text', maxlength: String(LIMITS.name), id: uid('name'), value: ed.name, 'aria-invalid': ed.nameErr ? 'true' : null });
    nameInput.addEventListener('input', () => { ed.name = nameInput.value; markDirty(); });
    ed.focusEls.set('name', nameInput);
    const saveBtn = h('button', { type: 'button', class: 'btn btn--primary', onclick: saveSet, text: 'Zapisz', 'aria-keyshortcuts': 'Control+S' });

    const bar = h('div', { class: 'ed-bar' },
      h('h1', { class: 'sr-only', tabindex: '-1', text: 'Edycja zestawu' }),
      h('a', { class: 'btn btn--ghost btn--sm', href: '#/sets', text: '← Zestawy' }),
      h('div', { class: 'field ed-bar__name' + (ed.nameErr ? ' has-err' : '') },
        h('label', { class: 'sr-only', for: nameInput.id, text: 'Nazwa zestawu' }), nameInput),
      h('span', { id: 'ed-status', class: 'ed-status' + (ed.dirty ? ' is-dirty' : ''), 'aria-live': 'polite', text: ed.dirty ? 'Niezapisane zmiany' : 'Zapisano' }),
      saveBtn);

    // Podsumowanie błędów z serwera
    let summary = null;
    const allErrs = [];
    if (ed.nameErr) allErrs.push({ label: 'Nazwa zestawu', msg: ed.nameErr, key: 'name' });
    for (const g of ed.general) allErrs.push({ label: '', msg: g });
    ed.questions.forEach((q) => {
      const e = ed.errs.get(q); if (!e) return;
      const pos = byLevel[q.level - 1] ? byLevel[q.level - 1].indexOf(q) + 1 : 0;
      for (const k of Object.keys(e)) allErrs.push({ label: 'Poziom ' + q.level + ', pytanie ' + pos, msg: e[k].join(' '), key: oid(q) + ':' + fieldKey(k) });
    });
    ed.fff.forEach((f, i) => {
      const e = ed.errs.get(f); if (!e) return;
      for (const k of Object.keys(e)) allErrs.push({ label: 'Eliminacja ' + (i + 1), msg: e[k].join(' '), key: oid(f) + ':' + fieldKey(k) });
    });
    if (allErrs.length) {
      summary = h('div', { class: 'alert alert--bad', role: 'alert', id: 'ed-errors', tabindex: '-1' },
        h('p', null, h('strong', { text: 'Nie zapisano – popraw ' + countText(allErrs.length, 'błąd', 'błędy', 'błędów') + ':' })),
        h('ul', { class: 'err-list' }, allErrs.slice(0, 50).map((e) => h('li', null,
          e.key ? h('button', { type: 'button', class: 'linkish', onclick: () => focusField(e.key) }, e.label ? e.label + ': ' : '', e.msg) : e.msg))),
        allErrs.length > 50 ? h('p', { class: 'muted', text: '…i ' + (allErrs.length - 50) + ' więcej.' }) : null);
    }

    const info = h('div', { class: 'card ed-info' },
      h('p', null, h('strong', { text: qCount(ed.questions.length) }), ' · ', h('strong', { text: fCount(ed.fff.length) }), ' · ',
        ready ? h('span', { class: 'ok', text: 'zestaw gotowy do gry ✓' }) : h('span', { class: 'warn', text: 'do gry potrzeba co najmniej 12 pytań i 1 eliminacji' })),
      ed.questions.length ? capacityNode(byLevel.map((a) => a.length), ladderLength()) : null,
      emptyLevels.length ? h('p', { class: 'warn', text: 'Brak pytań na ' + (emptyLevels.length === 1 ? 'poziomie ' : 'poziomach ') + emptyLevels.join(', ') + ' – gra weźmie wtedy pytanie z najbliższego poziomu.' }) : null,
      h('nav', { class: 'lvl-jump', 'aria-label': 'Przejdź do poziomu' },
        byLevel.map((a, i) => h('button', { type: 'button', class: 'lvl-chip' + (a.length ? '' : ' is-empty'), onclick: () => scrollToId('lvl-' + (i + 1)), 'aria-label': 'Poziom ' + (i + 1) + ': ' + qCount(a.length) },
          h('span', { class: 'lvl-chip__n', text: String(i + 1) }), h('span', { class: 'lvl-chip__c', text: String(a.length) }))),
        h('button', { type: 'button', class: 'lvl-chip lvl-chip--fff' + (ed.fff.length ? '' : ' is-empty'), onclick: () => scrollToId('sec-fff'), 'aria-label': 'Eliminacje: ' + ed.fff.length },
          h('span', { class: 'lvl-chip__n', text: 'Elim.' }), h('span', { class: 'lvl-chip__c', text: String(ed.fff.length) }))));

    const levels = byLevel.map((qs, i) => {
      const l = i + 1;
      return h('section', { class: 'lvl', id: 'lvl-' + l, 'aria-labelledby': 'lvl-h-' + l },
        h('div', { class: 'rail-row lvl-head' },
          h('div', { class: 'lz lz--sm lvl-badge' + (qs.length ? '' : ' lz--dim') }, h('div', { class: 'lz-in' },
            h('h3', { id: 'lvl-h-' + l }, h('span', { class: 'lz-letter', text: 'Poziom ' + l }), h('span', { class: 'lvl-count', text: ' · ' + qCount(qs.length) }))))),
        qs.length ? null : h('p', { class: 'lvl-empty warn', text: 'Brak pytań na tym poziomie.' }),
        qs.map(questionCard),
        h('button', { type: 'button', class: 'btn btn--ghost btn--sm lvl-add', onclick: () => addQuestion(l), text: '+ Dodaj pytanie na poziomie ' + l }));
    });

    const fffSec = h('section', { class: 'lvl lvl--fff', id: 'sec-fff', 'aria-labelledby': 'fff-h' },
      h('div', { class: 'rail-row lvl-head' },
        h('div', { class: 'lz lz--sm lz--gold lvl-badge lvl-badge--wide' }, h('div', { class: 'lz-in' },
          h('h3', { id: 'fff-h' }, h('span', { class: 'lz-letter', text: 'Eliminacje' }), h('span', { class: 'lvl-count', text: ' · ' + ed.fff.length }))))),
      h('p', { class: 'muted', text: 'Pytania „kto pierwszy” do wyboru gracza do fotela: ułożenie czterech odpowiedzi w kolejności albo jedna poprawna.' }),
      ed.fff.length ? null : h('p', { class: 'lvl-empty warn', text: 'Brak pytań eliminacyjnych – gra wymaga co najmniej jednego.' }),
      ed.fff.map(fffCard),
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm lvl-add', onclick: addFff, text: '+ Dodaj pytanie eliminacyjne' }));

    render([bar, summary, info, h('div', { class: 'ed-body' }, levels, fffSec),
      h('div', { class: 'ed-foot' }, h('button', { type: 'button', class: 'btn btn--primary', onclick: saveSet, text: 'Zapisz zestaw' }))], 'sets');

    if (opts.focus) {
      const el = ed.focusEls.get(opts.focus);
      if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center' }); return; }
    }
    if (opts.focusErrors && summary) { summary.focus({ preventScroll: true }); window.scrollTo(0, 0); return; }
    if (opts.keepScroll !== false) window.scrollTo(0, scrollY);
    else nameInput.focus({ preventScroll: true });
  }

  const fieldKey = (k) => (k === '_' ? 'text' : k === 'answers' ? 'answers.A' : k);

  function scrollToId(id) {
    const el = document.getElementById(id);
    if (el) { el.scrollIntoView({ block: 'start' }); const t = el.querySelector('h3'); if (t) { t.setAttribute('tabindex', '-1'); t.focus({ preventScroll: true }); } }
  }

  function focusField(key) {
    const el = editor && editor.focusEls.get(key);
    if (el) { el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); }
  }

  async function saveSet() {
    const ed = editor;
    if (!ed || ed.saving) return;
    ed.saving = true;
    const st = document.getElementById('ed-status');
    if (st) st.textContent = 'Zapisuję…';
    const body = { name: ed.name, questions: ed.questions, fff: ed.fff.map((f) => {
      const o = { id: f.id, type: f.type, text: f.text, answers: f.answers };
      if (f.type === 'single') o.correct = f.correct; else o.order = f.order;
      return o;
    }) };
    const r = await api('PUT', '/api/sets/' + encodeURIComponent(ed.id), body);
    ed.saving = false;
    if (editor !== ed) return;
    ed.errs = new Map(); ed.nameErr = null; ed.general = [];
    if (r.ok) {
      ed.name = r.data.name; ed.questions = r.data.questions; ed.fff = r.data.fff; ed.dirty = false;
      renderEditor();
      toast('Zapisano zestaw: ' + qCount(ed.questions.length) + ', ' + fCount(ed.fff.length) + '.', 'ok');
      return;
    }
    if (r.status === 400 && Array.isArray(r.data.errors)) {
      for (const e of r.data.errors) {
        const m = /^(questions|fff)\[(\d+)\](?:\.(.+))?$/.exec(e.path || '');
        if (m && ed[m[1]][Number(m[2])]) {
          const obj = ed[m[1]][Number(m[2])];
          const key = m[3] || '_';
          const cur = ed.errs.get(obj) || {};
          (cur[key] = cur[key] || []).push(e.message);
          ed.errs.set(obj, cur);
        } else if (e.path === 'name') ed.nameErr = e.message;
        else ed.general.push(e.message);
      }
      renderEditor({ focusErrors: true });
      return;
    }
    if (st) { st.textContent = 'Niezapisane zmiany'; st.className = 'ed-status is-dirty'; }
    toast(r.data.message || 'Nie udało się zapisać.', 'bad');
    if (r.status === 423) {
      ed.general = [r.data.message];
      renderEditor({ focusErrors: true });
    }
  }

  document.addEventListener('keydown', (e) => {
    if (editor && (e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); saveSet(); }
  });
  window.addEventListener('beforeunload', (e) => {
    if (editor && editor.dirty) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------- Nowa gra ----------
  function loadGameConfig() {
    const saved = M.store.get('admin:gameConfig');
    const cfg = { ladder: clone(DEFAULT_LADDER), settings: clone(DEFAULT_SETTINGS) };
    if (saved && Array.isArray(saved.ladder) && saved.ladder.length >= 3) cfg.ladder = saved.ladder.map((s) => ({ amount: Number(s.amount) || 0, safe: !!s.safe }));
    if (saved && saved.settings && typeof saved.settings === 'object') Object.assign(cfg.settings, saved.settings);
    return cfg;
  }

  async function viewNewGame(preselect) {
    render([pageTitle('Nowa gra'), h('p', { class: 'adm-loading', text: 'Ładowanie…' })], 'new');
    const r = await api('GET', '/api/sets');
    if (!me) return;
    if (!r.ok) { render([pageTitle('Nowa gra'), errorBox(r.data.message)], 'new'); return; }
    const sets = r.data;
    const cfg = loadGameConfig();
    const st = cfg.settings;

    // Zestaw
    const setSel = h('select', { required: true });
    setSel.append(h('option', { value: '', text: '— wybierz zestaw —' }));
    let anyReady = false;
    for (const s of sets) {
      const tooSmall = s.questionCount < Math.max(12, cfg.ladder.length) || s.fffCount < 1;
      const why = s.locked ? ' – trwa gra' : (tooSmall ? ' – za mało pytań' : '');
      if (!s.locked && !tooSmall) anyReady = true;
      setSel.append(h('option', { value: s.id, disabled: s.locked || tooSmall, selected: s.id === preselect && !s.locked && !tooSmall,
        text: s.name + ' (' + qCount(s.questionCount) + ', ' + fCount(s.fffCount) + ')' + why }));
    }
    const capBox = h('div', { 'aria-live': 'polite' });
    function updateCapacity() {
      const s = sets.find((x) => x.id === setSel.value);
      capBox.replaceChildren(...(s && Array.isArray(s.levelCounts) ? [capacityNode(s.levelCounts, cfg.ladder.length)] : []));
    }
    setSel.addEventListener('change', updateCapacity);
    const setCard = h('section', { class: 'card ng-card', 'aria-labelledby': 'ng-set' },
      h('h2', { class: 'label', id: 'ng-set', text: '1. Zestaw pytań' }),
      field('Zestaw', setSel, { hint: 'Gra dostaje kopię zestawu; na czas gry zestaw jest zablokowany w edytorze.' }),
      capBox,
      anyReady ? null : h('p', { class: 'warn', text: 'Żaden zestaw nie nadaje się do gry – potrzeba co najmniej 12 pytań i 1 eliminacji.' }));

    // Drabinka
    const ladderBox = h('div', { class: 'ladder-ed' });
    const ladderMsg = h('div', { 'aria-live': 'polite' });
    const currencyInput = h('input', { type: 'text', maxlength: '10', value: st.currency, list: 'ng-cur', class: 'w-short' });
    function renderLadder(focusIdx) {
      const n = cfg.ladder.length;
      const rows = [];
      for (let i = n - 1; i >= 0; i--) {
        const step = cfg.ladder[i];
        const amt = h('input', { type: 'number', min: '1', step: '1', inputmode: 'numeric', value: String(step.amount), id: uid('amt'), class: 'ladder-ed__amt' });
        const preview = h('span', { class: 'ladder-ed__prev money', text: M.fmt.money(step.amount, currencyInput.value) });
        amt.addEventListener('input', () => { step.amount = Number(amt.value); preview.textContent = M.fmt.money(step.amount, currencyInput.value); checkLadder(); });
        const safe = h('input', { type: 'checkbox', checked: step.safe, id: uid('safe'), 'aria-label': 'Szczebel ' + (i + 1) + ' – kwota gwarantowana' });
        safe.addEventListener('change', () => { step.safe = safe.checked; row.classList.toggle('is-safe', safe.checked); });
        const del = h('button', { type: 'button', class: 'btn btn--sm btn--ghost btn--icon', 'aria-label': 'Usuń szczebel ' + (i + 1), disabled: n <= 3, text: '✕',
          onclick: () => { cfg.ladder.splice(i, 1); renderLadder(Math.min(i, cfg.ladder.length - 1)); } });
        const row = h('li', { class: 'ladder-ed__row' + (step.safe ? ' is-safe' : '') },
          h('label', { class: 'ladder-ed__n', for: amt.id }, h('span', { class: 'sr-only', text: 'Kwota szczebla ' }), String(i + 1)),
          amt, preview,
          h('label', { class: 'ladder-ed__safe', for: safe.id }, safe, h('span', { class: 'ladder-ed__safe-t', 'aria-hidden': 'true', text: 'gwarantowana' })),
          del);
        rows.push(row);
        if (focusIdx === i) setTimeout(() => amt.focus(), 0);
      }
      ladderBox.replaceChildren(h('ol', { class: 'ladder-ed__list', reversed: true }, rows));
      checkLadder();
    }
    function checkLadder() {
      const bad = [];
      cfg.ladder.forEach((s, i) => {
        if (!Number.isInteger(s.amount) || s.amount < 1) bad.push('szczebel ' + (i + 1) + ': kwota musi być dodatnią liczbą całkowitą');
        else if (i > 0 && s.amount <= cfg.ladder[i - 1].amount) bad.push('szczebel ' + (i + 1) + ': kwota musi być większa niż niżej');
      });
      updateCapacity();
      ladderMsg.replaceChildren(...(bad.length ? [h('p', { class: 'err', text: 'Popraw drabinkę – ' + bad.join('; ') + '.' })] : []));
      return bad.length === 0;
    }
    currencyInput.addEventListener('input', () => renderLadder());
    renderLadder();
    const ladderCard = h('section', { class: 'card ng-card', 'aria-labelledby': 'ng-ladder' },
      h('h2', { class: 'label', id: 'ng-ladder', text: '2. Drabinka' }),
      h('p', { class: 'field__hint', text: 'Od najwyższej kwoty do najniższej. Kwota gwarantowana zostaje graczowi po błędnej odpowiedzi.' }),
      ladderBox, ladderMsg,
      h('div', { class: 'tools__row' },
        h('button', { type: 'button', class: 'btn btn--sm', text: '+ Dodaj szczebel na górze', onclick: () => {
          if (cfg.ladder.length >= 20) { toast('Najwyżej 20 szczebli.', 'bad'); return; }
          const last = cfg.ladder[cfg.ladder.length - 1];
          cfg.ladder.push({ amount: last ? last.amount * 2 : 500, safe: false });
          renderLadder(cfg.ladder.length - 1);
        } }),
        h('button', { type: 'button', class: 'btn btn--sm btn--ghost', text: 'Przywróć domyślną', onclick: () => { cfg.ladder = clone(DEFAULT_LADDER); renderLadder(); } })),
      h('datalist', { id: 'ng-cur' }, h('option', { value: 'zł' }), h('option', { value: 'pkt' }), h('option', { value: '€' })),
      field('Waluta / jednostka', currencyInput, { class: 'w-short-field' }));

    // Ustawienia
    const lifeInputs = {};
    const lifeBox = h('fieldset', { class: 'checks' }, h('legend', { class: 'field__label', text: 'Koła ratunkowe' }),
      Object.keys(LIFELINE_NAMES).map((k) => {
        const cb = h('input', { type: 'checkbox', checked: st.lifelines.includes(k), value: k });
        lifeInputs[k] = cb;
        return h('label', { class: 'check' }, cb, h('span', { text: LIFELINE_NAMES[k] }));
      }));
    const num = (v, min, max, step) => h('input', { type: 'number', min: String(min), max: String(max), step: String(step || 1), value: String(v), inputmode: 'decimal', class: 'w-short' });
    const fffIn = num(st.fffSeconds, 5, 120);
    const fffSingleIn = num(st.fffSingleSeconds, 5, 60);
    const fffRevealIn = num(st.fffRevealMs / 1000, 2, 15, 0.5);
    const suspenseCb = h('input', { type: 'checkbox', checked: st.suspenseByLevel !== false });
    const audIn = num(st.audienceSeconds, 5, 120);
    const phoneIn = num(st.phoneSeconds, 10, 180);
    const revealIn = num(st.revealDelayMs / 1000, 0, 10, 0.5);
    const liveCb = h('input', { type: 'checkbox', checked: st.audienceLive });
    const soundCb = h('input', { type: 'checkbox', checked: st.sounds });
    const setCardSettings = h('section', { class: 'card ng-card', 'aria-labelledby': 'ng-set2' },
      h('h2', { class: 'label', id: 'ng-set2', text: '3. Ustawienia' }),
      lifeBox,
      h('div', { class: 'num-grid' },
        field('Eliminacje „ułóż w kolejności” (s)', fffIn),
        field('Eliminacje „jedna odpowiedź” (s)', fffSingleIn),
        field('Wyniki eliminacji na telefonach po (s)', fffRevealIn, { hint: 'Tyle sekund po zamknięciu eliminacji telefony pokażą wyniki – wcześniej projektor zdąży ogłosić zwycięzcę.' }),
        field('Głosowanie publiczności (s)', audIn),
        field('Telefon do przyjaciela (s)', phoneIn),
        field('Suspens przed wynikiem (s)', revealIn, { hint: 'Pauza między „Odkryj” a pokazaniem wyniku.' })),
      h('div', { class: 'checks' },
        h('label', { class: 'check' }, suspenseCb, h('span', null, 'Suspens rośnie z kwotą', h('span', { class: 'check__hint', text: ' – krócej na początku drabinki, dłużej przy najwyższych kwotach' }))),
        h('label', { class: 'check' }, liveCb, h('span', { text: 'Słupki publiczności rosną na żywo na projektorze' })),
        h('label', { class: 'check' }, soundCb, h('span', { text: 'Dźwięki na projektorze' }))));

    const msg = h('div', { 'aria-live': 'polite' });
    const submit = h('button', { type: 'submit', class: 'btn btn--primary btn--wide', text: 'Utwórz grę' });
    const form = h('form', {
      class: 'ng-form', novalidate: true,
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.replaceChildren();
        if (!setSel.value) { msg.replaceChildren(errorBox('Wybierz zestaw pytań.')); setSel.focus(); return; }
        if (!checkLadder()) { msg.replaceChildren(errorBox('Popraw drabinkę.')); return; }
        const settings = {
          currency: currencyInput.value.trim(),
          lifelines: Object.keys(lifeInputs).filter((k) => lifeInputs[k].checked),
          fffSeconds: Math.round(Number(fffIn.value)),
          fffSingleSeconds: Math.round(Number(fffSingleIn.value)),
          fffRevealMs: Math.round(Number(fffRevealIn.value) * 1000),
          suspenseByLevel: suspenseCb.checked,
          audienceSeconds: Math.round(Number(audIn.value)),
          phoneSeconds: Math.round(Number(phoneIn.value)),
          revealDelayMs: Math.round(Number(revealIn.value) * 1000),
          audienceLive: liveCb.checked,
          sounds: soundCb.checked,
        };
        const ladder = cfg.ladder.map((s) => ({ amount: s.amount, safe: !!s.safe }));
        M.store.set('admin:gameConfig', { ladder, settings });
        submit.disabled = true; submit.textContent = 'Tworzę grę…';
        const res = await api('POST', '/api/games', { setId: setSel.value, ladder, settings });
        submit.disabled = false; submit.textContent = 'Utwórz grę';
        if (!res.ok) {
          msg.replaceChildren(errorBox(res.data.message || 'Nie udało się utworzyć gry.', res.data.errors));
          msg.querySelector('.alert').setAttribute('tabindex', '-1');
          msg.querySelector('.alert').focus();
          return;
        }
        createdLinks[res.data.id] = res.data;
        location.hash = '#/game/' + res.data.id;
      },
    }, setCard, ladderCard, setCardSettings, msg, h('div', { class: 'ng-submit' }, submit));

    render([pageTitle('Nowa gra'), form], 'new');
  }

  // ---------- Lista gier ----------
  async function viewGames() {
    render([pageTitle('Gry'), h('p', { class: 'adm-loading', text: 'Ładowanie…' })], 'games');
    const r = await api('GET', '/api/games');
    if (!me) return;
    if (!r.ok) { render([pageTitle('Gry'), errorBox(r.data.message)], 'games'); return; }
    const games = r.data;
    const live = games.filter((g) => g.status === 'live');
    const done = games.filter((g) => g.status !== 'live');
    const head = pageTitle('Gry', h('a', { class: 'btn btn--primary', href: '#/new', text: '+ Nowa gra' }));
    if (!games.length) {
      render([head, h('p', { class: 'card muted', text: 'Nie utworzono jeszcze żadnej gry.' })], 'games');
      return;
    }
    render([head,
      h('h2', { class: 'section-h', text: 'Trwające (' + live.length + ')' }),
      live.length ? h('ul', { class: 'game-list' }, live.map(gameItem)) : h('p', { class: 'muted', text: 'Brak trwających gier.' }),
      h('h2', { class: 'section-h', text: 'Zakończone (' + done.length + ')' }),
      done.length ? h('ul', { class: 'game-list' }, done.map(gameItem)) : h('p', { class: 'muted', text: 'Brak zakończonych gier.' }),
    ], 'games');
  }

  async function newHostLink(g, after) {
    if (!window.confirm('Wygenerować nowy link prowadzącego? Stary link przestanie działać.')) return;
    const r = await api('POST', '/api/games/' + encodeURIComponent(g.id) + '/host-link', {});
    if (!r.ok) { toast(r.data.message, 'bad'); return; }
    createdLinks[g.id] = Object.assign({}, createdLinks[g.id] || {}, { id: g.id, pin: g.pin, hostUrl: r.data.hostUrl });
    toast('Nowy link prowadzącego gotowy.', 'ok');
    if (after) after(); else location.hash = '#/game/' + g.id;
  }

  async function endGame(g, after) {
    if (!window.confirm('Zakończyć grę ' + g.pin + '? Wszystkie urządzenia zobaczą koniec gry.')) return;
    const r = await api('POST', '/api/games/' + encodeURIComponent(g.id) + '/end', {});
    if (!r.ok) { toast(r.data.message, 'bad'); return; }
    delete createdLinks[g.id];
    toast('Gra zakończona.');
    after();
  }

  function statusBadge(g) {
    return g.status === 'live' ? h('span', { class: 'badge badge--live', text: 'Trwa' }) : h('span', { class: 'badge', text: 'Zakończona' });
  }

  function gameItem(g) {
    const live = g.status === 'live';
    return h('li', { class: 'card game-item' },
      h('div', { class: 'game-item__pin' }, h('span', { class: 'label', text: 'PIN' }), h('span', { class: 'game-item__pinv', text: g.pin })),
      h('div', { class: 'game-item__main' },
        h('h3', { class: 'game-item__set', text: g.setName || '—' }),
        h('p', { class: 'set-item__meta' }, statusBadge(g),
          g.phase && live ? h('span', { class: 'muted', text: ' ' + (PHASES[g.phase] || g.phase) }) : null,
          ' · ', countText(g.rounds || 0, 'runda', 'rundy', 'rund'),
          ' · ', h('span', { class: 'muted', text: fmtDate(g.createdAt) }))),
      h('div', { class: 'set-item__actions' },
        h('a', { class: 'btn btn--sm', href: '#/game/' + encodeURIComponent(g.id), text: live ? 'Szczegóły' : 'Historia' }),
        live ? h('button', { type: 'button', class: 'btn btn--sm btn--ghost', onclick: () => newHostLink(g), text: 'Nowy link prowadzącego' }) : null,
        live ? h('button', { type: 'button', class: 'btn btn--sm btn--ghost btn--del', onclick: () => endGame(g, viewGames), text: 'Zakończ grę' }) : null));
  }

  // ---------- Szczegóły gry ----------
  function copyRow(label, value, opts) {
    opts = opts || {};
    const input = h('input', { type: 'text', readonly: true, value, id: uid('cp'), class: 'copy-row__in', onfocus: (e) => e.target.select() });
    const btn = h('button', { type: 'button', class: 'btn btn--sm' + (opts.primary ? ' btn--primary' : ''), text: 'Kopiuj', 'aria-label': 'Kopiuj: ' + label });
    btn.addEventListener('click', () => copyText(value, btn));
    return h('div', { class: 'copy-row' },
      h('label', { class: 'field__label', for: input.id, text: label }),
      h('div', { class: 'copy-row__line' }, input, btn,
        opts.open ? h('a', { class: 'btn btn--sm btn--ghost', href: value, target: '_blank', rel: 'noopener noreferrer', text: 'Otwórz' }) : null),
      opts.hint ? h('p', { class: 'field__hint', text: opts.hint }) : null);
  }

  function pinBlock(pin) {
    return h('div', { class: 'pin', role: 'img', 'aria-label': 'PIN gry: ' + String(pin).split('').join(' ') },
      String(pin).split('').map((d) => h('span', { class: 'lz lz--sm pin__d', 'aria-hidden': 'true' }, h('span', { class: 'lz-in', text: d }))));
  }

  async function viewGame(id) {
    render([pageTitle('Gra'), h('p', { class: 'adm-loading', text: 'Ładowanie…' })], 'games');
    const r = await api('GET', '/api/games/' + encodeURIComponent(id));
    if (!me) return;
    if (!r.ok) { render([pageTitle('Gra'), errorBox(r.data.message), h('a', { class: 'btn', href: '#/games', text: '← Wróć do listy gier' })], 'games'); return; }
    const g = r.data;
    const live = g.status === 'live';
    const created = createdLinks[id];
    const origin = window.location.origin;
    const screenUrl = (created && created.screenUrl) || origin + '/screen';
    const seatUrl = (created && created.seatUrl) || origin + '/seat';
    const joinUrl = (created && created.joinUrl) || origin + '/play?pin=' + g.pin;
    const reload = () => viewGame(id);

    const blocks = [];
    blocks.push(pageTitle('Gra ' + g.pin, h('a', { class: 'btn btn--ghost btn--sm', href: '#/games', text: '← Wszystkie gry' })));

    blocks.push(h('section', { class: 'card game-hero', 'aria-label': 'PIN i stan gry' },
      h('div', null, h('p', { class: 'label', text: 'PIN dla uczniów' }), pinBlock(g.pin)),
      h('div', { class: 'game-hero__meta' },
        h('p', null, statusBadge(g), live && g.phase ? h('span', { class: 'muted', text: ' ' + (PHASES[g.phase] || g.phase) }) : null),
        h('p', null, h('span', { class: 'muted', text: 'Zestaw: ' }), g.setName || '—'),
        typeof g.players === 'number' ? h('p', null, h('span', { class: 'muted', text: 'Uczestnicy: ' }), String(g.players)) : null,
        h('p', null, h('span', { class: 'muted', text: 'Utworzona: ' }), fmtDate(g.createdAt)))));

    if (live) {
      if (created && created.hostUrl) {
        blocks.push(h('section', { class: 'card host-card', 'aria-labelledby': 'host-h' },
          h('h2', { class: 'label', id: 'host-h', text: 'Link prowadzącego' }),
          h('div', { class: 'alert alert--warn', role: 'note' },
            h('p', null, h('strong', { text: 'Link jest tajny. ' }), 'Kto go ma, steruje grą. Przekaż go tylko prowadzącemu – nie pokazuj na projektorze. Link nie jest przechowywany: po zamknięciu tej strony da się tylko wygenerować nowy.')),
          h('div', { class: 'host-card__grid' },
            h('div', null,
              copyRow('Link prowadzącego', created.hostUrl, { primary: true, open: true, hint: 'Otwórz na laptopie prowadzącego (nie na komputerze przy projektorze).' })),
            h('figure', { class: 'qr' },
              h('img', { src: '/api/qr?data=' + encodeURIComponent(created.hostUrl), alt: 'Kod QR z linkiem prowadzącego', width: '200', height: '200' }),
              h('figcaption', { class: 'field__hint', text: 'Zeskanuj telefonem lub laptopem prowadzącego.' })))));
      } else {
        blocks.push(h('section', { class: 'card host-card', 'aria-labelledby': 'host-h' },
          h('h2', { class: 'label', id: 'host-h', text: 'Link prowadzącego' }),
          h('p', { class: 'muted', text: 'Link prowadzącego pokazujemy tylko raz, zaraz po utworzeniu gry. Jeśli go nie masz, wygeneruj nowy – stary przestanie działać.' }),
          h('button', { type: 'button', class: 'btn btn--primary', onclick: () => newHostLink(g, reload), text: 'Nowy link prowadzącego' })));
      }

      blocks.push(h('section', { class: 'card', 'aria-labelledby': 'dev-h' },
        h('h2', { class: 'label', id: 'dev-h', text: 'Urządzenia w sali' }),
        h('ol', { class: 'steps' },
          h('li', null, 'Na komputerze przy projektorze otwórz adres projektora, a na tablecie gracza – adres tabletu. Każde pokaże 6-znakowy kod parowania.'),
          h('li', null, 'Prowadzący otwiera swój link i wpisuje te kody w panelu („Połącz urządzenie”).'),
          h('li', null, 'Uczniowie skanują QR z projektora albo wchodzą na adres dla uczniów i wpisują PIN.')),
        h('div', { class: 'dev-grid' },
          copyRow('Projektor', screenUrl, { open: true }),
          copyRow('Tablet gracza', seatUrl, { open: true }),
          copyRow('Uczniowie (z PIN-em)', joinUrl))));
    }

    // Historia rund
    const rounds = Array.isArray(g.rounds) ? g.rounds : [];
    blocks.push(h('section', { class: 'card', 'aria-labelledby': 'hist-h' },
      h('h2', { class: 'label', id: 'hist-h', text: 'Historia rund (' + rounds.length + ')' }),
      rounds.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'hist' },
        h('thead', null, h('tr', null, h('th', { scope: 'col', text: '#' }), h('th', { scope: 'col', text: 'Gracz' }), h('th', { scope: 'col', text: 'Wynik' }),
          h('th', { scope: 'col', text: 'Jak' }), h('th', { scope: 'col', text: 'Koła' }))),
        h('tbody', null, rounds.map((rd, i) => {
          const name = rd.name || (rd.player && rd.player.name) || '—';
          const amount = rd.amount !== undefined ? rd.amount : (rd.final && rd.final.amount);
          const reason = rd.reason || (rd.final && rd.final.reason);
          const used = rd.lifelinesUsed || rd.lifelines;
          const usedText = Array.isArray(used) ? used.map((k) => LIFELINE_NAMES[k] || k).join(', ')
            : (used && typeof used === 'object' ? Object.keys(used).filter((k) => used[k] === 'used').map((k) => LIFELINE_NAMES[k] || k).join(', ') : '');
          return h('tr', null, h('td', { text: String(i + 1) }), h('td', { text: name }),
            h('td', { class: 'money', text: amount !== undefined && amount !== null ? M.fmt.money(amount, g.currency || '') : '—' }),
            h('td', { text: REASONS[reason] || reason || (rd.level ? 'szczebel ' + rd.level : '—') }),
            h('td', { text: usedText || '—' }));
        })))) : h('p', { class: 'muted', text: 'Nie rozegrano jeszcze żadnej rundy.' })));

    if (live) {
      blocks.push(h('div', { class: 'danger-zone' },
        h('button', { type: 'button', class: 'btn btn--danger', onclick: () => endGame(g, reload), text: 'Zakończ grę' }),
        h('p', { class: 'field__hint', text: 'Kończy grę na wszystkich urządzeniach i odblokowuje zestaw w edytorze.' })));
    }
    render(blocks, 'games');
  }

  // ---------- Router ----------
  const ROUTES = [
    [/^#\/sets$/, () => viewSets()],
    [/^#\/set\/([\w-]+)$/, (m) => viewEditor(m[1])],
    [/^#\/new(?:\/([\w-]+))?$/, (m) => viewNewGame(m[1])],
    [/^#\/games$/, () => viewGames()],
    [/^#\/game\/([\w-]+)$/, (m) => viewGame(m[1])],
  ];

  function route() {
    if (!me) return;
    const hash = location.hash || '#/sets';
    for (const [re, fn] of ROUTES) {
      const m = re.exec(hash);
      if (m) { currentHash = hash; editor = null; fn(m); return; }
    }
    location.replace('#/sets');
  }

  window.addEventListener('hashchange', () => {
    if (editor && editor.dirty && location.hash !== currentHash) {
      if (!window.confirm('Masz niezapisane zmiany w zestawie. Opuścić edytor bez zapisu?')) {
        history.replaceState(null, '', currentHash);
        return;
      }
    }
    window.scrollTo(0, 0);
    route();
  });

  async function start() {
    const r = await api('GET', '/api/me');
    if (r.ok && r.data.login) { setUser({ login: r.data.login }); route(); } else showLogin();
  }

  $main.addEventListener('click', (e) => {
    // Linki z aria-disabled nie działają (np. „Utwórz grę” dla za małego zestawu).
    const a = e.target.closest('a[aria-disabled="true"]');
    if (a) { e.preventDefault(); toast('Ten zestaw nie nadaje się teraz do gry.', 'bad'); }
  });

  start();
})();
