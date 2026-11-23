# WhatsApp automático com a Twilio

A app envia por WhatsApp a **confirmação**, o **lembrete**, o **pedido de avaliação no Google**, o aviso de
**pedido não aceite/cancelado** e a **proposta de nova hora**. Sem as chaves da Twilio continua tudo por email.
Se o WhatsApp falhar, ou o limite do mês acabar, a mensagem segue **por email** (se a cliente o tiver dado).

> Atenção: com a Twilio o número passa para a API e **deixa de funcionar na app WhatsApp Business** nesse
> número (as chamadas e os SMS continuam normais). Quando isto estiver ligado, os botões de WhatsApp manual
> desaparecem da gestão (fica o botão SMS).

## 1. O que é preciso
1. Conta na Twilio **paga** (a de teste só envia para números verificados).
2. Conta **Meta Business** do salão (NIF e um documento do negócio). Demora, normalmente, 1 a 2 semanas no total.
3. O número do salão registado como "WhatsApp sender" na Twilio (Messaging > Senders > WhatsApp senders).
4. Os 6 modelos abaixo, criados em **Messaging > Content Template Builder**, categoria **Utility**, língua **Portuguese (PT)**,
   e enviados para aprovação da Meta (1 a 2 dias). Cada modelo tem um **Content SID** (começa por `HX`).

## 2. Configuração (`.env` no servidor, nunca no chat nem no Git)
```
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_WHATSAPP_FROM=+351912345678
TWILIO_WHATSAPP_MONTHLY_LIMIT=300
TWILIO_TPL_RECEIVED=HX...
TWILIO_TPL_CONFIRMED=HX...
TWILIO_TPL_REMINDER=HX...
TWILIO_TPL_CANCELLED=HX...
TWILIO_TPL_PROPOSAL=HX...
TWILIO_TPL_REVIEW=HX...
# opcional: texto da resposta automática a quem escreve para o número
TWILIO_AUTOREPLY_TEXT=
```
Reiniciar a app depois de mudar o `.env`. Na gestão, em Definições > Confirmações, lembretes e faltas, aparece
"WhatsApp automático ligado: X de 300 mensagens este mês".

## 3. Quem responde às mensagens
As clientes vão responder no WhatsApp. Essas respostas chegam à Twilio. Para a app responder sozinha ("este
número só envia avisos, ligue ou envie SMS para…"):

Twilio > Messaging > Senders > WhatsApp senders > (o número) > **Endpoint configuration**:
- **When a message comes in:** `https://O-SEU-ENDERECO/api/twilio/whatsapp` (método `POST`).

A app só aceita pedidos assinados pela Twilio (cabeçalho `X-Twilio-Signature`, com o `TWILIO_AUTH_TOKEN`).
O `BASE_URL` do `.env` tem de ser exatamente o endereço público (com `https://`).

## 4. Os 6 modelos (texto e variáveis)
Copiar o texto tal como está, com as variáveis `{{1}}`, `{{2}}`... pela mesma ordem.

**TWILIO_TPL_RECEIVED** (pedido recebido, ainda por aceitar)
```
Olá {{1}}! Recebemos o seu pedido de marcação na {{2}}: {{3}}, {{4}}. Ainda não está confirmado: respondemos assim que possível. Ver ou cancelar o pedido: {{5}}
```
Variáveis: 1 nome, 2 salão, 3 serviço, 4 dia e hora, 5 link da marcação.

**TWILIO_TPL_CONFIRMED** (marcação confirmada)
```
Olá {{1}}! A sua marcação na {{2}} está confirmada: {{3}}, {{4}}. Ver, alterar ou cancelar: {{5}}
```
Variáveis: iguais às do anterior.

**TWILIO_TPL_REMINDER** (lembrete)
```
Olá {{1}}! Lembrete da sua marcação na {{2}}: {{3}}, {{4}}. Se não puder vir, avise-nos aqui para libertar a hora: {{5}}
```
Variáveis: iguais.

**TWILIO_TPL_CANCELLED** (pedido não aceite ou marcação cancelada pelo salão)
```
Olá {{1}}! Infelizmente não temos disponibilidade para {{3}}, {{4}} na {{2}}. Pode pedir outro dia ou hora aqui: {{5}}
```
Variáveis: 1 nome, 2 salão, 3 serviço, 4 dia e hora, 5 link do site.

**TWILIO_TPL_PROPOSAL** (o salão propõe outra hora)
```
Olá {{1}}! Recebemos o seu pedido de {{3}} na {{2}} para {{4}}, mas nessa hora não temos vaga. Podemos {{5}}? Aceite ou escolha outra hora aqui: {{6}}
```
Variáveis: 1 nome, 2 salão, 3 serviço, 4 hora pedida, 5 hora proposta, 6 link da marcação.

**TWILIO_TPL_REVIEW** (pedido de avaliação no Google)
```
Olá {{1}}! Obrigado pela visita à {{2}}. Se gostou do resultado, deixe-nos uma avaliação no Google, ajuda-nos muito: {{3}}
```
Variáveis: 1 nome, 2 salão, 3 link da avaliação.

## 5. Testar antes de a Meta aprovar os modelos
A Twilio tem um ambiente de testes para WhatsApp (sandbox). Com `TWILIO_WHATSAPP_FROM=whatsapp:+14155238886`
e **sem** os `TWILIO_TPL_*`, a app envia texto livre (o mesmo texto dos modelos), que o telemóvel que "entrou" no
sandbox recebe. Confirmar as condições atuais na documentação da Twilio.

## 6. Limite do mês e custo
- O limite (por defeito 300) conta as mensagens **enviadas** em cada mês de calendário (hora de Lisboa).
- Aos **90%** e ao **100%** as donas recebem uma notificação no telemóvel. Passado o limite, não sai mais
  WhatsApp nesse mês e as mensagens seguem por email.
- Cada marcação gasta cerca de 3 mensagens (confirmação, lembrete e avaliação), 4 com uma proposta de hora.
