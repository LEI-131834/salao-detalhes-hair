'use strict';
// Ficha de anamnese capilar: as perguntas (uma só definição, usada pela página da cliente, pela
// validação no servidor e pela ficha de cliente na gestão).
// Tipos: text (uma linha), long (várias linhas), date, single (escolha única), multi (várias escolhas).
// Opções "exclusivas" (Nenhum, Não se aplica…) não se combinam com outras. Uma opção com `other: true`
// abre um campo de texto ("Outra situação: ...").

const NONE = new Set(['Nenhum', 'Nenhuma', 'Não se aplica', 'Não tenho alergias conhecidas']);

const yn = ['Sim', 'Não'];
const ynk = ['Sim', 'Não', 'Não sei'];

const SECTIONS = [
  {
    id: 'dados', title: 'Dados pessoais', intro: 'Preencha com atenção. O nome e o email são obrigatórios.',
    questions: [
      { id: 'nome', label: 'Nome completo', type: 'text', required: true, max: 80, autocomplete: 'name' },
      { id: 'nascimento', label: 'Data de nascimento', type: 'date' },
      { id: 'email', label: 'Email', type: 'text', input: 'email', required: true, max: 254, autocomplete: 'email' },
      { id: 'telemovel', label: 'Telemóvel', type: 'text', input: 'tel', max: 20, autocomplete: 'tel' },
      { id: 'morada', label: 'Morada', type: 'text', max: 150, autocomplete: 'street-address' },
      { id: 'localidade', label: 'Localidade', type: 'text', max: 80, autocomplete: 'address-level2' },
      { id: 'codigo_postal', label: 'Código postal', type: 'text', max: 12, autocomplete: 'postal-code' },
      { id: 'concelho', label: 'Concelho', type: 'text', max: 80 },
      { id: 'profissao', label: 'Profissão', type: 'text', max: 80, autocomplete: 'organization-title' },
    ],
  },
  {
    id: 'motivo', title: 'Motivo da consulta e evolução', intro: 'Se não souber responder a alguma pergunta, indique «Não sei».',
    questions: [
      { id: 'preocupacao', label: 'Tem alguma preocupação com o seu cabelo ou couro cabeludo?', type: 'single', options: yn },
      { id: 'motivo_principal', label: 'Qual é o principal motivo que o/a leva a procurar ajuda?', type: 'long', max: 600 },
      { id: 'inicio', label: 'Há quanto tempo começou o problema?', type: 'single',
        options: ['Há menos de 1 mês', 'Há 1 a 3 meses', 'Há mais de 3 meses e menos de 1 ano', 'Há 1 ano ou mais', 'Não sei', 'Não se aplica'] },
      { id: 'evolucao', label: 'Como tem evoluído o problema?', type: 'single',
        options: ['Mantém-se igual', 'Tem melhorado', 'Tem piorado', 'Varia ao longo do tempo', 'Não sei', 'Não se aplica'] },
      { id: 'alteracoes_cabelo', label: 'Desde o início do problema, notou alguma alteração no cabelo?', type: 'multi',
        options: ['Está mais fino', 'Está mais crespo', 'Mudou de cor', 'Está mais quebradiço', 'Não notei alterações', 'Não sei', 'Não se aplica'], exclusive: ['Não notei alterações', 'Não sei', 'Não se aplica'] },
      { id: 'sintomas', label: 'Que sintomas tem ou teve no couro cabeludo?', type: 'multi',
        options: ['Dor', 'Comichão', 'Ardor', 'Inflamação', 'Crostas', 'Feridas', 'Caspa', 'Oleosidade', 'Odor', 'Descamação', 'Sensibilidade', 'Nenhum'] },
      { id: 'episodios', label: 'Já teve episódios semelhantes anteriormente?', type: 'single', options: ynk },
      { id: 'episodios_quando', label: 'Se respondeu «Sim», quando ocorreram e como se manifestaram?', type: 'long', max: 600 },
      { id: 'lesoes', label: 'Tem alguma lesão noutras zonas do corpo? Se sim, descreva-a e indique onde se encontra. Se não tiver, escreva «Não».', type: 'long', max: 600 },
    ],
  },
  {
    id: 'saude', title: 'Histórico de saúde, alimentação e família', optional: true,
    intro: 'As perguntas desta secção são opcionais. Nas perguntas com várias respostas, se selecionar «Nenhuma» ou «Nenhum», não selecione outras opções.',
    questions: [
      { id: 'problema_saude', label: 'Tem alguma doença ou problema de saúde? Se sim, qual? Pode responder «Não» ou «Não sei».', type: 'long', max: 600 },
      { id: 'ultimos_12_meses', label: 'Nos últimos 12 meses, teve alguma das seguintes situações?', type: 'multi',
        options: ['Doença', 'Cirurgia', 'Internamento', 'Nenhuma', { label: 'Outra situação', other: true }] },
      { id: 'ultimos_12_meses_desc', label: 'Se selecionou alguma situação, descreva-a e indique quando ocorreu.', type: 'long', max: 600 },
      { id: 'acontecimentos', label: 'Teve outros acontecimentos importantes na sua vida que queira referir? Quais e quando?', type: 'long', max: 600 },
      { id: 'doenca_cronica', label: 'Tem alguma doença crónica?', type: 'single', options: ynk },
      { id: 'doenca_cronica_qual', label: 'Se respondeu «Sim», qual ou quais doenças crónicas tem?', type: 'long', max: 600 },
      { id: 'hormonas', label: 'Tem algum dos seguintes problemas de saúde ou alterações hormonais?', type: 'multi',
        options: ['Diabetes', 'Alterações da tiroide', 'Alterações do ciclo menstrual', 'Menopausa', 'Nenhum', 'Não sei', { label: 'Outro problema ou alteração', other: true }] },
      { id: 'contracetivos', label: 'Utiliza algum dos seguintes métodos contracetivos?', type: 'multi',
        options: ['DIU', 'Pílula', 'Implante contracetivo', 'Nenhum', 'Não se aplica', { label: 'Outro método', other: true }] },
      { id: 'cardiovascular', label: 'Tem alguma doença cardiovascular? Se sim, qual? Pode responder «Não» ou «Não sei».', type: 'long', max: 600 },
      { id: 'dispositivo', label: 'Tem algum dispositivo implantado relacionado com uma doença cardiovascular?', type: 'single', options: ynk },
      { id: 'dispositivo_qual', label: 'Se respondeu «Sim», qual é o dispositivo implantado?', type: 'long', max: 600 },
      { id: 'medicamentos', label: 'Que medicamentos toma atualmente e por que motivo? Se não tomar medicamentos, escreva «Não tomo».', type: 'long', max: 600 },
      { id: 'situacoes_12_meses', label: 'Nos últimos 12 meses, passou por alguma das seguintes situações?', type: 'multi',
        options: ['Iniciou uma dieta', 'Perdeu peso', 'Aumentou de peso', 'Teve dificuldades emocionais', 'Teve períodos de stress', 'Nenhuma', { label: 'Outra situação', other: true }] },
      { id: 'suplementos', label: 'Toma suplementos?', type: 'single', options: yn },
      { id: 'suplementos_quais', label: 'Se respondeu «Sim», quais os suplementos e por que motivo os toma?', type: 'long', max: 600 },
      { id: 'alergias', label: 'Tem alguma alergia conhecida?', type: 'multi',
        options: ['A medicamentos', 'A alimentos', 'A cosméticos', 'Não tenho alergias conhecidas', 'Não sei', { label: 'Outra alergia', other: true }] },
      { id: 'alergias_desc', label: 'Se indicou alguma alergia, especifique a substância ou o produto e a reação que costuma ter.', type: 'long', max: 600 },
      { id: 'filhos', label: 'Quantos filhos tem? Se não tiver, escreva «0».', type: 'text', max: 40 },
      { id: 'gravidez', label: 'Se já esteve grávida, indique a data aproximada da última gravidez (mês e ano). Se não se aplicar, deixe em branco.', type: 'text', max: 60 },
      { id: 'alimentacao', label: 'Quais dos seguintes alimentos e bebidas consome habitualmente?', type: 'multi',
        options: ['Carne', 'Peixe', 'Legumes', 'Fruta', 'Alimentos processados', 'Bebidas alcoólicas', 'Café', 'Chá', 'Água', 'Refrigerantes'] },
      { id: 'familia_cronica', label: 'Alguém da sua família tem alguma doença crónica? Se sim, indique qual e o grau de parentesco. Não indique nomes. Pode responder «Não» ou «Não sei».', type: 'long', max: 600 },
      { id: 'familia_anemia', label: 'Alguém da sua família tem ou teve anemia? Se sim, indique o grau de parentesco. Não indique nomes. Pode responder «Não» ou «Não sei».', type: 'long', max: 600 },
      { id: 'familia_calvicie', label: 'Alguém da sua família tem calvície ou queda de cabelo acentuada?', type: 'single', options: ynk },
      { id: 'familia_calvicie_quem', label: 'Se respondeu «Sim», indique o grau de parentesco.', type: 'long', max: 600 },
    ],
  },
  {
    id: 'habitos', title: 'Cuidados e hábitos capilares',
    questions: [
      { id: 'quimicos', label: 'Que tratamentos químicos faz ou fez no cabelo?', type: 'multi', options: ['Coloração', 'Descoloração', 'Alisamento', 'Nenhum'] },
      { id: 'quimicos_desde', label: 'Se faz ou fez tratamentos químicos, há quanto tempo começou?', type: 'single',
        options: ['Há menos de 1 ano', 'Há 1 a 2 anos', 'Há mais de 2 anos e menos de 5 anos', 'Há 5 anos ou mais', 'Não sei', 'Não se aplica'] },
      { id: 'produtos_equipamentos', label: 'Quais dos seguintes produtos, acessórios ou equipamentos utiliza habitualmente?', type: 'multi',
        options: ['Gel', 'Laca', 'Boné', 'Touca', 'Capacete', 'Chapéu', 'Penteados presos', 'Prancha de alisamento', 'Secador', 'Escova de cabelo', 'Nenhum'] },
      { id: 'lavagem', label: 'Com que frequência lava o cabelo?', type: 'single',
        options: ['Mais de uma vez por dia', 'Todos os dias', 'Cerca de 4 vezes por semana', '3 vezes por semana', '2 vezes por semana', '1 vez por semana', 'Menos de 1 vez por semana'] },
      { id: 'produtos_usados', label: 'Que produtos utiliza no cabelo e no couro cabeludo? Indique, se possível, os nomes dos produtos ou das marcas.', type: 'long', max: 600 },
      { id: 'fios', label: 'Como descreveria os seus fios de cabelo?', type: 'multi', options: ['Brilhantes', 'Opacos', 'Ásperos', 'Macios', 'Não sei'] },
      { id: 'pontas', label: 'Como estão as pontas do seu cabelo?', type: 'multi', options: ['Quebradiças', 'Com pontas duplas', 'Sem alterações aparentes', 'Não sei'] },
      { id: 'couro_cabeludo', label: 'Atualmente, o seu couro cabeludo apresenta alguma destas características?', type: 'multi',
        options: ['Oleosidade', 'Descamação', 'Vermelhidão', 'Manchas', 'Caspa', 'Odor', 'Nenhuma', 'Não sei'] },
      { id: 'outras', label: 'Tem alguma outra preocupação com o cabelo ou o couro cabeludo, ou alguma informação que queira acrescentar?', type: 'long', max: 1000 },
    ],
  },
];

