'use strict';
// E5: pełna gra na prawdziwych przeglądarkach (Playwright): projektor, tablet, prowadzący, 3 telefony + boty.
// Uruchom: node test/e2e/full-game.js [--out katalog] [--port 3400]
// Zapisuje zrzuty każdego kroku i sprawdza, czy prowadzący nie dostał poprawnej odpowiedzi przed odkryciem.
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const { startDemo, wait } = require('./harness');

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const OUT = path.resolve(arg('out', 'test-results/e2e'));
const PORT = Number(arg('port', 3400));
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log('[e2e]', ...a);
const problems = [];
const SECRET_OK = new Set(['Q_REVEAL', 'GAME_OVER', 'WIN', 'ENDED']);

// Szuka wycieków w ramkach websocket strony prowadzącego.
function watchLeaks(page, label) {
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => {
      const text = typeof f.payload === 'string' ? f.payload : '';
      const m = text.match(/^\d+\["state",(.*)\]$/s);
      if (!m) return;
      let st; try { st = JSON.parse(m[1]); } catch { return; }
      const q = st.round && st.round.question;
      const r = st.round && st.round.result;
      if (!SECRET_OK.has(st.phase) && (r || (q && ('correct' in q || 'fiftyRemove' in q || 'note' in q)))) {
        problems.push(`WYCIEK u ${label}: faza ${st.phase} zawiera wynik/poprawną odpowiedź`);
      }
      if (st.fff && 'correct' in st.fff && !['FFF_RESULTS', 'INTRO_PLAYER'].includes(st.phase)) {
        problems.push(`WYCIEK u ${label}: fff.correct w fazie ${st.phase}`);
      }
    });
  });
}

