'use strict';
// Ficha de anamnese capilar (página da cliente): as perguntas vêm do servidor, uma secção de cada vez.
(() => {
  const $ = (s) => document.querySelector(s);
  const state = { sections: [], step: 0, answers: {}, other: {}, sending: false, draft: null, locked: new Set() };

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(k));
    return n;
  };

  async function api(path, opts = {}) {
    const res = await fetch(path, { method: opts.method || 'GET', headers: opts.body ? { 'Content-Type': 'application/json' } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Não foi possível concluir. Tente de novo.');
    return data;
  }

  const answerOf = (q) => state.answers[q.id];

  function fieldFor(q) {
    const id = `q-${q.id}`;
    const wrap = el('div', { class: `field anam-q${q.type === 'single' || q.type === 'multi' ? ' anam-choice' : ''}`, 'data-q': q.id });
    const label = (tag = 'label') => el(tag, tag === 'label' ? { for: id } : { class: 'anam-legend' }, q.label, q.required ? el('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null);
    if (q.type === 'text' || q.type === 'date') {
      const input = el('input', {
        id, type: q.type === 'date' ? 'date' : (q.input || 'text'), maxlength: q.max, autocomplete: q.autocomplete,
        inputmode: q.input === 'tel' ? 'tel' : q.input === 'email' ? 'email' : undefined,
        max: q.type === 'date' ? new Date().toISOString().slice(0, 10) : undefined, min: q.type === 'date' ? '1900-01-01' : undefined,
        value: answerOf(q) || '', readonly: state.locked.has(q.id),
        oninput: (e) => { state.answers[q.id] = e.target.value; e.target.removeAttribute('aria-invalid'); },
      });
      wrap.append(label(), input);
    } else if (q.type === 'long') {
      wrap.append(label(), el('textarea', { id, rows: 3, maxlength: q.max, oninput: (e) => { state.answers[q.id] = e.target.value; } }, answerOf(q) || ''));
    } else {
      const fs = el('fieldset', { class: 'anam-options' });
      fs.append(label('legend'));
      const multi = q.type === 'multi';
      const current = multi ? (answerOf(q) || []) : [answerOf(q)];
      const exclusive = new Set(q.exclusive || []);
      q.options.forEach((o, i) => {
        const oid = `${id}-${i}`;
        const checked = current.some((c) => c === o.label || (o.other && typeof c === 'string' && c.startsWith(`${o.label}: `)));
        const input = el('input', { id: oid, type: multi ? 'checkbox' : 'radio', name: id, value: o.label });
        input.checked = checked;
        const row = el('label', { class: 'anam-opt', for: oid }, input, el('span', {}, o.label));
        fs.append(row);
        let textInput = null;
        if (o.other) {
          textInput = el('input', { type: 'text', class: 'anam-other', maxlength: 120, placeholder: 'Qual?', 'aria-label': `${o.label}: indique qual`, hidden: !checked,
            value: (state.other[q.id] || (current.find((c) => typeof c === 'string' && c.startsWith(`${o.label}: `)) || '').slice(o.label.length + 2)) });
          textInput.addEventListener('input', () => { state.other[q.id] = textInput.value; sync(); });
          fs.append(textInput);
        }
        const sync = () => {
          if (multi) {
            const picked = [...fs.querySelectorAll('input[type=checkbox]')].filter((c) => c.checked).map((c) => c.value);
            const out = picked.map((p) => {
              const opt = q.options.find((x) => x.label === p);
              return opt && opt.other && state.other[q.id] ? `${p}: ${state.other[q.id].trim()}` : p;
            });
            state.answers[q.id] = out;
          } else {
            const c = fs.querySelector('input[type=radio]:checked');
            state.answers[q.id] = c ? c.value : '';
          }
        };
        input.addEventListener('change', () => {
          if (multi && input.checked) {
            // «Nenhum», «Não se aplica»…: ao escolher uma, as outras desmarcam-se (e ao contrário)
            const boxes = [...fs.querySelectorAll('input[type=checkbox]')];
            if (exclusive.has(o.label)) boxes.filter((b) => b !== input).forEach((b) => { b.checked = false; });
            else boxes.filter((b) => exclusive.has(b.value)).forEach((b) => { b.checked = false; });
          }
          fs.querySelectorAll('.anam-other').forEach((t) => { t.hidden = !t.previousElementSibling.querySelector('input').checked; });
          sync();
        });
      });
      wrap.append(fs);
    }
    wrap.append(el('p', { class: 'field-error', role: 'alert' }));
    return wrap;
  }

  function render() {
    const s = state.sections[state.step];
    const last = state.step === state.sections.length - 1;
    $('#anam-step-label').textContent = `Passo ${state.step + 1} de ${state.sections.length}`;
    $('#anam-section-title').textContent = s.title;
    $('#anam-section-intro').textContent = s.intro || '';
    $('#anam-progress').replaceChildren(...state.sections.map((_, i) => el('span', { class: i <= state.step ? 'on' : '' })));
    $('#anam-fields').replaceChildren(...s.questions.map(fieldFor));
    $('#anam-consent-box').hidden = !last;
    $('#anam-prev').hidden = state.step === 0;
    $('#anam-next').textContent = last ? 'Enviar ficha' : 'Seguinte';
    $('#anam-error').textContent = '';
    $('#anam-section-title').focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }

  /** Valida o passo atual (só o que é obrigatório e os formatos); devolve true se pode avançar. */
  function checkStep() {
    let ok = true;
    for (const q of state.sections[state.step].questions) {
      const box = $(`[data-q="${q.id}"]`);
      const err = box.querySelector('.field-error');
      err.textContent = '';
      const v = String(state.answers[q.id] || '').trim();
      if (q.required && !v) { err.textContent = 'Este campo é obrigatório.'; ok = false; }
      else if (q.input === 'email' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { err.textContent = 'Indique um email válido.'; ok = false; }
      else if (q.input === 'tel' && v && !/^(?:\+351|00351|351)?\s?9\d[\d\s.-]{7,}$/.test(v)) { err.textContent = 'Indique um telemóvel com 9 dígitos, ou deixe em branco.'; ok = false; }
      if (!ok && !$('.anam-q [aria-invalid]')) box.querySelector('input, textarea')?.setAttribute('aria-invalid', 'true');
    }
    if (!ok) { const first = document.querySelector('.field-error:not(:empty)'); if (first) first.closest('.anam-q').scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    return ok;
  }

  async function submit() {
    if (state.sending) return;
    if (!$('#anam-consent').checked) { $('#anam-consent-error').textContent = 'Para enviar a ficha, aceite o tratamento dos seus dados.'; return; }
    $('#anam-consent-error').textContent = '';
    if ($('#anam-website').value) return; // spam
    state.sending = true;
    $('#anam-next').disabled = true;
    $('#anam-error').textContent = '';
    try {
      await api('/api/ficha', { method: 'POST', body: { answers: state.answers, consent: true, ...(state.token ? { token: state.token } : {}) } });
      // Primeira marcação: a ficha está feita, envia agora o pedido que ficou guardado
      if (state.draft) {
        try {
          const r = await api('/api/bookings', { method: 'POST', body: state.draft.body });
          try { sessionStorage.removeItem('salao.pedido'); } catch { /* sem armazenamento */ }
          location.href = r.manageUrl || '/';
          return;
        } catch (e) {
          $('#anam-done-text').textContent = `A ficha ficou guardada, mas não conseguimos enviar o pedido de marcação: ${e.message} Volte à página de marcações e escolha outra hora.`;
          $('#anam-done-link').hidden = false;
          try { sessionStorage.removeItem('salao.pedido'); } catch { /* sem armazenamento */ }
        }
      }
      $('#anam-form').hidden = true;
      $('#anam-done').hidden = false;
      $('#anam-done h2').focus?.();
      window.scrollTo({ top: 0 });
    } catch (e) {
      $('#anam-error').textContent = e.message;
    } finally {
      state.sending = false;
      $('#anam-next').disabled = false;
    }
  }

  async function init() {
    try {
      // Link pessoal (/ficha/<código>): a ficha fica sempre na cliente a quem o salão a enviou
      const m = /^\/ficha\/([A-Za-z0-9_-]{16,64})\/?$/.exec(location.pathname);
      state.token = m ? m[1] : null;
      const def = await api(state.token ? `/api/ficha?t=${encodeURIComponent(state.token)}` : '/api/ficha');
      state.sections = def.sections;
      if (def.prefill) for (const [k, v] of Object.entries(def.prefill)) if (v) state.answers[k] = v;
      // Vem da primeira marcação: os dados já preenchidos (telemóvel e email ficam fixos, para ligar a ficha à marcação)
      if (new URLSearchParams(location.search).get('primeira') === '1') {
        try { state.draft = JSON.parse(sessionStorage.getItem('salao.pedido')); } catch { state.draft = null; }
        if (state.draft && state.draft.body) {
          const b = state.draft.body;
          Object.assign(state.answers, { nome: b.name || '', email: b.email || '', telemovel: b.phone || '' });
          state.locked = new Set(['email', 'telemovel']);
          $('#anam-first-note').hidden = false;
        } else state.draft = null;
      }
      $('#anam-shop').textContent = def.shopName || '';
      document.title = `Ficha de anamnese capilar · ${def.shopName || ''}`.trim();
      $('#anam-loading').hidden = true;
      $('#anam-form').hidden = false;
      render();
    } catch (e) {
      $('#anam-loading').textContent = e.message;
    }
  }

  $('#anam-next').addEventListener('click', () => {
    if (!checkStep()) return;
    if (state.step === state.sections.length - 1) submit();
    else { state.step += 1; render(); }
  });
  $('#anam-prev').addEventListener('click', () => { state.step = Math.max(0, state.step - 1); render(); });
  $('#anam-form').addEventListener('submit', (e) => e.preventDefault());
  init();
})();