const optLabel = (o) => (typeof o === 'string' ? o : o.label);
const isOther = (o) => typeof o === 'object' && o.other === true;
const exclusiveSet = (q) => new Set(q.exclusive || [...q.options.map(optLabel)].filter((l) => NONE.has(l) || l === 'Nenhum' || l === 'Nenhuma'));

/** A definição que a página da cliente recebe (sem nada que só interesse ao servidor). */
function publicDefinition() {
  return SECTIONS.map((s) => ({
    ...s,
    questions: s.questions.map((q) => ({
      ...q,
      options: q.options ? q.options.map((o) => (typeof o === 'string' ? { label: o } : o)) : undefined,
      exclusive: q.options ? [...exclusiveSet(q)] : undefined,
    })),
  }));
}

// Caracteres de controlo e invisíveis (largura zero, separadores de linha) que não fazem sentido numa resposta
const STRIP = new RegExp('[' + [[0, 8], [11, 12], [14, 31], [0x200B, 0x200F], [0x2028, 0x202E], [0xFEFF, 0xFEFF]].map(([a, b]) => String.fromCharCode(a) + '-' + String.fromCharCode(b)).join('') + ']', 'g');
const clean = (v, max) => String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(STRIP, '').trim().slice(0, max);

/**
 * Valida as respostas contra as perguntas. Devolve { answers, errors }: `answers` só tem perguntas
 * respondidas, com texto limpo; `errors` lista o que falta ou está errado (mensagens para a cliente).
 * Opções são comparadas com a lista (ignora lixo). Em "outra", o texto vem como "Outra situação: …".
 */