(async () => {
  const h = await startDemo({ port: PORT, settings: { revealDelayMs: 1500, fffSeconds: 12, audienceSeconds: 10, phoneSeconds: 20 } });
  log('serwer', h.url, 'PIN', h.pin);
  const browser = await chromium.launch();
  const pages = {};
  const consoleErrors = [];
  async function open(name, url, ctxOpts) {
    const ctx = await browser.newContext(ctxOpts);
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${name}: ${m.text()}`); });
    page.on('pageerror', (e) => consoleErrors.push(`${name}: ${e.message}`));
    await page.goto(url);
    pages[name] = page;
    return page;
  }
  let step = 0;
  async function shot(label, only) {
    step++;
    const tag = String(step).padStart(2, '0') + '-' + label;
    for (const [name, page] of Object.entries(pages)) {
      if (only && !only.includes(name)) continue;
      await page.screenshot({ path: path.join(OUT, `${tag}-${name}.png`) }).catch(() => {});
    }
    log('zrzut', tag);
  }
  const tid = (page, id) => page.locator(`[data-testid="${id}"]`).first();
  // Klik w panelu prowadzącego; gdy przycisku brak lub wyłączony – akcja przez gniazdo (i notatka).
  async function hostDo(type, data, testid) {
    const id = testid || `act-${type}${data && data.letter ? '-' + data.letter : ''}`;
    const el = tid(pages.host, id);
    if (await el.count() && await el.isEnabled().catch(() => false) && await el.isVisible().catch(() => false)) {
      await el.click();
      // potwierdzenie w oknie dialogowym strony (jeśli jest przycisk potwierdzenia)
      await wait(150);
      const confirmBtn = pages.host.locator('[data-testid="confirm-yes"]');
      if (await confirmBtn.count() && await confirmBtn.isVisible().catch(() => false)) await confirmBtn.click();
    } else {
      problems.push(`panel: brak aktywnego przycisku ${id} – użyto gniazda`);
      const r = await h.host.action(type, data);
      if (!r.ok) problems.push(`akcja ${type}: ${r.message || r.error}`);
    }
    await wait(250);
  }
  const phase = (p) => h.host.waitFor((s) => s.phase === p, 20000);

  // Dialogi przeglądarki (confirm) akceptujemy automatycznie.
  browser.on('disconnected', () => {});

  // 1. Urządzenia
  const screen = await open('screen', h.url + '/screen', { viewport: { width: 1920, height: 1080 } });
  const seat = await open('seat', h.url + '/seat', { viewport: { width: 1180, height: 820 }, hasTouch: true });
  const host = await open('host', h.hostUrl, { viewport: { width: 1440, height: 900 } });
  host.on('dialog', (d) => d.accept());
  watchLeaks(host, 'prowadzący');
  watchLeaks(seat, 'tablet');
  watchLeaks(screen, 'projektor');
  await wait(800);
  await shot('parowanie');
  for (const dev of [screen, seat]) {
    const code = (await tid(dev, 'pair-code').innerText({ timeout: 5000 })).replace(/\s+/g, '');
    await tid(host, 'pair-input').fill(code);
    await tid(host, 'pair-btn').click();
    await wait(400);
  }
  await h.host.waitFor((s) => s.devices && s.devices.screen && s.devices.seat, 8000).catch(() => problems.push('parowanie: urządzenia niepołączone'));

  // 2. Telefony
  const phoneDefs = [['p1', 'Ola', devices['iPhone 13']], ['p2', 'Kuba', devices['Pixel 7']], ['p3', 'Zosia', { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true }]];
  for (const [key, name, dev] of phoneDefs) {
    const p = await open(key, h.joinUrl, dev);
    watchLeaks(p, 'telefon ' + name);
    await tid(p, 'name-input').fill(name);
    await tid(p, 'join-btn').click();
  }
  const bots = await h.addBots(12);
  await wait(1200);
  await shot('lobby');

  // 3. Eliminacje: Ola odpowiada szybko i dobrze, boty wolniej
  await hostDo('startFff');
  await phase('FFF_QUESTION');
  await wait(700);
  await shot('eliminacje');
  const order = h.fffCorrect(h.host.state.fff.text);
  const ola = pages.p1;
  if (Array.isArray(order)) { for (const l of order) await tid(ola, 'fff-' + l).click(); } else await tid(ola, 'fff-' + order).click();
  await tid(ola, 'fff-send').click();
  await h.answerFff(bots, { good: 8, delayMs: [2500, 5000] });
  await shot('eliminacje-odpowiedzi', ['screen', 'p1', 'p2']);
  await hostDo('closeFff');
  await phase('FFF_RESULTS');
  await wait(4000);
  await shot('eliminacje-wyniki');
  if (h.host.state.fff.winnerId == null) problems.push('eliminacje: brak zwycięzcy');
  await hostDo('confirmWinner');
  await phase('INTRO_PLAYER');
  await wait(1500);
  await shot('przedstawienie');
  await hostDo('startRound');
  await phase('Q_READY');

  // 4. Pytania: 1 – propozycja z tabletu, 2 – 50:50, 3 – publiczność, 4 – telefon, 5 – błąd
  async function show() {
    await hostDo('showQuestion');
    await wait(900);
    await shot('pytanie-wjazd', ['screen', 'seat', 'host']);
    await hostDo('showAnswer');
    await wait(500);
    await hostDo('showAllAnswers');
    await wait(1000);
  }
  async function finish(letter, label) {
    const c = h.currentCorrect();
    letter = letter || c;
    await hostDo('select', { letter });
    await hostDo('lock');
    await wait(600);
    await shot(label + '-blokada', ['screen', 'seat', 'host']);
    await hostDo('reveal');
    await wait(700);
    await shot(label + '-suspens', ['screen', 'host']);
    await phase('Q_REVEAL');
    await wait(1500);
    await shot(label + '-wynik');
  }

  await show();
  const c1 = h.currentCorrect();
  await tid(seat, 'seat-answer-' + c1).click();
  await wait(500);
  await shot('propozycja', ['seat', 'host']);
  await hostDo('acceptProposal');
  await hostDo('lock');
  await hostDo('reveal');
  await phase('Q_REVEAL');
  await wait(1200);
  await shot('q1-wynik');
  await hostDo('next');
  await phase('Q_READY');
  await wait(1000);
  await shot('q2-plansza', ['screen', 'host']);

  await show();
  await hostDo('fifty');
  await wait(900);
  await shot('q2-5050', ['screen', 'seat', 'host']);
  await finish(null, 'q2');
  await hostDo('next');

  await phase('Q_READY');
  await show();
  await hostDo('audienceStart');
  await wait(500);
  for (const k of ['p2', 'p3']) await tid(pages[k], 'vote-' + h.currentCorrect()).click().catch(() => problems.push('telefon: brak vote-*'));
  await h.vote(bots, { [h.currentCorrect()]: 5, A: 1, B: 1, C: 1, D: 1 });
  await wait(800);
  await shot('q3-glosowanie');
  await h.host.waitFor((s) => s.round.audience && s.round.audience.status === 'closed', 20000).catch(() => problems.push('publiczność: nie zamknięto'));
  await wait(800);
  await shot('q3-wynik-publicznosci');
  await finish(null, 'q3');
  await hostDo('next');

  await phase('Q_READY');
  await show();
  const kuba = h.host.state.players.find((p) => p.name === 'Kuba');
  // wybór przyjaciela w panelu jest zależny od UI – przez gniazdo
  const r = await h.host.action('phoneStart', { friendId: kuba.id });
  if (!r.ok) problems.push('phoneStart: ' + r.message);
  await wait(800);
  await shot('q4-telefon-dzwoni');
  await tid(pages.p2, 'phone-' + h.currentCorrect()).click().catch(() => problems.push('telefon: brak phone-*'));
  await tid(pages.p2, 'phone-send').click().catch(() => problems.push('telefon: brak phone-send'));
  await wait(800);
  await shot('q4-telefon-odpowiedz');
  await finish(null, 'q4');
  await hostDo('next');

  await phase('Q_READY');
  await show();
  await finish(['A', 'B', 'C', 'D'].find((l) => l !== h.currentCorrect()), 'q5-blad');
  await hostDo('next');
  await phase('GAME_OVER');
  await wait(1500);
  await shot('koniec-rundy');

  // 5. Druga runda: gracz ręcznie, do miliona przez gniazdo (szybko), zrzut wygranej
  const zosia = h.host.state.players.find((p) => p.name === 'Zosia');
  await h.host.action('assignPlayer', { playerId: zosia.id });
  await h.host.action('startRound');
  for (let i = 0; i < 12; i++) {
    await h.playQuestion('correct');
    if (i === 11) { await wait(1200); await shot('milion-ostatnie-pytanie', ['screen']); }
    await h.host.action('next');
  }
  await phase('WIN');
  await wait(2000);
  await shot('wygrana');

  // 6. Odświeżenie projektora i telefonu w trakcie lobby po grze, koniec gry
  await h.host.action('toLobby');
  await screen.reload(); await pages.p1.reload();
  await wait(2000);
  await shot('po-odswiezeniu', ['screen', 'p1']);
  await h.host.action('endGame');
  await wait(1500);
  await shot('koniec-gry');

  await browser.close();
  for (const b of bots) b.close();
  await h.close();

  console.log('\n===== WYNIK E2E =====');
  console.log('Zrzuty:', OUT);
  console.log('Błędy konsoli:', consoleErrors.length ? '\n  ' + consoleErrors.join('\n  ') : 'brak');
  console.log('Problemy:', problems.length ? '\n  ' + [...new Set(problems)].join('\n  ') : 'brak');
  process.exit(problems.some((p) => p.startsWith('WYCIEK')) ? 1 : 0);
})().catch((e) => { console.error('[e2e] BŁĄD', e); process.exit(2); });
