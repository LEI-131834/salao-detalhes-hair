'use strict';
/* Frontend sem framework. Todo o conteúdo vindo do servidor é inserido com textContent
   (nunca innerHTML), por isso fica sempre escapado. */

(() => {
  // replaceChildren/append/prepend escrevem "null" ou "undefined" como TEXTO se receberem esses valores (ex.: `cond ? el(...) : null`).
  // Ignoram-se aqui, para um valor vazio nunca aparecer escrito no ecrã.
  for (const m of ['replaceChildren', 'append', 'prepend']) {
    const original = Element.prototype[m];
    Element.prototype[m] = function (...nodes) { return original.apply(this, nodes.filter((x) => x !== null && x !== undefined && x !== false)); };
  }

  // No browser, o zoom fica livre (para quem vê mal). Instalada como app (ecrã inicial), não há barra
  // do browser nem razão para zoom: bloqueia-se. O Safari do iPhone ignora user-scalable=no, por isso
  // também se bloqueiam os gestos de pinça (dois dedos) e o duplo toque (touch-action, no CSS).
  const INSTALLED_APP = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (INSTALLED_APP) {
    document.documentElement.classList.add('is-app');
    document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover');
    ['gesturestart', 'gesturechange', 'gestureend'].forEach((t) => document.addEventListener(t, (e) => e.preventDefault(), { passive: false }));
    document.addEventListener('touchstart', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
    document.addEventListener('touchmove', (e) => { if (e.touches.length > 1 || (e.scale !== undefined && e.scale !== 1)) e.preventDefault(); }, { passive: false });
  }

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /** Cria elementos: el('button', { class: 'x', onclick }, 'texto', filho) */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      // Estilos pelo CSSOM: a CSP (style-src 'self') bloqueia o atributo style="" mas não isto
      else if (k === 'style') node.style.cssText = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, String(v));
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  /* ---------- Datas (strings "aaaa-mm-dd", sem depender do fuso do browser) ---------- */
  const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const WEEKDAYS_LONG = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
  const pad = (n) => String(n).padStart(2, '0');
  const parts = (d) => d.split('-').map(Number);
  const toStr = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const weekday = (d) => { const [y, m, dd] = parts(d); return new Date(Date.UTC(y, m - 1, dd)).getUTCDay(); };
  const addDays = (d, n) => { const [y, m, dd] = parts(d); const t = new Date(Date.UTC(y, m - 1, dd + n)); return toStr(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); };
  const fmtDate = (d) => { const [y, m, dd] = parts(d); return `${pad(dd)}/${pad(m)}/${y}`; };
  const fmtLong = (d) => { const [, m, dd] = parts(d); return `${WEEKDAYS_LONG[weekday(d)]}, ${dd} de ${MONTHS[m - 1]}`; };
  const fmtPrice = (c) => (c / 100).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
  /** Telefones de 3 em 3: "912345678" -> "912 345 678" (também com +351 à frente). Outros ficam como estão. */
  function fmtPhone(v) {
    const raw = String(v || '').trim();
    const m = /^(\+351|00351)?(\d{9})$/.exec(raw.replace(/[\s\-.()]/g, ''));
    if (!m) return raw;
    return `${m[1] ? '+351 ' : ''}${m[2].slice(0, 3)} ${m[2].slice(3, 6)} ${m[2].slice(6)}`;
  }

  /** Enquanto escreve: agrupa os dígitos de 3 em 3 (só quando escreve no fim, para não saltar o cursor). */
  function livePhone(ev) {
    const input = ev.target;
    if (input.selectionStart !== input.value.length || /^\s*(\+|00)/.test(input.value)) return; // com indicativo: não mexer
    const digits = input.value.replace(/\D/g, '').slice(0, 9);
    const grouped = digits.replace(/(\d{3})(?=\d)/g, '$1 ');
    if (grouped !== input.value) input.value = grouped;
  }
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  // Cor de cada cabeleireira (pelo id, para ser sempre a mesma em todo o lado)
  const BARBER_COLORS = ['#6f7a4f', '#8b6b47', '#5b3f2c', '#9c8a5e', '#7c8b6a', '#a0785a', '#4f5a3a', '#b39b7a'];
  const barberColor = (id) => (id ? BARBER_COLORS[(id - 1) % BARBER_COLORS.length] : '#a89a88');
  const WEEKDAYS_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const mondayOf = (d) => addDays(d, -((weekday(d) + 6) % 7));

  /* ---------- API ---------- */
  let csrfToken = null;
  async function api(path, { method = 'GET', body } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrfToken && method !== 'GET') headers['X-CSRF-Token'] = csrfToken;
    let res;
    try {
      res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    } catch {
      throw Object.assign(new Error('Sem ligação ao servidor. Verifique a internet e tente de novo.'), { status: 0 });
    }
    let data = {};
    try { data = await res.json(); } catch { /* sem corpo */ }
    if (!res.ok) {
      const err = Object.assign(new Error(data.error || 'Ocorreu um erro. Tente de novo.'), { status: res.status, data });
      if (res.status === 401 && data.code === 'AUTH') onSessionExpired();
      throw err;
    }
    return data;
  }

  let toastTimer;
  function toast(msg, isError = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('error', isError);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3800);
  }

  /* ================================================================
     ÁREA DO CLIENTE
     ================================================================ */
  // barber: undefined = ainda não escolheu; null = sem preferência; objeto = cabeleireira escolhida
  // reschedule: { token, booking } quando a cliente está a mudar o dia/hora de uma marcação (link do email)
  const state = { config: null, services: [], barbers: [], serviceBarbers: null, client: null, service: null, barber: undefined, date: null, time: null, month: null, step: 1, slotMessage: null, reschedule: null };
  const STEPS = 7;
  // Cabeleireiras que fazem o serviço escolhido (com o preço e a duração de cada um); antes de escolher, todos
  const teamFor = () => state.serviceBarbers || state.barbers;
  const feature = (k) => Boolean(state.config && state.config.features && state.config.features[k]);
  // Com o WhatsApp automático ligado, o número passa para a API: os botões de WhatsApp manual deixam de servir
  const manualWa = () => !feature('autoWhatsapp') || feature('whatsappKeepsApp');
  // Conta única: as cabeleireiras são só lugares em paralelo e não aparecem na gestão
  const shared = () => feature('sharedTeam');
  // Por onde a cliente é avisada: email (se o servidor o tiver), senão WhatsApp automático, senão pelo salão
  const via = () => (feature('email') ? 'por email' : feature('autoWhatsapp') ? 'por WhatsApp' : 'por mensagem');
  /** Acerta os textos que dizem por onde a cliente é avisada (marcados com .js-via no HTML). */
  function applyVia() {
    document.querySelectorAll('.js-via').forEach((n) => { n.textContent = via(); });
    const sub = document.getElementById('nav-reviews-sub');
    if (sub && !feature('email')) sub.textContent = 'Pedido por WhatsApp com um toque';
  }
  // Serviços escolhidos (com "vários serviços" ligado)
  state.picked = [];
  // A cliente só escolhe a cabeleireira se o salão o permitir e houver mais do que uma (para este serviço)
  const multiBarber = () => feature('chooseBarber') && teamFor().length > 1;

  /** "Passo 2 de 5" (ou "de 4" quando não há cabeleireira para escolher) no passo visível. */
  function updateStepCount() {
    const n = state.step;
    const flow = state.reschedule ? [4, 5, 6] : [2, ...(multiBarber() ? [3] : []), 4, 5, 6];
    const label = $(`#step-${n} .js-step-count`);
    if (!label) return;
    if (!flow.includes(n)) { label.replaceChildren(); return; }
    const at = flow.indexOf(n);
    label.replaceChildren(
      el('span', { class: 'sr-only' }, `Passo ${at + 1} de ${flow.length}`),
      el('span', { class: 'step-track', 'aria-hidden': 'true' }, ...flow.flatMap((_, i) => [
        i > 0 ? el('span', { class: `sl${i <= at ? ' done' : ''}` }) : null,
        el('span', { class: `sn${i < at ? ' done' : i === at ? ' on' : ''}` }),
      ].filter(Boolean))));
  }

  /** Mostra um passo. push=true acrescenta-o ao histórico, para o "voltar" do telemóvel funcionar. */
  function goStep(n, { focus = true, push = true } = {}) {
    state.step = n;
    for (let i = 2; i <= STEPS; i++) $(`#step-${i}`).hidden = i !== n; // a marcação começa no passo 2 (serviço)
    $('#step-manage').hidden = true;
    $('#step-home').hidden = true;
    // A remarcar: os dados da cliente já existem, só se confirma a nova hora
    $('#client-form').classList.toggle('rescheduling', Boolean(state.reschedule));
    updateStepCount();
    renderSummary(n);
    updateBackButton();
    if (push) history.pushState({ step: n }, '');
    if (focus) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      const title = $(`#step-${n} [tabindex="-1"]`);
      if (title) title.focus({ preventScroll: true });
    }
  }

  function updateBackButton() {
    if (!$('#view-admin').hidden) { // Gestão: seta só dentro das Definições
      $('#back-btn').hidden = !SETTINGS_PANELS.includes(currentPanel);
      return;
    }
    $('#back-btn').hidden = $('#view-book').hidden || state.step === 'manage' || state.step === 'home' || state.step >= STEPS
      || (state.step <= 2 && !(state.step === 2 && feature('landing')));
  }

  /** Mostra o passo pedido pelo histórico, recuando se faltar informação para ele. */
  function showStepFromHistory(n) {
    // A remarcar: recuar antes do calendário volta à página da marcação
    if (state.reschedule && (n === 'manage' || n < 4 || state.step === STEPS)) { if (state.step === STEPS) location.reload(); else showManage({ push: false }); return; }
    if (n === 'manage') return;
    if (n === 'home') { if (feature('landing')) showHome({ push: false }); else goStep(2, { push: false }); return; }
    if (state.step === STEPS) { startNewBooking({ push: false }); return; }
    if (n < 2) n = 2;
    if (n >= 3 && !state.service) n = 2;
    if (n === 3 && !multiBarber()) n = 2;
    if (n >= 4 && state.barber === undefined) n = multiBarber() ? 3 : 2;
    if (n >= 5 && !state.date) n = 4;
    if (n >= 6 && !state.time) n = 5;
    if (n >= STEPS) n = 6;
    goStep(n, { push: false });
    if (n === 3) renderBarbers();
    if (n === 4) renderCalendar();
    if (n === 5) loadSlots();
    if (n === 6) renderReview();
  }

  function goBack() {
    if (state.reschedule && state.step === 4) { showManage(); return; }
    if (state.step === 2 && feature('landing')) { history.back(); return; }
    if (state.step > 2 && state.step < STEPS) history.back();
  }

  function renderSummary(step) {
    const bar = $('#summary-bar');
    bar.replaceChildren();
    bar.hidden = !(state.service && step >= 3 && step <= 5);
    if (bar.hidden) return;
    bar.append(el('span', { class: 'chip' }, `${state.service.name} · ${state.service.durationMin} min${feature('showPrices') ? ` · ${state.service.priceLabel}` : ''}`));
    if (step >= 4 && state.barber !== undefined && (multiBarber() || (state.reschedule && feature('chooseBarber')))) bar.append(el('span', { class: 'chip chip-barber' }, state.barber ? state.barber.name : 'Sem preferência'));
    if (state.date && step === 5) bar.append(el('span', { class: 'chip' }, fmtLong(state.date)));
  }

  /* ---------- Dados da cliente (pedidos no fim, no passo de confirmar) ---------- */
  function setFieldError(form, name, msg) {
    const input = form.elements[name];
    const err = $(`#e-${name}`);
    if (err) err.textContent = msg || '';
    if (input) {
      if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    }
  }

  function clientValidate(form) {
    const errors = {};
    const name = form.elements.name.value.trim();
    const email = form.elements.email.value.trim();
    const phone = form.elements.phone.value.replace(/[\s\-.()]/g, '').replace(/^(\+351|00351)/, '');
    if (name.length < 2) errors.name = 'Indique o seu nome (pelo menos 2 caracteres).';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = 'Indique um email válido.';
    if (!/^9\d{8}$/.test(phone)) errors.phone = 'Indique um telemóvel português válido (9 dígitos, começa por 9).';
    if (!form.elements.consent.checked) errors.consent = 'É necessário aceitar para continuar.';
    return errors;
  }

  function submitClient(ev) {
    ev.preventDefault();
    if (state.reschedule) { submitReschedule(); return; }
    const form = ev.currentTarget;
    ['name', 'email', 'phone', 'consent'].forEach((f) => setFieldError(form, f, ''));
    const errors = clientValidate(form);
    if (Object.keys(errors).length) {
      for (const [f, m] of Object.entries(errors)) setFieldError(form, f, m);
      form.elements[Object.keys(errors)[0]].focus();
      return;
    }
    const f = form.elements;
    state.client = {
      name: f.name.value.trim(), email: f.email.value.trim(), phone: f.phone.value.trim(),
      consent: f.consent.checked, website: f.website.value,
    };
    submitBooking();
  }

  /* ---------- Passo 2: serviço ---------- */
  async function loadServices() {
    const box = $('#services');
    try {
      const { services: all } = await api('/api/services');
      // Agrupa pela ordem da gestão (o grupo aparece onde aparece o seu primeiro serviço)
      const groups = [];
      for (const s of all) {
        let g = groups.find((x) => x.name === (s.category || ''));
        if (!g) groups.push(g = { name: s.category || '', items: [] });
        g.items.push(s);
      }
      groups.sort((a, b) => (a.name === '' ? 1 : 0) - (b.name === '' ? 1 : 0)); // "Outros" no fim
      const services = groups.flatMap((g) => g.items); // a mesma ordem dos botões (a escolha usa a posição)
      state.services = services;
      const showTitles = groups.some((g) => g.name);
      $('#svc-sub').textContent = feature('multiService') ? 'Pode escolher mais do que um (ex.: corte e brushing).' : 'Preço e duração à vista.';
      box.replaceChildren();
      if (!services.length) {
        box.append(el('div', { class: 'empty' }, el('strong', {}, 'Sem serviços disponíveis'), 'Volte a tentar mais tarde.'));
      }
      for (const s of services) {
        const g = groups.find((x) => x.items[0] === s);
        if (g && showTitles) box.append(el('p', { class: 'svc-group' }, g.name || 'Outros'));
        box.append(el('button', {
          type: 'button', class: 'service', 'aria-pressed': 'false',
          'aria-label': `${s.name}, ${s.durationMin} minutos${feature('showPrices') ? `, ${s.priceLabel}` : ''}`,
          onclick: () => chooseService(s),
        },
        el('span', { class: 'service-name' }, s.name),
        el('span', { class: 'service-meta' }, `${s.durationMin} min`),
        s.description ? el('span', { class: 'service-desc' }, s.description) : null,
        feature('showPrices') ? el('span', { class: 'service-price' }, s.priceLabel) : null));
      }
    } catch (e) {
      box.replaceChildren(el('div', { class: 'empty' }, el('strong', {}, 'Não foi possível carregar os serviços'), e.message,
        el('p', {}, el('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: loadServices }, 'Tentar de novo'))));
    } finally {
      box.removeAttribute('aria-busy');
    }
  }

  /** Combina vários serviços num só "serviço" (nomes juntos, durações e preços somados). */
  function combine(list) {
    if (list.length === 1) return { ...list[0], ids: [list[0].id] };
    const cents = list.reduce((a, x) => a + x.priceCents, 0);
    return { id: list[0].id, ids: list.map((x) => x.id), name: list.map((x) => x.name).join(' + '), durationMin: list.reduce((a, x) => a + x.durationMin, 0), priceCents: cents, priceLabel: fmtPrice(cents) };
  }

  function chooseService(s) {
    if (feature('multiService')) { togglePick(s); return; }
    goWithService(combine([s]));
  }

  function togglePick(s) {
    const i = state.picked.indexOf(s);
    if (i >= 0) state.picked.splice(i, 1);
    else if (state.picked.length < 4) state.picked.push(s); else { toast('No máximo 4 serviços na mesma marcação.', true); return; }
    $$('#services .service').forEach((b, k) => b.setAttribute('aria-pressed', String(state.picked.includes(state.services[k]))));
    const bar = $('#svc-bar');
    bar.hidden = !state.picked.length;
    if (state.picked.length) { const c = combine(state.picked); $('#svc-bar-text').textContent = `${state.picked.length} serviço${state.picked.length === 1 ? '' : 's'} · ${c.durationMin} min${feature('showPrices') ? ` · ${c.priceLabel}` : ''}`; }
  }

  function goWithService(s) {
    state.service = s;
    state.date = null;
    state.time = null;
    if (!feature('multiService')) $$('#services .service').forEach((b, i) => b.setAttribute('aria-pressed', String(state.services[i].id === s.id)));
    state.serviceBarbers = null;
    state.barber = undefined;
    loadServiceBarbers(s).then(() => {
      if (state.service !== s) return;
      if (multiBarber()) { goStep(3); renderBarbers(); return; }
      // Sem escolha: o salão atribui ("sem preferência"); com uma só cabeleireira, fica com ela
      chooseBarber(feature('chooseBarber') ? teamFor()[0] || null : null);
    });
  }

  /** Cabeleireiras que fazem este serviço (preço e duração podem variar de cabeleireira para cabeleireira). */
  async function loadServiceBarbers(s) {
    try { state.serviceBarbers = (await api(`/api/barbers?${serviceQuery(s)}`)).barbers; } catch { state.serviceBarbers = null; }
  }

  /* ---------- Passo 3: cabeleireira ---------- */
  async function loadBarbers() {
    try {
      const { barbers } = await api('/api/barbers');
      state.barbers = barbers;
      updateStepCount();
    } catch { state.barbers = []; }
    if (state.step === 3) renderBarbers();
  }

  /** Avatar da cabeleireira: a foto, se houver; senão as iniciais na cor dele (a mesma da agenda). */
  function avatar(b, cls = '', ...extra) {
    return el('span', { class: `avatar ${cls}${b.photoUrl ? ' has-photo' : ''}`, 'aria-hidden': 'true', style: `--av:${barberColor(b.id)}` },
      b.photoUrl ? el('img', { src: b.photoUrl, alt: '', loading: 'lazy', decoding: 'async' }) : b.initials, ...extra);
  }

  function renderBarbers() {
    const box = $('#barbers');
    box.removeAttribute('aria-busy');
    box.replaceChildren();
    const team = teamFor();
    if (!team.length) {
      box.append(el('div', { class: 'empty' }, el('strong', {}, 'Sem cabeleireiras disponíveis'), 'Contacte o salão, por favor.'));
      return;
    }
    // Preço/duração desta cabeleireira, quando são diferentes dos normais do serviço
    const diff = (b) => {
      if (!b || !state.service) return null;
      const prices = feature('showPrices');
      const different = (prices && b.priceCents != null && b.priceCents !== state.service.priceCents) || b.durationMin !== state.service.durationMin;
      return different ? `${b.durationMin} min${prices ? ` · ${b.priceLabel}` : ''}` : null;
    };
    const card = (b) => el('button', {
      type: 'button', class: `barber${b ? '' : ' barber-any'}`,
      'aria-pressed': String(state.barber !== undefined && (b ? state.barber && state.barber.id === b.id : state.barber === null)),
      'aria-label': b ? `${b.name}${b.specialty ? `, ${b.specialty}` : ''}` : requestMode() ? 'Sem preferência: o salão atribui a cabeleireira' : 'Sem preferência: a primeira cabeleireira livre',
      onclick: () => chooseBarber(b),
    },
    b ? avatar(b) : el('span', { class: 'avatar avatar-any', 'aria-hidden': 'true' }),
    el('span', { class: 'barber-text' },
      el('span', { class: 'barber-name' }, b ? b.name : 'Sem preferência'),
      el('span', { class: 'barber-spec' }, b ? (b.specialty || 'Cabeleireira') : requestMode() ? 'Qualquer uma das cabeleireiras' : 'A primeira cabeleireira livre à hora que escolher'),
      diff(b) ? el('span', { class: 'barber-price' }, diff(b)) : null),
    el('span', { class: 'barber-go', 'aria-hidden': 'true' }, '›'));
    box.append(card(null), ...team.map(card));
    // Ícone "qualquer cabeleireira" (SVG criado no namespace certo)
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '22'); svg.setAttribute('height', '22');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19M10 10.5a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5M20 19v-1.5a3.5 3.5 0 0 0-2.6-3.4M15.5 4.2a3.25 3.25 0 0 1 0 6.1');
    path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '1.5'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    box.querySelector('.avatar-any').replaceChildren(svg);
  }

  function chooseBarber(b) {
    state.barber = b;
    state.date = null;
    state.time = null;
    const [y, m] = parts(state.config.today);
    state.month = { y, m };
    goStep(4);
    renderCalendar();
  }

  /** Parâmetro da API: um serviço ou vários (serviceIds=1,5). */
  const serviceQuery = (s) => (s.ids && s.ids.length > 1 ? `serviceIds=${s.ids.join(',')}` : `serviceId=${s.id}`);

  /** Parâmetro da API: id da cabeleireira escolhida ou "any" (sem preferência). */
  const barberQuery = () => (state.barber ? state.barber.id : 'any');

  /* ---------- Passo 4: dia ---------- */
  async function renderCalendar() {
    const { y, m } = state.month;
    const grid = $('#cal-grid');
    $('#cal-month').textContent = `${MONTHS[m - 1]} ${y}`;
    const today = state.config.today;
    const maxDate = state.config.maxDate;
    const first = toStr(y, m, 1);
    const last = toStr(y, m, daysInMonth(y, m));
    const [ty, tm] = parts(today);
    const [my, mm] = parts(maxDate);
    $('#cal-prev').disabled = y < ty || (y === ty && m <= tm);
    $('#cal-next').disabled = y > my || (y === my && m >= mm);

    grid.setAttribute('aria-busy', 'true');
    grid.replaceChildren(el('p', { class: 'muted loading' }, 'A verificar disponibilidade…'));
    const from = first < today ? today : first;
    const to = last > maxDate ? maxDate : last;
    let avail = {};
    if (from <= to) {
      try {
        const { days } = await api(state.reschedule
          ? `/api/manage/${state.reschedule.token}/days?from=${from}&to=${to}`
          : `/api/availability/days?${serviceQuery(state.service)}&barberId=${barberQuery()}&from=${from}&to=${to}`);
        avail = Object.fromEntries(days.map((d) => [d.date, d]));
      } catch (e) {
        grid.replaceChildren(el('div', { class: 'empty' }, el('strong', {}, 'Erro ao carregar o calendário'), e.message));
        grid.removeAttribute('aria-busy');
        return;
      }
    }
    // Se o utilizador mudou de mês entretanto, ignorar esta resposta
    if (state.month.y !== y || state.month.m !== m) return;

    grid.replaceChildren();
    const offset = (weekday(first) + 6) % 7; // segunda primeiro
    for (let i = 0; i < offset; i++) grid.append(el('span', { class: 'cal-blank', 'aria-hidden': 'true' }));
    let anyFree = false;
    for (let d = 1; d <= daysInMonth(y, m); d++) {
      const ds = toStr(y, m, d);
      const info = avail[ds];
      const free = !!(info && info.available);
      anyFree = anyFree || free;
      let why = requestMode() ? 'fechado' : 'sem horas livres';
      if (ds < today) why = 'dia passado';
      else if (ds > maxDate) why = 'ainda não disponível';
      else if (info && info.closed) why = 'fechado';
      grid.append(el('button', {
        type: 'button', class: `cal-day${ds === today ? ' today' : ''}`, disabled: !free,
        'aria-pressed': String(ds === state.date),
        'aria-label': `${fmtLong(ds)}${free ? (requestMode() ? ', aberto' : ', com horas livres') : `, ${why}`}`,
        onclick: () => chooseDate(ds),
      }, d));
    }
    grid.removeAttribute('aria-busy');
    if (!anyFree) {
      grid.append(el('p', { class: 'empty' }, el('strong', {}, requestMode() ? 'Sem dias abertos neste mês' : 'Sem vagas neste mês'), $('#cal-next').disabled ? (state.barber ? 'Experimente "Sem preferência" ou contacte o salão.' : 'Tente mais tarde ou contacte o salão.') : 'Experimente o mês seguinte.'));
    }
  }

  function shiftMonth(delta) {
    let { y, m } = state.month;
    m += delta;
    if (m < 1) { m = 12; y--; }
    if (m > 12) { m = 1; y++; }
    state.month = { y, m };
    renderCalendar();
  }

  function chooseDate(ds) {
    state.date = ds;
    state.time = null;
    goStep(5);
    loadSlots();
  }

  /* ---------- Passo 5: hora ---------- */
  async function loadSlots() {
    const box = $('#slots');
    const message = state.slotMessage;
    state.slotMessage = null;
    $('#slots-date').textContent = `${fmtLong(state.date)} · ${state.service.name} (${state.service.durationMin} min)${state.barber ? ` · com ${state.barber.name}` : ''}`;
    box.setAttribute('aria-busy', 'true');
    box.replaceChildren(el('p', { class: 'muted loading' }, requestMode() ? 'A carregar as horas…' : 'A procurar horas livres…'));
    try {
      const { slots } = await api(state.reschedule
        ? `/api/manage/${state.reschedule.token}/slots?date=${state.date}`
        : `/api/availability/slots?${serviceQuery(state.service)}&barberId=${barberQuery()}&date=${state.date}`);
      box.replaceChildren();
      if (message) box.append(el('p', { class: 'form-error slot-group-label', role: 'alert' }, message));
      if (!slots.length) {
        box.append(el('div', { class: 'empty' }, el('strong', {}, requestMode() ? 'Sem horas neste dia' : 'Sem horas livres neste dia'), 'Escolha outro dia, por favor.'));
        return;
      }
      const groups = [['Manhã', slots.filter((t) => t < '13:00')], ['Tarde', slots.filter((t) => t >= '13:00')]];
      for (const [label, list] of groups) {
        if (!list.length) continue;
        box.append(el('p', { class: 'slot-group-label' }, label));
        for (const t of list) {
          box.append(el('button', { type: 'button', class: 'slot', 'aria-pressed': 'false', onclick: () => chooseTime(t) }, t));
        }
      }
    } catch (e) {
      box.replaceChildren(el('div', { class: 'empty' }, el('strong', {}, 'Não foi possível carregar as horas'), e.message,
        el('p', {}, el('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: () => loadSlots() }, 'Tentar de novo'))));
    } finally {
      box.removeAttribute('aria-busy');
    }
  }

  function chooseTime(t) {
    state.time = t;
    goStep(6);
    renderReview();
  }

  /* ---------- Passo 6: confirmar ---------- */
  function renderReview() {
    $('#booking-error').textContent = '';
    const s = state.barber && state.barber.priceLabel ? { ...state.service, durationMin: state.barber.durationMin, priceLabel: state.barber.priceLabel } : state.service;
    $('#booking-submit').textContent = submitLabel();
    $('#review-details').replaceChildren(
      el('dt', {}, 'Serviço'), el('dd', {}, `${s.name} (${s.durationMin} min)`),
      ...(feature('chooseBarber') || state.barber ? [el('dt', {}, 'Cabeleireira'), el('dd', {}, state.barber ? state.barber.name : (requestMode() ? 'Sem preferência' : 'Sem preferência (a primeira livre)'))] : []),
      el('dt', {}, 'Dia'), el('dd', {}, fmtLong(state.date)),
      el('dt', {}, 'Hora'), el('dd', {}, state.time),
      ...(feature('showPrices') ? [el('dt', {}, 'Preço'), el('dd', {}, s.priceLabel)] : []),
    );
  }

  async function submitBooking() {
    const btn = $('#booking-submit');
    $('#booking-error').textContent = '';
    btn.disabled = true;
    btn.textContent = 'A enviar…';
    try {
      const { booking, calendar, manageUrl, loyalty } = await api('/api/bookings', {
        method: 'POST',
        body: { serviceId: state.service.id, ...(state.service.ids && state.service.ids.length > 1 ? { serviceIds: state.service.ids } : {}), barberId: barberQuery(), date: state.date, time: state.time, ...state.client },
      });
      showConfirmation(booking, calendar, { manageUrl, loyalty });
    } catch (e) {
      if (e.status === 409 || (e.data && e.data.code === 'SLOT_TAKEN')) {
        // A hora foi ocupada entretanto: volta às horas, já atualizadas
        state.time = null;
        state.slotMessage = e.message;
        history.back();
      } else if (e.data && e.data.needsFicha) {
        // Primeira marcação: guarda o pedido, vai à ficha de anamnese e o pedido é enviado quando a acabar
        try { sessionStorage.setItem('salao.pedido', JSON.stringify({ body: { serviceId: state.service.id, ...(state.service.ids && state.service.ids.length > 1 ? { serviceIds: state.service.ids } : {}), barberId: barberQuery(), date: state.date, time: state.time, ...state.client }, at: Date.now() })); } catch { /* sem armazenamento: avisa abaixo */ }
        $('#booking-error').textContent = e.message;
        location.href = '/ficha?primeira=1';
      } else if (e.data && e.data.fields) {
        const form = $('#client-form');
        if (e.data.fields.barberId) { state.slotMessage = null; loadBarbers(); }
        const fields = Object.entries(e.data.fields).filter(([f]) => ['name', 'email', 'phone', 'consent'].includes(f));
        if (fields.length) {
          for (const [f, m] of fields) setFieldError(form, f, m);
          form.elements[fields[0][0]].focus();
        } else {
          $('#booking-error').textContent = e.message;
        }
      } else {
        $('#booking-error').textContent = e.message;
      }
    } finally {
      btn.disabled = false;
      btn.textContent = submitLabel();
    }
  }

  /** Modo de pedidos: as clientes não veem a agenda; escolhem o dia e a hora que preferem e o salão confirma. */
  function requestMode() { return Boolean(state.config && state.config.requireApproval); }

  function applyRequestMode() {
    const on = requestMode();
    $$('.js-request-note').forEach((e) => { e.hidden = !on; });
    $('#s3-title').textContent = on ? 'Com quem prefere?' : 'Com quem quer marcar?';
    $('#s3-sub').textContent = on ? 'Escolha a sua cabeleireira preferida ou deixe ao critério do salão.' : 'Escolha a sua cabeleireira ou deixe-nos escolher a primeira livre.';
    $('#s4-title').textContent = on ? 'Que dia prefere?' : 'Escolha o dia';
    $('#s5-title').textContent = on ? 'A que horas prefere?' : 'Escolha a hora';
    $('#s6-title').textContent = on ? 'Envie o seu pedido' : 'Confirme a marcação';
    $('#cal-legend').replaceChildren(...(on
      ? [el('span', { class: 'dot dot-free' }), ' aberto ', el('span', { class: 'dot dot-off' }), ' fechado']
      : [el('span', { class: 'dot dot-free' }), ' com horas livres ', el('span', { class: 'dot dot-off' }), ' fechado ou sem vagas']));
    $('#resched-note').textContent = on ? `O pedido muda para o dia e a hora acima. O salão volta a confirmar ${via()}.` : `A marcação muda para o dia e a hora acima. Vai receber a confirmação ${via()}.`;
  }

  /** Com aprovação ligada, a cliente envia um pedido (o salão aceita ou recusa). */
  function submitLabel() {
    if (state.reschedule) return requestMode() ? 'Enviar novo pedido' : 'Confirmar nova hora';
    return state.config && state.config.requireApproval ? 'Enviar pedido' : 'Confirmar marcação';
  }

  /* ---------- Passo 7: feito ---------- */
  function showConfirmation(b, calendar, { manageUrl = null, changed = false, loyalty = null } = {}) {
    // Sem cartão de fidelização nem "Guardar no calendário" aqui: a marcação só fica confirmada
    // quando o salão aceita, e é o email de confirmação que traz os links (Apple, Google e Outlook).
    // Pedido por aceitar: diz que foi enviado (a confirmação chega por WhatsApp)
    $('#confirm-eyebrow').textContent = b.pending ? 'Pedido de marcação' : changed ? 'Marcação alterada' : 'Marcação confirmada';
    $('#done-manage').hidden = !manageUrl;
    if (manageUrl) $('#done-manage').href = manageUrl;
    $('#s7-title').replaceChildren(...(b.pending
      ? [changed ? 'Pedido de alteração enviado. ' : 'Pedido enviado. ', el('span', { class: 'script' }, 'Obrigada!')]
      : changed ? ['Mudado. ', el('span', { class: 'script' }, 'Até já!')]
      : ['Está marcado. ', el('span', { class: 'script' }, 'Até já!')]));
    $('#confirm-pending').hidden = !b.pending;
    // Resumo simples do pedido (sem talão nem preços)
    const cfg = state.config || {};
    $('#confirm-details').replaceChildren(
      el('dt', {}, 'Serviço'), el('dd', {}, `${b.serviceName} (${b.durationMin} min)`),
      ...(b.noPreference && !feature('chooseBarber') ? [] : [el('dt', {}, 'Cabeleireira'), el('dd', {}, b.noPreference ? 'Atribuída pelo salão' : b.barberName || '—')]),
      el('dt', {}, 'Dia'), el('dd', {}, `${b.weekday}, ${b.dateLabel}`),
      el('dt', {}, 'Hora'), el('dd', {}, b.time));
    // "Para alterar ou cancelar, ligue para o …" com o número clicável (se o contacto for um telefone)
    const tel = (cfg.contact || '').replace(/[\s.-]/g, '');
    const isTel = /^\+?\d{9,13}$/.test(tel);
    if (manageUrl) {
      // Há o botão "Ver, alterar ou cancelar": o contacto do salão é só uma alternativa (se existir)
      $('#done-contact').replaceChildren('Pode alterar ou cancelar pelo botão acima ou pelo link do email.',
        ...(isTel ? [' Ou ligue para o ', el('a', { href: `tel:${tel}` }, fmtPhone(cfg.contact)), '.'] : cfg.contact ? [` Ou contacte o salão: ${cfg.contact}.`] : []));
    } else {
      $('#done-contact').replaceChildren(...(isTel
        ? ['Para alterar ou cancelar, ligue para o ', el('a', { href: `tel:${tel}` }, fmtPhone(cfg.contact)), '.']
        : ['Para alterar ou cancelar, contacte o salão', cfg.contact ? `: ${cfg.contact}` : '', '.']));
    }
    goStep(STEPS);
  }

  /* ---------- Cartão de fidelização (talão e página da marcação) ---------- */
  function renderLoyalty(box, card, { receipt = false } = {}) {
    if (!box) return;
    box.hidden = !(card && card.enabled);
    if (box.hidden) return;
    const dots = Array.from({ length: card.need }, (_, i) => el('span', { class: `ly-dot${i < card.stamps ? ' on' : ''}`, 'aria-hidden': 'true' }));
    const left = card.need - card.stamps;
    box.replaceChildren(
      el('p', { class: 'ly-title' }, receipt ? 'Cartão de fidelização' : `Cartão de fidelização · o ${card.every}.º corte é grátis`),
      el('div', { class: 'ly-dots', role: 'img', 'aria-label': `${card.stamps} de ${card.need} carimbos` }, ...dots, el('span', { class: `ly-gift${card.available ? ' on' : ''}`, 'aria-hidden': 'true' }, '★')),
      el('p', { class: 'ly-text' }, card.available
        ? `Tem ${card.available === 1 ? 'um corte grátis' : `${card.available} cortes grátis`}! Diga no salão.`
        : `${card.stamps} de ${card.need} carimbos. Faltam ${left} para o corte grátis.`));
  }

  /* ---------- Página de apresentação ---------- */
  let homeLoaded = false;

  async function loadHome() {
    if (homeLoaded) return;
    try {
      const h = await api('/api/home');
      homeLoaded = true;
      $('#home-tag').textContent = (state.config && state.config.tagline) || '';
      $('#home-about').textContent = h.about || '';
      // Vantagens: fidelização e vales
      $('#home-perks').replaceChildren(...[
        h.loyalty ? el('div', { class: 'perk' }, el('strong', {}, `O ${h.loyalty.every}.º corte é grátis`), el('span', {}, 'Cartão de fidelização automático: cada visita conta.')) : null,
      ].filter(Boolean));
      // Galeria
      $('#home-gallery-sec').hidden = !h.gallery.length;
      $('#home-gallery').replaceChildren(...h.gallery.map((g) => el('button', { type: 'button', class: 'home-photo', 'aria-label': 'Ver foto', onclick: () => viewPhoto(g.url) },
        el('img', { src: g.url, alt: '', loading: 'lazy', decoding: 'async' }))));
      // Equipa
      $('#home-team-sec').hidden = h.barbers.length < 1;
      $('#home-team').replaceChildren(...h.barbers.map((b) => el('div', { class: 'home-member' }, avatar(b, 'avatar-xl'),
        el('strong', {}, b.name), b.specialty ? el('span', { class: 'muted small' }, b.specialty) : null)));
      // Preços
      $('#home-prices').replaceChildren(...h.services.map((s) => el('li', {}, el('span', { class: 'hp-name' }, s.name),
        el('span', { class: 'hp-dots', 'aria-hidden': 'true' }), el('span', { class: 'hp-meta' }, `${s.durationMin} min`), feature('showPrices') ? el('strong', {}, s.priceLabel) : null)));
      $('#home-prices-sec h2').textContent = feature('showPrices') ? 'Preços' : 'Serviços';
      // Horário (hoje realçado)
      const wd = weekday(state.config.today);
      $('#home-hours').replaceChildren(...h.hours.map((d) => el('li', { class: d.weekday === wd ? 'today' : '' },
        el('span', {}, d.label.replace('-feira', '')),
        el('strong', {}, d.closed ? 'Fechado' : `${d.open}–${d.close}${d.breakStart ? ` (pausa ${d.breakStart}–${d.breakEnd})` : ''}`))));
      // Onde estamos: o mapa só carrega se a cliente pedir (privacidade e rapidez)
      $('#home-where-sec').hidden = !h.address && !h.contact && !h.instagram;
      $('#home-address').textContent = h.address || '';
      $('#home-map').hidden = !h.maps;
      if (h.maps) {
        $('#home-map').replaceChildren(el('button', { type: 'button', class: 'home-map-btn', onclick: () => {
          $('#home-map').replaceChildren(el('iframe', { src: h.maps.embed, title: `Mapa: ${h.address}`, loading: 'lazy', referrerpolicy: 'no-referrer-when-downgrade', allowfullscreen: true }));
        } }, el('span', {}, '📍'), el('strong', {}, 'Mostrar mapa'), el('small', {}, 'Abre o Google Maps aqui')));
      }
      const tel = (h.contact || '').replace(/[\s.-]/g, '');
      $('#home-links').replaceChildren(...[
        h.maps ? el('a', { class: 'btn btn-cal', href: h.maps.link, target: '_blank', rel: 'noopener noreferrer' }, 'Google Maps') : null,
        h.maps ? el('a', { class: 'btn btn-cal', href: h.maps.waze, target: '_blank', rel: 'noopener noreferrer' }, 'Waze') : null,
        /^\+?\d{9,13}$/.test(tel) ? el('a', { class: 'btn btn-cal', href: `tel:${tel}` }, `Ligar ${fmtPhone(h.contact)}`) : null,
        h.instagram ? el('a', { class: 'btn btn-cal', href: `https://www.instagram.com/${encodeURIComponent(h.instagram)}/`, target: '_blank', rel: 'noopener noreferrer' }, `Instagram @${h.instagram}`) : null,
      ].filter(Boolean));
    } catch (e) { toast(e.message, true); }
  }

  function showHome({ push = true } = {}) {
    for (let i = 2; i <= STEPS; i++) $(`#step-${i}`).hidden = true;
    $('#step-manage').hidden = true;
    $('#step-home').hidden = false;
    $('#summary-bar').hidden = true;
    state.step = 'home';
    updateBackButton();
    if (push) history.pushState({ step: 'home' }, '');
    loadHome();
  }

  function viewPhoto(url) {
    $('#photo-view-img').src = url;
    $('#photo-view').showModal();
  }

  /* ---------- A sua marcação (link do email): ver, remarcar ou cancelar ---------- */
  const MANAGE_PATH = /^\/marcacao\/([A-Za-z0-9_-]{20,40})\/?$/;

  async function loadManage(token) {
    try {
      const { booking, calendar, loyalty } = await api(`/api/manage/${token}`);
      state.reschedule = null;
      state.manage = { token, booking, calendar, loyalty };
      showManage({ push: false });
    } catch (e) {
      state.manage = { token, error: e.message };
      showManage({ push: false });
    }
  }

  function showManage({ push = true } = {}) {
    for (let i = 2; i <= STEPS; i++) $(`#step-${i}`).hidden = true;
    $('#step-manage').hidden = false;
    $('#summary-bar').hidden = true;
    state.step = 'manage';
    state.reschedule = null;
    updateBackButton();
    if (push) history.pushState({ step: 'manage' }, '');
    const m = state.manage;
    $('#mg-error').textContent = '';
    if (!m || m.error) {
      $('#mg-eyebrow').textContent = 'Marcação';
      $('#mg-title').textContent = 'Não encontrada';
      $('#mg-sub').textContent = (m && m.error) || 'Verifique o link do email.';
      $('#mg-details').replaceChildren();
      $('.mg-card').hidden = true;
      $('#mg-actions').hidden = true;
      $('#mg-note').textContent = '';
      $('#mg-new').hidden = false;
      return;
    }
    const b = m.booking;
    $('.mg-card').hidden = false;
    $('#mg-eyebrow').textContent = b.status === 'cancelled' ? 'Marcação cancelada' : b.status === 'past' ? 'Marcação passada' : b.pending ? 'Pedido por aceitar' : 'Marcação confirmada';
    $('#mg-title').textContent = `Olá, ${b.customerName.split(' ')[0]}!`;
    $('#mg-sub').textContent = b.status === 'cancelled' ? 'Esta marcação foi cancelada.' : b.status === 'past' ? 'Esta marcação já passou. Obrigado pela visita!' : b.pending ? 'O seu pedido ainda está à espera de resposta do salão. Pode mudar o dia e a hora ou cancelar o pedido.' : 'Aqui pode ver, mudar ou cancelar a sua marcação.';
    $('#mg-details').replaceChildren(
      el('dt', {}, 'Serviço'), el('dd', {}, `${b.serviceName} (${b.durationMin} min)`),
      ...(b.noPreference ? (feature('chooseBarber') ? [el('dt', {}, 'Cabeleireira'), el('dd', {}, 'Atribuída pelo salão')] : []) : b.barberName ? [el('dt', {}, 'Cabeleireira'), el('dd', {}, b.barberName)] : []),
      el('dt', {}, 'Dia'), el('dd', {}, `${b.weekday}, ${b.dateLabel}`),
      el('dt', {}, 'Hora'), el('dd', {}, `${b.time} – ${b.endTime}`),
      ...(feature('showPrices') ? [el('dt', {}, 'Preço'), el('dd', {}, b.priceLabel)] : []));
    // Hora proposta pelo salão: aceitar (fica confirmada) ou não
    $('#mg-proposal').hidden = !(b.proposal && b.status === 'active');
    if (b.proposal) $('#mg-proposal-when').textContent = `${b.proposal.weekday}, ${b.proposal.dateLabel} às ${b.proposal.time}`;
    $('#mg-cancel').textContent = b.pending ? 'Cancelar pedido' : 'Cancelar marcação';
    $('#mg-actions').hidden = !b.canChange;
    renderLoyalty($('#mg-loyalty'), m.loyalty);
    $('#mg-new').hidden = b.status === 'active';
    const tel = fmtPhone((state.config || {}).contact);
    $('#mg-note').textContent = b.status === 'active' && !b.canChange
      ? `Já não é possível alterar online (só até ${b.changeHours} h antes). ${tel ? `Ligue para o ${tel}.` : 'Contacte o salão.'}`
      : b.status === 'active' ? `Pode mudar ou cancelar até ${b.changeHours} h antes.` : '';
    window.scrollTo({ top: 0 });
    $('#mg-title').focus({ preventScroll: true });
  }

  /** A cliente responde à hora proposta pelo salão. */
  async function answerProposal(accept, btn) {
    btn.disabled = true;
    $('#mg-error').textContent = '';
    try {
      const { booking, calendar } = await api(`/api/manage/${state.manage.token}/proposal`, { method: 'POST', body: { accept } });
      state.manage.booking = booking;
      if (calendar) state.manage.calendar = calendar;
      showManage({ push: false });
      if (accept) { toast('Marcação confirmada. Até já!'); return; }
      // Não lhe dá jeito: escolhe logo outra hora (o salão recebe o novo pedido e responde)
      if (booking.canChange) { toast('Escolha o dia e a hora que lhe dão mais jeito.'); startReschedule(); } else toast('Obrigado. O salão vai contactá-la.');
    } catch (e) { $('#mg-error').textContent = e.message; } finally { btn.disabled = false; }
  }

  async function cancelFromManage() {
    const b = state.manage.booking;
    const pedido = b.pending; // um pedido ainda não confirmado: não há horário guardado para libertar
    const ok = await askConfirm({ title: pedido ? 'Cancelar o pedido?' : 'Cancelar a marcação?', text: pedido ? `${b.serviceName}, ${b.weekday}, ${b.dateLabel} às ${b.time}.` : `${b.serviceName}, ${b.weekday}, ${b.dateLabel} às ${b.time}. O horário fica livre para outra pessoa.`, ok: pedido ? 'Sim, cancelar o pedido' : 'Sim, cancelar' });
    if (!ok) return;
    try {
      const { booking } = await api(`/api/manage/${state.manage.token}/cancel`, { method: 'POST' });
      state.manage.booking = booking;
      showManage({ push: false });
      toast(pedido ? 'Pedido cancelado.' : 'Marcação cancelada.');
    } catch (e) { $('#mg-error').textContent = e.message; }
  }

  /** Remarcar: o mesmo serviço e o mesma cabeleireira; escolhe-se outro dia e hora. */
  function startReschedule() {
    const b = state.manage.booking;
    state.reschedule = { token: state.manage.token, booking: b };
    state.service = { id: b.serviceId, name: b.serviceName, durationMin: b.durationMin, priceLabel: b.priceLabel };
    state.barber = b.barberId ? { id: b.barberId, name: b.barberName } : null;
    state.date = null; state.time = null; state.slotMessage = null;
    const [y, m] = parts(state.config.today);
    state.month = { y, m };
    goStep(4);
    renderCalendar();
  }

  async function submitReschedule() {
    const btn = $('#booking-submit');
    $('#booking-error').textContent = '';
    btn.disabled = true;
    btn.textContent = 'A guardar…';
    try {
      const { booking, calendar, manageUrl } = await api(`/api/manage/${state.reschedule.token}/reschedule`, { method: 'POST', body: { date: state.date, time: state.time } });
      showConfirmation(booking, calendar, { manageUrl, changed: true });
    } catch (e) {
      if (e.status === 409 && e.data && e.data.code === 'SLOT_TAKEN') { state.time = null; state.slotMessage = e.message; history.back(); }
      else $('#booking-error').textContent = e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = submitLabel();
    }
  }

  /** Nova marcação: mantém os dados da cliente e recomeça na escolha do serviço. */
  function startNewBooking({ push = true } = {}) {
    if (state.reschedule) { location.href = '/'; return; }
    state.picked = [];
    $('#svc-bar').hidden = true;
    state.serviceBarbers = null;
    state.service = null; state.barber = undefined; state.date = null; state.time = null;
    $$('#services .service').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    goStep(2, { push });
  }

  /* ================================================================
     ÁREA DE GESTÃO
     ================================================================ */
  const adm = { waReviews: false, authed: false, range: 'upcoming', anchor: null, services: [], barbers: [], barberFilter: 'all', knownIds: null, newIds: new Set(), editing: null };

  // O separador escolhido fica guardado neste telemóvel (cada cabeleireira abre logo na sua agenda)
  try { const saved = localStorage.getItem('bb_barber'); if (saved && saved !== 'all') adm.barberFilter = Number(saved) || 'all'; } catch { /* sem armazenamento */ }

  /** Cabeleireiras da gestão (também os inativos; os apagados nunca). */
  async function ensureAdminBarbers() {
    const { barbers } = await api('/api/admin/barbers');
    adm.barbers = barbers;
    if (adm.barberFilter !== 'all' && !barbers.some((b) => b.id === adm.barberFilter)) adm.barberFilter = 'all';
    return barbers;
  }
  /** Quem tem a sessão aberta: { role: 'owner' | 'barber', barberId, name }. A dona vê tudo. */
  const isOwner = () => !adm.me || adm.me.role === 'owner';
  const selectedBarber = () => {
    // A cabeleireira só tem a agenda dele
    if (!isOwner()) return adm.barbers.find((b) => b.id === adm.me.barberId) || { id: adm.me.barberId, name: adm.me.name, initials: adm.me.name.slice(0, 1).toUpperCase(), daysOff: [], active: true };
    if (shared()) return null; // conta única: a agenda é sempre a do salão
    return adm.barberFilter === 'all' ? null : adm.barbers.find((b) => b.id === adm.barberFilter) || null;
  };
  const activeBarbers = () => adm.barbers.filter((b) => b.active);
  /** Um bloqueio aplica-se a todo o salão (sem cabeleireira) ou só a uma cabeleireira. */
  const blockApplies = (blk, barber) => blk.barberId == null || (barber && blk.barberId === barber.id);
  const barberOff = (barber, d) => Boolean(barber && barber.daysOff.includes(weekday(d)));

  function setView(view) {
    $('#view-book').hidden = view !== 'book';
    $('#view-admin').hidden = view !== 'admin';
    // O aviso dos dados e o Instagram no rodapé são só para as clientes (não aparecem na Gestão)
    $('#footer-privacy').hidden = view !== 'book';
    $('#footer-instagram').hidden = view !== 'book' || !(state.config && state.config.instagram);
    $$('#main-tabs .tab[data-view]').forEach((t) => {
      if (t.dataset.view === view) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    if (view === 'admin') { showPanel(currentPanel || 'agenda'); }
    else if (state.service && !$('#step-4').hidden) renderCalendar();
    updateBackButton();
    $('#main').focus({ preventScroll: true });
  }

  // A área de gestão só existe no endereço próprio (ex.: /gestao); não há botão na página pública.
  const IS_ADMIN_PAGE = !!document.querySelector('meta[name="admin-page"]');

  function setAuthed(on, token, me = null) {
    adm.authed = on;
    csrfToken = on ? token : null;
    adm.me = on && me && me.role ? { role: me.role, barberId: me.barberId, name: me.name } : null;
    // Cabeleireira: só a agenda dele, sem as definições da dona
    document.body.classList.toggle('role-barber', !isOwner());
    // Na página das clientes mostra-se sempre a marcação, mesmo com sessão da gestão aberta
    // neste dispositivo: a Gestão só abre no endereço próprio (ex.: /gestao).
    if (!IS_ADMIN_PAGE) { $('#main-tabs').hidden = true; setView('book'); return; }
    $('#main-tabs').hidden = !on;
    if (!on) { adm.knownIds = null; adm.newIds.clear(); currentPanel = 'agenda'; } // ao voltar a entrar, abre na Agenda
    if (!on && IS_ADMIN_PAGE) {
      // Página da gestão sem sessão: só o pedido de palavra-passe
      $('#view-book').hidden = true;
      $('#view-admin').hidden = true;
      $('#footer-instagram').hidden = true;
      $('#footer-privacy').hidden = true;
      updateBackButton();
      openLogin();
      return;
    }
    setView(on ? 'admin' : 'book');
  }

  function onSessionExpired() {
    if (!adm.authed) return;
    setAuthed(false);
    toast('A sua sessão expirou. Entre novamente.', true);
  }

  async function checkSession() {
    try {
      const me = await api('/api/admin/me');
      setAuthed(me.authenticated, me.csrfToken, me);
    } catch { setAuthed(false); }
  }

  /** "Quem é?": as donas (palavra-passe da gestão) e cada cabeleireira (a palavra-passe dela). */
  async function loadWhoOptions() {
    const sel = $('#l-who');
    let barbers = [];
    try { barbers = (await api('/api/barbers')).barbers; } catch { /* só a dona */ }
    const opts = shared() ? [el('option', { value: '' }, 'Salão')] : barbers.map((b) => el('option', { value: b.id }, b.name));
    if (!shared() && !barbers.some((b) => b.isOwner)) opts.unshift(el('option', { value: '' }, 'Gestão'));
    sel.replaceChildren(...opts);
    let saved = null;
    try { saved = localStorage.getItem('bb_who'); } catch { /* sem armazenamento */ }
    if (saved !== null && [...sel.options].some((o) => o.value === saved)) sel.value = saved;
    sel.closest('.field').hidden = sel.options.length < 2;
  }

  function openLogin() {
    if ($('#login-dialog').open) return;
    $('#login-error').textContent = '';
    $('#login-form').reset();
    loadWhoOptions();
    $('#login-form').hidden = false;
    $('#otp-form').hidden = true;
    $('#login-dialog').showModal();
    $('#l-password').focus();
  }

  async function submitLogin(ev) {
    ev.preventDefault();
    const pw = $('#l-password').value;
    if (!pw) { $('#login-error').textContent = 'Indique a palavra-passe.'; return; }
    try {
      const who = $('#l-who').value;
      try { localStorage.setItem('bb_who', who); } catch { /* sem armazenamento */ }
      const r = await api('/api/admin/login', { method: 'POST', body: { password: pw, ...(who ? { barberId: Number(who) } : {}) } });
      if (r.twoFactorRequired) { showOtpStep(true); return; }
      setAuthed(true, r.csrfToken, r);
      $('#login-dialog').close();
      toast(`Bem-vindo, ${r.name}!`);
    } catch (e) {
      $('#login-error').textContent = e.message;
      $('#l-password').select();
    }
  }

  async function logout() {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch { /* ignora */ }
    setAuthed(false);
    toast('Sessão terminada.');
  }

  let currentPanel = 'agenda';
  // Separador onde estava antes de atualizar a página pelo logótipo
  try {
    const saved = sessionStorage.getItem('bb_panel');
    sessionStorage.removeItem('bb_panel');
    if (saved && /^[a-z]+$/.test(saved) && document.getElementById(`panel-${saved}`)) currentPanel = saved;
  } catch { /* ignorar */ }
  // Secções que vivem dentro das Definições (roda dentada no topo)
  const SETTINGS_PANELS = ['settings', 'profile', 'barbers', 'services', 'stock', 'extras', 'messages', 'reviews', 'hours', 'notifications', 'account'];
  const PANEL_TITLES = { stock: 'Stock de produtos', settings: 'Definições', profile: 'O meu perfil', barbers: 'Cabeleireiras', extras: 'Página, fidelização e vales', messages: 'Confirmações e lembretes', reviews: 'Avaliações no Google', services: 'Serviços', hours: 'Horário e regras', notifications: 'Notificações', account: 'Conta e segurança' };

  function showPanel(name, { keepEdit = false } = {}) {
    if (!keepEdit && adm.editing) exitEdit();
    if (!isOwner() && ['barbers', 'services', 'extras', 'messages', 'reviews', 'hours'].includes(name)) name = 'settings'; // só a dona
    if (isOwner() && name === 'profile') name = 'barbers'; // a dona gere todos em Cabeleireiras
    document.body.classList.toggle('plan-has-stock', feature('stock')); // o stock é um extra do plano
    if (name === 'stock' && !feature('stock')) name = 'settings';
    currentPanel = name;
    const inSettings = SETTINGS_PANELS.includes(name);
    $('.subtabs').hidden = inSettings;
    $('#admin-title').textContent = PANEL_TITLES[name] || (isOwner() ? 'Gestão' : `Agenda · ${adm.me.name}`);
    $('#settings-btn').setAttribute('aria-pressed', String(inSettings));
    updateBackButton();
    $$('.subtab').forEach((t) => {
      t.setAttribute('aria-selected', String(t.dataset.panel === name));
      t.tabIndex = t.dataset.panel === name ? 0 : -1;
      if (t.dataset.panel === name) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    $$('#view-admin .panel').forEach((p) => { p.hidden = p.id !== `panel-${name}`; });
    ({ agenda: loadAgenda, manual: initManual, blocks: loadBlocks, clients: loadClients, reports: loadReports, barbers: loadBarbersAdmin, profile: loadProfile, extras: loadExtras, messages: loadMessagesPanel, reviews: loadReviewsPanel, services: loadServicesAdmin, stock: loadStock, hours: loadHours, account: () => { resetPasswordForm(); if (isOwner()) loadTwofa(); }, notifications: () => { refreshPushCard(); loadNotifLog(1); }, settings: () => { loadApprovalToggle(); } })[name]();
    window.scrollTo(0, 0);
  }

  /* ---------- Notificações da app (Web Push) ---------- */
  let swRegistration = Promise.resolve(null);
  let pushInfo = null;

  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const deviceLabel = () => (isIOS() ? 'iPhone/iPad' : /android/i.test(navigator.userAgent) ? 'Android' : 'Computador');
  const devicesLabel = (n) => (n === 1 ? '1 dispositivo registado.' : `${n} dispositivos registados.`);

  function b64ToUint8(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  function showPushCard(text, { enable = false, test = false, disable = false, on = false, prompt = false } = {}) {
    // Agenda: só o pedido para ativar (ou instruções para instalar no iPhone)
    $('#push-prompt').hidden = !(enable || prompt);
    $('#push-prompt-text').textContent = text;
    $('#push-prompt-enable').hidden = !enable;
    // Definições → Notificações: gestão completa
    $('#push-card').hidden = false;
    $('#push-status').textContent = text;
    $('#push-enable').hidden = !enable;
    $('#push-test').hidden = !test;
    $('#push-disable').hidden = !disable;
    $('#push-card').classList.toggle('on', on);
  }

  async function refreshPushCard() {
    try { pushInfo = await api('/api/admin/push'); } catch { $('#push-card').hidden = true; $('#push-prompt').hidden = true; return; }
    if (!pushInfo.enabled) { showPushCard('Ainda não configuradas no servidor (faltam as chaves VAPID no .env).'); return; }
    if (!pushSupported()) {
      if (isIOS() && !isStandalone()) {
        showPushCard('No iPhone: no Safari, toque em Partilhar → "Adicionar ao ecrã principal", abra a app pelo ícone e entre aqui de novo.', { prompt: true });
      } else {
        showPushCard('Este browser não suporta notificações. No Android use o Chrome; no iPhone instale a app no ecrã principal.');
      }
      return;
    }
    if (Notification.permission === 'denied') {
      showPushCard('As notificações estão bloqueadas para este site. Desbloqueie-as nas definições do telemóvel ou do browser.');
      return;
    }
    const reg = await swRegistration;
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) {
      // Garante que o servidor conhece esta subscrição (por exemplo, depois de um restauro da BD)
      try {
        const r = await api('/api/admin/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), label: deviceLabel() } });
        pushInfo.devices = r.devices;
      } catch { /* mostra o estado na mesma */ }
      showPushCard(`Ativas neste telemóvel. ${devicesLabel(pushInfo.devices)}`, { test: true, disable: true, on: true });
      return;
    }
    const hint = isIOS() && !isStandalone() ? ' No iPhone, instale primeiro a app no ecrã principal.' : '';
    showPushCard(`Receba um aviso no telemóvel a cada marcação online.${hint}`, { enable: true });
  }

  async function enablePush() {
    // O pedido de permissão tem de ser a primeira coisa no clique (exigência do iPhone).
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      toast('Sem autorização, não é possível enviar notificações.', true);
      refreshPushCard();
      return;
    }
    try {
      const reg = await swRegistration;
      if (!reg) throw new Error('Não foi possível preparar a app para notificações. Recarregue a página.');
      const sub = (await reg.pushManager.getSubscription())
        || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(pushInfo.publicKey) });
      await api('/api/admin/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), label: deviceLabel() } });
      toast('Notificações ativadas neste telemóvel!');
    } catch (e) {
      toast(e.message || 'Não foi possível ativar as notificações.', true);
    }
    refreshPushCard();
  }

  async function disablePush() {
    try {
      const reg = await swRegistration;
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) {
        await api('/api/admin/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
        await sub.unsubscribe();
      }
      toast('Notificações desativadas neste telemóvel.');
    } catch (e) { toast(e.message, true); }
    refreshPushCard();
  }

  async function testPush() {
    try {
      const r = await api('/api/admin/push/test', { method: 'POST' });
      toast(r.sent ? 'Notificação de teste enviada. Deve chegar dentro de segundos.' : 'O envio falhou. Veja o registo de notificações.', !r.sent);
    } catch (e) { toast(e.message, true); }
  }

  /** Notificação aberta (/gestao?dia=AAAA-MM-DD): a agenda abre nesse dia. */
  function handleDeepLink() {
    if (!IS_ADMIN_PAGE) return;
    const dia = new URLSearchParams(location.search).get('dia');
    if (dia && /^\d{4}-\d{2}-\d{2}$/.test(dia)) { adm.anchor = dia; adm.range = 'day'; }
    if (location.search) history.replaceState({ step: 2 }, '', location.pathname);
  }

  /* ---------- Conta: palavra-passe e sessões ---------- */
  function resetPasswordForm() {
    const f = $('#password-form');
    f.reset();
    ['current', 'next', 'confirm'].forEach((k) => setAccountError(k, ''));
    $('#password-error').textContent = '';
    togglePasswordVisibility(false);
  }

  function setAccountError(field, msg) {
    const input = $(`#pw-${field}`);
    $(`#e-pw-${field}`).textContent = msg || '';
    if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }

  function togglePasswordVisibility(show) {
    $('#pw-show').checked = show;
    ['current', 'next', 'confirm'].forEach((k) => { $(`#pw-${k}`).type = show ? 'text' : 'password'; });
  }

  async function submitPassword(ev) {
    ev.preventDefault();
    const f = ev.currentTarget.elements;
    ['current', 'next', 'confirm'].forEach((k) => setAccountError(k, ''));
    $('#password-error').textContent = '';
    let bad = false;
    if (!f.current.value) { setAccountError('current', 'Indique a palavra-passe atual.'); bad = true; }
    if (f.next.value.length < 10) { setAccountError('next', 'Pelo menos 10 caracteres.'); bad = true; }
    if (f.next.value !== f.confirm.value) { setAccountError('confirm', 'As duas palavras-passe novas não são iguais.'); bad = true; }
    if (bad) { ev.currentTarget.querySelector('[aria-invalid="true"]').focus(); return; }
    const btn = $('#password-submit');
    btn.disabled = true;
    btn.textContent = 'A guardar…';
    try {
      await api('/api/admin/password', { method: 'PUT', body: { current: f.current.value, next: f.next.value } });
      resetPasswordForm();
      toast('Palavra-passe alterada. Os outros dispositivos terão de entrar de novo.');
    } catch (e) {
      const fields = (e.data && e.data.fields) || {};
      if (fields.current) setAccountError('current', fields.current);
      if (fields.next) setAccountError('next', fields.next);
      $('#password-error').textContent = e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Mudar palavra-passe';
    }
  }

  async function logoutOthers() {
    const ok = await askConfirm({
      title: 'Terminar as outras sessões?',
      text: 'Todos os outros telemóveis e computadores com sessão iniciada terão de voltar a entrar com a palavra-passe. Este dispositivo continua com sessão.',
      ok: 'Sim, terminar',
    });
    if (!ok) return;
    try {
      const r = await api('/api/admin/sessions/logout-others', { method: 'POST' });
      toast(r.ended ? `Sessão terminada em ${r.ended} outro(s) dispositivo(s).` : 'Não havia outras sessões abertas.');
    } catch (e) { toast(e.message, true); }
  }

  /* ---------- Verificação em dois passos (2FA) ---------- */
  let twofaAction = null; // 'disable' | 'codes'

  function showTwofa(part) {
    for (const id of ['twofa-off', 'twofa-setup-form', 'twofa-codes', 'twofa-on', 'twofa-action-form']) $(`#${id}`).hidden = id !== part;
  }

  async function loadTwofa() {
    const st = $('#twofa-status');
    try {
      const s = await api('/api/admin/2fa');
      if (s.enabled) {
        st.textContent = `Ativa. Restam ${s.recoveryLeft} código(s) de recuperação.${s.recoveryLeft <= 3 ? ' Gere novos códigos em breve.' : ''}`;
        st.className = 'twofa-status on';
        showTwofa('twofa-on');
      } else {
        st.textContent = s.canEnable ? 'Desativada.' : 'Indisponível: falta definir um SESSION_SECRET fixo no .env.';
        st.className = 'twofa-status';
        showTwofa('twofa-off');
        $('#twofa-start').disabled = !s.canEnable;
      }
    } catch (e) { st.textContent = e.message; }
  }

  async function startTwofa() {
    try {
      const s = await api('/api/admin/2fa/setup', { method: 'POST' });
      $('#twofa-qr').src = s.qr;
      $('#twofa-secret').textContent = s.secret;
      $('#twofa-code').value = '';
      $('#twofa-setup-error').textContent = '';
      showTwofa('twofa-setup-form');
      $('#twofa-code').focus();
    } catch (e) { toast(e.message, true); }
  }

  function showRecoveryCodes(codes) {
    $('#twofa-code-list').replaceChildren(...codes.map((c) => el('li', {}, el('code', {}, c))));
    showTwofa('twofa-codes');
    $('#twofa-status').textContent = 'Ativa.';
    $('#twofa-status').className = 'twofa-status on';
  }

  async function submitTwofaSetup(ev) {
    ev.preventDefault();
    $('#twofa-setup-error').textContent = '';
    try {
      const r = await api('/api/admin/2fa/enable', { method: 'POST', body: { code: $('#twofa-code').value } });
      toast('Verificação em dois passos ativada!');
      showRecoveryCodes(r.recoveryCodes);
    } catch (e) {
      $('#twofa-setup-error').textContent = e.message;
      $('#twofa-code').select();
    }
  }

  async function copyRecoveryCodes() {
    const text = $$('#twofa-code-list code').map((c) => c.textContent).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('Códigos copiados.');
    } catch {
      toast('Não foi possível copiar. Escreva-os à mão ou tire uma captura de ecrã.', true);
    }
  }

  function openTwofaAction(action) {
    twofaAction = action;
    $('#twofa-action-text').textContent = action === 'disable'
      ? 'Para desativar, confirme a palavra-passe e um código da app. O login passa a pedir só a palavra-passe.'
      : 'Para gerar novos códigos, escreva um código da app. Os códigos de recuperação antigos deixam de funcionar.';
    $('#twofa-action-pw-field').hidden = action !== 'disable';
    $('#twofa-action-pw').value = '';
    $('#twofa-action-code').value = '';
    $('#twofa-action-error').textContent = '';
    $('#twofa-action-submit').textContent = action === 'disable' ? 'Desativar' : 'Gerar códigos';
    $('#twofa-action-submit').className = action === 'disable' ? 'btn btn-danger-solid' : 'btn btn-primary';
    showTwofa('twofa-action-form');
    (action === 'disable' ? $('#twofa-action-pw') : $('#twofa-action-code')).focus();
  }

  async function submitTwofaAction(ev) {
    ev.preventDefault();
    $('#twofa-action-error').textContent = '';
    try {
      if (twofaAction === 'disable') {
        await api('/api/admin/2fa/disable', { method: 'POST', body: { password: $('#twofa-action-pw').value, code: $('#twofa-action-code').value } });
        toast('Verificação em dois passos desativada.');
        loadTwofa();
      } else {
        const r = await api('/api/admin/2fa/recovery', { method: 'POST', body: { code: $('#twofa-action-code').value } });
        showRecoveryCodes(r.recoveryCodes);
      }
    } catch (e) { $('#twofa-action-error').textContent = e.message; }
  }

  /* Segundo passo do login */
  function showOtpStep(show) {
    $('#login-form').hidden = show;
    $('#otp-form').hidden = !show;
    $('#otp-error').textContent = '';
    if (show) { $('#otp-code').value = ''; $('#otp-code').focus(); } else { $('#l-password').focus(); }
  }

  async function submitOtp(ev) {
    ev.preventDefault();
    const code = $('#otp-code').value.trim();
    if (!code) { $('#otp-error').textContent = 'Escreva o código.'; return; }
    try {
      const r = await api('/api/admin/login/2fa', { method: 'POST', body: { code, remember: $('#otp-remember').checked, barberId: $('#l-who').value || null } });
      setAuthed(true, r.csrfToken, r);
      $('#login-dialog').close();
      toast(r.usedRecovery ? `Entrou com um código de recuperação. Restam ${r.recoveryLeft}.` : `Bem-vindo, ${r.name}!`, r.usedRecovery);
    } catch (e) {
      if (e.data && e.data.code === '2FA_EXPIRED') {
        showOtpStep(false);
        $('#login-error').textContent = e.message;
      } else {
        $('#otp-error').textContent = e.message;
        $('#otp-code').select();
      }
    }
  }

  /* ---------- Agenda ---------- */
  /**
   * Agenda. adm.range: 'upcoming' (próximas marcações, por defeito), 'day' ou 'week'.
   * silent=true: atualização automática em segundo plano (sem "A carregar…").
   */
  async function loadAgenda({ silent = false } = {}) {
    if (!silent) refreshPushCard();
    loadReviewRequests();
    loadApprovals();
    const today = state.config.today;
    adm.anchor = adm.anchor || today;
    let from;
    let to;
    if (adm.range === 'upcoming') { from = today; to = addDays(today, 60); }
    else if (adm.range === 'day') { from = adm.anchor; to = adm.anchor; }
    else if (adm.range === 'month') { from = shiftMonthOf(adm.anchor, 0); to = addDays(shiftMonthOf(adm.anchor, 1), -1); }
    else { from = mondayOf(adm.anchor); to = addDays(from, 6); }

    $('#ag-range').textContent = adm.range === 'upcoming' ? 'Próximas marcações'
      : adm.range === 'day' ? `${fmtLong(from)}${from === today ? ' (hoje)' : ''}`
        : adm.range === 'month' ? `${MONTHS[parts(from)[1] - 1].replace(/^./, (c) => c.toUpperCase())} de ${parts(from)[0]}`
          : `Semana de ${fmtDate(from)} a ${fmtDate(to)}`;
    $('.agenda-nav').hidden = adm.range === 'upcoming';
    // Botão do meio: diz o período que está a ver; tocar volta ao período atual
    const shortDate = (d) => { const [, mm, dd] = parts(d); return `${String(dd).padStart(2, '0')}/${String(mm).padStart(2, '0')}`; };
    let navLabel;
    let isCurrent;
    if (adm.range === 'day') {
      isCurrent = from === today;
      navLabel = from === today ? 'Hoje' : from === addDays(today, 1) ? 'Amanhã' : from === addDays(today, -1) ? 'Ontem'
        : `${WEEKDAYS_LONG[weekday(from)].slice(0, 3)}, ${shortDate(from)}`;
    } else if (adm.range === 'week') {
      const thisWeek = mondayOf(today);
      isCurrent = from === thisWeek;
      navLabel = isCurrent ? 'Esta semana' : from === addDays(thisWeek, 7) ? 'Próxima semana' : from === addDays(thisWeek, -7) ? 'Semana passada'
        : `${shortDate(from)} – ${shortDate(to)}`;
    } else if (adm.range === 'month') {
      isCurrent = from === shiftMonthOf(today, 0);
      navLabel = isCurrent ? 'Este mês' : `${MONTHS[parts(from)[1] - 1].replace(/^./, (c) => c.toUpperCase())} ${parts(from)[0]}`;
    }
    if (navLabel) {
      const navBtn = $('#ag-today');
      navBtn.textContent = navLabel;
      navBtn.classList.toggle('is-away', !isCurrent);
      const back = adm.range === 'day' ? 'Voltar a hoje' : adm.range === 'week' ? 'Voltar a esta semana' : 'Voltar a este mês';
      navBtn.title = isCurrent ? '' : back;
      navBtn.setAttribute('aria-label', isCurrent ? navLabel : `${navLabel}. ${back}`);
    }
    $$('.seg-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === adm.range)));
    if (!silent || !adm.barbers.length) { try { await ensureAdminBarbers(); } catch { /* mostra a agenda na mesma */ } }
    renderBarberFilter();
    const box = $('#agenda');
    // Semana em grelha: guarda onde estava deslizada, para a atualização automática não a mexer
    const prevWk = box.querySelector('.wk-scroll');
    const keepScroll = prevWk && prevWk.dataset.from === from ? prevWk.scrollLeft : null;
    // Mantém a altura enquanto carrega, para o ecrã não saltar
    box.style.minHeight = `${box.offsetHeight}px`;
    if (!silent) box.replaceChildren(el('p', { class: 'muted loading' }, 'A carregar agenda…'));
    try {
      const { bookings: all } = await api(`/api/admin/bookings?from=${from}&to=${to}`);
      noticeNewBookings(all, silent);
      // Filtro de cabeleireira ("Todos" mostra a equipa toda)
      const sel = selectedBarber();
      const bookings = sel ? all.filter((b) => b.barberId === sel.id) : all;
      renderTeamSummary(bookings.filter((x) => !x.pending));
      if (adm.range === 'week' || adm.range === 'day') {
        const week = await renderGrid(gridColumns(from, bookings), bookings);
        box.replaceChildren(week);
        box.style.minHeight = '';
        const sc = week.querySelector('.wk-scroll');
        if (keepScroll !== null) sc.scrollLeft = keepScroll;
        else if (adm.range === 'week') {
          // Esta semana: começa já no dia de hoje (no telemóvel, que só mostra parte da semana)
          const t = sc.querySelector('.wk-day.today');
          if (t) sc.scrollLeft = Math.max(0, t.offsetLeft - sc.querySelector('.wk-times').offsetWidth - 2);
        }
        return;
      }
      box.replaceChildren();
      const byDay = {};
      // Na lista, os pedidos por aceitar já aparecem no quadro do topo: não se repetem aqui
      for (const b of bookings.filter((x) => !x.pending)) (byDay[b.date] = byDay[b.date] || []).push(b);
      if (adm.range === 'month') {
        box.append(await renderMonth(from, byDay));
        box.style.minHeight = '';
        return;
      }
      const days = adm.range === 'day' ? [from]
        : adm.range === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(from, i))
          : Object.keys(byDay).sort();
      for (const d of days) {
        const list = byDay[d] || [];
        if (adm.range !== 'day' && !list.length) continue;
        const label = `${fmtLong(d)}${d === today ? ' (hoje)' : d === addDays(today, 1) ? ' (amanhã)' : ''}`;
        const section = el('section', { class: 'agenda-day', 'aria-label': label },
          el('h3', { class: 'agenda-day-title' }, el('span', {}, label), el('span', {}, `${list.length} marcaç${list.length === 1 ? 'ão' : 'ões'}`)));
        if (!list.length) section.append(el('div', { class: 'empty' }, el('strong', {}, 'Sem marcações'), 'Dia livre na agenda.'));
        for (const b of list) section.append(bookingCard(b, adm.newIds.has(b.id)));
        box.append(section);
      }
      if (adm.range !== 'day' && !Object.keys(byDay).length) {
        box.append(el('div', { class: 'empty' }, el('strong', {}, 'Sem marcações futuras'), sel ? `Nada marcado com ${sel.name}.` : ''));
      }
    } catch (e) {
      if (!silent) box.replaceChildren(el('div', { class: 'empty' }, el('strong', {}, 'Erro ao carregar a agenda'), e.message));
    }
    box.style.minHeight = '';
  }

  /** Vista de mês: calendário com o número de marcações por dia. Tocar num dia abre a vista "Dia". */
  async function renderMonth(first, byDay) {
    const [y, m] = parts(first);
    const today = state.config.today;
    // Dias fechados (horário semanal) e dias inteiros bloqueados (folgas, férias)
    let closedWeekdays = new Set();
    let blockedDays = new Set();
    try {
      const [{ days }, { blocks }] = await Promise.all([api('/api/admin/working-hours'), api('/api/admin/blocks')]);
      const sel = selectedBarber();
      closedWeekdays = new Set([...days.filter((d) => d.closed).map((d) => d.weekday), ...(sel ? sel.daysOff : [])]);
      for (const b of blocks.filter((x) => x.allDay && blockApplies(x, sel))) {
        for (let d = b.startDate; d <= b.endDate; d = addDays(d, 1)) blockedDays.add(d);
      }
    } catch { /* sem esta informação o calendário mostra-se na mesma */ }

    const grid = el('div', { class: 'month-grid', role: 'grid', 'aria-label': `Marcações de ${MONTHS[m - 1]} de ${y}` });
    for (const w of ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']) grid.append(el('span', { class: 'month-wd', 'aria-hidden': 'true' }, w));
    const offset = (weekday(first) + 6) % 7;
    for (let i = 0; i < offset; i++) grid.append(el('span', { class: 'month-blank', 'aria-hidden': 'true' }));
    let total = 0;
    for (let d = 1; d <= daysInMonth(y, m); d++) {
      const ds = toStr(y, m, d);
      const n = (byDay[ds] || []).length;
      total += n;
      const off = closedWeekdays.has(weekday(ds)) || blockedDays.has(ds);
      const cls = ['month-day', n ? 'has' : '', off ? 'off' : '', ds === today ? 'today' : '', ds < today ? 'past' : ''].filter(Boolean).join(' ');
      const what = n ? `${n} marcaç${n === 1 ? 'ão' : 'ões'}` : off ? (blockedDays.has(ds) ? 'bloqueado' : 'fechado') : 'sem marcações';
      grid.append(el('button', {
        type: 'button', class: cls, 'aria-label': `${fmtLong(ds)}: ${what}`,
        onclick: () => { adm.range = 'day'; adm.anchor = ds; loadAgenda(); },
      }, el('span', { class: 'month-num' }, d), n ? el('span', { class: 'month-count' }, n) : null));
    }
    return el('div', { class: 'card month-card' },
      grid,
      el('p', { class: 'month-legend muted small' },
        el('span', {}, el('span', { class: 'lg lg-has' }), 'com marcações'),
        el('span', {}, el('span', { class: 'lg lg-free' }), 'livre'),
        el('span', {}, el('span', { class: 'lg lg-off' }), 'fechado / folga')),
      el('p', { class: 'muted small month-total' }, total ? `${total} marcaç${total === 1 ? 'ão' : 'ões'} neste mês. Toque num dia para ver o detalhe.` : 'Sem marcações neste mês.'));
  }

  /**
   * Separadores no topo da agenda: "Equipa" (as marcações de todas) e um separador por cabeleireira.
   */
  function renderBarberFilter() {
    const box = $('#ag-barbers');
    const list = adm.barbers.filter((b) => b.active || b.id === adm.barberFilter);
    box.hidden = list.length < 2 || !isOwner() || shared();
    if (box.hidden) return;
    const tab = (id, label, sub, icon) => el('button', {
      type: 'button', class: 'team-tab', 'aria-pressed': String(adm.barberFilter === id),
      onclick: () => {
        adm.barberFilter = id;
        try { localStorage.setItem('bb_barber', String(id)); } catch { /* sem armazenamento */ }
        loadAgenda();
      },
    }, icon, el('span', { class: 'tt-text' }, el('span', { class: 'tt-name' }, label), sub ? el('span', { class: 'tt-sub' }, sub) : null));
    const teamIcon = el('span', { class: 'avatar avatar-sm avatar-team', 'aria-hidden': 'true' }, '★');
    box.replaceChildren(
      tab('all', 'Equipa', 'Todas as cabeleireiras', teamIcon),
      ...list.map((b) => tab(b.id, b.name, b.active ? 'Cabeleireira' : 'Inativa',
        avatar(b, 'avatar-sm'))));
  }

  /** Resumo do período: marcações e faturação prevista, por cabeleireira (na Equipa) ou só da cabeleireira escolhida. */
  function renderTeamSummary(bookings) {
    const box = $('#ag-summary');
    if (adm.barbers.length < 2 && !bookings.length) { box.hidden = true; return; }
    const sel = selectedBarber();
    const sum = (list) => ({ n: list.length, cents: list.reduce((a, b) => a + b.priceCents, 0) });
    const money = (c) => fmtPrice(c);
    const cell = (label, s, color) => el('div', { class: 'sm-cell' },
      el('span', { class: 'sm-who' }, color ? el('i', { class: 'bf-dot', style: `--av:${color}` }) : null, label),
      el('strong', { class: 'sm-n' }, `${s.n} marcaç${s.n === 1 ? 'ão' : 'ões'}`),
      el('span', { class: 'sm-money' }, money(s.cents)));
    box.hidden = false;
    if (shared()) { box.replaceChildren(cell('Total', sum(bookings))); return; }
    if (sel) { box.replaceChildren(cell(sel.name, sum(bookings), barberColor(sel.id))); return; }
    const team = adm.barbers.filter((b) => b.active || bookings.some((x) => x.barberId === b.id));
    box.replaceChildren(
      cell('Total', sum(bookings)),
      ...team.map((b) => cell(b.name, sum(bookings.filter((x) => x.barberId === b.id)), barberColor(b.id))));
  }

  /**
   * Colunas da grelha. Semana: uma por dia (da cabeleireira filtrada ou de todos, com as cores de cada um).
   * Dia com "Todos": uma coluna por cabeleireira, lado a lado. Dia com uma cabeleireira: uma coluna à largura toda.
   */
  function gridColumns(from, bookings) {
    const sel = selectedBarber();
    if (adm.range === 'week') return Array.from({ length: 7 }, (_, i) => ({ date: addDays(from, i), barber: sel }));
    const team = adm.barbers.filter((b) => b.active || bookings.some((x) => x.barberId === b.id));
    if (shared()) return [{ date: from, barber: null }]; // conta única: uma coluna do salão, marcações lado a lado
    if (!sel && team.length > 1) return team.map((b) => ({ date: from, barber: b }));
    return [{ date: from, barber: sel || team[0] || null }];
  }

  /* ---------- Agenda: grelha horária (semana, dia e dia por cabeleireira) ---------- */
  const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
  const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const WK_PPM = 44 / 30; // píxeis por minuto: cada meia hora tem 44 px

  /**
   * Grelha horária: uma coluna por dia ou por cabeleireira, horas na vertical. As marcações ocupam a
   * altura da duração; fechado, pausas, folgas e bloqueios aparecem às riscas. Desliza para os lados
   * com o dedo. Tocar numa marcação abre o detalhe; tocar num espaço livre abre "Nova marcação" nessa hora.
   */
  async function renderGrid(cols, bookings) {
    const today = state.config.today;
    const from = cols[0].date;
    const single = cols.length === 1;
    const team = !single && cols[0].date === cols[cols.length - 1].date; // dia, uma coluna por cabeleireira
    let hours = [];
    let blocks = [];
    try {
      const [wh, bl] = await Promise.all([api('/api/admin/working-hours'), api('/api/admin/blocks')]);
      hours = wh.days; blocks = bl.blocks;
    } catch { /* sem horário, mostra só as marcações */ }
    const hourOf = (d) => hours.find((h) => h.weekday === weekday(d));
    // Horário da coluna: o próprio da cabeleireira nesse dia da semana (se tiver) ou o do salão
    const colHours = (c) => {
      const own = c.barber && (c.barber.hours || []).find((x) => x.weekday === weekday(c.date));
      return own ? { weekday: own.weekday, closed: false, open: own.open, close: own.close, breakStart: own.breakStart, breakEnd: own.breakEnd } : hourOf(c.date);
    };
    const endOf = (b) => { const s = toMin(b.time), e = toMin(b.endTime); return e > s ? e : s + b.durationMin; };
    const inCol = (b, c) => b.date === c.date && (!c.barber || b.barberId === c.barber.id || b.barberId == null);

    // Horas mostradas: da abertura mais cedo ao fecho mais tarde (e qualquer marcação fora disso)
    let start = 24 * 60;
    let end = 0;
    for (const c of cols) { const h = colHours(c); if (h && !h.closed) { start = Math.min(start, toMin(h.open)); end = Math.max(end, toMin(h.close)); } }
    for (const b of bookings) { start = Math.min(start, toMin(b.time)); end = Math.max(end, endOf(b)); }
    if (start >= end) { start = 9 * 60; end = 19 * 60; }
    start = Math.floor(start / 60) * 60;
    end = Math.min(24 * 60, Math.ceil(end / 60) * 60);
    const H = (end - start) * WK_PPM;
    const y = (m) => (m - start) * WK_PPM;

    const colW = team ? 92 : 118; // no telemóvel cabem 3 cabeleireiras lado a lado
    const grid = el('div', {
      class: `wk${single ? ' wk-single' : ''}${team ? ' wk-team' : ''}`,
      style: single ? '' : `grid-template-columns:48px repeat(${cols.length}, minmax(${colW}px, 1fr));width:max(100%, calc(48px + ${cols.length} * ${colW}px))`,
    });
    grid.append(el('div', { class: 'wk-corner', 'aria-hidden': 'true' }));
    for (const c of cols) {
      if (team || (single && c.barber && adm.range === 'day')) {
        grid.append(el('div', { class: 'wk-h wk-h-barber' },
          avatar(c.barber, 'avatar-sm'),
          el('span', { class: 'wk-bn' }, c.barber.name)));
      } else {
        grid.append(el('div', { class: `wk-h${c.date === today ? ' today' : ''}${c.date < today ? ' past' : ''}` },
          el('span', { class: 'wk-wd' }, WEEKDAYS_LONG[weekday(c.date)].slice(0, 3)), el('span', { class: 'wk-dn' }, parts(c.date)[2])));
      }
    }
    const times = el('div', { class: 'wk-times', style: `height:${H}px`, 'aria-hidden': 'true' });
    for (let m = start; m < end; m += 60) times.append(el('span', { style: `top:${y(m)}px` }, fromMin(m)));
    grid.append(times);

    // Cores por cabeleireira quando a grelha mostra várias cabeleireiras na mesma coluna
    const mixed = !team && !cols[0].barber && adm.barbers.length > 1;
    for (const c of cols) {
      const d = c.date;
      const col = el('div', { class: `wk-day${d === today ? ' today' : ''}`, style: `height:${H}px`, 'aria-label': c.barber && team ? `${c.barber.name}, ${fmtLong(d)}` : fmtLong(d) });
      const off = (a, b, label) => {
        a = Math.max(a, start); b = Math.min(b, end);
        if (b <= a) return;
        col.append(el('div', { class: 'wk-off', style: `top:${y(a)}px;height:${(b - a) * WK_PPM}px` }, label ? el('span', {}, label) : null));
      };
      const h = colHours(c);
      const dayBlock = blocks.find((b) => b.allDay && b.startDate <= d && b.endDate >= d && blockApplies(b, c.barber));
      if (dayBlock) off(start, end, dayBlock.reason || (dayBlock.barberId ? 'Ausente' : 'Fechado'));
      else if (!h || h.closed) off(start, end, 'Fechado');
      else if (barberOff(c.barber, d)) off(start, end, 'Folga');
      else {
        off(start, toMin(h.open));
        off(toMin(h.close), end);
        if (h.breakStart && h.breakEnd) off(toMin(h.breakStart), toMin(h.breakEnd), 'Pausa');
        for (const b of blocks.filter((x) => !x.allDay && x.startDate <= d && x.endDate >= d && blockApplies(x, c.barber))) {
          off(b.startDate === d ? toMin(b.startTime) : start, b.endDate === d ? toMin(b.endTime) : end, b.reason || 'Bloqueado');
        }
      }

      // Marcações; as que se sobrepõem ficam lado a lado
      const items = bookings.filter((b) => inCol(b, c)).map((b) => ({ b, s: toMin(b.time), e: endOf(b) })).sort((p, q) => p.s - q.s);
      let group = [];
      let groupEnd = -1;
      const flush = () => {
        const lanes = [];
        for (const it of group) {
          let i = lanes.findIndex((laneEnd) => laneEnd <= it.s);
          if (i < 0) { i = lanes.length; lanes.push(0); }
          lanes[i] = it.e; it.lane = i;
        }
        for (const it of group) it.n = lanes.length;
        group = [];
      };
      for (const it of items) {
        if (group.length && it.s >= groupEnd) flush();
        groupEnd = group.length ? Math.max(groupEnd, it.e) : it.e;
        group.push(it);
      }
      if (group.length) flush();
      const wide = single && !team;
      for (const it of items) {
        const b = it.b;
        const hpx = (it.e - it.s) * WK_PPM;
        col.append(el('button', {
          type: 'button',
          class: `wk-bk${b.pending ? ' pending' : ''}${b.ended ? ' done' : ''}${adm.newIds.has(b.id) ? ' new' : ''}`,
          style: `top:${y(it.s) + 1}px;height:${Math.max(hpx - 2, 24)}px;left:calc(${(it.lane / it.n) * 100}% + 2px);width:calc(${100 / it.n}% - 4px);--bk:${barberColor(b.barberId)}`,
          'aria-label': `${b.time} a ${b.endTime}, ${b.customerName}, ${b.serviceName}${b.barberName && !shared() ? `, com ${b.barberName}` : ''}${b.pending ? ', por aceitar' : ''}`,
          onclick: (ev) => { ev.stopPropagation(); openBookingDialog(b); },
        }, el('b', {}, b.customerName), el('span', { class: 'wk-t' }, `${b.time}–${b.endTime}${wide && hpx < 66 ? ` · ${b.serviceName}` : ''}`),
          hpx >= 66 ? el('span', { class: 'wk-s' }, wide ? `${b.serviceName} · ${b.priceLabel}` : b.serviceName) : null,
          !shared() && mixed && b.barberName && hpx >= 50 ? el('span', { class: 'wk-br' }, b.barberName) : null));
      }

      if (d === today) {
        const now = new Date();
        const nm = now.getHours() * 60 + now.getMinutes();
        if (nm >= start && nm <= end) col.append(el('div', { class: 'wk-now', style: `top:${y(nm)}px`, 'aria-hidden': 'true' }));
      }
      // Tocar num espaço livre: nova marcação já com o dia, a hora (arredondada aos 15 min) e a cabeleireira
      col.addEventListener('click', (ev) => {
        if (ev.target !== col) return;
        const r = col.getBoundingClientRect();
        const m = start + Math.floor((ev.clientY - r.top) / WK_PPM / 15) * 15;
        adm.prefill = { date: d, time: fromMin(Math.min(Math.max(m, start), end - 15)), barberId: c.barber ? c.barber.id : null };
        showPanel('manual');
      });
      grid.append(col);
    }

    const scroller = el('div', { class: 'wk-scroll', dataset: { from } }, grid);
    const legendBarbers = mixed ? adm.barbers.filter((b) => b.active || bookings.some((x) => x.barberId === b.id)) : [];
    return el('div', { class: `wk-outer${adm.range === 'day' ? ' wk-outer-single' : ''}` }, scroller,
      el('p', { class: 'wk-legend muted small' },
        ...legendBarbers.map((b) => el('span', {}, el('i', { style: `background:${barberColor(b.id)}` }), b.name)),
        bookings.some((b) => b.pending) ? el('span', {}, el('i', { class: 'lg-pending' }), 'por aceitar') : null,
        el('span', {}, el('i', { class: 'lg-off' }), 'fechado / pausa / folga'),
        el('span', { class: 'wk-hint' }, 'Toque num espaço livre para marcar')));
  }

  /** Detalhe de uma marcação (a partir da grelha da semana), com WhatsApp, Editar e Apagar. */
  function openBookingDialog(b) {
    const dlg = $('#bk-dialog');
    $('#bk-dialog-body').replaceChildren(
      el('p', { class: 'bk-dialog-date' }, `${fmtLong(b.date)}${b.date === state.config.today ? ' (hoje)' : ''}`),
      bookingCard(b, adm.newIds.has(b.id)));
    if (!dlg.open) dlg.showModal();
  }
  function closeBookingDialog() { const dlg = $('#bk-dialog'); if (dlg && dlg.open) dlg.close(); }

  /** Primeiro dia do mês de `d` deslocado `delta` meses. */
  function shiftMonthOf(d, delta) {
    const [y, m] = parts(d);
    const t = new Date(Date.UTC(y, m - 1 + delta, 1));
    return toStr(t.getUTCFullYear(), t.getUTCMonth() + 1, 1);
  }

  /** Avisa (toast) quando aparecem marcações novas desde a última atualização. */
  function noticeNewBookings(bookings, silent) {
    const ids = new Set(bookings.map((b) => b.id));
    if (silent && adm.knownIds) {
      const fresh = bookings.filter((b) => !adm.knownIds.has(b.id));
      if (fresh.length) {
        fresh.forEach((b) => adm.newIds.add(b.id));
        const b = fresh[0];
        toast(fresh.length === 1
          ? `${b.pending ? 'Novo pedido' : 'Nova marcação'}: ${b.customerName}, ${b.dateLabel} às ${b.time}`
          : `${fresh.length} marcações novas`);
        loadNotifLog();
      }
    }
    adm.knownIds = new Set([...(adm.knownIds || []), ...ids]);
  }

  /** Atualiza a agenda sozinha enquanto está visível (a cada 30 s e ao voltar à app). */
  function agendaVisible() {
    return adm.authed && !$('#view-admin').hidden && currentPanel === 'agenda' && document.visibilityState === 'visible';
  }
  setInterval(() => { if (agendaVisible()) loadAgenda({ silent: true }); }, 30000);
  document.addEventListener('visibilitychange', () => { if (agendaVisible()) loadAgenda({ silent: true }); });

  function bookingCard(b, isNew = false) {
    const actions = el('div', { class: 'bk-actions' });
    // Pedido que já passou sem ser tratado: só se pode recusar (para o arquivar)
    if (b.pending && b.ended) {
      actions.append(el('a', { class: 'btn btn-small btn-danger', href: b.whatsapp ? b.whatsapp.decline : '#', target: '_blank', rel: 'noopener noreferrer', onclick: (ev) => decideBooking(b, 'decline', ev) }, 'Recusar'));
    } else if (b.pending) {
      // Pedido do site: aceitar ou recusar (o WhatsApp abre com a mensagem pronta para a cliente)
      actions.append(
        el('a', { class: 'btn btn-small btn-primary', href: b.whatsapp ? b.whatsapp.confirm : '#', target: '_blank', rel: 'noopener noreferrer', onclick: (ev) => decideBooking(b, 'accept', ev) }, 'Aceitar'),
        el('a', { class: 'btn btn-small btn-danger', href: b.whatsapp ? b.whatsapp.decline : '#', target: '_blank', rel: 'noopener noreferrer', onclick: (ev) => decideBooking(b, 'decline', ev) }, 'Recusar'),
        el('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => openPropose(b) }, b.proposal ? 'Propor outra' : 'Propor outra hora'));
      // Proposta já enviada por email: avisar também por WhatsApp ou SMS, do telemóvel do salão
      // (com o WhatsApp automático a proposta já sai sozinha: não repetir)
      if (manualWa() && !feature('autoWhatsapp') && b.proposal && b.whatsapp && b.whatsapp.proposal) {
        actions.append(
          el('a', { class: 'btn btn-small btn-ghost', href: b.whatsapp.proposal, target: '_blank', rel: 'noopener noreferrer' }, 'WhatsApp: proposta'));
      }
    } else if (manualWa() && feature('autoWhatsapp') && b.whatsapp && !b.ended) {
      // Confirmação e lembrete já saem sozinhos: só um botão para falar com a cliente (conversa sem texto)
      actions.append(el('a', { class: 'btn btn-small btn-ghost', href: b.whatsapp.confirm.split('?')[0], target: '_blank', rel: 'noopener noreferrer' }, 'WhatsApp'));
    } else if (manualWa() && b.whatsapp && !b.ended) {
      actions.append(
        el('a', { class: 'btn btn-small btn-ghost', href: b.whatsapp.confirm, target: '_blank', rel: 'noopener noreferrer' }, 'WhatsApp: confirmação'),
        el('a', { class: 'btn btn-small btn-ghost', href: b.whatsapp.reminder, target: '_blank', rel: 'noopener noreferrer' }, 'WhatsApp: lembrete'),
      );
    }
    // Depois do serviço: pedir avaliação no Google por WhatsApp
    if (manualWa() && adm.waReviews && b.ended && !b.noShow && b.whatsapp && b.whatsapp.review) actions.append(reviewLink(b));
    // SMS: abre as mensagens do telemóvel com o número da cliente, sem texto
    if (b.whatsapp && b.whatsapp.sms) actions.append(el('a', { class: 'btn btn-small btn-ghost', href: b.whatsapp.sms }, 'SMS'));
    actions.append(el('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => openEdit(b) }, 'Editar'));
    if (!b.ended && !b.pending) actions.append(el('button', { type: 'button', class: 'btn btn-small btn-danger', onclick: (ev) => cancelBooking(b, ev.currentTarget) }, 'Apagar'));
    // Caixa: cobrar (ou ver/anular o pagamento)
    if (!b.pending && !b.noShow) {
      actions.append(el('button', { type: 'button', class: `btn btn-small ${b.paid ? 'btn-ghost' : 'btn-primary'}`, onclick: () => openPayment(b) },
        b.paid ? `Pago ${b.paid.amountLabel}` : b.owed ? `Deve ${b.owed.label}` : 'Cobrar'));
    }
    // Depois da hora: foto de como ficou (vai para o histórico da cliente)
    if (!b.pending && !b.noShow && b.date + 'T' + b.time <= nowLocal()) {
      actions.append(el('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => pickVisitPhoto(b.id, (photos, n, failed) => { if (!failed) toast(`${n > 1 ? `${n} fotos guardadas` : 'Foto guardada'} no histórico de ${b.customerName}.`); }) }, '+ Foto'));
    }
    // Depois da hora: a cliente não apareceu (ou desfazer)
    if (!b.pending && !b.paid && b.date + 'T' + b.time <= nowLocal()) {
      actions.append(el('button', { type: 'button', class: `btn btn-small ${b.noShow ? 'btn-ghost' : 'btn-danger'}`, onclick: () => toggleNoShow(b) }, b.noShow ? 'Afinal veio' : 'Não apareceu'));
    }
    return el('article', { class: `bk${isNew ? ' bk-new' : ''}${b.ended ? ' bk-done' : ''}${b.pending ? ' bk-pending' : ''}${b.noShow ? ' bk-noshow' : ''}` },
      el('div', { class: 'bk-time' }, b.time, el('small', {}, `até ${b.endTime}`), el('small', {}, `${b.durationMin} min`)),
      el('div', { class: 'bk-main' },
        el('p', { class: 'bk-name' }, el('button', { type: 'button', class: 'bk-client', title: 'Abrir a ficha da cliente', onclick: () => openClient(clientKeyOf(b)) }, b.customerName),
          el('span', { class: `badge badge-${b.source}` }, b.source === 'online' ? 'online' : 'manual'),
          b.pending ? el('span', { class: 'badge badge-pending' }, b.ended ? 'por tratar' : 'por aceitar') : null,
          b.forcedOverlap ? el('span', { class: 'badge badge-warn' }, 'forçada') : null,
          b.noShow ? el('span', { class: 'badge badge-noshow' }, 'faltou') : null,
          b.paid ? el('span', { class: 'badge badge-paid' }, `pago · ${PAY_LABELS[b.paid.method] || b.paid.method}`) : null,
          !b.paid && b.loyalty && b.loyalty.available ? el('span', { class: 'badge badge-gift', title: 'Cartão de fidelização' }, '★ corte grátis') : null,
          b.seriesId ? el('span', { class: 'badge badge-manual', title: 'Marcação repetida' }, '↻ repete') : null,
          !b.noShow && b.noShowCount ? el('span', { class: 'badge badge-warn', title: 'Faltas no último ano' }, `já faltou ${b.noShowCount}×`) : null),
        shared() ? null : el('p', { class: 'bk-line bk-barber' }, el('span', { class: 'bf-dot', style: `--av:${barberColor(b.barberId)}`, 'aria-hidden': 'true' }), el('span', { class: 'bk-barber-name' }, b.barberName ? `Com ${b.barberName}` : 'Sem cabeleireira atribuída')),
        b.noPreference && feature('chooseBarber') ? el('p', { class: 'bk-line bk-nopref' }, 's/ preferência') : null,
        b.pending && b.warnings && b.warnings.length && !b.proposal ? el('p', { class: 'bk-line bk-warn', role: 'note' }, b.warnings.join(' ')) : null,
        b.counterFrom && !b.proposal ? el('p', { class: 'bk-line bk-proposal', role: 'note' }, `A cliente mudou o pedido (antes pedia ${b.counterFrom.weekday}, ${b.counterFrom.dateLabel} às ${b.counterFrom.time})`) : null,
        b.proposal ? el('p', { class: 'bk-line bk-proposal', role: 'note' }, `Hora proposta: ${b.proposal.weekday}, ${b.proposal.dateLabel} às ${b.proposal.time} · à espera da cliente`) : null,
        el('p', { class: 'bk-line' }, `${b.serviceName} · ${b.priceLabel}`),
        b.customerPhone ? el('p', { class: 'bk-line bk-ico bk-phone' }, el('a', { href: `tel:+351${b.customerPhone}` }, fmtPhone(b.customerPhone))) : null,
        b.customerEmail ? el('p', { class: 'bk-line bk-ico bk-mail' }, b.customerEmail) : null,
        b.notes ? el('p', { class: 'bk-line' }, `Notas: ${b.notes}`) : null),
      actions);
  }

  /* ---------- Propor outra hora (pedido que não dá na hora pedida) ---------- */
  let proposeFor = null;

  function openPropose(b) {
    proposeFor = b;
    $('#pp-error').textContent = '';
    $('#pp-who').textContent = `${b.customerName} · ${b.serviceName} · pediu ${b.weekday}, ${b.dateLabel} às ${b.time}`;
    $('#pp-date').value = b.proposal ? b.proposal.date : b.date;
    $('#propose-dialog').showModal();
    loadProposeSlots();
  }

  async function loadProposeSlots() {
    const b = proposeFor;
    const date = $('#pp-date').value;
    const box = $('#pp-slots');
    $('#pp-error').textContent = '';
    if (!b || !date) { box.replaceChildren(); return; }
    box.replaceChildren(el('p', { class: 'muted small' }, 'A procurar…'));
    try {
      const { slots } = await api(`/api/admin/bookings/${b.id}/free-slots?date=${encodeURIComponent(date)}`);
      box.replaceChildren(...(slots.length ? slots.map((t) => el('button', { type: 'button', class: 'slot', onclick: (ev) => sendProposal(date, t, ev.currentTarget) }, t))
        : [el('p', { class: 'muted small' }, 'Sem horas livres nesse dia. Experimente outro.')]));
    } catch (e) { box.replaceChildren(); $('#pp-error').textContent = e.message; }
  }

  async function sendProposal(date, hhmm, btn) {
    const b = proposeFor;
    btn.disabled = true;
    try {
      const { booking } = await api(`/api/admin/bookings/${b.id}/propose`, { method: 'POST', body: { date, time: hhmm } });
      $('#propose-dialog').close();
      if (feature('autoWhatsapp') && booking.customerPhone) toast(`Proposta enviada a ${b.customerName} por WhatsApp.`);
      else toast(booking.customerEmail && feature('email') ? `Proposta enviada por email a ${b.customerName}. Pode avisar também por WhatsApp ou SMS no cartão.` : `Avise ${b.customerName} por WhatsApp ou SMS no cartão.`, !(booking.customerEmail && feature('email')));
      loadAgenda({ silent: true });
    } catch (e) { $('#pp-error').textContent = e.message; btn.disabled = false; if (e.status === 409) loadProposeSlots(); }
  }

  /** Data e hora de agora em Lisboa, "AAAA-MM-DDTHH:MM" (para comparar com a marcação). */
  function nowLocal() {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
      .formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
  }

  async function toggleNoShow(b) {
    try {
      await api(`/api/admin/bookings/${b.id}/no-show`, { method: 'POST', body: { noShow: !b.noShow } });
      closeBookingDialog();
      toast(b.noShow ? 'Falta retirada.' : `Falta registada para ${b.customerName}.`);
      loadAgenda({ silent: true });
    } catch (e) { toast(e.message, true); }
  }

  /* ---------- Caixa ---------- */
  const PAY_LABELS = { dinheiro: 'Dinheiro', mbway: 'MB Way', cartao: 'Cartão', outro: 'Outro', vale: 'Vale', fidelizacao: 'Grátis (fidelização)' };
  const euros = (c) => (c / 100).toFixed(2).replace('.', ',');
  let payFor = null;

  function openPayment(b) {
    payFor = b;
    const f = $('#pay-form');
    f.reset();
    $('#pay-error').textContent = '';
    $('#pay-who').textContent = `${b.customerName} · ${b.serviceName} · ${b.dateLabel} às ${b.time}`;
    $('#pay-amount').value = euros(b.paid ? b.paid.amountCents : b.priceCents);
    $('#pay-tip').value = b.paid && b.paid.tipCents ? euros(b.paid.tipCents) : '';
    if (b.paid) f.elements.method.value = b.paid.method;
    $('#pay-undo').hidden = !b.paid;
    $('#pay-owe').hidden = Boolean(b.paid);
    $('#pay-owe-clear').hidden = !b.owed;
    if (b.owed) $('#pay-amount').value = euros(b.owed.cents);
    const feats = (state.config && state.config.features) || {};
    $('#pay-loyalty-row').hidden = !(feats.loyalty && b.loyalty && b.loyalty.available && !b.paid);
    $('#pay-loyalty').checked = false;
    $('#pay-voucher-row').hidden = !feats.vouchers;
    $('#pay-voucher').value = b.paid && b.paid.voucherCode ? b.paid.voucherCode : '';
    $('#pay-voucher-info').textContent = '';
    syncPayLoyalty();
    $('#pay-title').textContent = b.paid ? 'Pagamento' : 'Cobrar';
    closeBookingDialog();
    $('#pay-dialog').showModal();
  }

  async function submitPayment(ev) {
    ev.preventDefault();
    const f = ev.currentTarget.elements;
    $('#pay-error').textContent = '';
    try {
      const { booking } = await api(`/api/admin/bookings/${payFor.id}/payment`, { method: 'POST', body: {
        method: f.method.value, amount: f.amount.value, tip: f.tip.value, useLoyalty: $('#pay-loyalty').checked, voucherCode: $('#pay-voucher').value.trim() } });
      $('#pay-dialog').close();
      const p = booking.paid;
      const how = p.voucherLabel && p.method !== 'vale' ? `${p.voucherLabel} em vale + resto em ${PAY_LABELS[p.method]}` : PAY_LABELS[p.method];
      toast(`Pago: ${booking.paid.amountLabel} (${how})${booking.paid.tipCents ? ` + gorjeta ${booking.paid.tipLabel}` : ''}.`);
      loadAgenda({ silent: true });
    } catch (e) { $('#pay-error').textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
  }

  /** Corte grátis: o valor passa a 0 e o resto do formulário não conta. */
  function syncPayLoyalty() {
    const on = $('#pay-loyalty').checked;
    $('#pay-form').classList.toggle('using-loyalty', on);
    if (on) $('#pay-amount').value = '0,00';
    else if (payFor) $('#pay-amount').value = euros(payFor.paid ? payFor.paid.amountCents : payFor.priceCents);
  }

  async function checkVoucher() {
    const code = $('#pay-voucher').value.trim();
    const info = $('#pay-voucher-info');
    if (!code) { info.textContent = ''; return; }
    try {
      const { voucher: v } = await api(`/api/admin/vouchers/${encodeURIComponent(code)}`);
      info.textContent = v.status === 'active' ? `Saldo: ${v.balanceLabel} · válido até ${v.expiresLabel}` : `Este vale está ${v.statusLabel.toLowerCase()}.`;
      info.classList.toggle('ok', v.status === 'active');
    } catch (e) { info.textContent = e.message; info.classList.remove('ok'); }
  }

  /** "Ficou a dever": não entra na caixa, mas a cliente fica marcada até pagar. */
  async function oweBooking() {
    $('#pay-error').textContent = '';
    try {
      const { booking } = await api(`/api/admin/bookings/${payFor.id}/owe`, { method: 'POST', body: { amount: $('#pay-amount').value } });
      $('#pay-dialog').close();
      toast(`${booking.customerName} ficou a dever ${booking.owed.label}.`);
      loadAgenda({ silent: true });
    } catch (e) { $('#pay-error').textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
  }

  async function clearOwe() {
    try {
      await api(`/api/admin/bookings/${payFor.id}/owe`, { method: 'DELETE' });
      $('#pay-dialog').close();
      toast('Dívida retirada.');
      loadAgenda({ silent: true });
    } catch (e) { $('#pay-error').textContent = e.message; }
  }

  async function undoPayment() {
    try {
      await api(`/api/admin/bookings/${payFor.id}/payment`, { method: 'DELETE' });
      $('#pay-dialog').close();
      toast('Pagamento anulado.');
      loadAgenda({ silent: true });
    } catch (e) { $('#pay-error').textContent = e.message; }
  }

  /** Janela com várias opções; resolve o valor escolhido (ou null). */
  function askChoice({ title, text, options }) {
    const dlg = $('#choice-dialog');
    $('#choice-title').textContent = title;
    $('#choice-text').textContent = text;
    $('#choice-actions').replaceChildren(
      ...options.map((o) => el('button', { type: 'submit', value: o.value, class: `btn ${o.danger ? 'btn-danger-solid' : 'btn-primary'}` }, o.label)),
      el('button', { type: 'submit', value: '', class: 'btn btn-ghost' }, 'Cancelar'));
    return new Promise((resolve) => {
      dlg.returnValue = '';
      dlg.addEventListener('close', () => resolve(dlg.returnValue || null), { once: true });
      dlg.showModal();
    });
  }

  /* ---------- Clientes ---------- */
  /** Mesma regra do servidor: telemóvel, senão email, senão nome. */
  const clientKeyOf = (b) => (b.customerPhone ? `p:${b.customerPhone}` : b.customerEmail ? `e:${b.customerEmail.toLowerCase()}` : `n:${b.customerName.trim().toLowerCase()}`);
  let clientSearchTimer = null;

  async function loadClients() {
    const vouchersOn = Boolean(state.config && state.config.features && state.config.features.vouchers);
    $('#cl-seg').hidden = !vouchersOn;
    $$('#cl-seg .seg-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === 'clients')));
    $('#vouchers-view').hidden = true;
    $('#client-view').hidden = true;
    $('#clients-list-view').hidden = false;
    // Quem deve dinheiro (só aparece quando alguém deve)
    api('/api/admin/clients-debts').then((d) => {
      const card = $('#cl-debts');
      card.hidden = !d.clients.length;
      if (!d.clients.length) return;
      card.replaceChildren(
        el('h2', { class: 'panel-title' }, `Quem deve (${d.totalLabel})`),
        ...d.clients.map((c) => el('button', { type: 'button', class: 'client-row', onclick: () => openClient(c.key) },
          el('span', { class: 'cr-main' }, el('strong', {}, c.name), el('span', { class: 'muted small' }, [c.phoneLabel, c.visits.map((v) => v.dateLabel).join(', ')].filter(Boolean).join(' · '))),
          el('span', { class: 'badge badge-warn' }, c.owedLabel))));
    }).catch(() => {});
    const q = $('#cl-q').value.trim();
    const box = $('#cl-list');
    if (!box.children.length) box.replaceChildren(el('p', { class: 'muted loading' }, 'A carregar…'));
    try {
      const { clients, total } = await api(`/api/admin/clients?q=${encodeURIComponent(q)}&limit=${CLIENTS_PAGE}`);
      $('#cl-more').hidden = true;
      const showCount = (shown) => { $('#cl-count').textContent = total ? `A mostrar ${shown} de ${total} cliente${total === 1 ? '' : 's'}${q ? ' encontradas' : ''}` : ''; };
      showCount(clients.length);
      const moreBtn = $('#cl-more');
      let shown = clients.length;
      moreBtn.hidden = shown >= total;
      moreBtn.textContent = `Ver mais clientes (${Math.min(CLIENTS_PAGE, total - shown)})`;
      moreBtn.onclick = async () => {
        moreBtn.disabled = true;
        try {
          const more = await api(`/api/admin/clients?q=${encodeURIComponent(q)}&limit=${CLIENTS_PAGE}&offset=${shown}`);
          box.append(...more.clients.map(clientRow));
          shown += more.clients.length;
          showCount(shown);
          moreBtn.hidden = shown >= more.total || !more.clients.length;
          moreBtn.textContent = `Ver mais clientes (${Math.min(CLIENTS_PAGE, more.total - shown)})`;
        } catch (e) { toast(e.message, true); } finally { moreBtn.disabled = false; }
      };
      box.replaceChildren(...(clients.length ? clients.map(clientRow) : [el('div', { class: 'empty' }, el('strong', {}, q ? 'Nenhum cliente encontrado' : 'Ainda sem clientes'), q ? 'Experimente outro nome ou número.' : 'As clientes aparecem aqui com as marcações.')]));
    } catch (e) { box.replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  }

  const CLIENTS_PAGE = 20;
  const HISTORY_PAGE = 8;
  /** Uma linha da lista de clientes. */
  function clientRow(c) {
    return el('button', { type: 'button', class: 'client-row', onclick: () => openClient(c.key) },
        el('span', { class: 'cr-main' },
          el('strong', {}, c.name, c.hasAlert ? el('span', { class: 'cr-alert', title: 'Tem alergias ou cuidados' }, ' ⚠') : null, c.hasNotes ? el('span', { class: 'cr-note', title: 'Tem notas' }, ' ✎') : null),
          el('span', { class: 'muted small' }, [c.phoneLabel, c.email].filter(Boolean).join(' · ') || 'Sem contactos')),
        el('span', { class: 'cr-meta' },
          el('span', {}, `${c.visits} visita${c.visits === 1 ? '' : 's'}`),
          c.noShows ? el('span', { class: 'badge badge-warn' }, `${c.noShows} falta${c.noShows === 1 ? '' : 's'}`) : null,
          c.owedLabel ? el('span', { class: 'badge badge-warn' }, `Deve ${c.owedLabel}`) : null,
          el('span', { class: 'muted small' }, c.nextLabel ? `Próxima: ${c.nextLabel}` : c.lastVisit ? `Última: ${c.lastVisit}` : '')));
  }

  async function openClient(key) {
    adm.clientKey = key;
    if (currentPanel !== 'clients') showPanel('clients');
    closeBookingDialog();
    $('#clients-list-view').hidden = true;
    $('#client-view').hidden = false;
    $('#cl-name').textContent = 'A carregar…';
    try {
      const { client: c } = await api(`/api/admin/clients/${encodeURIComponent(key)}`);
      $('#cl-name').textContent = c.name;
      $('#cl-contacts').replaceChildren(
        ...(c.phone ? [el('a', { href: `tel:+351${c.phone}` }, fmtPhone(c.phone)), ' · ',
          el('a', { href: `https://wa.me/351${c.phone}`, target: '_blank', rel: 'noopener noreferrer' }, 'WhatsApp')] : []),
        ...(c.email ? [c.phone ? ' · ' : '', el('a', { href: `mailto:${c.email}` }, c.email)] : []));
      $('#cl-alert').hidden = !c.allergies;
      $('#cl-alert').textContent = c.allergies ? `⚠ ${c.allergies}` : '';
      $('#cl-owed').hidden = !c.owedLabel;
      $('#cl-owed').textContent = c.owedLabel ? `Deve ${c.owedLabel} ao salão.` : '';
      const stat = (n, label) => el('div', { class: 'cl-stat' }, el('strong', {}, n), el('span', {}, label));
      $('#cl-stats').replaceChildren(
        stat(c.visits, c.visits === 1 ? 'visita' : 'visitas'),
        stat(fmtPrice(c.spentCents), 'gasto'),
        stat(c.noShows, c.noShows === 1 ? 'falta' : 'faltas'),
        stat(c.lastVisitAgo || '—', 'última visita'));
      $('#cl-actions').replaceChildren(...[
        c.imported ? el('p', { class: 'muted small cl-fav' }, c.importedFrom === 'ficha' ? 'Criada ao preencher a ficha de anamnese · ainda sem visitas na app' : 'Importada do Google Contactos · ainda sem visitas na app') : null,
        c.birthday ? el('p', { class: 'muted small cl-fav' }, `Aniversário: ${c.birthday}`) : null,
        c.firstVisit ? el('p', { class: 'muted small cl-fav' }, `Cliente desde ${c.firstVisit}${c.lastVisit ? ` · última visita a ${c.lastVisit}` : ''}`) : null,
        c.favouriteService ? el('p', { class: 'muted small cl-fav' }, `Costuma fazer: ${c.favouriteService}`) : null,
        el('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => { adm.prefillClient = { name: c.name, phone: c.phone, email: c.email }; showPanel('manual'); } }, 'Nova marcação para esta cliente')].filter(Boolean));
      renderLoyalty($('#cl-loyalty'), c.loyalty);
      renderAnamnese(c.anamnese);
      renderConsent(c);
      // Enviar a ficha é escolha do salão (só a quem faz terapia, por exemplo): WhatsApp com a mensagem pronta
      // Link pessoal desta cliente (o que ela preencher fica sempre nesta ficha)
      adm.fichaUrl = c.fichaUrl ? `${location.origin}${new URL(c.fichaUrl).pathname}` : `${location.origin}/ficha`;
      const anamWa = $('#cl-anam-wa');
      anamWa.hidden = !c.phone;
      if (c.phone) {
        const first = String(c.name || '').trim().split(/\s+/)[0] || '';
        const msg = `Olá ${first}! Antes da sua sessão, pode preencher esta ficha rápida sobre o seu cabelo? Demora uns minutos: ${adm.fichaUrl}\n${state.config.shopName}`;
        anamWa.href = `https://wa.me/351${c.phone}?text=${encodeURIComponent(msg)}`;
      }
      // As alergias da ficha de anamnese também aparecem em destaque no topo (se não houver já um aviso escrito à mão)
      if (!c.allergies && c.anamnese && c.anamnese.alerts.length) { $('#cl-alert').hidden = false; $('#cl-alert').textContent = `⚠ ${c.anamnese.alerts.join(' · ')}`; }
      $('#cl-allergies').value = c.allergies || '';
      $('#cl-formula').value = c.formula || '';
      $('#cl-notes').value = c.notes || '';
      $('#cl-notes-meta').textContent = c.notesUpdated ? `Atualizada a ${c.notesUpdated}` : '';
      requestAnimationFrame(fitClientNotes);
      const STATE = { done: ['Concluída', ''], upcoming: ['Marcada', 'badge-online'], pending: ['Por aceitar', 'badge-pending'], expired: ['Não tratado', 'badge-warn'], no_show: ['Faltou', 'badge-noshow'], cancelled: ['Cancelada', 'badge-warn'] };
      const historyRow = (h) => el('li', { class: `cl-h cl-h-${h.state}` },
        el('span', { class: 'cl-h-date' }, h.dateLabel, el('small', {}, h.time)),
        el('span', { class: 'cl-h-main' }, el('strong', {}, h.serviceName), el('span', { class: 'muted small' }, [h.priceLabel, h.paid ? 'pago' : null].filter(Boolean).join(' · ')),
          h.owedLabel ? el('span', { class: 'badge badge-warn cl-h-owed' }, `Deve ${h.owedLabel}`) : null,
          h.state === 'cancelled' ? null : visitNote(h),
          // Foto só de visitas que já começaram (como ficou depois da sessão)
          visitStarted(h) ? visitPhotosBox(h) : null,
          feature('stock') && visitStarted(h) ? productsBox(h) : null),
        el('span', { class: `badge ${STATE[h.state][1]}` }, STATE[h.state][0]));
      // As mais recentes primeiro; as restantes aparecem com "Ver mais"
      const list = $('#cl-history');
      const more = $('#cl-history-more');
      let shownH = Math.min(HISTORY_PAGE, c.history.length);
      adm.clientHistory = c.history;
      renderEvolution();
      list.replaceChildren(...c.history.slice(0, shownH).map(historyRow));
      const updateMore = () => {
        const left = c.history.length - shownH;
        more.hidden = left <= 0;
        more.textContent = left <= HISTORY_PAGE ? `Ver mais visitas (${left})` : `Ver mais visitas (${HISTORY_PAGE} de ${left})`;
      };
      more.onclick = () => { const next = c.history.slice(shownH, shownH + HISTORY_PAGE); list.append(...next.map(historyRow)); shownH += next.length; updateMore(); };
      updateMore();
      window.scrollTo(0, 0);
    } catch (e) { $('#cl-name').textContent = e.message; }
  }

  /* ---------- Ficha de anamnese capilar (preenchida pela cliente) ---------- */
  function renderAnamnese(a) {
    const box = $('#cl-anam-body');
    if (!a) { box.replaceChildren(el('p', { class: 'muted small anam-view-empty' }, 'Ainda não preencheu a ficha.')); return; }
    const when = new Date(a.submittedAt).toLocaleDateString('pt-PT', { day: 'numeric', month: 'long', year: 'numeric' });
    const body = el('div', { class: 'anam-view' },
      ...a.alerts.map((t) => el('p', { class: 'cl-alert', role: 'note' }, `⚠ ${t}`)),
      ...a.sections.map((s) => el('div', {}, el('h4', {}, s.title), el('dl', {}, ...s.items.flatMap((i) => [el('dt', {}, i.label), el('dd', {}, i.value)])))));
    const det = el('details', { class: 'anam-details' }, el('summary', {}, 'Ver respostas'), body);
    box.replaceChildren(el('p', { class: 'muted small anam-view-empty' }, `Preenchida a ${when}${a.versions > 1 ? ` (a mais recente de ${a.versions})` : ''}`), det);
  }
  $('#cl-anam-copy').addEventListener('click', async () => {
    const url = adm.fichaUrl || `${location.origin}/ficha`;
    try { await navigator.clipboard.writeText(url); toast('Link da ficha copiado.'); } catch { window.prompt('Copie o link da ficha:', url); }
  });

  /* ---------- Consentimento RGPD assinado no tablet ---------- */
  const fmtLongDate = (iso) => new Date(iso).toLocaleDateString('pt-PT', { day: 'numeric', month: 'long', year: 'numeric' });
  function renderConsent(c) {
    const box = $('#cl-consent-body');
    const k = c.consent;
    const signBtn = (label, primary) => el('button', { type: 'button', class: `btn btn-small ${primary ? 'btn-primary' : 'btn-ghost'}`, onclick: () => openConsent(c) }, label);
    if (!k) {
      box.replaceChildren(el('p', { class: 'muted small anam-view-empty' }, 'Ainda não assinou o consentimento.'),
        el('div', { class: 'anam-link-row' }, signBtn('Assinar no tablet', true),
          el('span', { class: 'muted small' }, 'Abre o ecrã para a cliente ler, marcar o que autoriza e assinar com a caneta.')));
      return;
    }
    const revokeBtn = el('button', { type: 'button', class: 'btn btn-small btn-danger', onclick: async () => {
      if (!(await askConfirm({ title: 'Retirar o consentimento?', text: `A assinatura de ${k.signedName} deixa de estar em vigor. Use isto se a cliente pedir para retirar a autorização.`, ok: 'Retirar' }))) return;
      try { await api(`/api/admin/clients/${encodeURIComponent(adm.clientKey)}/consent`, { method: 'DELETE' }); c.consent = null; renderConsent(c); toast('Consentimento retirado.'); }
      catch (e) { toast(e.message, true); }
    } }, 'Retirar');
    box.replaceChildren(
      el('p', { class: 'muted small anam-view-empty' }, `Assinado por ${k.signedName} a ${fmtLongDate(k.signedAt)}`),
      el('ul', { class: 'consent-list' }, ...k.options.map((o) => el('li', { class: o.accepted ? 'ok' : 'no' }, el('span', { 'aria-hidden': 'true' }, o.accepted ? '✓' : '✕'), el('span', { class: 'sr-only' }, o.accepted ? 'Autorizou: ' : 'Não autorizou: '), o.label))),
      el('details', { class: 'anam-details' }, el('summary', {}, 'Ver assinatura'), el('img', { class: 'consent-sig-img', src: k.signatureUrl, alt: `Assinatura de ${k.signedName}` })),
      el('div', { class: 'anam-link-row' }, signBtn('Assinar de novo', false), revokeBtn));
  }

  /** Assinatura com caneta ou dedo: traço mais fino ou mais grosso conforme a pressão da caneta. */
  const sigPad = { strokes: 0, last: null, ctx: null };
  function sizeConsentCanvas() {
    const cv = $('#consent-canvas');
    const r = cv.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#2b1d14';
    sigPad.ctx = ctx; sigPad.strokes = 0; sigPad.last = null;
  }
  (() => {
    const cv = $('#consent-canvas');
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, w: e.pointerType === 'pen' && e.pressure ? 1.2 + e.pressure * 2.6 : 2.4 }; };
    cv.addEventListener('pointerdown', (e) => {
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      sigPad.last = pos(e);
      const { ctx } = sigPad; ctx.beginPath(); ctx.arc(sigPad.last.x, sigPad.last.y, sigPad.last.w / 2, 0, Math.PI * 2); ctx.fillStyle = ctx.strokeStyle; ctx.fill();
      sigPad.strokes++; $('#consent-error').hidden = true;
    });
    cv.addEventListener('pointermove', (e) => {
      if (!sigPad.last) return;
      e.preventDefault();
      for (const ev of (e.getCoalescedEvents ? e.getCoalescedEvents() : [e])) {
        const p = pos(ev); const { ctx } = sigPad;
        ctx.lineWidth = (sigPad.last.w + p.w) / 2;
        ctx.beginPath(); ctx.moveTo(sigPad.last.x, sigPad.last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
        sigPad.last = p;
      }
    });
    const end = () => { sigPad.last = null; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end); cv.addEventListener('pointerleave', end);
    $('#consent-clear').addEventListener('click', sizeConsentCanvas);
    $('#consent-cancel').addEventListener('click', () => $('#consent-dialog').close());
    // Passo 1 → 2: valida as autorizações e o nome, e abre a assinatura em ecrã inteiro
    $('#consent-next').addEventListener('click', () => {
      const err = (m) => { $('#consent-error1').textContent = m; $('#consent-error1').hidden = false; };
      if (!$('#consent-options').querySelector('input[value="dados"]').checked) return err('A primeira autorização é necessária para guardar a ficha.');
      if ($('#consent-name').value.trim().length < 2) return err('Escreva o nome de quem assina.');
      $('#consent-error1').hidden = true;
      consentStep(2);
    });
    $('#consent-back').addEventListener('click', () => consentStep(1));
  })();

  let consentFor = null;
  function consentStep(n) {
    $('#consent-step1').hidden = n !== 1;
    $('#consent-step2').hidden = n !== 2;
    $('#consent-dialog').classList.toggle('consent-full', n === 2);
    if (n === 2) {
      $('#consent-who').textContent = $('#consent-name').value.trim().split(/\s+/)[0];
      $('#consent-error').hidden = true;
      requestAnimationFrame(sizeConsentCanvas);
    } else $('#consent-dialog').scrollTop = 0;
  }
  async function openConsent(c) {
    let f;
    try { f = adm.consentForm || (adm.consentForm = await api('/api/admin/consent-form')); } catch (e) { toast(e.message, true); return; }
    consentFor = c;
    const first = String(c.name || '').trim().split(/\s+/)[0] || '';
    $('#consent-intro').textContent = `${first ? `${first}, ` : ''}leia com calma e marque o que autoriza. A primeira é necessária para termos a sua ficha; as outras são opcionais.`;
    const prev = new Set(c.consent ? c.consent.options.filter((o) => o.accepted).map((o) => o.id) : []);
    $('#consent-options').replaceChildren(...f.options.map((o) => el('label', { class: 'consent-opt' },
      el('input', { type: 'checkbox', value: o.id, ...(o.required || prev.has(o.id) ? { checked: '' } : {}) }),
      el('span', {}, o.label, o.required ? el('em', { class: 'muted' }, ' (necessária)') : null))));
    $('#consent-rights').textContent = f.rights;
    $('#consent-name').value = c.name || '';
    $('#consent-error1').hidden = true;
    $('#consent-save').disabled = false;
    $('#consent-dialog').showModal();
    consentStep(1);
  }
  window.addEventListener('resize', () => { if ($('#consent-dialog').open && !$('#consent-step2').hidden && !sigPad.strokes) sizeConsentCanvas(); });
  $('#consent-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = (m) => { $('#consent-error').textContent = m; $('#consent-error').hidden = false; };
    const accepted = [...$('#consent-options').querySelectorAll('input:checked')].map((i) => i.value);
    if (!accepted.includes('dados')) return err('A primeira autorização é necessária para guardar a ficha.');
    if (!sigPad.strokes) return err('Falta assinar no espaço em branco.');
    // Assinatura reduzida (no máximo 700 px de largura) para ficar leve
    const cv = $('#consent-canvas');
    const scale = Math.min(1, 700 / cv.width);
    const out = document.createElement('canvas');
    out.width = Math.round(cv.width * scale); out.height = Math.round(cv.height * scale);
    out.getContext('2d').drawImage(cv, 0, 0, out.width, out.height);
    const c = consentFor;
    $('#consent-save').disabled = true;
    try {
      const { consent } = await api(`/api/admin/clients/${encodeURIComponent(adm.clientKey)}/consent`, { method: 'POST', body: { name: $('#consent-name').value, accepted, signature: out.toDataURL('image/png') } });
      c.consent = consent;
      $('#consent-dialog').close();
      renderConsent(c);
      toast('Consentimento assinado e guardado.');
    } catch (e2) { err(e2.message); $('#consent-save').disabled = false; }
  });

  /* ---------- Fotos das visitas (evolução) ---------- */
  let visitPhotoFor = null;

  /** Abre a câmara/galeria do telemóvel (tem de ser no próprio toque, por isso nada assíncrono antes). */
  function pickVisitPhoto(bookingId, onDone) {
    visitPhotoFor = { bookingId, onDone };
    const input = $('#visit-photo-file');
    input.value = '';
    input.click();
  }

  /** Reduz a foto no telemóvel (lado maior até 1600 px), para ser leve a enviar e a guardar. */
  function shrinkPhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Não foi possível ler a foto.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Não foi possível abrir essa imagem. Experimente outra (JPG ou PNG).'));
        img.onload = () => {
          const encode = (max, q) => {
            const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
            const c = document.createElement('canvas');
            c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
            c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
            return c.toDataURL('image/jpeg', q);
          };
          let out = encode(1600, 0.82);
          if (out.length > 1150000) out = encode(1280, 0.72);
          resolve(out);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /** Junta uma ou várias fotos escolhidas de uma vez à visita (uma a uma, pela ordem escolhida). */
  async function uploadVisitPhoto(fileList) {
    const target = visitPhotoFor;
    visitPhotoFor = null;
    const files = Array.from(fileList || []);
    if (!files.length || !target) return;
    if (files.some((f) => !/^image\//.test(f.type))) { toast('Escolha só imagens (fotos).', true); return; }
    if (files.some((f) => f.size > 25 * 1024 * 1024)) { toast('Uma das fotos é demasiado grande (máx. 25 MB).', true); return; }
    let photos = null;
    let saved = 0;
    try {
      for (const file of files) {
        toast(files.length > 1 ? `A guardar a foto ${saved + 1} de ${files.length}…` : 'A guardar a foto…');
        const image = await shrinkPhoto(file);
        ({ photos } = await api(`/api/admin/bookings/${target.bookingId}/photos`, { method: 'POST', body: { image } }));
        saved++;
      }
      target.onDone(photos, saved);
    } catch (e) {
      if (photos) target.onDone(photos, saved, true); // as que já ficaram guardadas aparecem na mesma
      toast(saved ? `${saved} de ${files.length} fotos guardadas. ${e.message}` : e.message, true);
    }
  }

  /** Fotos de uma visita no histórico: miniaturas (tocar para ver em grande) e "+ Foto". */
  function visitPhotosBox(h) {
    const box = el('span', { class: 'cl-vphotos' });
    const render = () => {
      box.replaceChildren(
        ...(h.photos || []).map((p) => el('span', { class: 'cl-vphoto' },
          el('button', { type: 'button', class: 'cl-vphoto-img', 'aria-label': `Ver foto de ${h.dateLabel}`, onclick: () => viewPhoto(p.url) }, el('img', { src: p.url, alt: '', loading: 'lazy', decoding: 'async' })),
          el('button', { type: 'button', class: 'ga-del', 'aria-label': 'Apagar foto', onclick: () => removeVisitPhoto(h, p, render) }, '×'))),
        el('button', { type: 'button', class: 'link-btn cl-vphoto-add', onclick: () => pickVisitPhoto(h.id, (photos, n, failed) => { h.photos = photos; render(); renderEvolution(); if (!failed) toast(n > 1 ? `${n} fotos guardadas.` : 'Foto guardada.'); }) }, '+ Foto'));
    };
    render();
    return box;
  }

  async function removeVisitPhoto(h, p, render) {
    const ok = await askConfirm({ title: 'Apagar esta foto?', text: 'Sai do histórico da cliente. Não dá para desfazer.', ok: 'Apagar' });
    if (!ok) return;
    try {
      const { photos } = await api(`/api/admin/photos/${p.id}`, { method: 'DELETE' });
      h.photos = photos;
      render();
      renderEvolution();
      toast('Foto apagada.');
    } catch (e) { toast(e.message, true); }
  }

  /** Faixa "Evolução": todas as fotos da cliente, da mais antiga para a mais recente. */
  function renderEvolution() {
    const all = (adm.clientHistory || []).slice().reverse()
      .flatMap((h) => (h.photos || []).map((p) => ({ ...p, label: h.dateLabel, service: h.serviceName })));
    // Visitas com fotos (da mais antiga para a mais recente), para o comparador
    const visits = (adm.clientHistory || []).slice().reverse().filter((h) => (h.photos || []).length)
      .map((h) => ({ label: h.dateLabel, service: h.serviceName, photos: h.photos }));
    $('#cl-evolution').hidden = !all.length;
    $('#cl-evo').replaceChildren(...all.map((p) => el('button', { type: 'button', class: 'cl-evo-item', onclick: () => viewPhoto(p.url), 'aria-label': `Foto de ${p.label}, ${p.service}` },
      el('img', { src: p.url, alt: '', loading: 'lazy', decoding: 'async' }),
      el('span', { class: 'cl-evo-date' }, p.label), el('span', { class: 'cl-evo-svc' }, p.service))));
    if (all.length) $('#cl-evo').scrollLeft = $('#cl-evo').scrollWidth; // a mais recente à vista
    $('#cl-compare').hidden = all.length < 2;
    $('#cl-compare').onclick = () => openCompare(visits);
  }

  /**
   * Comparador: duas fotos (de duas datas) no mesmo retângulo, com uma linha que se desliza para as comparar.
   * Escolhe-se a visita; se tiver mais do que uma foto, escolhe-se também a foto (senão fica logo a única).
   */
  function openCompare(visits) {
    const opt = (v, i) => el('option', { value: i }, `${v.label} · ${v.service}${v.photos.length > 1 ? ` (${v.photos.length} fotos)` : ''}`);
    const a = $('#cmp-a'), b = $('#cmp-b');
    a.replaceChildren(...visits.map(opt));
    b.replaceChildren(...visits.map(opt));
    a.value = '0';
    b.value = String(visits.length - 1);
    // Foto escolhida em cada lado (índice dentro da visita): "antes" começa pela primeira, "depois" pela última
    const pick = { a: 0, b: visits[visits.length - 1].photos.length - 1 };
    const frame = $('#cmp-frame');
    let pos = 50;
    const setPos = (v) => {
      pos = Math.max(0, Math.min(100, v));
      $('#cmp-img-a').style.clipPath = `inset(0 ${100 - pos}% 0 0)`;
      $('#cmp-line').style.left = `${pos}%`;
      frame.setAttribute('aria-valuenow', String(Math.round(pos)));
    };
    const show = () => {
      const va = visits[Number(a.value)], vb = visits[Number(b.value)];
      const pa = va.photos[pick.a], pb = vb.photos[pick.b];
      $('#cmp-img-a').src = pa.url; $('#cmp-img-b').src = pb.url;
      $('#cmp-tag-a').textContent = `Antes · ${va.label}${va.photos.length > 1 ? ` · foto ${pick.a + 1}` : ''}`;
      $('#cmp-tag-b').textContent = `Depois · ${vb.label}${vb.photos.length > 1 ? ` · foto ${pick.b + 1}` : ''}`;
      // Miniaturas só quando a visita tem mais do que uma foto
      for (const [side, v] of [['a', va], ['b', vb]]) {
        const box = $(`#cmp-thumbs-${side}`);
        box.hidden = v.photos.length < 2;
        box.replaceChildren(...(v.photos.length < 2 ? [] : v.photos.map((p, i) => el('button', {
          type: 'button', class: 'cmp-thumb', 'aria-pressed': String(pick[side] === i), 'aria-label': `Foto ${i + 1} de ${v.photos.length}`,
          onclick: () => { pick[side] = i; show(); },
        }, el('img', { src: p.url, alt: '', decoding: 'async' })))));
      }
    };
    const changeVisit = (side) => () => { const v = visits[Number($(`#cmp-${side}`).value)]; pick[side] = side === 'a' ? 0 : v.photos.length - 1; show(); };
    const fromEvent = (ev) => { const r = frame.getBoundingClientRect(); setPos(((ev.clientX - r.left) / r.width) * 100); };
    frame.onpointerdown = (ev) => { frame.setPointerCapture(ev.pointerId); fromEvent(ev); frame.classList.add('dragging'); };
    frame.onpointermove = (ev) => { if (frame.hasPointerCapture(ev.pointerId)) fromEvent(ev); };
    frame.onpointerup = frame.onpointercancel = (ev) => { if (frame.hasPointerCapture(ev.pointerId)) frame.releasePointerCapture(ev.pointerId); frame.classList.remove('dragging'); };
    frame.onkeydown = (ev) => {
      const step = ev.shiftKey ? 20 : 5;
      if (ev.key === 'ArrowLeft') { setPos(pos - step); ev.preventDefault(); } else if (ev.key === 'ArrowRight') { setPos(pos + step); ev.preventDefault(); }
    };
    a.onchange = changeVisit('a');
    b.onchange = changeVisit('b');
    setPos(50);
    show();
    $('#compare-dialog').showModal();
  }

  /* ---------- Stock de produtos ---------- */
  let stockData = { products: [], summary: { count: 0, low: 0, valueCents: 0, valueLabel: '' } };
  let stockMoveFor = null;
  let productEditing = null;

  async function loadStock() {
    try {
      stockData = await api('/api/admin/stock');
      renderStock();
    } catch (e) { $('#stock-list').replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  }

  function renderStock() {
    const { products, summary } = stockData;
    const stat = (n, label, cls = '') => el('div', { class: `cl-stat ${cls}` }, el('strong', {}, String(n)), el('span', {}, label));
    $('#stock-summary').className = 'cl-stats stock-summary';
    $('#stock-summary').replaceChildren(...[
      stat(summary.count, summary.count === 1 ? 'produto' : 'produtos'),
      stat(summary.low, 'a acabar', summary.low ? 'stock-warn' : ''),
      summary.valueCents ? stat(summary.valueLabel, 'em stock') : null].filter(Boolean));
    const q = $('#stock-q').value.trim().toLowerCase();
    // O que está a acabar primeiro, depois por ordem alfabética (a do servidor)
    const shown = products.filter((p) => !q || p.name.toLowerCase().includes(q)).sort((a, b) => (b.low - a.low) || (b.out - a.out));
    $('#stock-list').replaceChildren(...(shown.length ? shown.map(stockItem)
      : [el('p', { class: 'empty' }, el('strong', {}, products.length ? 'Nenhum produto com esse nome' : 'Ainda sem produtos'),
        products.length ? 'Experimente outra pesquisa.' : (isOwner() ? 'Toque em "Novo produto" para começar.' : 'Peça à dona para acrescentar os produtos.'))]));
  }

  function stockItem(p) {
    const detail = [p.minQuantity ? `avisa aos ${p.minQuantity}` : null, p.costLabel ? `${p.costLabel} cada` : null].filter(Boolean).join(' · ');
    return el('article', { class: `stock-item${p.out ? ' out' : p.low ? ' low' : ''}` },
      el('div', { class: 'si-top' },
        el('div', { class: 'si-name' },
          el('strong', {}, p.name),
          el('span', { class: 'muted small' }, detail || 'Sem aviso definido'),
          p.out ? el('span', { class: 'badge badge-warn' }, 'acabou') : p.low ? el('span', { class: 'badge badge-pending' }, 'a acabar') : null),
        el('div', { class: 'si-qty' }, el('strong', {}, String(p.quantity)), el('span', {}, p.unit))),
      el('div', { class: 'si-actions' },
        el('span', { class: 'si-btns' },
          el('button', { type: 'button', class: 'btn btn-small btn-ghost si-step', disabled: p.quantity <= 0, 'aria-label': `Usei 1 de ${p.name}`, onclick: (ev) => quickStock(p, 'uso', ev.currentTarget) }, '− 1'),
          el('button', { type: 'button', class: 'btn btn-small btn-ghost si-step', 'aria-label': `Chegou 1 de ${p.name}`, onclick: (ev) => quickStock(p, 'entrada', ev.currentTarget) }, '+ 1'),
          el('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => openStockMove(p) }, 'Registar')),
        el('span', { class: 'si-links' },
          el('button', { type: 'button', class: 'link-btn', onclick: () => openStockHist(p) }, 'Histórico'),
          el('button', { type: 'button', class: 'link-btn owner-only', onclick: () => openProduct(p) }, 'Editar'))));
  }

  /** "− 1" e "+ 1": o mais rápido, com a mão ainda na tinta. */
  async function quickStock(p, kind, btn) {
    btn.disabled = true;
    try {
      const { product } = await api(`/api/admin/stock/products/${p.id}/moves`, { method: 'POST', body: { kind, quantity: 1 } });
      toast(product.low && !p.low ? `${product.name}: restam ${product.quantity} ${product.unit}. Está a acabar!` : `${product.name}: ${product.quantity} ${product.unit}`, product.low && !p.low);
      await loadStock();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  }

  const STOCK_QTY_LABELS = { uso: ['Quantidade usada', '1'], entrada: ['Quantidade que chegou', '1'], venda: ['Quantidade vendida', '1'], ajuste: ['Quantidade contada (o total que há)', '0'] };

  function openStockMove(p) {
    stockMoveFor = p;
    const f = $('#stockmove-form');
    f.reset();
    $('#stockmove-error').textContent = '';
    $('#stockmove-title').textContent = p.name;
    $('#stockmove-who').textContent = `Agora há ${p.quantity} ${p.unit}.`;
    syncStockKind();
    $('#stockmove-dialog').showModal();
    $('#sm-qty').focus();
  }

  function syncStockKind() {
    const kind = $('#stockmove-form').elements.kind.value;
    const [label, ph] = STOCK_QTY_LABELS[kind];
    $('#sm-qty-label').textContent = label;
    $('#sm-qty').placeholder = ph;
  }

  async function submitStockMove(ev) {
    ev.preventDefault();
    const f = ev.currentTarget;
    $('#stockmove-error').textContent = '';
    const p = stockMoveFor;
    try {
      const { product } = await api(`/api/admin/stock/products/${p.id}/moves`, { method: 'POST', body: { kind: f.elements.kind.value, quantity: f.elements.quantity.value.trim(), note: f.elements.note.value } });
      $('#stockmove-dialog').close();
      toast(product.low && !p.low ? `${product.name}: restam ${product.quantity} ${product.unit}. Está a acabar!` : `Registado: ${product.name} (${product.quantity} ${product.unit}).`, product.low && !p.low);
      await loadStock();
    } catch (e) { $('#stockmove-error').textContent = e.message; }
  }

  const stockWhen = (iso) => new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

  async function openStockHist(p) {
    $('#stockhist-who').textContent = `${p.name} · agora ${p.quantity} ${p.unit}`;
    $('#stockhist-list').replaceChildren(el('li', { class: 'muted small' }, 'A carregar…'));
    $('#stockhist-dialog').showModal();
    try {
      const { moves } = await api(`/api/admin/stock/products/${p.id}/moves`);
      $('#stockhist-list').replaceChildren(...(moves.length ? moves.map((m) => el('li', { class: `sh-${m.kind}` },
        el('span', { class: 'sh-when' }, stockWhen(m.at)),
        el('span', { class: 'sh-main' }, el('strong', {}, `${m.kindLabel} ${m.kind === 'ajuste' ? `(total ${m.quantityAfter})` : Math.abs(m.delta)}`),
          el('span', { class: 'muted small' }, [m.by, m.note].filter(Boolean).join(' · ') || null)),
        el('span', { class: `sh-delta ${m.delta < 0 ? 'neg' : 'pos'}` }, `${m.delta > 0 ? '+' : ''}${m.delta}`))) : [el('li', { class: 'muted small' }, 'Ainda sem movimentos.')]));
    } catch (e) { $('#stockhist-list').replaceChildren(el('li', { class: 'form-error' }, e.message)); }
  }

  /* ---------- Produtos usados em cada visita (ficha da cliente) ---------- */
  let visitProductFor = null;

  /** A visita já começou (ou acabou): só então faz sentido juntar fotos e produtos usados. */
  function visitStarted(h) { return h.state === 'done' || (h.state === 'upcoming' && `${h.date}T${h.time}` <= nowLocal()); }

  function productsBox(h) {
    const box = el('span', { class: 'cl-vprods' });
    const render = () => {
      box.replaceChildren(
        ...(h.products || []).map((p) => el('span', { class: 'cl-vprod' }, `${p.name} · ${p.quantity} ${p.unit}`,
          el('button', { type: 'button', class: 'cl-vprod-x', 'aria-label': `Desfazer o uso de ${p.name}`, onclick: () => removeVisitProduct(h, p, render) }, '×'))),
        el('button', { type: 'button', class: 'link-btn cl-vprod-add', onclick: () => openVisitProduct(h, (products) => { h.products = products; render(); }) }, '+ Produto'));
    };
    render();
    return box;
  }

  async function openVisitProduct(h, onDone) {
    visitProductFor = { h, onDone };
    $('#vp-error').textContent = '';
    $('#vp-qty').value = '1';
    $('#vp-who').textContent = `${h.serviceName} · ${h.dateLabel}`;
    $('#vp-product').replaceChildren(el('option', { value: '' }, 'A carregar…'));
    $('#visit-product-dialog').showModal();
    try {
      const { products } = await api('/api/admin/stock');
      $('#vp-product').replaceChildren(...(products.length
        ? products.map((p) => el('option', { value: p.id }, `${p.name} (há ${p.quantity} ${p.unit})`))
        : [el('option', { value: '' }, 'Ainda sem produtos no stock')]));
    } catch (e) { $('#vp-error').textContent = e.message; }
  }

  async function submitVisitProduct(ev) {
    ev.preventDefault();
    const t = visitProductFor;
    $('#vp-error').textContent = '';
    try {
      const { product, products } = await api(`/api/admin/bookings/${t.h.id}/products`, { method: 'POST', body: { productId: $('#vp-product').value, quantity: $('#vp-qty').value.trim() } });
      $('#visit-product-dialog').close();
      t.onDone(products);
      toast(product.low ? `${product.name}: restam ${product.quantity} ${product.unit}. Está a acabar!` : `Registado. ${product.name}: ficam ${product.quantity} ${product.unit}.`, product.low);
    } catch (e) { $('#vp-error').textContent = e.message; }
  }

  async function removeVisitProduct(h, p, render) {
    const ok = await askConfirm({ title: `Desfazer o uso de ${p.name}?`, text: 'A quantidade volta ao stock.', ok: 'Desfazer' });
    if (!ok) return;
    try {
      const { products } = await api(`/api/admin/bookings/${h.id}/products/${p.id}`, { method: 'DELETE' });
      h.products = products;
      render();
      toast('Uso desfeito: a quantidade voltou ao stock.');
    } catch (e) { toast(e.message, true); }
  }

  function openProduct(p) {
    productEditing = p || null;
    const f = $('#product-form');
    f.reset();
    $('#product-error').textContent = '';
    $('#product-title').textContent = p ? 'Editar produto' : 'Novo produto';
    $('#pr-qty-row').hidden = Boolean(p);
    $('#product-delete').hidden = !p;
    if (p) {
      f.elements.name.value = p.name; f.elements.unit.value = p.unit; f.elements.minQuantity.value = p.minQuantity || '';
      f.elements.cost.value = p.costCents != null ? euros(p.costCents) : '';
    }
    $('#product-dialog').showModal();
    $('#pr-name').focus();
  }

  async function submitProduct(ev) {
    ev.preventDefault();
    const f = ev.currentTarget;
    $('#product-error').textContent = '';
    const body = { name: f.elements.name.value, unit: f.elements.unit.value, minQuantity: f.elements.minQuantity.value.trim(), cost: f.elements.cost.value.trim() };
    try {
      if (productEditing) await api(`/api/admin/stock/products/${productEditing.id}`, { method: 'PUT', body });
      else await api('/api/admin/stock/products', { method: 'POST', body: { ...body, quantity: f.elements.quantity.value.trim() } });
      $('#product-dialog').close();
      toast('Produto guardado.');
      await loadStock();
    } catch (e) { $('#product-error').textContent = e.message; }
  }

  async function deleteProduct() {
    const p = productEditing;
    if (!p) return;
    const ok = await askConfirm({ title: `Apagar "${p.name}"?`, text: 'Sai da lista. O histórico dos movimentos fica guardado.', ok: 'Apagar' });
    if (!ok) return;
    try {
      await api(`/api/admin/stock/products/${p.id}`, { method: 'DELETE' });
      $('#product-dialog').close();
      toast('Produto apagado.');
      await loadStock();
    } catch (e) { $('#product-error').textContent = e.message; }
  }

  /** Nota de uma visita no histórico (o que se fez): mostra o texto e deixa editar no próprio sítio. */
  function visitNote(h) {
    const box = el('span', { class: 'cl-vnote' });
    const show = () => {
      // (replaceChildren escreve o texto "null" se receber null: só se passam nós a sério)
      box.replaceChildren(...[
        h.notes ? el('span', { class: 'cl-vnote-text' }, h.notes) : null,
        el('button', { type: 'button', class: 'link-btn cl-vnote-btn', onclick: edit }, h.notes ? 'Editar nota' : '+ Nota da visita')].filter(Boolean));
    };
    const edit = () => {
      const ta = el('textarea', { rows: 2, maxlength: 500, 'aria-label': 'Nota da visita', placeholder: 'Ex.: raiz 6.3 + 20 vol, 35 min; brushing' });
      ta.value = h.notes || '';
      const save = async (ev) => {
        const btn = ev.currentTarget; btn.disabled = true;
        try {
          const r = await api(`/api/admin/bookings/${h.id}/visit-note`, { method: 'PUT', body: { notes: ta.value } });
          h.notes = r.notes || null;
          toast('Nota guardada.');
          show();
        } catch (e) { toast(e.message, true); btn.disabled = false; }
      };
      box.replaceChildren(ta, el('span', { class: 'cl-vnote-actions' },
        el('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: save }, 'Guardar'),
        el('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: show }, 'Cancelar')));
      ta.focus();
    };
    show();
    return box;
  }

  // As caixas da ficha crescem até caber o texto todo (o histórico de cores lê-se sem scroll lá dentro)
  const CL_NOTE_FIELDS = ['#cl-allergies', '#cl-formula', '#cl-notes'];
  function fitTextarea(t) {
    if (!t.offsetParent) return;
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight + 2}px`;
  }
  function fitClientNotes() { CL_NOTE_FIELDS.forEach((sel) => fitTextarea($(sel))); }

  async function saveClientNotes(ev) {
    ev.preventDefault();
    try {
      const body = { allergies: $('#cl-allergies').value, formula: $('#cl-formula').value, notes: $('#cl-notes').value };
      await api(`/api/admin/clients/${encodeURIComponent(adm.clientKey)}/notes`, { method: 'PUT', body });
      toast('Ficha guardada.');
      $('#cl-notes-meta').textContent = 'Atualizada agora';
      $('#cl-alert').hidden = !body.allergies.trim();
      $('#cl-alert').textContent = body.allergies.trim() ? `⚠ ${body.allergies.trim()}` : '';
    } catch (e) { toast(e.message, true); }
  }

  /* ---------- Vales de oferta ---------- */
  async function loadVouchers() {
    $$('#cl-seg .seg-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === 'vouchers')));
    $('#clients-list-view').hidden = true;
    $('#client-view').hidden = true;
    $('#vouchers-view').hidden = false;
    const box = $('#vo-list');
    try {
      const { vouchers } = await api('/api/admin/vouchers');
      box.replaceChildren(...(vouchers.length ? vouchers.map(voucherRow) : [el('div', { class: 'empty' }, el('strong', {}, 'Ainda sem vales'), 'Crie o primeiro acima.')]));
    } catch (e) { box.replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  }

  function voucherRow(v) {
    return el('article', { class: `card vo-item vo-${v.status}` },
      el('div', { class: 'vo-head' }, el('strong', { class: 'vo-code' }, v.code), el('span', { class: `badge ${v.status === 'active' ? 'badge-paid' : 'badge-warn'}` }, v.statusLabel)),
      el('p', { class: 'vo-value' }, v.balanceCents < v.valueCents && v.status === 'active' ? `${v.balanceLabel} de ${v.valueLabel}` : v.valueLabel),
      el('p', { class: 'muted small' }, [v.recipient && `Para ${v.recipient}`, v.buyer && `de ${v.buyer}`, `válido até ${v.expiresLabel}`].filter(Boolean).join(' · ')),
      v.notes ? el('p', { class: 'muted small' }, `Notas: ${v.notes}`) : null,
      el('div', { class: 'bk-actions' },
        el('a', { class: 'btn btn-small btn-primary', href: v.path, target: '_blank', rel: 'noopener' }, 'Ver / imprimir'),
        el('a', { class: 'btn btn-small btn-ghost', href: v.whatsapp, target: '_blank', rel: 'noopener noreferrer' }, 'Enviar por WhatsApp'),
        isOwner() && v.status === 'active' ? el('button', { type: 'button', class: 'btn btn-small btn-danger', onclick: () => voidVoucherUi(v) }, 'Anular') : null));
  }

  async function createVoucherUi(ev) {
    ev.preventDefault();
    const form = ev.currentTarget;
    const f = form.elements;
    $('#voucher-error').textContent = '';
    try {
      const { voucher } = await api('/api/admin/vouchers', { method: 'POST', body: { amount: f.amount.value, recipient: f.recipient.value, buyer: f.buyer.value, notes: f.notes.value } });
      form.reset();
      toast(`Vale ${voucher.code} criado (${voucher.valueLabel}).`);
      loadVouchers();
    } catch (e) { $('#voucher-error').textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
  }

  async function voidVoucherUi(v) {
    const ok = await askConfirm({ title: `Anular o vale ${v.code}?`, text: 'Deixa de poder ser usado. Não se pode desfazer.', ok: 'Anular vale' });
    if (!ok) return;
    try { await api(`/api/admin/vouchers/${v.id}/void`, { method: 'POST' }); toast('Vale anulado.'); loadVouchers(); } catch (e) { toast(e.message, true); }
  }

  /* ---------- Página, fidelização e vales (definições) ---------- */
  /** Plano com extras (página de apresentação, galeria, fidelização, vales) ou básico. */
  function hasExtrasPlan() { return Boolean(state.config && state.config.features && state.config.features.plan === 'extras'); }
  function applyPlan() {
    const extras = hasExtrasPlan();
    document.body.classList.toggle('plan-has-extras', extras);
    $('#ex-menu-title').textContent = extras ? 'Página, fidelização e vales' : 'Marcação online';
    PANEL_TITLES.extras = extras ? 'Página, fidelização e vales' : 'Marcação online';
    $('#panel-extras').setAttribute('aria-label', PANEL_TITLES.extras);
    $('#ex-menu-sub').textContent = extras ? 'Página de apresentação, galeria, cartão de fidelização, vales e vários serviços' : 'Vários serviços e escolha da cabeleireira';
  }

  async function loadExtras() {
    applyPlan();
    $('#extras-error').textContent = '';
    try {
      const r = await api('/api/admin/extras');
      const s = r.settings;
      $('#ex-landing').checked = s.landing;
      $('#ex-about').value = s.about || '';
      $('#ex-loyalty').checked = s.loyalty;
      $('#ex-every').replaceChildren(...r.options.loyaltyEvery.map((n) => el('option', { value: n }, `O ${n}.º corte é grátis`)));
      $('#ex-every').value = String(s.loyaltyEvery);
      $('#ex-vouchers').checked = s.vouchers;
      $('#ex-months').replaceChildren(...r.options.voucherMonths.map((n) => el('option', { value: n }, n === 12 ? '1 ano' : n === 24 ? '2 anos' : `${n} meses`)));
      $('#ex-months').value = String(s.voucherMonths);
      $('#ex-multi').checked = s.multiService;
      $('#ex-barber').checked = s.chooseBarber;
      $('#ex-shared').checked = s.sharedTeam;
      $('#ex-prices').checked = s.showPrices;
      $('#ex-ficha').checked = s.fichaFirstBooking;
      syncExtras();
      renderGalleryAdmin(r.gallery);
    } catch (e) { $('#extras-error').textContent = e.message; }
  }

  function syncExtras() {
    $('.ex-landing-opts').hidden = !$('#ex-landing').checked;
    $('.ex-loyalty-opts').hidden = !$('#ex-loyalty').checked;
    $('.ex-voucher-opts').hidden = !$('#ex-vouchers').checked;
  }

  async function submitExtras(ev) {
    ev.preventDefault();
    $('#extras-error').textContent = '';
    try {
      // No plano básico só se guarda a opção dos vários serviços (o resto não faz parte do plano)
      await api('/api/admin/extras', { method: 'PUT', body: hasExtrasPlan() ? {
        landing: $('#ex-landing').checked, about: $('#ex-about').value, loyalty: $('#ex-loyalty').checked, loyaltyEvery: Number($('#ex-every').value),
        vouchers: $('#ex-vouchers').checked, voucherMonths: Number($('#ex-months').value), multiService: $('#ex-multi').checked, chooseBarber: $('#ex-barber').checked, showPrices: $('#ex-prices').checked, fichaFirstBooking: $('#ex-ficha').checked,
      } : { multiService: $('#ex-multi').checked, chooseBarber: $('#ex-barber').checked, showPrices: $('#ex-prices').checked, fichaFirstBooking: $('#ex-ficha').checked } });
      state.config = await api('/api/config'); // o que está ligado muda logo na gestão
      toast('Guardado.');
    } catch (e) { $('#extras-error').textContent = e.message; }
  }

  function renderGalleryAdmin(gallery) {
    $('#ga-grid').replaceChildren(...(gallery.length ? gallery.map((g) => el('div', { class: 'ga-item' },
      el('img', { src: g.url, alt: '', loading: 'lazy' }),
      el('button', { type: 'button', class: 'ga-del', 'aria-label': 'Apagar foto', onclick: () => removeGalleryPhoto(g) }, '×'))) : [el('p', { class: 'muted small' }, 'Ainda sem fotos.')]));
  }

  function pickGalleryPhoto() {
    crop.mode = 'gallery';
    crop.barber = null;
    const input = $('#photo-file');
    input.value = '';
    input.click();
  }

  async function removeGalleryPhoto(g) {
    const ok = await askConfirm({ title: 'Apagar esta foto da galeria?', text: 'Deixa de aparecer na página de apresentação.', ok: 'Apagar' });
    if (!ok) return;
    try { const { gallery } = await api(`/api/admin/gallery/${g.id}`, { method: 'DELETE' }); renderGalleryAdmin(gallery); toast('Foto apagada.'); } catch (e) { toast(e.message, true); }
  }

  /* ---------- Relatórios ---------- */
  function periodRange(p) {
    const today = state.config.today;
    const [y, m] = parts(today);
    if (p === 'today') return [today, today];
    if (p === 'week') return [mondayOf(today), addDays(mondayOf(today), 6)];
    if (p === 'lastmonth') { const first = shiftMonthOf(today, -1); return [first, addDays(shiftMonthOf(today, 0), -1)]; }
    if (p === 'year') return [toStr(y, 1, 1), toStr(y, 12, 31)];
    return [toStr(y, m, 1), toStr(y, m, daysInMonth(y, m))];
  }

  async function loadReports({ period = null } = {}) {
    if (period || !$('#rp-from').value) {
      const p = period || 'month';
      const [a, b] = periodRange(p);
      $('#rp-from').value = a; $('#rp-to').value = b;
      $$('.rp-periods .seg-btn').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.period === p)));
    }
    if (isOwner()) {
      try { await ensureAdminBarbers(); } catch { /* sem filtro */ }
      const sel = $('#rp-barber');
      const prev = sel.value;
      sel.replaceChildren(el('option', { value: '' }, 'Todas as cabeleireiras'), ...adm.barbers.map((b) => el('option', { value: b.id }, b.name)));
      sel.value = prev;
    }
    const from = $('#rp-from').value;
    const to = $('#rp-to').value;
    const q = `from=${from}&to=${to}${isOwner() && $('#rp-barber').value ? `&barberId=${$('#rp-barber').value}` : ''}`;
    $('#rp-export').href = `/api/admin/reports/export.csv?${q}`;
    const box = $('#rp-body');
    box.replaceChildren(el('p', { class: 'muted loading' }, 'A calcular…'));
    try {
      const { report: r } = await api(`/api/admin/reports?${q}`);
      const t = r.total;
      const kpi = (value, label, sub) => el('div', { class: 'kpi' }, el('strong', {}, value), el('span', {}, label), sub ? el('small', {}, sub) : null);
      // `stack`: em ecrãs estreitos cada linha vira um bloco (nome em cima, um valor por linha); as outras tabelas deslizam dentro do cartão
      const table = (head, rows, { stack = false } = {}) => el('div', { class: 'rp-scroll' }, el('table', { class: `rp-table${stack ? ' rp-stack' : ''}` }, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))),
        el('tbody', {}, ...rows.map((cells) => el('tr', {}, ...cells.map((c, i) => el('td', { 'data-label': head[i] }, c)))))));
      box.replaceChildren(...[
        el('div', { class: 'kpis' },
          kpi(t.revenueLabel, 'faturação', `${t.done} marcaç${t.done === 1 ? 'ão concluída' : 'ões concluídas'}`),
          kpi(t.receivedLabel, 'recebido', t.unpaid ? `${t.unpaid} por cobrar` : 'tudo cobrado'),
          kpi(t.tipsLabel, 'gorjetas'),
          kpi(`${t.noShowRate} %`, 'faltas', `${t.noShows} falta${t.noShows === 1 ? '' : 's'} · ${t.cancelled} cancelada${t.cancelled === 1 ? '' : 's'}`)),
        r.byBarber.length && !shared() ? el('div', { class: 'card rp-card' }, el('h3', {}, 'Por cabeleireira'),
          table(['Cabeleireira', 'Concl.', 'Faltas', 'Faturação', 'Gorjetas', 'Comissão'],
            r.byBarber.map((b) => [b.name, b.done, b.noShows, b.revenueLabel, b.tipsLabel, b.commissionPct ? `${b.commissionLabel} (${b.commissionPct} %)` : '—']), { stack: true })) : null,
        r.byMethod.length ? el('div', { class: 'card rp-card' }, el('h3', {}, 'Caixa por método'),
          table(['Método', 'Pagamentos', 'Total (com gorjetas)'], r.byMethod.map((m) => [m.label, m.count, m.centsLabel]))) : null,
        r.topServices.length ? el('div', { class: 'card rp-card' }, el('h3', {}, 'Serviços mais vendidos'),
          table(['Serviço', 'Vezes', 'Faturação'], r.topServices.map((s) => [s.name, s.count, s.revenueLabel]))) : null,
        !t.done && !t.noShows ? el('div', { class: 'empty' }, el('strong', {}, 'Sem marcações concluídas neste período'), t.upcoming ? `${t.upcoming} marcaç${t.upcoming === 1 ? 'ão' : 'ões'} ainda por acontecer.` : '') : null].filter(Boolean));
    } catch (e) { box.replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  }

  /* ---------- Pedidos do site: aceitar ou recusar ---------- */

  /**
   * Aceitar abre logo o WhatsApp com a confirmação. Recusar pede um segundo toque ("Confirmar
   * recusa") e só então abre o WhatsApp com a mensagem de recusa e liberta o horário.
   */
  async function decideBooking(b, action, ev) {
    const btn = ev.currentTarget;
    // Sem telemóvel, ou o pedido choca com a agenda (pergunta primeiro): só regista, sem abrir o WhatsApp
    const conflict = action === 'accept' && b.warnings && b.warnings.length;
    // Recusar nunca abre o WhatsApp sozinho: depois de recusar, pergunta-se (ver askWhatsApp).
    // Com o WhatsApp automático ligado a confirmação já sai sozinha: não abrir o WhatsApp (seria repetida)
    if (!b.whatsapp || !manualWa() || feature('autoWhatsapp') || conflict || action === 'decline') ev.preventDefault();
    if (conflict && !(await askConfirm({ title: 'Aceitar mesmo assim?', text: b.warnings.join(' '), ok: 'Aceitar', danger: false }))) return;
    if (action === 'decline' && !btn.dataset.armed) {
      ev.preventDefault();
      btn.dataset.armed = '1';
      btn.textContent = 'Confirmar recusa';
      btn.className = 'btn btn-small btn-danger-solid';
      const onOutside = (e) => { if (!btn.contains(e.target)) disarm(); };
      const disarm = () => {
        clearTimeout(btn._disarm);
        document.removeEventListener('pointerdown', onOutside, true);
        delete btn.dataset.armed;
        btn.textContent = 'Recusar';
        btn.className = 'btn btn-small btn-danger';
      };
      btn._disarm = setTimeout(disarm, 4000);
      btn._stopListening = () => document.removeEventListener('pointerdown', onOutside, true);
      document.addEventListener('pointerdown', onOutside, true);
      return;
    }
    if (btn._disarm) { clearTimeout(btn._disarm); btn._stopListening(); }
    if (btn.dataset.busy) { ev.preventDefault(); return; }
    btn.dataset.busy = '1';
    try {
      try {
        await api(`/api/admin/bookings/${b.id}/${action}`, { method: 'POST', body: conflict ? { force: true } : undefined });
      } catch (e) {
        // A agenda mudou entretanto e o pedido choca com outra marcação: pergunta antes de aceitar
        if (!(e.status === 409 && e.data && e.data.canForce)) throw e;
        if (!(await askConfirm({ title: 'Aceitar mesmo assim?', text: e.data.warnings.join(' '), ok: 'Aceitar', danger: false }))) { delete btn.dataset.busy; return; }
        await api(`/api/admin/bookings/${b.id}/accept`, { method: 'POST', body: { force: true } });
      }
      closeBookingDialog();
      if (action === 'accept') toast(`Marcação de ${b.customerName} aceite. A cliente recebe a confirmação por ${feature('autoWhatsapp') ? 'WhatsApp' : 'email'}.`);
      else if (b.ended) toast(`Pedido de ${b.customerName} arquivado. Como já tinha passado, a cliente não é avisada.`);
      else {
        toast(`Pedido de ${b.customerName} recusado. A cliente recebe ${feature('autoWhatsapp') ? 'uma mensagem de WhatsApp' : 'um email'} a avisar.`);
        if (b.whatsapp && manualWa() && !feature('autoWhatsapp')) await askWhatsApp({ text: `Quer também mandar mensagem à ${b.customerName.split(' ')[0]} a dizer que não há vaga?`, href: b.whatsapp.decline, smsHref: b.whatsapp.sms });
      }
    } catch (e) { toast(e.message, true); }
    // Pequena espera para o WhatsApp abrir antes de a agenda mudar
    setTimeout(() => loadAgenda({ silent: true }), 600);
  }

  /** Lista "Pedidos por aceitar" no topo da Agenda. */
  async function loadApprovals() {
    const card = $('#approval-card');
    try {
      const { enabled, pending, stale = [] } = await api('/api/admin/approvals');
      adm.approval = Boolean(enabled);
      // Pedidos que ainda estejam por aceitar aparecem sempre (mesmo que a opção tenha sido desligada)
      card.hidden = pending.length === 0 && stale.length === 0;
      $('#approval-count').textContent = pending.length || '';
      // Os que já passaram sem resposta: só se podem recusar (arquivar)
      $('#approval-stale').hidden = stale.length === 0;
      $('#approval-stale-list').replaceChildren(...stale.map((b) => el('div', { class: 'approval-item' },
        el('p', { class: 'bk-dialog-date' }, fmtLong(b.date)), bookingCard(b))));
      $('#approval-list').replaceChildren(...pending.map((b) => el('div', { class: 'approval-item' },
        el('p', { class: 'bk-dialog-date' }, `${fmtLong(b.date)}${b.date === state.config.today ? ' (hoje)' : ''}`),
        bookingCard(b, adm.newIds.has(b.id)))));
    } catch { card.hidden = true; }
  }

  /** Interruptor "Aceitar marcações do site" nas Definições. */
  async function loadApprovalToggle() {
    try {
      const { enabled } = await api('/api/admin/approvals');
      $('#approval-toggle').checked = Boolean(enabled);
    } catch { /* mantém o estado atual */ }
  }

  async function toggleApproval() {
    const input = $('#approval-toggle');
    input.disabled = true;
    try {
      const { enabled } = await api('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: input.checked } });
      adm.approval = enabled;
      toast(enabled ? 'Modo de pedidos ligado: as clientes deixam de ver a agenda.' : 'Modo de pedidos desligado: as clientes veem as horas livres e marcam logo.');
    } catch (e) {
      input.checked = !input.checked;
      toast(e.message, true);
    } finally { input.disabled = false; }
  }

  /* ---------- Pedidos de avaliação por WhatsApp ---------- */

  /** Botão que abre o WhatsApp com o pedido de avaliação e marca a marcação como "pedida". */
  function reviewLink(b, { label } = {}) {
    const asked = b.reviewRequest === 'whatsapp';
    return el('a', {
      class: `btn btn-small ${asked ? 'btn-ghost' : 'btn-primary'}`,
      href: b.whatsapp.review, target: '_blank', rel: 'noopener noreferrer',
      onclick: () => { if (!asked) markReview(b.id, 'whatsapp'); },
    }, label || (asked ? 'Avaliação pedida ✓ · reenviar' : 'WhatsApp: pedir avaliação'));
  }

  async function markReview(id, kind) {
    try {
      await api(`/api/admin/bookings/${id}/review-request`, { method: 'POST', body: { kind } });
      if (kind === 'dismissed') toast('Retirado da lista.');
    } catch (e) { toast(e.message, true); }
    // Pequena espera para o WhatsApp abrir antes de a lista mudar
    setTimeout(() => { loadReviewRequests(); loadAgenda({ silent: true }); }, kind === 'whatsapp' ? 800 : 0);
  }

  /* ---------- Confirmações, lembretes e faltas (painel da dona) ---------- */
  async function loadMessagesPanel() {
    $('#messages-error').textContent = '';
    const msgs = api('/api/admin/messages');
    Promise.all([api('/api/admin/whatsapp-status'), msgs.catch(() => ({}))]).then(([w, m]) => {
      const box = $('#wa-status');
      const after = m.emailConfigured ? 'as mensagens seguem por email' : 'não sai mais WhatsApp até ao mês seguinte';
      box.hidden = !w.configured;
      if (w.configured) {
        const full = w.used >= w.limit;
        const near = !full && w.used >= Math.ceil(w.limit * 0.9);
        box.textContent = `WhatsApp automático ligado: ${w.used} de ${w.limit} mensagens este mês. ` + (full
          ? `O limite foi atingido: ${after}. Para continuar por WhatsApp, peça o upgrade do plano de mensagens.`
          : near ? 'Está perto do limite: se precisar de mais, peça o upgrade do plano de mensagens.'
            : `Ao chegar ao limite, ${after}.`);
      }
    }).catch(() => {});
    try {
      const r = await msgs;
      const s = r.settings;
      $('#msg-confirm').checked = s.confirmationEnabled;
      $('#msg-reminder').checked = s.reminderEnabled;
      $('#msg-reminder-hours').replaceChildren(...r.options.reminderHours.map((h) => el('option', { value: h }, h === 24 ? 'Na véspera (24 horas antes)' : h === 48 ? '2 dias antes' : `${h} horas antes`)));
      $('#msg-reminder-hours').value = String(s.reminderHours);
      $('#msg-change').replaceChildren(...r.options.clientChangeHours.map((h) => el('option', { value: h }, h === 0 ? 'Até à hora da marcação' : `Até ${h} hora${h === 1 ? '' : 's'} antes`)));
      $('#msg-change').value = String(s.clientChangeHours);
      $('#msg-noshow').replaceChildren(...r.options.noShowLimit.map((n) => el('option', { value: n }, n === 0 ? 'Não bloquear (só mostrar as faltas na agenda)' : `Bloquear marcações online depois de ${n} falta${n === 1 ? '' : 's'}`)));
      $('#msg-noshow').value = String(s.noShowLimit);
      $('.msg-reminder-opts').hidden = !s.reminderEnabled;
      // Sem email configurado no servidor, o salão não usa email: não se fala dele (confirmação e lembrete seguem por WhatsApp)
      const st = $('#msg-email-status');
      st.hidden = !r.emailConfigured;
      st.className = 'rv-status ok';
      st.textContent = 'Envio de email configurado.';
      $('#msg-confirm-title').textContent = r.emailConfigured ? 'Email de confirmação' : 'Mensagem de confirmação';
      $('#msg-reminder-title').textContent = r.emailConfigured ? 'Lembrete por email' : 'Lembrete';
      $('#msg-lede').textContent = r.emailConfigured
        ? 'Avisos automáticos à cliente (por WhatsApp, se estiver ligado, senão por email) e o que a cliente pode fazer sozinha. Menos faltas e menos telefonemas.'
        : 'Avisos automáticos à cliente por WhatsApp e o que a cliente pode fazer sozinha. Menos faltas e menos telefonemas.';
    } catch (e) { $('#messages-error').textContent = e.message; }
  }

  async function submitMessages(ev) {
    ev.preventDefault();
    $('#messages-error').textContent = '';
    try {
      await api('/api/admin/messages', { method: 'PUT', body: {
        confirmationEnabled: $('#msg-confirm').checked, reminderEnabled: $('#msg-reminder').checked,
        reminderHours: Number($('#msg-reminder-hours').value), clientChangeHours: Number($('#msg-change').value), noShowLimit: Number($('#msg-noshow').value),
      } });
      toast('Guardado.');
      loadMessagesPanel();
    } catch (e) { $('#messages-error').textContent = e.message; }
  }

  /* ---------- Avaliações no Google (painel da dona) ---------- */
  async function loadReviewsPanel() {
    const f = $('#reviews-form').elements;
    $('#reviews-error').textContent = '';
    try {
      const r = await api('/api/admin/reviews');
      const s = r.settings;
      f.url.value = s.url || '';
      $('#rv-url-test').hidden = !s.url;
      $('#rv-url-test').href = s.url || '#';
      $('#rv-email').checked = s.emailEnabled;
      $('#rv-delay').replaceChildren(...r.delays.map((h) => el('option', { value: h }, `${h} hora${h === 1 ? '' : 's'} depois do serviço`)));
      $('#rv-delay').value = String(s.delayHours);
      syncReviewOptions();
      // Estado do email: só funciona com o Resend configurado no servidor
      const st = r.status;
      const line = $('#rv-email-status');
      line.className = 'rv-status';
      if (!s.url) { line.textContent = 'Falta o link do Google: sem ele não se envia nenhum pedido.'; line.classList.add('warn'); }
      else if (!st.emailConfigured) line.textContent = '';
      else if (st.emailTestMode) { line.textContent = 'Email em modo de teste: só chega à dona da conta Resend. Verifique o domínio no Resend para enviar às clientes.'; line.classList.add('warn'); }
      else { line.textContent = 'Envio de email configurado.'; line.classList.add('ok'); }
      $('#rv-email-subject').textContent = `Assunto: ${r.preview.emailSubject}`;
      $('#rv-email-text').textContent = r.preview.emailText;
      $('#rv-wa-text').textContent = r.preview.whatsappText;
      $('#rv-stats').textContent = st.emailConfigured
        ? `Últimos 30 dias: ${st.last30.email} pedido(s) por email e ${st.last30.whatsapp} por WhatsApp.`
        : `Últimos 30 dias: ${st.last30.whatsapp} pedido(s) por WhatsApp.`;
      // Sem email no servidor: o pedido é só por WhatsApp e o cartão do email desaparece
      $('#rv-email-card').hidden = !st.emailConfigured;
      $('#rv-lede').replaceChildren(...(st.emailConfigured
        ? ['Depois do corte, a cliente recebe ', el('strong', {}, 'um único pedido'), ' para avaliar o salão no Google: por email automático e/ou por WhatsApp (enviado por si com um toque), sem nunca repetir. Mais avaliações = mais clientes novos no Google Maps.']
        : ['Depois do corte, peça à cliente ', el('strong', {}, 'uma única vez'), ' para avaliar o salão no Google: na Agenda, na lista "Por pedir avaliação", um toque abre o WhatsApp com a mensagem já escrita. Mais avaliações = mais clientes novos no Google Maps.']));
    } catch (e) { $('#reviews-error').textContent = e.message; }
  }

  function syncReviewOptions() {
    $('.rv-email-opts').hidden = !$('#rv-email').checked;
  }

  async function submitReviews(ev) {
    ev.preventDefault();
    $('#reviews-error').textContent = '';
    const f = ev.currentTarget.elements;
    try {
      const { settings } = await api('/api/admin/reviews', { method: 'PUT', body: {
        url: f.url.value, emailEnabled: $('#rv-email').checked, delayHours: Number($('#rv-delay').value),
      } });
      adm.waReviews = settings.whatsappEnabled;
      toast('Avaliações guardadas.');
      loadReviewsPanel();
    } catch (e) { $('#reviews-error').textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
  }

  /** Lista "Por pedir avaliação" no topo da Agenda (clientes atendidos nos últimos 7 dias). */
  async function loadReviewRequests() {
    const card = $('#review-card');
    try {
      const { enabled, configured, pending } = await api('/api/admin/review-requests');
      const list = $('#review-list');
      // Se a opção mudou (ex.: noutro telemóvel), redesenha a agenda para mostrar/esconder os botões
      if (Boolean(enabled) !== adm.waReviews) { adm.waReviews = Boolean(enabled); loadAgenda({ silent: true }); }
      if (!enabled) { card.hidden = true; return; }
      if (!configured) {
        card.hidden = false;
        $('#review-count').textContent = '';
        list.replaceChildren(el('li', { class: 'muted small' }, 'Falta o link de avaliação do Google (Definições → Avaliações no Google).'));
        return;
      }
      card.hidden = pending.length === 0;
      $('#review-count').textContent = pending.length;
      list.replaceChildren(...pending.map((b) => el('li', { class: 'review-item' },
        el('div', { class: 'review-who' },
          el('strong', {}, b.customerName),
          el('span', { class: 'muted small' }, `${b.serviceName} · ${b.weekday.split('-')[0]} ${b.dateLabel.slice(0, 5)} às ${b.time}`)),
        el('div', { class: 'review-actions' },
          reviewLink(b, { label: 'Pedir no WhatsApp' }),
          el('button', { type: 'button', class: 'btn btn-small btn-ghost', title: 'Não pedir a esta cliente (ex.: faltou)', onclick: () => markReview(b.id, 'dismissed') }, 'Dispensar')))));
    } catch { card.hidden = true; }
  }

  /**
   * Janela de confirmação própria da app (em vez de window.confirm, que alguns browsers e
   * apps instaladas bloqueiam em silêncio). Resolve true se o utilizador confirmar.
   */
  /** Pergunta se é para avisar a cliente no WhatsApp; "Enviar" é um link (abre o WhatsApp com a mensagem pronta). */
  function askWhatsApp({ title = 'Avisar a cliente?', text = '', href, smsHref = null }) {
    const dlg = $('#wa-dialog');
    $('#wa-title').textContent = title;
    $('#wa-text').textContent = text;
    const send = $('#wa-send');
    send.href = href;
    send.onclick = () => dlg.close('sent');
    // Também por SMS (do telemóvel do salão)
    const sms = $('#wa-sms');
    sms.hidden = !smsHref;
    if (smsHref) { sms.href = smsHref; sms.onclick = () => dlg.close('sent'); }
    return new Promise((resolve) => {
      dlg.returnValue = '';
      dlg.addEventListener('close', () => resolve(dlg.returnValue === 'sent'), { once: true });
      dlg.showModal();
      $('#wa-skip').focus();
    });
  }

  function askConfirm({ title = 'Tem a certeza?', text = '', ok = 'Confirmar', danger = true } = {}) {
    const dlg = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    const okBtn = $('#confirm-ok');
    okBtn.textContent = ok;
    okBtn.className = danger ? 'btn btn-danger-solid' : 'btn btn-primary';
    return new Promise((resolve) => {
      dlg.returnValue = '';
      dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
      dlg.showModal();
      $('#confirm-cancel').focus(); // por segurança, o foco fica em "Cancelar"
    });
  }

  /**
   * Apagar em dois toques: o primeiro "arma" o botão (fica vermelho a pedir outro toque) e só o
   * segundo, dentro de 4 segundos, apaga. Tocar noutro sítio do ecrã também volta a "Apagar".
   * Assim um toque sem querer nunca apaga uma marcação.
   */
  async function cancelBooking(b, btn) {
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.textContent = 'Confirmar';
      btn.className = 'btn btn-small btn-danger-solid';
      const onOutside = (ev) => { if (!btn.contains(ev.target)) disarm(); };
      const disarm = () => {
        clearTimeout(btn._disarm);
        document.removeEventListener('pointerdown', onOutside, true);
        delete btn.dataset.armed;
        btn.textContent = 'Apagar';
        btn.className = 'btn btn-small btn-danger';
      };
      btn._disarm = setTimeout(disarm, 4000);
      btn._stopListening = () => document.removeEventListener('pointerdown', onOutside, true);
      document.addEventListener('pointerdown', onOutside, true);
      return;
    }
    clearTimeout(btn._disarm);
    btn._stopListening();
    let scope = '';
    if (b.seriesId) {
      const pick = await askChoice({ title: 'Marcação repetida', text: 'Apagar só esta ou também as seguintes desta série?',
        options: [{ value: 'one', label: 'Só esta' }, { value: 'next', label: 'Esta e as seguintes', danger: true }] });
      if (!pick) { btn.disabled = false; btn.textContent = 'Apagar'; btn.className = 'btn btn-small btn-danger'; delete btn.dataset.armed; return; }
      if (pick === 'next') scope = '?serie=seguintes';
    }
    btn.disabled = true;
    try {
      const r = await api(`/api/admin/bookings/${b.id}${scope}`, { method: 'DELETE' });
      closeBookingDialog();
      toast(r.cancelled > 1 ? `${r.cancelled} marcações apagadas.` : 'Marcação apagada.');
      loadAgenda();
    } catch (e) { toast(e.message, true); loadAgenda(); }
  }

  let notifPage = 1;

  async function loadNotifLog(page = notifPage) {
    const box = $('#notif-log');
    try {
      const r = await api(`/api/admin/notifications?page=${page}`);
      const { notifications } = r;
      notifPage = r.page;
      if (!notifications.length) { box.replaceChildren(el('p', { class: 'muted small' }, 'Ainda sem notificações.')); return; }
      const STATUS = { sent: 'enviado', failed: 'falhou', console: 'só consola' };
      const KIND = { new_booking: 'Nova marcação → salão', review_request: 'Pedido de review', test: 'Teste de notificação' };
      const CHANNEL = { whatsapp: 'WhatsApp', email: 'email', push: 'app' };
      box.replaceChildren(el('table', {},
        el('thead', {}, el('tr', {}, el('th', {}, 'Quando'), el('th', {}, 'Tipo'), el('th', {}, 'Estado'))),
        el('tbody', {}, notifications.map((n) => el('tr', {},
          el('td', {}, n.createdLabel),
          el('td', {}, `${KIND[n.kind] || n.kind} (${CHANNEL[n.channel] || n.channel})`),
          el('td', {}, STATUS[n.status] || n.status, n.error ? el('div', { class: 'muted' }, n.error) : null))))),
        r.pages > 1 ? el('nav', { class: 'pager', 'aria-label': 'Páginas do registo' },
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Página anterior', disabled: r.page <= 1, onclick: () => loadNotifLog(r.page - 1) }, '‹'),
          el('span', { class: 'pager-info', 'aria-live': 'polite' }, `Página ${r.page} de ${r.pages}`),
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Página seguinte', disabled: r.page >= r.pages, onclick: () => loadNotifLog(r.page + 1) }, '›')) : null);
    } catch { box.replaceChildren(el('p', { class: 'muted small' }, 'Não foi possível carregar o registo.')); }
  }

  /* ---------- Marcação manual ---------- */
  async function ensureAdminServices() {
    const { services } = await api('/api/admin/services');
    adm.services = services;
    return services;
  }

  async function initManual() {
    const sel = $('#m-service');
    try {
      const services = (await ensureAdminServices()).filter((s) => s.active);
      const prev = sel.value;
      // Pelos mesmos grupos que as clientes veem (Corte e secagem, Coloração...): mais fácil de achar no telemóvel
      const opt = (x) => el('option', { value: x.id }, `${x.name} (${x.durationMin} min · ${x.priceLabel})`);
      sel.replaceChildren(...groupServices(services).map((g) => (g.name ? el('optgroup', { label: g.name }, ...g.items.map(opt)) : g.items.map(opt))).flat());
      const b = adm.editing;
      // A editar: o serviço original aparece mesmo que entretanto tenha sido desativado (mantém o preço marcado)
      if (b && !services.some((s) => s.id === b.serviceId)) {
        sel.prepend(el('option', { value: b.serviceId }, `${b.serviceName} (${b.durationMin} min · ${b.priceLabel})`));
      }
      if (b) sel.value = String(b.serviceId);
      else if (prev && services.some((s) => String(s.id) === prev)) sel.value = prev;
    } catch (e) { toast(e.message, true); }
    // Cabeleireira: o da marcação a editar, o do espaço tocado na grelha, o filtrado na agenda ou o anterior
    try {
      await ensureAdminBarbers();
      const bsel = $('#m-barber');
      const prevB = bsel.value;
      const team = activeBarbers();
      bsel.replaceChildren(...(isOwner() ? team : [selectedBarber()]).map((x) => el('option', { value: x.id }, x.name)));
      bsel.disabled = !isOwner();
      // Conta única: não se escolhe cabeleireira; a marcação fica no lugar que estiver livre
      if (shared()) bsel.replaceChildren(el('option', { value: '' }, 'Lugar livre'));
      bsel.closest('.field').hidden = shared();
      bsel.required = !shared();
      const b = adm.editing;
      if (b && b.barberId && !team.some((x) => x.id === b.barberId)) bsel.prepend(el('option', { value: b.barberId }, `${b.barberName} (inativo)`));
      const has = (id) => id && [...bsel.options].some((o) => o.value === String(id));
      const sel = selectedBarber();
      if (b && has(b.barberId)) bsel.value = String(b.barberId);
      else if (adm.prefill && has(adm.prefill.barberId)) bsel.value = String(adm.prefill.barberId);
      else if (sel && has(sel.id) && !prevB) bsel.value = String(sel.id);
      else if (has(prevB)) bsel.value = prevB;
    } catch (e) { toast(e.message, true); }
    if (!$('#m-date').value) $('#m-date').value = state.config.today;
    $('#m-repeat-row').hidden = Boolean(adm.editing); // repetir só ao criar
    // Vindo da ficha da cliente ou da lista de espera: dados da cliente (e dia/serviço)
    if (adm.prefillClient && !adm.editing) {
      const f = $('#manual-form').elements; const c = adm.prefillClient;
      f.name.value = c.name || ''; f.phone.value = fmtPhone(c.phone || ''); f.email.value = c.email || '';
      if (c.date) f.date.value = c.date;
      if (c.serviceId) $('#m-service').value = String(c.serviceId);
      if (c.barberId && [...$('#m-barber').options].some((o) => o.value === String(c.barberId))) $('#m-barber').value = String(c.barberId);
      adm.prefillClient = null;
    }
    // Vindo da grelha da semana: dia e hora do espaço tocado
    if (adm.prefill && !adm.editing) {
      $('#m-date').value = adm.prefill.date;
      $('#m-time').value = adm.prefill.time;
    }
    adm.prefill = null;
    loadManualSlots();
  }

  /* ---------- Editar marcação (usa o mesmo formulário da marcação manual) ---------- */
  function openEdit(b) {
    closeBookingDialog();
    adm.editing = b;
    const f = $('#manual-form').elements;
    f.date.value = b.date;
    f.time.value = b.time;
    f.name.value = b.customerName || '';
    f.phone.value = fmtPhone(b.customerPhone);
    f.email.value = b.customerEmail || '';
    f.notes.value = b.notes || '';
    $('#manual-error').textContent = '';
    $('#manual-title').textContent = 'Editar marcação';
    $('#manual-hint').textContent = `${b.customerName} · ${b.weekday}, ${b.dateLabel} às ${b.time}. Altere o que precisar e guarde. Se mudar o dia ou a hora, a cliente é avisada ${via()}.`;
    $('#manual-submit').textContent = 'Guardar alterações';
    $('#manual-cancel-edit').hidden = false;
    showPanel('manual', { keepEdit: true });
  }

  function exitEdit() {
    adm.editing = null;
    $('#manual-title').textContent = 'Nova marcação manual';
    $('#manual-hint').textContent = 'Para clientes que ligam, mandam mensagem ou aparecem no salão. Só o nome é obrigatório.';
    $('#manual-submit').textContent = 'Guardar marcação';
    $('#manual-cancel-edit').hidden = true;
    $('#manual-error').textContent = '';
    const f = $('#manual-form').elements;
    ['name', 'phone', 'email', 'notes', 'time'].forEach((k) => { f[k].value = ''; });
  }

  async function loadManualSlots() {
    const box = $('#m-slots');
    const serviceId = $('#m-service').value;
    const barberId = $('#m-barber').value;
    const date = $('#m-date').value;
    if (!serviceId || !date || (!barberId && !shared())) { box.replaceChildren(); return; }
    box.replaceChildren(el('p', { class: 'muted loading small' }, 'A carregar…'));
    try {
      const { slots } = await api(`/api/availability/slots?serviceId=${serviceId}${barberId ? `&barberId=${barberId}` : ''}&date=${date}`);
      box.replaceChildren();
      if (!slots.length) { box.append(el('p', { class: 'muted small slots-note' }, 'Esta cabeleireira não tem horas livres online neste dia. Pode escrever uma hora acima e forçar.')); return; }
      for (const t of slots) {
        box.append(el('button', {
          type: 'button', class: 'slot', 'aria-pressed': String($('#m-time').value === t),
          onclick: (ev) => {
            $('#m-time').value = t;
            $$('#m-slots .slot').forEach((b) => b.setAttribute('aria-pressed', String(b === ev.currentTarget)));
          },
        }, t));
      }
    } catch (e) { box.replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  }

  async function submitManual(ev, force = false) {
    if (ev) ev.preventDefault();
    const form = $('#manual-form');
    const f = form.elements;
    $('#manual-error').textContent = '';
    if (f.name.value.trim().length < 2) { $('#manual-error').textContent = 'Indique o nome da cliente.'; f.name.focus(); return; }
    if (!f.date.value || !f.time.value) { $('#manual-error').textContent = 'Indique o dia e a hora.'; return; }
    const every = Number($('#m-repeat').value);
    const body = {
      ...(every && !adm.editing ? { repeat: { everyWeeks: every, count: Number($('#m-count').value) } } : {}),
      serviceId: Number(f.serviceId.value), barberId: Number(f.barberId.value), date: f.date.value, time: f.time.value.slice(0, 5),
      name: f.name.value, phone: f.phone.value, email: f.email.value, notes: f.notes.value, force,
    };
    try {
      if (adm.editing) {
        const { booking } = await api(`/api/admin/bookings/${adm.editing.id}`, { method: 'PUT', body });
        toast(`Marcação alterada: ${booking.customerName}, ${booking.dateLabel} às ${booking.time}${shared() ? '' : ` com ${booking.barberName}`}.`);
        showPanel('agenda');
        return;
      }
      const { booking, created, skipped } = await api('/api/admin/bookings', { method: 'POST', body });
      if (created) {
        toast(`${created} marcações criadas para ${booking.customerName}.${skipped.length ? ` Saltadas (ocupadas): ${skipped.map((x) => x.dateLabel.slice(0, 5)).join(', ')}.` : ''}`, skipped.length > 0);
        $('#m-repeat').value = '0'; $('#m-count-field').hidden = true;
      } else toast(`Marcação guardada: ${booking.customerName}, ${booking.dateLabel} às ${booking.time}${shared() ? '' : ` com ${booking.barberName}`}.`);
      ['name', 'phone', 'email', 'notes', 'time'].forEach((k) => { f[k].value = ''; });
      loadManualSlots();
    } catch (e) {
      if (e.status === 409 && e.data && e.data.canForce) {
        const ok = await askConfirm({
          title: adm.editing ? 'Guardar mesmo assim?' : 'Marcar mesmo assim?',
          text: e.message.replace(/^Atenção: /, '').replace(/ Quer marcar mesmo assim\?$/, ''),
          ok: adm.editing ? 'Sim, guardar' : 'Sim, marcar', danger: false,
        });
        if (ok) submitManual(null, true);
      } else {
        $('#manual-error').textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message;
      }
    }
  }

  /* ---------- Bloqueios ---------- */
  async function loadBlocks() {
    const form = $('#block-form');
    if (!form.elements.date.value) form.elements.date.value = state.config.today;
    if (!form.elements.startDate.value) form.elements.startDate.value = state.config.today;
    try {
      await ensureAdminBarbers();
      const bsel = $('#b-barber');
      const prev = bsel.value;
      bsel.replaceChildren(...(shared() ? [el('option', { value: '' }, 'Todo o salão (fechado)')] : isOwner()
        ? [el('option', { value: '' }, 'Todo o salão (fechada)'), ...activeBarbers().map((x) => el('option', { value: x.id }, `Só ${x.name}`))]
        : [el('option', { value: selectedBarber().id }, `Só eu (${selectedBarber().name})`)]));
      bsel.disabled = !isOwner();
      bsel.closest('.field').hidden = shared();
      if (prev && [...bsel.options].some((o) => o.value === prev)) bsel.value = prev;
      // Por defeito bloqueia-se só quem entrou (fechar o salão inteiro tem de ser escolhido de propósito)
      else if (adm.me && adm.me.barberId && [...bsel.options].some((o) => o.value === String(adm.me.barberId))) bsel.value = String(adm.me.barberId);
    } catch { /* fica "Todo o salão" */ }
    const list = $('#blocks');
    list.replaceChildren(el('li', { class: 'muted loading' }, 'A carregar…'));
    try {
      const { blocks } = await api('/api/admin/blocks');
      list.replaceChildren();
      if (!blocks.length) list.append(el('li', { class: 'muted' }, 'Sem bloqueios futuros.'));
      for (const b of blocks) {
        list.append(el('li', {},
          el('span', {},
            el('span', { class: 'block-who' }, b.barberId ? el('span', { class: 'bf-dot', style: `--av:${barberColor(b.barberId)}`, 'aria-hidden': 'true' }) : null, b.barberName || 'Todo o salão'),
            el('strong', {}, b.label), b.reason ? el('span', { class: 'muted' }, ` · ${b.reason}`) : null),
          el('button', {
            type: 'button', class: 'btn btn-small btn-danger',
            onclick: async () => {
              const ok = await askConfirm({
                title: 'Remover este bloqueio?',
                text: `${b.barberName || 'Todo o salão'}: ${b.label}${b.reason ? ` · ${b.reason}` : ''}. O horário volta a ficar disponível para marcações.`,
                ok: 'Sim, remover',
              });
              if (!ok) return;
              try { await api(`/api/admin/blocks/${b.id}`, { method: 'DELETE' }); toast('Bloqueio removido.'); loadBlocks(); } catch (e) { toast(e.message, true); }
            },
          }, 'Remover')));
      }
    } catch (e) { list.replaceChildren(el('li', { class: 'form-error' }, e.message)); }
  }

  function syncBlockKind() {
    const kind = $('#block-form').elements.kind.value;
    $('.kind-hours').hidden = kind !== 'hours';
    $('.kind-days').hidden = kind !== 'days';
  }

  async function submitBlock(ev) {
    ev.preventDefault();
    const f = ev.currentTarget.elements;
    $('#block-error').textContent = '';
    const kind = f.kind.value;
    const body = kind === 'hours'
      ? { kind, date: f.date.value, from: f.from.value.slice(0, 5), to: f.to.value.slice(0, 5), reason: f.reason.value, barberId: f.barberId.value }
      : { kind, startDate: f.startDate.value, endDate: f.endDate.value || f.startDate.value, reason: f.reason.value, barberId: f.barberId.value };
    try {
      const r = await api('/api/admin/blocks', { method: 'POST', body });
      toast(r.affectedBookings
        ? `Bloqueado. Atenção: há ${r.affectedBookings} marcação(ões) nesse período, veja a agenda.`
        : 'Horário bloqueado.', !!r.affectedBookings);
      f.reason.value = '';
      loadBlocks();
    } catch (e) { $('#block-error').textContent = e.message; }
  }

  /* ---------- Cabeleireiras ---------- */
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // segunda primeiro

  function daysOffPicker(selected, idPrefix) {
    return DAY_ORDER.map((wd) => el('label', { class: 'day-chip' },
      el('input', { type: 'checkbox', name: 'daysOff', value: wd, checked: selected.includes(wd), id: `${idPrefix}-${wd}` }),
      el('span', {}, WEEKDAYS_SHORT[wd])));
  }

  async function loadBarbersAdmin() {
    const box = $('#barbers-admin');
    box.replaceChildren(el('p', { class: 'muted loading' }, 'A carregar…'));
    // Para o horário próprio e os serviços de cada cabeleireira
    try { const [wh] = await Promise.all([api('/api/admin/working-hours'), ensureAdminServices()]); adm.shopHours = wh.days; } catch { adm.shopHours = adm.shopHours || []; }
    if (!$('#br-days').children.length) $('#br-days').replaceChildren(...daysOffPicker([], 'brn'));
    try {
      const barbers = await ensureAdminBarbers();
      box.replaceChildren();
      barbers.forEach((b, i) => box.append(barberForm(b, i, barbers)));
    } catch (e) { box.replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  }

  const checkedDays = (form) => [...form.querySelectorAll('input[name="daysOff"]:checked')].map((x) => Number(x.value));

  function barberForm(b, index, all) {
    const id = `br${b.id}`;
    const err = el('p', { class: 'form-error', role: 'alert' });
    const form = el('form', { class: `form card br-row${b.active ? '' : ' inactive'}`, novalidate: true },
      el('div', { class: 'br-head' },
        el('div', { class: 'br-photo' },
          avatar(b, 'avatar-lg'),
          el('button', { type: 'button', class: 'link-btn br-photo-btn', onclick: () => pickPhoto(b) }, b.photoUrl ? 'Mudar foto' : 'Pôr foto'),
          b.photoUrl ? el('button', { type: 'button', class: 'link-btn br-photo-del', onclick: () => removePhoto(b) }, 'Tirar') : null),
        el('div', { class: 'grid-2 br-fields' },
          el('div', { class: 'field' }, el('label', { for: `${id}-n` }, 'Nome'), el('input', { id: `${id}-n`, name: 'name', value: b.name, maxlength: 40, required: true, autocomplete: 'off' })),
          el('div', { class: 'field' }, el('label', { for: `${id}-s` }, 'Especialidade'), el('input', { id: `${id}-s`, name: 'specialty', value: b.specialty, maxlength: 80, autocomplete: 'off' })))),
      el('fieldset', { class: 'days-off' }, el('legend', {}, 'Folga semanal'), el('div', { class: 'days-off-row' }, ...daysOffPicker(b.daysOff, id))),
      scheduleBox(b, id),
      servicesBox(b, id),
      accessBox(b, id),
      el('div', { class: 'row-actions' },
        el('div', { class: 'br-checks' },
          el('label', { class: 'check-inline' }, el('input', { type: 'checkbox', name: 'active', checked: b.active }), 'Ativo (aparece às clientes)'),
          el('label', { class: 'check-inline' }, el('input', { type: 'checkbox', name: 'isOwner', checked: b.isOwner }), 'Acesso total (vê e gere tudo)'),
          el('label', { class: 'check-inline br-commission' }, 'Comissão', el('input', { name: 'commissionPct', type: 'number', min: 0, max: 100, step: 1, value: b.commissionPct || 0, 'aria-label': `Comissão de ${b.name} (%)` }), '%')),
        el('button', { type: 'submit', class: 'btn btn-small btn-primary' }, 'Guardar')),
      el('div', { class: 'row-actions svc-tools' },
        el('div', { class: 'svc-move' },
          el('button', { type: 'button', class: 'icon-btn small', 'aria-label': `Subir ${b.name}`, title: 'Subir', disabled: index === 0, onclick: () => moveBarber(all, index, -1) }, '↑'),
          el('button', { type: 'button', class: 'icon-btn small', 'aria-label': `Descer ${b.name}`, title: 'Descer', disabled: index === all.length - 1, onclick: () => moveBarber(all, index, 1) }, '↓')),
        el('button', { type: 'button', class: 'btn btn-small btn-danger', onclick: () => removeBarber(b) }, 'Remover')),
      err);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      const f = form.elements;
      try {
        await api(`/api/admin/barbers/${b.id}`, { method: 'PUT', body: { name: f.name.value, specialty: f.specialty.value, daysOff: checkedDays(form), active: f.active.checked, isOwner: f.isOwner.checked, commissionPct: f.commissionPct.value } });
        await api(`/api/admin/barbers/${b.id}/hours`, { method: 'PUT', body: { days: readSchedule(form) } });
        await api(`/api/admin/barbers/${b.id}/services`, { method: 'PUT', body: { services: readServices(form) } });
        toast('Cabeleireira guardada.');
        loadBarbersAdmin();
        loadBarbers();
      } catch (e) { err.textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
    });
    return form;
  }

  /* ---------- Fotos das cabeleireiras: escolher, centrar, zoom e guardar ---------- */
  const crop = { barber: null, img: null, zoom: 1, ox: 0, oy: 0, pointers: new Map(), pinch: null };
  const CROP = 600; // tamanho do canvas (px internos); a foto guardada tem OUT x OUT
  const OUT = 400;
  const OUT_GALLERY = 900; // fotos da galeria (maiores)

  /** Abre o seletor de ficheiros (tem de ser no próprio toque, por isso nada assíncrono antes). */
  function pickPhoto(b) {
    crop.mode = 'barber';
    crop.barber = b;
    const input = $('#photo-file');
    input.value = '';
    input.click();
  }

  function loadPhotoFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('Escolha uma imagem (foto).', true); return; }
    if (file.size > 25 * 1024 * 1024) { toast('A foto é demasiado grande (máx. 25 MB).', true); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        Object.assign(crop, { img, zoom: 1, ox: 0, oy: 0 });
        $('#crop-zoom').value = '1';
        $('#photo-title').firstChild.textContent = crop.mode === 'gallery' ? 'Foto para a ' : 'Foto de ';
        $('#photo-who').textContent = crop.mode === 'gallery' ? 'galeria' : crop.barber.name;
        $('#photo-error').textContent = '';
        drawCrop();
        const dlg = $('#photo-dialog');
        if (!dlg.open) dlg.showModal();
      };
      img.onerror = () => toast('Não foi possível abrir essa imagem. Experimente outra (JPG ou PNG).', true);
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /** Escala da imagem no canvas: cobre sempre o quadrado todo (zoom 1 = a imagem toda a encher). */
  const cropScale = () => Math.max(CROP / crop.img.naturalWidth, CROP / crop.img.naturalHeight) * crop.zoom;

  /** A foto nunca pode deixar espaços vazios: limita o deslocamento. */
  function clampCrop() {
    const sc = cropScale();
    const mx = Math.max(0, (crop.img.naturalWidth * sc - CROP) / 2);
    const my = Math.max(0, (crop.img.naturalHeight * sc - CROP) / 2);
    crop.ox = Math.min(mx, Math.max(-mx, crop.ox));
    crop.oy = Math.min(my, Math.max(-my, crop.oy));
  }

  function paintCrop(ctx, size) {
    const k = size / CROP;
    const sc = cropScale() * k;
    const w = crop.img.naturalWidth * sc;
    const h = crop.img.naturalHeight * sc;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(crop.img, size / 2 - w / 2 + crop.ox * k, size / 2 - h / 2 + crop.oy * k, w, h);
  }

  function drawCrop() {
    if (!crop.img) return;
    clampCrop();
    paintCrop($('#crop-canvas').getContext('2d'), CROP);
  }

  /** Zoom à volta do centro (a parte da foto que está no meio continua no meio). */
  function setZoom(z) {
    const next = Math.min(4, Math.max(1, z));
    const r = next / crop.zoom;
    crop.ox *= r; crop.oy *= r;
    crop.zoom = next;
    $('#crop-zoom').value = String(next);
    drawCrop();
  }

  /** Arrastar com um dedo/rato; dois dedos = zoom. */
  function cropPointer(ev) {
    const canvas = $('#crop-canvas');
    const k = CROP / canvas.getBoundingClientRect().width; // px do ecrã -> px do canvas
    if (ev.type === 'pointerdown') {
      canvas.setPointerCapture(ev.pointerId);
      crop.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      crop.pinch = null;
      return;
    }
    if (!crop.pointers.has(ev.pointerId)) return;
    if (ev.type === 'pointermove') {
      const prev = crop.pointers.get(ev.pointerId);
      const cur = { x: ev.clientX, y: ev.clientY };
      crop.pointers.set(ev.pointerId, cur);
      if (crop.pointers.size === 1) {
        crop.ox += (cur.x - prev.x) * k;
        crop.oy += (cur.y - prev.y) * k;
        drawCrop();
      } else if (crop.pointers.size === 2) {
        const [a, b] = [...crop.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (crop.pinch) setZoom(crop.zoom * (dist / crop.pinch));
        crop.pinch = dist;
      }
      return;
    }
    crop.pointers.delete(ev.pointerId); // pointerup / pointercancel
    crop.pinch = null;
  }

  async function savePhoto() {
    const btn = $('#photo-save');
    btn.disabled = true;
    $('#photo-error').textContent = '';
    try {
      const out = document.createElement('canvas');
      const size = crop.mode === 'gallery' ? OUT_GALLERY : OUT;
      out.width = size; out.height = size;
      paintCrop(out.getContext('2d'), size);
      const image = out.toDataURL('image/jpeg', crop.mode === 'gallery' ? 0.82 : 0.86);
      if (crop.mode === 'gallery') {
        const { gallery } = await api('/api/admin/gallery', { method: 'POST', body: { image } });
        $('#photo-dialog').close();
        toast('Foto adicionada à galeria.');
        renderGalleryAdmin(gallery);
        return;
      }
      await api(`/api/admin/barbers/${crop.barber.id}/photo`, { method: 'PUT', body: { image } });
      $('#photo-dialog').close();
      toast('Foto guardada.');
      await ensureAdminBarbers();
      if (currentPanel === 'barbers') loadBarbersAdmin();
      if (currentPanel === 'profile') renderMyPhoto();
      loadBarbers();
    } catch (e) { $('#photo-error').textContent = e.message; } finally { btn.disabled = false; }
  }

  async function removePhoto(b) {
    const ok = await askConfirm({ title: `Tirar a foto de ${b.name}?`, text: 'Volta a aparecer o círculo com as iniciais.', ok: 'Tirar foto' });
    if (!ok) return;
    try {
      await api(`/api/admin/barbers/${b.id}/photo`, { method: 'DELETE' });
      toast('Foto retirada.');
      await ensureAdminBarbers();
      if (currentPanel === 'barbers') loadBarbersAdmin();
      if (currentPanel === 'profile') renderMyPhoto();
      loadBarbers();
    } catch (e) { toast(e.message, true); }
  }

  /* ---------- O meu perfil (cabeleireira): especialidade, folgas, horário e serviços ---------- */
  async function loadProfile() {
    $('#profile-error').textContent = '';
    try {
      const [wh] = await Promise.all([api('/api/admin/working-hours'), ensureAdminServices(), ensureAdminBarbers()]);
      adm.shopHours = wh.days;
    } catch (e) { $('#profile-error').textContent = e.message; return; }
    const me = selectedBarber();
    $('#pf-name').value = me.name || '';
    $('#pf-spec').value = me.specialty || '';
    $('#pf-days').replaceChildren(...daysOffPicker(me.daysOff || [], 'pf'));
    $('#pf-schedule').replaceChildren(scheduleBox(me, 'pf'));
    $('#pf-services').replaceChildren(servicesBox(me, 'pfs'));
    renderMyPhoto();
  }

  async function submitProfile(ev) {
    ev.preventDefault();
    const form = ev.currentTarget;
    $('#profile-error').textContent = '';
    const id = selectedBarber().id;
    try {
      const { barber } = await api(`/api/admin/barbers/${id}/profile`, { method: 'PUT', body: { name: $('#pf-name').value, specialty: $('#pf-spec').value, daysOff: checkedDays(form) } });
      if (adm.me && adm.me.barberId === id) adm.me.name = barber.name; // o novo nome aparece logo na gestão
      await api(`/api/admin/barbers/${id}/hours`, { method: 'PUT', body: { days: readSchedule(form) } });
      await api(`/api/admin/barbers/${id}/services`, { method: 'PUT', body: { services: readServices(form) } });
      toast('Perfil guardado. As clientes já veem as alterações.');
      loadProfile();
      loadBarbers();
    } catch (e) { $('#profile-error').textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
  }

  /** O meu perfil: a minha foto. */
  async function renderMyPhoto() {
    try { await ensureAdminBarbers(); } catch { /* mostra na mesma */ }
    const me = selectedBarber();
    $('#my-photo-row').replaceChildren(
      avatar(me, 'avatar-lg'),
      el('div', { class: 'my-photo-actions' },
        el('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => pickPhoto(me) }, me.photoUrl ? 'Mudar foto' : 'Pôr foto'),
        me.photoUrl ? el('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => removePhoto(me) }, 'Tirar') : null));
  }

  /** Horário próprio: por dia da semana, "igual ao salão" ou horas próprias. As folgas ficam acima. */
  function scheduleBox(b, id) {
    const own = Object.fromEntries((b.hours || []).map((h) => [h.weekday, h]));
    const rows = DAY_ORDER.map((wd) => {
      const shop = (adm.shopHours || []).find((h) => h.weekday === wd) || {};
      const mine = own[wd];
      const v = mine || { open: shop.open || '09:00', close: shop.close || '19:00', breakStart: shop.breakStart || '', breakEnd: shop.breakEnd || '' };
      const same = el('input', { type: 'checkbox', name: 'sameHours', checked: !mine });
      const t = (name, label, value) => el('div', { class: 'field' }, el('label', { for: `${id}-${wd}-${name}` }, label),
        el('input', { id: `${id}-${wd}-${name}`, name, type: 'time', step: 300, value }));
      const row = el('div', { class: `hours-row br-hours-row${mine ? '' : ' same'}`, dataset: { weekday: wd } },
        el('div', { class: 'hours-row-head' }, el('strong', {}, WEEKDAYS_LONG[wd].replace('-feira', '')),
          el('label', { class: 'check-inline' }, same, shop.closed ? 'Igual ao salão (fechado)' : `Igual ao salão${shop.open ? ` (${shop.open}–${shop.close})` : ''}`)),
        el('div', { class: 'hours-times' }, t('open', 'Entra', v.open), t('close', 'Sai', v.close), t('breakStart', 'Pausa de', v.breakStart), t('breakEnd', 'Pausa até', v.breakEnd)));
      same.addEventListener('change', () => row.classList.toggle('same', same.checked));
      return row;
    });
    const customCount = Object.keys(own).length;
    return el('details', { class: 'br-section' },
      el('summary', {}, 'Horário próprio', el('small', {}, customCount ? `${customCount} dia${customCount === 1 ? '' : 's'} com horário próprio` : 'Igual ao do salão')),
      el('p', { class: 'muted small' }, 'Para quem trabalha a horas diferentes (ex.: só de manhã). As folgas marcam-se acima.'),
      el('div', { class: 'hours-rows' }, ...rows));
  }

  function readSchedule(form) {
    return [...form.querySelectorAll('.br-hours-row')].filter((r) => !r.querySelector('[name="sameHours"]').checked).map((r) => {
      const v = (n) => (r.querySelector(`[name="${n}"]`).value || '').slice(0, 5);
      return { weekday: Number(r.dataset.weekday), open: v('open'), close: v('close'), breakStart: v('breakStart'), breakEnd: v('breakEnd') };
    });
  }

  /** Serviços que a cabeleireira faz, com preço e duração próprios opcionais (vazio = os normais). */
  function servicesBox(b, id) {
    const own = Object.fromEntries((b.services || []).map((x) => [x.serviceId, x]));
    const list = (adm.services || []).filter((s) => s.active || own[s.id]);
    const rows = list.map((s) => {
      const o = own[s.id] || { enabled: true };
      const on = el('input', { type: 'checkbox', name: 'svcOn', checked: o.enabled });
      const row = el('div', { class: `br-svc${o.enabled ? '' : ' off'}`, dataset: { service: s.id } },
        el('label', { class: 'check-inline br-svc-name' }, on, s.name),
        el('div', { class: 'br-svc-vals' },
          el('input', { name: 'svcPrice', inputmode: 'decimal', placeholder: (s.priceCents / 100).toFixed(2).replace('.', ','), value: o.priceCents != null ? (o.priceCents / 100).toFixed(2).replace('.', ',') : '', 'aria-label': `Preço de ${s.name} com ${b.name} (€)` }),
          el('span', { class: 'br-svc-unit' }, '€'),
          el('input', { name: 'svcDur', type: 'number', min: 5, max: 480, step: 5, placeholder: s.durationMin, value: o.durationMin || '', 'aria-label': `Duração de ${s.name} com ${b.name} (min)` }),
          el('span', { class: 'br-svc-unit' }, 'min')));
      on.addEventListener('change', () => row.classList.toggle('off', !on.checked));
      return row;
    });
    const offCount = list.filter((s) => own[s.id] && !own[s.id].enabled).length;
    return el('details', { class: 'br-section' },
      el('summary', {}, 'Serviços', el('small', {}, offCount ? `Não faz ${offCount}` : 'Faz todos')),
      el('p', { class: 'muted small' }, 'Desmarque o que não faz. Preço e duração só se forem diferentes dos normais (em branco = os do serviço).'),
      el('div', { class: 'br-svcs' }, ...rows));
  }

  function readServices(form) {
    return [...form.querySelectorAll('.br-svc')].map((r) => ({
      serviceId: Number(r.dataset.service),
      enabled: r.querySelector('[name="svcOn"]').checked,
      price: r.querySelector('[name="svcPrice"]').value.trim(),
      durationMin: r.querySelector('[name="svcDur"]').value.trim(),
    }));
  }

  /** Acesso à gestão de cada cabeleireira: a dona define/repõe a palavra-passe ou tira o acesso. */
  function accessBox(b, id) {
    if (b.isOwner) return el('div', { class: 'br-access on' }, el('p', { class: 'br-access-status' }, 'Acesso total: entra com a palavra-passe da gestão e vê tudo.'));
    const pw = el('input', {
      id: `${id}-pw`, type: 'password', autocomplete: 'new-password', maxlength: 200,
      placeholder: b.hasAccess ? 'Nova palavra-passe' : 'Palavra-passe (10+)',
      onkeydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); setBarberPassword(b, pw); } },
    });
    return el('div', { class: `br-access${b.hasAccess ? ' on' : ''}` },
      el('p', { class: 'br-access-status' }, b.hasAccess ? 'Tem acesso à gestão: vê só a sua agenda.' : 'Sem acesso à gestão.'),
      el('label', { for: `${id}-pw`, class: 'sr-only' }, `Palavra-passe de ${b.name}`),
      el('div', { class: 'br-access-row' }, pw,
        el('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => setBarberPassword(b, pw) }, b.hasAccess ? 'Repor' : 'Dar acesso')),
      b.hasAccess ? el('button', { type: 'button', class: 'link-btn', onclick: () => removeAccess(b) }, 'Tirar acesso') : null);
  }

  async function setBarberPassword(b, input) {
    if (input.value.length < 10) { toast('A palavra-passe tem de ter pelo menos 10 caracteres.', true); input.focus(); return; }
    try {
      await api(`/api/admin/barbers/${b.id}/password`, { method: 'PUT', body: { password: input.value } });
      toast(b.hasAccess ? `Palavra-passe de ${b.name} reposta. Os telemóveis dele têm de voltar a entrar.` : `${b.name} já pode entrar na gestão.`);
      loadBarbersAdmin();
    } catch (e) { toast(e.message, true); }
  }

  async function removeAccess(b) {
    const ok = await askConfirm({ title: `Tirar o acesso a ${b.name}?`, text: 'Deixa de conseguir entrar na gestão e as sessões abertas terminam já. As marcações não são afetadas.', ok: 'Tirar acesso' });
    if (!ok) return;
    try { await api(`/api/admin/barbers/${b.id}/password`, { method: 'DELETE' }); toast('Acesso retirado.'); loadBarbersAdmin(); } catch (e) { toast(e.message, true); }
  }

  async function moveBarber(all, index, delta) {
    const ids = all.map((x) => x.id);
    const j = index + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j], ids[index]];
    try {
      await api('/api/admin/barbers/order', { method: 'PUT', body: { ids } });
      await loadBarbersAdmin();
      loadBarbers();
    } catch (e) { toast(e.message, true); }
  }

  async function removeBarber(b) {
    const ok = await askConfirm({
      title: `Remover ${b.name}?`,
      text: 'Deixa de aparecer às clientes e na gestão. As marcações passadas ficam no histórico com este nome. Se for só uma ausência temporária, é melhor desativar em vez de remover.',
      ok: 'Remover',
    });
    if (!ok) return;
    try {
      await api(`/api/admin/barbers/${b.id}`, { method: 'DELETE' });
      toast('Cabeleireira removida.');
      await loadBarbersAdmin();
      loadBarbers();
    } catch (e) { toast(e.message, true); }
  }

  async function submitNewBarber(ev) {
    ev.preventDefault();
    const form = ev.currentTarget;
    const f = form.elements;
    $('#barber-error').textContent = '';
    try {
      await api('/api/admin/barbers', { method: 'POST', body: { name: f.name.value, specialty: f.specialty.value, daysOff: checkedDays(form), isOwner: f.isOwner.checked } });
      form.reset();
      toast('Cabeleireira adicionada.');
      loadBarbersAdmin();
      loadBarbers();
    } catch (e) { $('#barber-error').textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
  }

  /* ---------- Serviços ---------- */
  async function loadServicesAdmin() {
    const box = $('#services-admin');
    box.replaceChildren(el('p', { class: 'muted loading' }, 'A carregar…'));
    try {
      const services = await ensureAdminServices();
      renderGroupsAdmin(services);
      box.replaceChildren();
      // Agrupados, como as clientes veem: as setas só mexem o serviço dentro do seu grupo
      const groups = groupServices(services);
      const titled = groups.length > 1 || groups.some((g) => g.name);
      for (const g of groups) {
        if (titled) box.append(el('h3', { class: 'svc-admin-group' }, g.name || 'Sem grupo'));
        g.items.forEach((s, i) => box.append(serviceForm(s, i, g.items, services, groups)));
      }
    } catch (e) { box.replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  }

  /** Serviços por grupo, pela ordem em que cada grupo aparece; os sem grupo no fim. */
  function groupServices(services) {
    const groups = [];
    for (const s of services) {
      const name = (s.category || '').trim();
      let g = groups.find((x) => x.name === name);
      if (!g) groups.push(g = { name, items: [] });
      g.items.push(s);
    }
    return groups.sort((a, b) => (a.name === '' ? 1 : 0) - (b.name === '' ? 1 : 0));
  }

  /** Cartão "Grupos": ordem (↑ ↓) e eliminar. A ordem é a da página das clientes. */
  function renderGroupsAdmin(services) {
    const card = $('#groups-admin');
    const groups = [];
    for (const s of services) { const g = (s.category || '').trim(); if (g && !groups.some((x) => x.name === g)) groups.push({ name: g, count: 0 }); }
    for (const s of services) { const g = groups.find((x) => x.name === (s.category || '').trim()); if (g) g.count++; }
    card.hidden = groups.length === 0;
    $('#groups-list').replaceChildren(...groups.map((g, i) => el('li', { class: 'ga-row' },
      el('span', { class: 'ga-name' }, el('strong', {}, g.name), el('small', { class: 'muted' }, `${g.count} serviço${g.count === 1 ? '' : 's'}`)),
      el('span', { class: 'svc-move' },
        el('button', { type: 'button', class: 'icon-btn small', 'aria-label': `Subir o grupo ${g.name}`, title: 'Subir', disabled: i === 0, onclick: () => moveGroup(groups, i, -1) }, '↑'),
        el('button', { type: 'button', class: 'icon-btn small', 'aria-label': `Descer o grupo ${g.name}`, title: 'Descer', disabled: i === groups.length - 1, onclick: () => moveGroup(groups, i, 1) }, '↓')),
      el('button', { type: 'button', class: 'btn btn-small btn-danger', onclick: () => removeGroup(g) }, 'Eliminar'))));
  }

  async function moveGroup(groups, index, delta) {
    const names = groups.map((g) => g.name);
    const j = index + delta;
    if (j < 0 || j >= names.length) return;
    [names[index], names[j]] = [names[j], names[index]];
    try {
      await api('/api/admin/services/groups/order', { method: 'PUT', body: { groups: names } });
      await loadServicesAdmin();
      loadServices();
    } catch (e) { toast(e.message, true); loadServicesAdmin(); }
  }

  async function removeGroup(g) {
    const ok = await askConfirm({
      title: `Eliminar o grupo "${g.name}"?`,
      text: g.count === 1 ? 'O serviço deste grupo não se apaga: passa para "Sem grupo".' : `Os ${g.count} serviços deste grupo não se apagam: passam para "Sem grupo".`,
      ok: 'Eliminar grupo',
    });
    if (!ok) return;
    try {
      await api('/api/admin/services/groups/delete', { method: 'POST', body: { name: g.name } });
      toast(`Grupo "${g.name}" eliminado.`);
      await loadServicesAdmin();
      loadServices();
    } catch (e) { toast(e.message, true); }
  }

  /** Os grupos que já existem (sem repetições, sem diferenças de maiúsculas), pela ordem em que aparecem. */
  function existingGroups(all) {
    const seen = new Map();
    for (const x of all) { const g = (x.category || '').trim(); if (g && !seen.has(g.toLowerCase())) seen.set(g.toLowerCase(), g); }
    return [...seen.values()];
  }

  /**
   * Lista de grupos (no iPhone abre o seletor nativo). "Sem grupo", os grupos que já existem e
   * "+ Novo grupo…", que mostra um campo para escrever o nome.
   */
  function groupSelect(id, s, all) {
    const NEW = '__novo__';
    const groups = existingGroups(all);
    const current = (s.category || '').trim();
    const sel = el('select', { id, name: 'category' },
      el('option', { value: '' }, 'Sem grupo'),
      ...groups.map((g) => el('option', { value: g }, g)),
      el('option', { value: NEW }, '+ Novo grupo…'));
    sel.value = current && groups.some((g) => g.toLowerCase() === current.toLowerCase()) ? groups.find((g) => g.toLowerCase() === current.toLowerCase()) : '';
    const fresh = el('input', { name: 'newCategory', maxlength: 30, placeholder: 'Nome do novo grupo (ex.: Noivas)', 'aria-label': 'Nome do novo grupo', hidden: true, class: 'svc-newgroup' });
    sel.addEventListener('change', () => { fresh.hidden = sel.value !== NEW; if (!fresh.hidden) fresh.focus(); });
    return el('div', { class: 'svc-groupbox' }, sel, fresh);
  }

  /** O grupo escolhido; se for um novo cujo nome já existe (ignorando maiúsculas), usa o que já existe. */
  function chosenGroup(form, all) {
    const f = form.elements;
    if (f.category.value !== '__novo__') return f.category.value;
    const name = f.newCategory.value.trim().replace(/\s+/g, ' ').slice(0, 30);
    return existingGroups(all).find((g) => g.toLowerCase() === name.toLowerCase()) || (name.charAt(0).toUpperCase() + name.slice(1));
  }

  function serviceForm(s, index, all, everyone = all, groups = null) {
    const id = `sv${s.id}`;
    const err = el('p', { class: 'form-error', role: 'alert' });
    const form = el('form', { class: `form card svc-row${s.active ? '' : ' inactive'}`, novalidate: true },
      el('div', { class: 'grid-3' },
        el('div', { class: 'field' }, el('label', { for: `${id}-n` }, 'Nome'), el('input', { id: `${id}-n`, name: 'name', value: s.name, maxlength: 60, required: true })),
        el('div', { class: 'field' }, el('label', { for: `${id}-d` }, 'Min'), el('input', { id: `${id}-d`, name: 'durationMin', type: 'number', min: 5, max: 480, step: 5, value: s.durationMin })),
        el('div', { class: 'field' }, el('label', { for: `${id}-p` }, 'Preço €'), el('input', { id: `${id}-p`, name: 'price', inputmode: 'decimal', value: (s.priceCents / 100).toFixed(2).replace('.', ',') }))),
      el('div', { class: 'grid-2 svc-extra' },
        el('div', { class: 'field' }, el('label', { for: `${id}-c` }, 'Grupo'), groupSelect(`${id}-c`, s, everyone)),
        el('div', { class: 'field' }, el('label', { for: `${id}-x` }, 'Descrição curta'), el('input', { id: `${id}-x`, name: 'description', value: s.description || '', maxlength: 90, placeholder: 'Ex.: Inclui lavagem e secagem' }))),
      el('div', { class: 'row-actions' },
        el('label', { class: 'check-inline' }, el('input', { type: 'checkbox', name: 'active', checked: s.active }), 'Ativo (visível para clientes)'),
        el('button', { type: 'submit', class: 'btn btn-small btn-primary' }, 'Guardar')),
      el('div', { class: 'row-actions svc-tools' },
        el('div', { class: 'svc-move' },
          el('button', { type: 'button', class: 'icon-btn small', 'aria-label': `Subir ${s.name}`, title: 'Subir', disabled: index === 0, onclick: () => moveService(groups, all, index, -1) }, '↑'),
          el('button', { type: 'button', class: 'icon-btn small', 'aria-label': `Descer ${s.name}`, title: 'Descer', disabled: index === all.length - 1, onclick: () => moveService(groups, all, index, 1) }, '↓')),
        el('button', { type: 'button', class: 'btn btn-small btn-danger', onclick: () => removeService(s) }, 'Apagar')),
      err);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      const f = form.elements;
      try {
        await api(`/api/admin/services/${s.id}`, { method: 'PUT', body: { name: f.name.value, durationMin: Number(f.durationMin.value), price: f.price.value, active: f.active.checked, category: chosenGroup(form, everyone), description: f.description.value } });
        toast('Serviço guardado.');
        loadServicesAdmin();
        loadServices();
      } catch (e) { err.textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
    });
    return form;
  }

  /** Troca o serviço com o de cima/baixo e grava a nova ordem (a mesma que as clientes veem). */
  /** Sobe/desce um serviço dentro do seu grupo (`all` são os serviços desse grupo); os outros grupos ficam como estão. */
  async function moveService(groups, all, index, delta) {
    const j = index + delta;
    if (j < 0 || j >= all.length) return;
    const moved = all.slice();
    [moved[index], moved[j]] = [moved[j], moved[index]];
    const ids = (groups || [{ items: all }]).flatMap((g) => (g.items === all ? moved : g.items)).map((x) => x.id);
    try {
      await api('/api/admin/services/order', { method: 'PUT', body: { ids } });
      await loadServicesAdmin();
      loadServices();
    } catch (e) { toast(e.message, true); }
  }

  async function removeService(s) {
    const ok = await askConfirm({
      title: 'Apagar este serviço?',
      text: `${s.name} deixa de aparecer às clientes e na gestão. As marcações já feitas com este serviço não são afetadas.`,
      ok: 'Apagar',
    });
    if (!ok) return;
    try {
      await api(`/api/admin/services/${s.id}`, { method: 'DELETE' });
      toast('Serviço apagado.');
      await loadServicesAdmin();
      loadServices();
    } catch (e) { toast(e.message, true); }
  }

  async function submitNewService(ev) {
    ev.preventDefault();
    const form = ev.currentTarget;
    const f = form.elements;
    $('#service-error').textContent = '';
    try {
      await api('/api/admin/services', { method: 'POST', body: { name: f.name.value, durationMin: Number(f.durationMin.value), price: f.price.value } });
      form.reset();
      toast('Serviço criado.');
      loadServicesAdmin();
      loadServices();
    } catch (e) { $('#service-error').textContent = e.data && e.data.fields ? Object.values(e.data.fields).join(' ') : e.message; }
  }

  /* ---------- Horário e regras ---------- */
  async function loadHours() {
    const box = $('#hours-rows');
    try {
      const [{ days }, { settings }] = await Promise.all([api('/api/admin/working-hours'), api('/api/admin/settings')]);
      box.replaceChildren(...days.map(hoursRow));
      $('#st-notice').value = settings.minNoticeMinutes;
      $('#st-advance').value = settings.maxAdvanceDays;
      $('#st-buffer').value = settings.bufferMinutes;
      $('#st-step').value = String(settings.slotStepMinutes);
    } catch (e) { box.replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  }

  function hoursRow(d) {
    const id = `wd${d.weekday}`;
    const t = (name, label, value) => el('div', { class: 'field' },
      el('label', { for: `${id}-${name}` }, label),
      el('input', { id: `${id}-${name}`, name, type: 'time', step: 300, value }));
    const closed = el('input', { type: 'checkbox', name: 'closed', checked: d.closed });
    const row = el('div', { class: `hours-row${d.closed ? ' closed' : ''}`, dataset: { weekday: d.weekday } },
      el('div', { class: 'hours-row-head' }, el('strong', {}, d.label),
        el('label', { class: 'check-inline' }, closed, 'Fechado')),
      el('div', { class: 'hours-times' },
        t('open', 'Abre', d.open), t('close', 'Fecha', d.close), t('breakStart', 'Pausa de', d.breakStart), t('breakEnd', 'Pausa até', d.breakEnd)));
    closed.addEventListener('change', () => row.classList.toggle('closed', closed.checked));
    return row;
  }

  async function submitHours(ev) {
    ev.preventDefault();
    $('#hours-error').textContent = '';
    const days = $$('#hours-rows .hours-row').map((r) => {
      const v = (n) => (r.querySelector(`[name="${n}"]`).value || '').slice(0, 5);
      return { weekday: Number(r.dataset.weekday), closed: r.querySelector('[name="closed"]').checked, open: v('open'), close: v('close'), breakStart: v('breakStart'), breakEnd: v('breakEnd') };
    });
    try {
      await api('/api/admin/working-hours', { method: 'PUT', body: { days } });
      toast('Horário guardado.');
    } catch (e) { $('#hours-error').textContent = e.message; }
  }

  async function submitSettings(ev) {
    ev.preventDefault();
    $('#settings-error').textContent = '';
    try {
      await api('/api/admin/settings', { method: 'PUT', body: { minNoticeMinutes: Number($('#st-notice').value), maxAdvanceDays: Number($('#st-advance').value), bufferMinutes: Number($('#st-buffer').value), slotStepMinutes: Number($('#st-step').value) } });
      state.config = await api('/api/config');
      toast('Regras guardadas.');
    } catch (e) { $('#settings-error').textContent = e.message; }
  }

  /* ================================================================
     Arranque
     ================================================================ */
  async function init() {
    // Se o ficheiro do logótipo ainda não existir, esconde-o em vez de mostrar uma imagem partida
    $$('.js-logo').forEach((img) => {
      const hide = () => { img.hidden = true; };
      if (img.complete && img.naturalWidth === 0) hide(); else img.addEventListener('error', hide);
    });
    try {
      state.config = await api('/api/config');
      $('#shop-name').textContent = state.config.shopName;
      $$('.js-shop-name').forEach((e) => { e.textContent = state.config.shopName; });
      if (state.config.tagline) $('#hero-tag').textContent = state.config.tagline;
      $('#booking-submit').textContent = submitLabel();
      applyRequestMode();
      applyPlan();
      applyVia();
      document.title = `Marcações · ${state.config.shopName}`;
      if (state.config.instagram) {
        $('#instagram-link').href = `https://www.instagram.com/${encodeURIComponent(state.config.instagram)}/`;
        $('#instagram-link').textContent = `Instagram @${state.config.instagram}`;
        $('#footer-instagram').hidden = IS_ADMIN_PAGE || $('#view-book').hidden;
      }
    } catch (e) {
      toast(e.message, true);
      state.config = { today: new Date().toISOString().slice(0, 10), maxDate: addDays(new Date().toISOString().slice(0, 10), 60), shopName: 'Salão' };
    }
    const manageMatch = !IS_ADMIN_PAGE && MANAGE_PATH.exec(location.pathname);
    if (manageMatch) { history.replaceState({ step: 'manage' }, ''); loadManage(manageMatch[1]); } else {
      const params = new URLSearchParams(location.search);
      document.body.classList.toggle('has-landing', feature('landing'));
      if (!IS_ADMIN_PAGE && feature('landing')) {
        history.replaceState({ step: 'home' }, '');
        showHome({ push: false });
      } else {
        history.replaceState({ step: 2 }, '');
        goStep(2, { focus: false, push: false });
      }
    }
    loadServices();
    loadBarbers();
    if ('serviceWorker' in navigator) swRegistration = navigator.serviceWorker.register('/sw.js').catch(() => null);
    handleDeepLink();
    checkSession();

    window.addEventListener('popstate', (ev) => showStepFromHistory((ev.state && ev.state.step) || 2));
    $('#back-btn').addEventListener('click', () => {
      if ($('#view-admin').hidden) { goBack(); return; }
      showPanel(currentPanel === 'settings' ? 'agenda' : 'settings');
    });
    $('#settings-btn').addEventListener('click', () => showPanel(currentPanel === 'settings' ? 'agenda' : 'settings'));
    $$('.settings-item[data-open]').forEach((b) => b.addEventListener('click', () => showPanel(b.dataset.open)));
    // Na área de gestão, tocar no logótipo atualiza a página e volta ao mesmo separador
    if (IS_ADMIN_PAGE) {
      $('.brand').addEventListener('click', (ev) => {
        ev.preventDefault();
        try { sessionStorage.setItem('bb_panel', currentPanel); } catch { /* sem armazenamento: abre na Agenda */ }
        location.reload();
      });
    }
    $('#client-form').addEventListener('submit', submitClient);
    $('#mg-reschedule').addEventListener('click', startReschedule);
    $$('.js-book').forEach((b) => b.addEventListener('click', () => goStep(2)));
    $('#svc-continue').addEventListener('click', () => { if (state.picked.length) goWithService(combine(state.picked)); });
    $('#cmp-close').addEventListener('click', () => $('#compare-dialog').close());
    // Stock de produtos
    $('#stock-new').addEventListener('click', () => openProduct(null));
    $('#stock-q').addEventListener('input', renderStock);
    $('#product-form').addEventListener('submit', submitProduct);
    $('#product-cancel').addEventListener('click', () => $('#product-dialog').close());
    $('#product-delete').addEventListener('click', deleteProduct);
    $('#stockmove-form').addEventListener('submit', submitStockMove);
    $('#stockmove-form').addEventListener('change', (ev) => { if (ev.target.name === 'kind') syncStockKind(); });
    $('#stockmove-cancel').addEventListener('click', () => $('#stockmove-dialog').close());
    $('#stockhist-close').addEventListener('click', () => $('#stockhist-dialog').close());
    $('#vp-form').addEventListener('submit', submitVisitProduct);
    $('#vp-cancel').addEventListener('click', () => $('#visit-product-dialog').close());
    $('#photo-view-close').addEventListener('click', () => $('#photo-view').close());
    $('#photo-view').addEventListener('click', (ev) => { if (ev.target === ev.currentTarget) $('#photo-view').close(); });
    $('#mg-cancel').addEventListener('click', cancelFromManage);
    $('#mg-proposal-yes').addEventListener('click', (ev) => answerProposal(true, ev.currentTarget));
    $('#mg-proposal-no').addEventListener('click', (ev) => answerProposal(false, ev.currentTarget));
    $('#pp-date').addEventListener('change', loadProposeSlots);
    $('#pp-cancel').addEventListener('click', () => $('#propose-dialog').close());
    $('#f-phone').addEventListener('input', livePhone);
    $('#m-phone').addEventListener('input', livePhone);
    // O aviso de um campo desaparece assim que a cliente o corrige
    const clearFieldError = (ev) => { if (ev.target.name) setFieldError($('#client-form'), ev.target.name, ''); };
    $('#client-form').addEventListener('input', clearFieldError);
    $('#client-form').addEventListener('change', clearFieldError);
    $('#cal-prev').addEventListener('click', () => shiftMonth(-1));
    $('#cal-next').addEventListener('click', () => shiftMonth(1));
    $('#book-again').addEventListener('click', () => startNewBooking());

    $('#push-enable').addEventListener('click', enablePush);
    $('#push-prompt-enable').addEventListener('click', enablePush);
    $('#push-disable').addEventListener('click', disablePush);
    $('#push-test').addEventListener('click', testPush);
    $('#login-form').addEventListener('submit', submitLogin);
    $('#login-cancel').addEventListener('click', () => $('#login-dialog').close());
    // Na página de gestão, fechar o login sem entrar volta à página pública
    $('#login-dialog').addEventListener('close', () => { if (IS_ADMIN_PAGE && !adm.authed) location.href = '/'; });
    $('#logout-btn').addEventListener('click', logout);
    $$('#main-tabs .tab[data-view]').forEach((t) => t.addEventListener('click', () => setView(t.dataset.view)));

    $$('.subtab').forEach((t) => t.addEventListener('click', () => showPanel(t.dataset.panel)));
    $('.subtabs').addEventListener('keydown', (ev) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
      const tabs = $$('.subtab');
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      const next = tabs[(i + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      next.click();
    });

    // Mudar de vista (Dia/Semana/Mês) volta sempre ao período de hoje
    $$('.seg-btn').forEach((b) => b.addEventListener('click', () => { adm.range = b.dataset.range; adm.anchor = state.config.today; loadAgenda(); }));
    $('#ag-prev').addEventListener('click', () => { adm.anchor = adm.range === 'month' ? shiftMonthOf(adm.anchor, -1) : addDays(adm.anchor, adm.range === 'day' ? -1 : -7); loadAgenda(); });
    $('#ag-next').addEventListener('click', () => { adm.anchor = adm.range === 'month' ? shiftMonthOf(adm.anchor, 1) : addDays(adm.anchor, adm.range === 'day' ? 1 : 7); loadAgenda(); });
    $('#ag-today').addEventListener('click', () => { adm.anchor = state.config.today; loadAgenda(); });

    $('#manual-form').addEventListener('submit', (ev) => submitManual(ev));
    $('#manual-cancel-edit').addEventListener('click', () => showPanel('agenda'));
    $('#bk-dialog-close').addEventListener('click', closeBookingDialog);
    // Tocar fora da janela fecha-a
    $('#bk-dialog').addEventListener('click', (ev) => {
      if (ev.target !== ev.currentTarget) return;
      const r = ev.currentTarget.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) closeBookingDialog();
    });
    $('#m-service').addEventListener('change', loadManualSlots);
    $('#m-barber').addEventListener('change', loadManualSlots);
    $('#barber-new').addEventListener('submit', submitNewBarber);
    $('#m-date').addEventListener('change', loadManualSlots);
    $('#block-form').addEventListener('submit', submitBlock);
    $$('#block-form [name="kind"]').forEach((r) => r.addEventListener('change', syncBlockKind));
    $('#service-new').addEventListener('submit', submitNewService);
    $('#hours-form').addEventListener('submit', submitHours);
    $('#settings-form').addEventListener('submit', submitSettings);
    $('#reviews-form').addEventListener('submit', submitReviews);
    $('#messages-form').addEventListener('submit', submitMessages);
    $('#profile-form').addEventListener('submit', submitProfile);
    $('#pay-form').addEventListener('submit', submitPayment);
    $('#pay-cancel').addEventListener('click', () => $('#pay-dialog').close());
    $('#pay-undo').addEventListener('click', undoPayment);
    $('#pay-owe').addEventListener('click', oweBooking);
    $('#pay-owe-clear').addEventListener('click', clearOwe);
    $('#pay-loyalty').addEventListener('change', syncPayLoyalty);
    $('#pay-voucher-check').addEventListener('click', checkVoucher);
    $('#extras-form').addEventListener('submit', submitExtras);
    ['#ex-landing', '#ex-loyalty', '#ex-vouchers'].forEach((s) => $(s).addEventListener('change', syncExtras));
    $('#ga-add').addEventListener('click', pickGalleryPhoto);
    $('#voucher-form').addEventListener('submit', createVoucherUi);
    $$('#cl-seg .seg-btn').forEach((b) => b.addEventListener('click', () => (b.dataset.view === 'vouchers' ? loadVouchers() : loadClients())));
    $('#cl-q').addEventListener('input', () => { clearTimeout(clientSearchTimer); clientSearchTimer = setTimeout(loadClients, 250); });
    $('#cl-back').addEventListener('click', loadClients);
    $('#cl-notes-form').addEventListener('submit', saveClientNotes);
    CL_NOTE_FIELDS.forEach((sel) => $(sel).addEventListener('input', (e) => fitTextarea(e.target)));
    $$('.rp-periods .seg-btn').forEach((b) => b.addEventListener('click', () => loadReports({ period: b.dataset.period })));
    ['#rp-from', '#rp-to'].forEach((s) => $(s).addEventListener('change', () => { $$('.rp-periods .seg-btn').forEach((x) => x.setAttribute('aria-pressed', 'false')); loadReports(); }));
    $('#rp-barber').addEventListener('change', () => loadReports());
    $('#m-repeat').addEventListener('change', (ev) => { $('#m-count-field').hidden = ev.target.value === '0'; });
    $('#msg-reminder').addEventListener('change', (ev) => { $('.msg-reminder-opts').hidden = !ev.target.checked; });
    $('#photo-file').addEventListener('change', (ev) => loadPhotoFile(ev.target.files[0]));
    $('#visit-photo-file').addEventListener('change', (ev) => uploadVisitPhoto(ev.target.files));
    ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach((t) => $('#crop-canvas').addEventListener(t, cropPointer));
    $('#crop-canvas').addEventListener('wheel', (ev) => { ev.preventDefault(); setZoom(crop.zoom * (ev.deltaY < 0 ? 1.08 : 1 / 1.08)); }, { passive: false });
    $('#crop-zoom').addEventListener('input', (ev) => setZoom(Number(ev.target.value)));
    $('#crop-in').addEventListener('click', () => setZoom(crop.zoom + 0.25));
    $('#crop-out').addEventListener('click', () => setZoom(crop.zoom - 0.25));
    $('#photo-save').addEventListener('click', savePhoto);
    $('#photo-other').addEventListener('click', () => { const input = $('#photo-file'); input.value = ''; input.click(); });
    $('#photo-cancel').addEventListener('click', () => $('#photo-dialog').close());
    $('#rv-email').addEventListener('change', syncReviewOptions);
    $('#approval-toggle').addEventListener('change', toggleApproval);
    $('#password-form').addEventListener('submit', submitPassword);
    $('#pw-show').addEventListener('change', (ev) => togglePasswordVisibility(ev.currentTarget.checked));
    $('#logout-others').addEventListener('click', logoutOthers);
    $('#otp-form').addEventListener('submit', submitOtp);
    $('#otp-back').addEventListener('click', () => showOtpStep(false));
    $('#twofa-start').addEventListener('click', startTwofa);
    $('#twofa-setup-form').addEventListener('submit', submitTwofaSetup);
    $('#twofa-setup-cancel').addEventListener('click', loadTwofa);
    $('#twofa-copy').addEventListener('click', copyRecoveryCodes);
    $('#twofa-codes-done').addEventListener('click', loadTwofa);
    $('#twofa-disable').addEventListener('click', () => openTwofaAction('disable'));
    $('#twofa-new-codes').addEventListener('click', () => openTwofaAction('codes'));
    $('#twofa-action-form').addEventListener('submit', submitTwofaAction);
    $('#twofa-action-cancel').addEventListener('click', loadTwofa);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