function validate(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const answers = {};
  const errors = [];
  for (const section of SECTIONS) {
    for (const q of section.questions) {
      const v = raw[q.id];
      if (q.type === 'text' || q.type === 'long') {
        const t = q.type === 'text' ? clean(v, q.max || 600).replace(/\s+/g, ' ') : clean(v, q.max || 600);
        if (t) answers[q.id] = t;
      } else if (q.type === 'date') {
        const t = clean(v, 10);
        if (t) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(t)) || t < '1900-01-01' || t > new Date().toISOString().slice(0, 10)) errors.push(`${q.label}: data inválida.`);
          else answers[q.id] = t;
        }
      } else if (q.type === 'single') {
        const t = clean(v, 120);
        if (t) {
          if (!q.options.map(optLabel).includes(t)) errors.push(`${q.label}: resposta inválida.`);
          else answers[q.id] = t;
        }
      } else if (q.type === 'multi') {
        const list = Array.isArray(v) ? v : (v ? [v] : []);
        const picked = [];
        for (const item of list.slice(0, 20)) {
          const t = clean(item, 200);
          if (!t) continue;
          const base = t.includes(': ') ? t.slice(0, t.indexOf(': ')) : t;
          const opt = q.options.find((o) => optLabel(o) === base);
          if (!opt) { errors.push(`${q.label}: resposta inválida.`); continue; }
          const text = isOther(opt) && t.includes(': ') ? `${base}: ${clean(t.slice(t.indexOf(': ') + 2), 120)}` : base;
          if (!picked.some((p) => (p.includes(': ') ? p.slice(0, p.indexOf(': ')) : p) === base)) picked.push(text.endsWith(': ') ? base : text);
        }
        const ex = exclusiveSet(q);
        const exclusivePicked = picked.filter((p) => ex.has(p));
        if (exclusivePicked.length && picked.length > 1) errors.push(`${q.label}: «${exclusivePicked[0]}» não se combina com outras opções.`);
        else if (picked.length) answers[q.id] = picked;
      }
    }
  }
  if (!answers.nome || answers.nome.length < 2) errors.unshift('Indique o nome completo.');
  else if (answers.nome.includes('�')) errors.unshift('O nome tem caracteres inválidos.');
  return { answers, errors };
}

/** As respostas em secções legíveis, para a ficha de cliente: [{ title, items: [{ label, value }] }]. */
function readable(answers) {
  const out = [];
  for (const section of SECTIONS) {
    const items = [];
    for (const q of section.questions) {
      const v = answers[q.id];
      if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
      let value = Array.isArray(v) ? v.join(', ') : v;
      if (q.type === 'date') value = value.split('-').reverse().join('/');
      items.push({ id: q.id, label: q.label, value });
    }
    if (items.length) out.push({ id: section.id, title: section.title, items });
  }
  return out;
}

module.exports = { SECTIONS, publicDefinition, validate, readable };
