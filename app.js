/* SCA Door Scanner — логіка. Налаштування API — у config.js */
(() => {
  const C = window.SCANNER_CONFIG;
  const $ = id => document.getElementById(id);
  const store = {
    get: (k, d) => { try { const v = localStorage.getItem('sca.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => localStorage.setItem('sca.' + k, JSON.stringify(v)),
    del: k => localStorage.removeItem('sca.' + k),
  };

  const S = {
    token: store.get('token', ''),
    demo: store.get('demo', false),
    event: store.get('event', null), // {id,name}
    log: store.get('log', []),
    opts: store.get('opts', { sound: true, vibe: true, auto: true }),
    busy: false, showing: false, lastCode: '', lastAt: 0,
    stream: null, detector: null, jsQR: null, raf: 0,
  };

  /* ---------- екрани ---------- */
  const screens = ['scrLogin', 'scrEvents', 'scrScan'];
  function show(id) { screens.forEach(s => $(s).hidden = s !== id); $('btnSettings').hidden = id === 'scrLogin'; }

  function route() {
    if (!S.token && !S.demo) return show('scrLogin');
    if (!S.event && hasEvents()) return openEvents();
    openScan();
  }
  const hasEvents = () => S.demo || !!C.endpoints.events;

  /* ---------- API ---------- */
  async function api(ep, vars) {
    const path = ep.path.replace('{code}', encodeURIComponent(vars.code || '')).replace('{event}', encodeURIComponent(vars.event || ''));
    const headers = { Accept: 'application/json' };
    if (S.token) headers[C.auth.header] = (C.auth.prefix || '') + S.token;
    const init = { method: ep.method || 'GET', headers };
    if (ep.body && init.method !== 'GET') { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(ep.body(vars)); }
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 10000);
    try {
      const r = await fetch(C.apiBase + path, { ...init, signal: ctrl.signal });
      let json = null; try { json = await r.json(); } catch {}
      return { status: r.status, json };
    } finally { clearTimeout(t); }
  }

  const demoSeen = new Set(S.log.filter(l => l.state === 'ok').map(l => l.code));
  async function checkTicket(code) {
    if (S.demo) {
      await new Promise(r => setTimeout(r, 250));
      if (code.length < 4 || /x/i.test(code)) return { state: 'invalid', message: 'Квиток не знайдено' };
      if (demoSeen.has(code)) return { state: 'used', usedAt: S.log.find(l => l.code === code && l.state === 'ok')?.at, type: 'Фан-зона' };
      demoSeen.add(code);
      return { state: 'ok', holder: 'Тестовий глядач', type: 'Фан-зона', event: S.event?.name };
    }
    try {
      const { status, json } = await api(C.endpoints.check, { code, event: S.event?.id });
      if (status === 401 || status === 403) return { state: 'error', message: 'Ключ доступу не прийнято (' + status + ')' };
      // Numotamo на невідому адресу відповідає "/шлях : Not Found" — це помилка налаштування, а не недійсний квиток
      const emsg = String(json?.error?.message || json?.message || '');
      if (status === 404 && (!json || / : Not Found$/i.test(emsg))) return { state: 'error', message: 'Адресу перевірки не налаштовано (config.js): ' + (emsg || '404') };
      if (status >= 500) return { state: 'error', message: 'Помилка сервера Numotamo (' + status + ')' };
      return C.mapCheck(status, json);
    } catch (e) {
      return { state: 'error', message: e.name === 'AbortError' ? 'Немає відповіді 10 с — перевірте інтернет' : 'Немає з’єднання з API' };
    }
  }

  /* ---------- вхід ---------- */
  $('loginForm').addEventListener('submit', e => {
    e.preventDefault();
    const t = $('inToken').value.trim();
    if (!t) { $('inToken').focus(); return; }
    S.token = t; S.demo = false; store.set('token', t); store.set('demo', false); route();
  });
  $('btnDemo').addEventListener('click', () => { S.demo = true; store.set('demo', true); route(); });

  /* ---------- події ---------- */
  async function openEvents() {
    show('scrEvents');
    const ul = $('eventList');
    ul.innerHTML = '<li class="muted">Завантаження…</li>';
    let list = [];
    try {
      if (S.demo) list = [{ id: 'echo', name: 'Ехо', date: 'Демо · Київ' }, { id: 'tour', name: 'EU Tour', date: 'Демо · Варшава' }];
      else { const { json } = await api(C.endpoints.events, {}); list = C.mapEvents(json || []); }
    } catch { ul.innerHTML = '<li class="muted">Не вдалося завантажити події.</li>'; }
    ul.innerHTML = '';
    [{ id: null, name: 'Усі події', date: 'Без фільтра' }, ...list].forEach(ev => {
      const li = document.createElement('li'); const b = document.createElement('button');
      b.innerHTML = '<b></b><span></span>'; b.querySelector('b').textContent = ev.name; b.querySelector('span').textContent = ev.date || '';
      b.onclick = () => { S.event = ev.id ? { id: ev.id, name: ev.name } : { id: null, name: 'Усі події' }; store.set('event', S.event); openScan(); };
      li.append(b); ul.append(li);
    });
  }

  /* ---------- сканер ---------- */
  function openScan() {
    show('scrScan');
    $('eventName').textContent = S.event?.name || 'Усі події';
    $('modeLabel').textContent = S.demo ? 'Демо-режим · без API' : 'Live · Numotamo API';
    renderLog();
    startCamera();
  }

  async function startCamera() {
    if (S.stream) return;
    const msg = $('camMsg');
    if (!navigator.mediaDevices?.getUserMedia) { msg.querySelector('p').textContent = 'Камера недоступна. Потрібне HTTPS-з’єднання. Введіть код вручну.'; return; }
    try {
      S.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    } catch (e) {
      msg.querySelector('p').textContent = e.name === 'NotAllowedError' ? 'Доступ до камери заборонено. Дозвольте його в налаштуваннях браузера.' : 'Камеру не знайдено. Введіть код вручну.';
      return;
    }
    const v = $('video'); v.srcObject = S.stream; await v.play().catch(() => {});
    msg.hidden = true; $('viewfinder').classList.add('live');
    await initDecoder(); loop();
  }
  function stopCamera() {
    cancelAnimationFrame(S.raf);
    S.stream?.getTracks().forEach(t => t.stop()); S.stream = null;
    $('viewfinder').classList.remove('live'); $('camMsg').hidden = false;
  }
  $('btnCam').addEventListener('click', startCamera);

  async function initDecoder() {
    if ('BarcodeDetector' in window) {
      try { const f = await BarcodeDetector.getSupportedFormats(); if (f.includes('qr_code')) { S.detector = new BarcodeDetector({ formats: f.filter(x => ['qr_code', 'code_128', 'ean_13', 'pdf417', 'aztec', 'data_matrix'].includes(x)) }); return; } } catch {}
    }
    if (!S.jsQR) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'; s.onload = res; s.onerror = rej; document.head.append(s); }).catch(() => {});
    S.jsQR = window.jsQR || null;
  }

  const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let lastTick = 0;
  function loop(ts = 0) {
    S.raf = requestAnimationFrame(loop);
    if (S.busy || S.showing || ts - lastTick < 120) return; lastTick = ts;
    const v = $('video'); if (v.readyState < 2) return;
    if (S.detector) {
      S.busy = true;
      S.detector.detect(v).then(r => { S.busy = false; if (r[0]) onCode(r[0].rawValue); }).catch(() => { S.busy = false; });
    } else if (S.jsQR) {
      const w = 480, h = Math.round(480 * v.videoHeight / v.videoWidth) || 480;
      canvas.width = w; canvas.height = h; ctx.drawImage(v, 0, 0, w, h);
      const r = S.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
      if (r?.data) onCode(r.data);
    }
  }

  // Квиток може містити посилання (…/check?code=XXX) — беремо сам код.
  function normalize(raw) {
    let s = String(raw || '').trim();
    try { const u = new URL(s); s = u.searchParams.get('code') || u.searchParams.get('ticket') || u.pathname.split('/').filter(Boolean).pop() || s; } catch {}
    return s;
  }

  async function onCode(raw) {
    const code = normalize(raw);
    if (!code) return;
    const now = Date.now();
    if (code === S.lastCode && now - S.lastAt < 4000) return; // той самий QR ще перед камерою
    S.lastCode = code; S.lastAt = now; S.busy = true;
    const res = await checkTicket(code);
    S.busy = false;
    addLog(code, res); showResult(code, res);
  }

  $('manualForm').addEventListener('submit', e => {
    e.preventDefault(); const c = $('inCode').value; if (!c.trim()) return;
    $('inCode').value = ''; S.lastCode = ''; onCode(c); $('inCode').blur();
  });

  /* ---------- результат ---------- */
  const STAMP = { ok: 'ДОПУСК<br>ВІДКРИТО', used: 'ВЖЕ<br>ПРОЙШОВ', invalid: 'ДОПУСК<br>ЗАБОРОНЕНО', error: 'ПОМИЛКА<br>ПЕРЕВІРКИ' };
  const TITLE = { ok: 'Квиток дійсний — пропустіть гостя', used: 'Цей квиток уже сканували', invalid: 'Квиток недійсний — не пропускати', error: 'Перевірку не виконано' };
  let autoT = 0;
  function showResult(code, r) {
    S.showing = true; clearTimeout(autoT);
    const el = $('result'); el.className = 'result ' + r.state; el.hidden = false;
    $('resStamp').innerHTML = STAMP[r.state];
    $('resTitle').textContent = r.message && r.state !== 'ok' ? r.message : TITLE[r.state];
    const rows = [['Гість', r.holder], ['Тип', r.type], ['Місце', r.seat], ['Подія', r.event], ['Сканували', r.usedAt && fmt(r.usedAt)]].filter(x => x[1]);
    $('resInfo').innerHTML = ''; rows.forEach(([k, v]) => { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = k; dd.textContent = v; $('resInfo').append(dt, dd); });
    $('resCode').textContent = 'Код: ' + code;
    feedback(r.state);
    $('btnNext').focus();
    if (S.opts.auto && r.state === 'ok') autoT = setTimeout(hideResult, 2500);
  }
  function hideResult() { clearTimeout(autoT); $('result').hidden = true; S.showing = false; }
  $('btnNext').addEventListener('click', hideResult);

  let actx;
  function feedback(state) {
    if (S.opts.vibe && navigator.vibrate) navigator.vibrate(state === 'ok' ? 80 : [200, 80, 200]);
    if (!S.opts.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const tones = state === 'ok' ? [880, 1320] : [220, 180];
      tones.forEach((f, i) => { const o = actx.createOscillator(), g = actx.createGain(); o.type = state === 'ok' ? 'sine' : 'square'; o.frequency.value = f;
        g.gain.setValueAtTime(.15, actx.currentTime + i * .12); g.gain.exponentialRampToValueAtTime(.001, actx.currentTime + i * .12 + .11);
        o.connect(g).connect(actx.destination); o.start(actx.currentTime + i * .12); o.stop(actx.currentTime + i * .12 + .12); });
    } catch {}
  }

  /* ---------- журнал ---------- */
  const TAG = { ok: 'Допущено', used: 'Повтор', invalid: 'Недійсний', error: 'Помилка' };
  function addLog(code, r) {
    S.log.unshift({ code, state: r.state, at: new Date().toISOString(), event: S.event?.id || null });
    S.log = S.log.slice(0, 500); store.set('log', S.log); renderLog();
  }
  function renderLog() {
    const ol = $('logList'); ol.innerHTML = '';
    const ok = S.log.filter(l => l.state === 'ok').length;
    $('cntOk').textContent = ok; const n = S.log.length, m10 = n % 10, m100 = n % 100;
    $('cntAll').textContent = n + ' ' + (m10 === 1 && m100 !== 11 ? 'сканування' : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'сканування' : 'сканувань');
    if (!S.log.length) { ol.innerHTML = '<li><span class="empty">Ще нікого не сканували.</span></li>'; return; }
    S.log.slice(0, 50).forEach(l => {
      const li = document.createElement('li');
      li.innerHTML = '<span class="tag"></span><span class="code"></span><time></time>';
      li.querySelector('.tag').classList.add(l.state); li.querySelector('.tag').textContent = TAG[l.state];
      li.querySelector('.code').textContent = l.code; li.querySelector('time').textContent = fmt(l.at, true);
      ol.append(li);
    });
  }
  function fmt(iso, short) {
    const d = new Date(iso); if (isNaN(d)) return String(iso);
    return d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: short ? undefined : '2-digit' });
  }

  /* ---------- налаштування ---------- */
  const dlg = $('dlgSettings');
  $('btnSettings').addEventListener('click', () => {
    $('setInfo').textContent = S.demo ? 'Демо-режим: запити до API не надсилаються.' : 'API: ' + C.apiBase;
    $('optSound').checked = S.opts.sound; $('optVibe').checked = S.opts.vibe; $('optAuto').checked = S.opts.auto;
    $('btnChangeEvent').hidden = !hasEvents();
    dlg.showModal();
  });
  dlg.addEventListener('close', () => {
    S.opts = { sound: $('optSound').checked, vibe: $('optVibe').checked, auto: $('optAuto').checked }; store.set('opts', S.opts);
    const v = dlg.returnValue;
    if (v === 'clear' && confirm('Очистити журнал на цьому пристрої?')) { S.log = []; demoSeen.clear(); store.set('log', []); renderLog(); }
    if (v === 'event') { stopCamera(); S.event = null; store.del('event'); openEvents(); }
    if (v === 'logout') { stopCamera(); S.token = ''; S.demo = false; S.event = null; ['token', 'demo', 'event'].forEach(store.del); $('inToken').value = ''; show('scrLogin'); }
  });

  document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); else if (!$('scrScan').hidden) startCamera(); });
  document.addEventListener('keydown', e => { if (S.showing && (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ')) { e.preventDefault(); hideResult(); } });

  route();
})();
