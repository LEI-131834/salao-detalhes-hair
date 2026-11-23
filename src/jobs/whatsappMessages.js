'use strict';
// Textos das mensagens de WhatsApp automáticas. Cada uma tem as variáveis {{1}}, {{2}}... do modelo que a
// dona cria na Twilio (ver deploy/whatsapp-twilio.md) e um texto livre equivalente (para o ambiente de testes).
const { config } = require('../config');
const time = require('../lib/time');

const firstName = (row) => String(row.customer_name || '').split(' ')[0];
const whenText = (iso) => {
  const s = time.toLocalParts(iso);
  return `${time.WEEKDAYS_LONG[s.weekday]}, ${time.formatDate(s.date)} às ${s.time}`;
};
const manageUrl = (row) => `${config.baseUrl}/marcacao/${row.public_token}`;

/**
 * kind: received | confirmed | reminder | cancelled | proposal | review
 * Devolve { template, variables, body }.
 */
function build(kind, row, { reviewUrl = config.googleReviewUrl } = {}) {
  const shop = config.shopName;
  const name = firstName(row);
  const base = [name, shop, row.service_name, whenText(row.start_at)];
  switch (kind) {
    case 'received': {
      const v = [...base, manageUrl(row)];
      return { template: kind, variables: v, body: `Olá ${v[0]}! Recebemos o seu pedido de marcação na ${v[1]}: ${v[2]}, ${v[3]}. Ainda não está confirmado: respondemos assim que possível. Ver ou cancelar o pedido: ${v[4]}` };
    }
    case 'confirmed': {
      const v = [...base, manageUrl(row)];
      return { template: kind, variables: v, body: `Olá ${v[0]}! A sua marcação na ${v[1]} está confirmada: ${v[2]}, ${v[3]}. Ver, alterar ou cancelar: ${v[4]}` };
    }
    case 'reminder': {
      const v = [...base, manageUrl(row)];
      return { template: kind, variables: v, body: `Olá ${v[0]}! Lembrete da sua marcação na ${v[1]}: ${v[2]}, ${v[3]}. Se não puder vir, avise-nos aqui para libertar a hora: ${v[4]}` };
    }
    case 'cancelled': {
      const v = [...base, config.baseUrl];
      return { template: kind, variables: v, body: `Olá ${v[0]}! Infelizmente não temos disponibilidade para ${v[2]}, ${v[3]} na ${v[1]}. Pode pedir outro dia ou hora aqui: ${v[4]}` };
    }
    case 'proposal': {
      const v = [name, shop, row.service_name, whenText(row.start_at), whenText(row.proposed_start_at), manageUrl(row)];
      return { template: kind, variables: v, body: `Olá ${v[0]}! Recebemos o seu pedido de ${v[2]} na ${v[1]} para ${v[3]}, mas nessa hora não temos vaga. Podemos ${v[4]}? Aceite ou escolha outra hora aqui: ${v[5]}` };
    }
    case 'review': {
      const v = [name, shop, reviewUrl];
      return { template: kind, variables: v, body: `Olá ${v[0]}! Obrigado pela visita à ${v[1]}. Se gostou do resultado, deixe-nos uma avaliação no Google, ajuda-nos muito: ${v[2]}` };
    }
    default:
      throw new Error(`Mensagem de WhatsApp desconhecida: ${kind}`);
  }
}

/** A resposta automática a quem escreve para o número que envia os avisos. */
function autoReply() {
  if (config.twilio.autoReply) return config.twilio.autoReply;
  const contact = config.shopContact ? ` para ${config.shopContact}` : '';
  return `Obrigado pela mensagem! Este número só envia avisos automáticos da ${config.shopName}. Para falar connosco, ligue ou envie um SMS${contact}.`;
}

module.exports = { build, autoReply };
