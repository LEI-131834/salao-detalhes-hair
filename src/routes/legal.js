'use strict';
// Termos e política de privacidade (ligados na caixa "Aceito os termos…" da marcação).
const express = require('express');
const { config } = require('../config');
const { esc, page } = require('../lib/simplePage');

const router = express.Router();

router.get('/privacidade', (req, res) => {
  const shop = esc(config.shopName);
  const contact = config.shopContact
    ? `pelo contacto <strong>${esc(config.shopContact)}</strong> ou diretamente no salão`
    : 'diretamente no salão';
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(page('Termos e privacidade', `
    <p class="muted small">Ao fazer uma marcação online aceita estes termos e o tratamento dos seus dados descrito abaixo.</p>

    <h2>Quem trata os seus dados</h2>
    <p><strong>${shop}</strong>, responsável pelas marcações. Para qualquer questão sobre os seus dados contacte-nos ${contact}.</p>

    <h2>Que dados guardamos</h2>
    <ul>
      <li>Nome, email e telemóvel que indicar na marcação.</li>
      <li>Os dados da marcação: serviço, cabeleireira, dia e hora.</li>
      <li>Se preencher a <strong>ficha de anamnese capilar</strong>: as suas respostas sobre o cabelo, o couro cabeludo, hábitos e saúde (dados de saúde, só com o seu consentimento). Só as cabeleireiras do salão as veem, e servem para preparar e acompanhar os seus tratamentos. Pode pedir para as apagar a qualquer momento.</li>
      <li>Se assinar no salão o <strong>consentimento de proteção de dados</strong>: o que autorizou, o nome e a assinatura, para o salão poder provar o que foi autorizado. Pode retirar qualquer autorização a qualquer momento.</li>
      <li>Por segurança, o endereço IP de onde a marcação foi feita, apagado automaticamente ao fim de 30 dias.</li>
    </ul>

    <h2>Para que usamos</h2>
    <ul>
      <li>Gerir a sua marcação: confirmá-la, lembrá-la e entrar em contacto consigo se for preciso alterar ou cancelar (por telemóvel, WhatsApp ou email).</li>
      <li>Depois do serviço, enviar-lhe <strong>um único pedido de avaliação</strong> no Google, por email ou WhatsApp. Pode recusar a qualquer momento: cada email tem um link para deixar de os receber.</li>
    </ul>
    <p>Não enviamos publicidade e <strong>não vendemos nem partilhamos os seus dados com terceiros para fins comerciais</strong>. Usamos apenas serviços técnicos necessários (alojamento do site e da base de dados, e envio de email), só para estes fins. Alguns destes prestadores (Netlify, Turso, Resend) guardam ou processam dados em servidores nos Estados Unidos, ao abrigo das cláusulas contratuais-tipo aprovadas pela Comissão Europeia.</p>

    <h2>Durante quanto tempo</h2>
    <p>Enquanto forem necessários para gerir as marcações e o histórico de clientes. Pode pedir a qualquer momento que sejam apagados.</p>

    <h2>Os seus direitos</h2>
    <p>Pode pedir para consultar, corrigir ou apagar os seus dados, opor-se ao seu tratamento ou retirar o consentimento, ${contact}. Tem ainda o direito de apresentar reclamação à Comissão Nacional de Proteção de Dados (<a class="link" href="https://www.cnpd.pt" rel="noopener noreferrer" target="_blank">www.cnpd.pt</a>).</p>

    <h2>Termos das marcações</h2>
    <ul>
      <li>As marcações online estão sujeitas à disponibilidade da agenda e são confirmadas no ecrã ao concluir.</li>
      <li>Se não puder comparecer, avise o salão com a maior antecedência possível.</li>
      <li>O salão pode, por motivo imprevisto, alterar ou cancelar uma marcação, entrando em contacto consigo para combinar outra hora.</li>
      <li>Os preços indicados são os praticados no salão e pagam-se no local.</li>
    </ul>`, { className: 'legal-page' }));
});

// Vale de oferta: página para imprimir ou enviar (o código é o segredo)
router.get('/vale/:code', async (req, res) => {
  const vouchers = require('../services/vouchers');
  const clock = require('../lib/clock');
  const v = /^VO-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(req.params.code) ? await vouchers.getVoucher(req.app.locals.db, req.params.code, clock.now()) : null;
  res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' });
  if (!v) return res.status(404).send(page('Vale não encontrado', '<p>Verifique o código do vale.</p>'));
  const ok = v.status === 'active';
  res.send(page('Vale de oferta', `
    <div class="voucher ${ok ? '' : 'voucher-off'}">
      <p class="voucher-shop">${esc(config.shopName)}</p>
      <p class="voucher-kind">Vale de oferta</p>
      <p class="voucher-value">${esc(v.valueLabel)}</p>
      ${v.recipient ? `<p class="voucher-for">Para <strong>${esc(v.recipient)}</strong></p>` : ''}
      ${v.buyer ? `<p class="voucher-from">Oferta de ${esc(v.buyer)}</p>` : ''}
      <p class="voucher-code">${esc(v.code)}</p>
      <p class="voucher-meta">${ok ? `Válido até ${esc(v.expiresLabel)}${v.balanceCents < v.valueCents ? ` · saldo ${esc(v.balanceLabel)}` : ''}` : esc(v.statusLabel)}</p>
      ${config.shopAddress ? `<p class="voucher-meta">${esc(config.shopAddress)}</p>` : ''}
    </div>
    <p class="muted small">Apresente este código no salão. Marque online e diga que tem um vale.</p>`, { className: 'voucher-page' }));
});

module.exports = router;
