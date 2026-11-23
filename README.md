# Salão — Marcações online (modelo genérico, várias cabeleireiras)

Sistema web de pedidos de marcação para um **salão com duas (ou mais) cabeleireiras**. Ainda sem marca: o tema é neutro (cinzentos) e os nomes e serviços são de exemplo [A CONFIRMAR].

**Como funciona (modo de pedidos, ligado por defeito):** a cliente **não vê a agenda nem as horas ocupadas**. Escolhe Serviço → Cabeleireira (ou "Sem preferência") → Dia → Hora → os seus dados, e envia um **pedido de marcação**. Qualquer hora dentro do horário do salão pode ser pedida (só ficam de fora dias fechados, folgas e bloqueios). O pedido **não ocupa a agenda**: o salão recebe-o em "Pedidos por aceitar", vê a sua própria disponibilidade e **aceita ou recusa**. Se o pedido chocar com outra marcação já aceite, a gestão avisa e pede confirmação antes de aceitar. A cliente recebe email ao enviar ("pedido recebido, ainda não confirmado") e outro ao ser aceite ou recusada, e pode mudar ou cancelar o pedido pelo link do email (mudar volta a ficar por aceitar). Em Definições → "Pedidos de marcação" pode desligar-se o modo: as clientes passam a ver as horas livres e a marcação fica logo confirmada.

- **Várias cabeleireiras:** cada cabeleireira tem a sua agenda (a mesma hora pode ser marcada com cabeleireiras
  diferentes), a sua **folga semanal** e os seus **bloqueios** (férias, consultas…). Com um só
  cabeleireira ativa, o passo da escolha é saltado automaticamente.
- **Separadores da equipa** no topo da agenda: **Equipa** (a visão da dona, com as marcações de todos e um
  resumo de marcações e faturação prevista por cabeleireira) e um separador para cada cabeleireira, incluindo a dona
  (marcado em Definições → Cabeleireiras → "É a dona"). Cada telemóvel lembra o último separador aberto.
- **Talão no fim da marcação:** a cliente vê a marcação como um talão de supermercado (serviço, cabeleireira,
  dia, hora e o TOTAL em baixo), com os botões do calendário e o telefone do salão (`SHOP_CONTACT`).
- **Agenda da gestão** em grelha horária: vistas Próximas / Dia / Semana / Mês,
  **filtro por cabeleireira** (cada um com a sua cor) e, na vista **Dia com "Todos"**, uma coluna por
  cabeleireira lado a lado. Tocar num espaço livre abre "Nova marcação" já com o dia, a hora e a cabeleireira.
- **Estética:** tema claro e sóbrio: marfim #F6F1EA, café #2B1F17 (texto e botões) e latão
  #93683A (destaques), Playfair Display nos títulos e Jost no texto, servidos pelo próprio site.
  As cores estão todas em variáveis no topo de `public/styles.css`; o selo (tesoura) e os ícones da
  app estão em `public/img/`. O nome e a frase da marca vêm do `.env` (`SHOP_NAME`, `SHOP_TAGLINE`).

- **Stack:** Node.js 22.13+, Express 5, SQLite (ficheiro local com o `node:sqlite` do próprio Node; ou Turso
  na nuvem com o `@libsql/client`), HTML/CSS/JS sem framework, `node-cron`, Resend (email), CallMeBot (WhatsApp), Web Push.
- **Alojamento:** Netlify (plano gratuito) + Turso (base de dados), ou qualquer servidor Node.js.
- **Fuso horário:** tudo em `Europe/Lisbon`. As datas são guardadas em UTC na base de dados e
  convertidas para a hora de Lisboa (com as mudanças de hora de verão/inverno tratadas).
- **Idioma:** português de Portugal, datas `dd/mm/aaaa`, horas em formato 24 h.

---

## 1. Instalação

```bash
npm install
cp .env.example .env        # no Windows: copy .env.example .env
npm run hash-password       # gera o ADMIN_PASSWORD_HASH para o .env
npm run seed                # serviços de exemplo + horário por defeito
npm start                   # http://localhost:3000
```

Depois de `npm run hash-password`, cole a linha gerada no `.env` **com aspas simples**
(o hash bcrypt tem caracteres `$`). Preencha também o `SESSION_SECRET` com um texto aleatório
longo:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

O seed cria **serviços e preços de exemplo [A CONFIRMAR]** típicos de salão (corte clássico,
fade, barba, corte + barba, criança, acabamentos — ver `src/db/seed.js`), **três cabeleireiras de
exemplo** (Ricardo; Tiago, com folga à quarta; Bruno, com folga ao sábado) e um **horário de exemplo
[A CONFIRMAR]**: terça a sexta 09:00–19:30 com pausa 13:00–14:00, sábado 09:00–17:00, domingo e
segunda fechado. As horas são oferecidas de 15 em 15 minutos e, por defeito, sem intervalo entre
clientes. Tudo ajustável em Definições. Pode correr várias vezes: não apaga nem duplica nada.

> A base de dados local usa o SQLite que vem com o Node (`node:sqlite`), sem módulos nativos. O módulo
> nativo do libSQL rebentava de vez em quando no Windows ao terminar o processo; o `@libsql/client` só
> se usa para o Turso na nuvem (por HTTP).

### Modo de desenvolvimento

Sem `CALLMEBOT_APIKEY`/`SHOP_WHATSAPP` e sem `RESEND_API_KEY`, nada é enviado: as mensagens
de WhatsApp e os emails são **escritos na consola** do servidor. O servidor avisa no arranque o
que falta configurar, mas não falha. `npm run dev` reinicia o servidor quando altera ficheiros.

Para mostrar a app a alguém ou testá-la no telemóvel, `npm run tunel` abre um túnel rápido do
Cloudflare (precisa do `cloudflared` instalado) e mostra o link `https://….trycloudflare.com` na consola.
O link muda sempre que se reinicia. Usa `TRUST_PROXY=loopback` para que a entrada na gestão funcione
pelo túnel. Atenção: com as palavras-passe de teste, qualquer pessoa com o link consegue entrar na gestão.

### Testes

```bash
npm test
```

Cobrem: cálculo de slots (pausas, fecho, duração, grelha de 15 min), sobreposições,
antecedência mínima/máxima, mudanças de hora, concorrência real (8 threads a marcar o mesmo
slot ao mesmo tempo sobre o mesmo ficheiro SQLite → exatamente 1 sucesso), job de review
(atraso de X horas, idempotência, reinícios, janela de 48 h, opt-out, falhas) com relógio
simulado, WhatsApp e email simulados, e a API HTTP (CSRF, login, honeypot, privacidade).

---

## 2. Configuração dos serviços externos

### WhatsApp ao salão (CallMeBot)

Sempre que umo cliente faz uma marcação **online**, o salão recebe, por exemplo:

> Nova marcação: João Silva (912345678) - Corte + barba com Ricardo - sexta 16/10 às 15:30 (45 min).

Para ativar:

1. Siga as instruções da página oficial:
   <https://www.callmebot.com/blog/free-api-whatsapp-messages/>. Em resumo: adicione o número
   do bot (indicado nessa página, pode mudar) aos contactos do telemóvel da gestão e envie-lhe
   pelo WhatsApp a mensagem `I allow callmebot to send me messages`.
2. O bot responde com a sua **apikey**.
3. No `.env`:
   ```
   SHOP_WHATSAPP=+351912345678
   CALLMEBOT_APIKEY=1234567
   ```
4. Reinicie o servidor e faça uma marcação de teste.

**Atenção:** o CallMeBot é um serviço **gratuito e não oficial**, sem garantias e com limites de
utilização (mensagens podem atrasar ou falhar). Por isso o envio nunca bloqueia nem faz falhar
a marcação: faz até 2 tentativas e, se falhar, regista o erro na consola e na tabela
`notification_log` (visível no painel em *Agenda → Registo de notificações*). Para algo mais
robusto pode migrar depois para a **API oficial do WhatsApp Business (Cloud API)**: todo o
código está isolado em `src/notifiers/whatsapp.js`; basta reimplementar a função
`sendOwnerWhatsApp(text)` mantendo o mesmo retorno.

### Notificações na app da gestão (recomendado)

O site pode ser instalado no telemóvel como app. O salão recebe então uma notificação a cada
marcação online, mesmo com a app fechada; ao tocar, abre a agenda nesse dia. Usa *Web Push*,
o sistema oficial dos browsers: é gratuito, fiável e não depende de serviços de terceiros.

1. Gere as chaves **uma única vez** e copie-as para o `.env`:
   ```bash
   npm run vapid-keys
   ```
   (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT=mailto:o-seu-email`). Se trocar
   as chaves mais tarde, os telemóveis já registados têm de voltar a ativar.
2. O site tem de estar em **HTTPS** (em produção já é obrigatório; `localhost` serve para testes).
3. Instalar a app no telemóvel da gestão:
   - **Android (Chrome):** abrir o site → menu ⋮ → *Instalar app* / *Adicionar ao ecrã principal*.
   - **iPhone (iOS 16.4 ou mais recente):** abrir no **Safari** → *Partilhar* → *Adicionar ao
     ecrã principal*. No iPhone as notificações **só funcionam na app instalada**, não no Safari.
4. Abrir a app pelo ícone (instalada a partir de `/gestao`, abre logo na Gestão), entrar e, na **Agenda**, tocar em **Ativar**
   no cartão *Notificações neste telemóvel* e aceitar. O botão **Testar** envia uma notificação
   de teste. Pode ativar em vários telemóveis.

As notificações continuam a chegar mesmo que a sessão do painel expire. Dispositivos que
desinstalem a app são removidos automaticamente. O WhatsApp (CallMeBot) continua a funcionar em
paralelo se estiver configurado; para o desligar, basta apagar `CALLMEBOT_APIKEY` do `.env`.

### Email de pedido de review (Resend)

1. Crie conta em <https://resend.com> e gere uma **API key** → `RESEND_API_KEY`.
2. **Importante:** para enviar emails **para as clientes**, o Resend exige um **domínio
   verificado** (ex.: `barbeariacentral.pt`). Em *Domains*, adicione o domínio e crie no seu fornecedor
   de DNS os registos que o Resend indicar (SPF/DKIM). Depois use, por exemplo:
   ```
   EMAIL_FROM=Salão Central <marcacoes@barbeariacentral.pt>
   ```
3. **Sem domínio verificado** só é possível usar `EMAIL_FROM=onboarding@resend.dev` e o Resend
   **só entrega emails ao endereço do próprio dona da conta** (modo de teste). Serve para
   experimentar, não paro clientes reais.

O job corre a cada minuto e envia o email `REVIEW_DELAY_HOURS` horas (por defeito 3) depois da
hora de **fim** da marcação. Garantias:

- nunca envia duas vezes (cada marcação é "reservada" de forma atómica antes do envio);
- se o servidor esteve desligado, envia os pendentes quando volta, **exceto** os que já têm
  mais de 48 h de atraso (esses são ignorados);
- não envia para marcações apagadas, marcações manuais sem email, nem emails que pediram para
  não receber (link de opt-out no rodapé de cada email, com token único);
- se o Resend falhar, tenta de novo no minuto seguinte, até 3 tentativas.

O email é de propósito curto e pessoal (texto simples, sem imagens nem botões), assinado com o
`OWNER_NAME`: assim o Gmail tende a pô-lo na caixa Principal e não em Promoções.

Para testar sem esperar 3 horas, simule a passagem do tempo:

```bash
npm run review:run -- --now=2026-10-16T19:30     # hora de Lisboa
npm run review:run -- --plus-hours=5             # agora + 5 horas
```

### Avaliações no Google (painel)

Tudo se configura em **Definições → Avaliações no Google** (só a dona):

- **Link de avaliação:** cole o link do Google (substitui o `GOOGLE_REVIEW_URL` do `.env`, que fica só como valor inicial).
- **Email automático** (ligado por defeito): sai 1, 2, 3, 4, 6, 12 ou 24 horas depois do fim do serviço, para quem
  deixou email. Desligado, nada é enviado e as clientes continuam disponíveis para o pedido por WhatsApp.
  Precisa do Resend configurado (ver acima); o painel avisa se faltar ou se estiver em modo de teste.
- **Pedir por WhatsApp** (desligado por defeito): mostra na Agenda a lista "Por pedir avaliação" com um botão
  que abre o WhatsApp com a mensagem pronta. Cada cabeleireira vê só os seus clientes.
- Pré-visualização do email e da mensagem de WhatsApp, e quantos pedidos saíram nos últimos 30 dias.
- Cada cliente recebe **um único pedido** (por email ou por WhatsApp), nunca os dois.

### Link de avaliação do Google

O `GOOGLE_REVIEW_URL` deve abrir diretamente a janela de avaliação. Duas formas de o obter:

- **Pelo Perfil da Empresa no Google:** pesquise o nome do salão no Google com a conta
  dona do perfil → *Pedir avaliações* → copie o link (`https://g.page/r/.../review`).
- **Pelo Place ID:** encontre o Place ID em
  <https://developers.google.com/maps/documentation/places/web-service/place-id> (Place ID
  Finder) e use `https://search.google.com/local/writereview?placeid=<PLACE_ID>`.

Enquanto o `GOOGLE_REVIEW_URL` não estiver definido, os pedidos ficam em espera (não se perdem,
dentro da janela de 48 h).

---

## 3. Como o salão usa o painel

A área de gestão **não tem botão no site**: abre-se no endereço próprio, por defeito
`https://o-seu-dominio.pt/gestao` (mude-o em `ADMIN_PATH` no `.env` para algo só seu, ex.:
`/gestao-x7k2`). Guarde-o nos favoritos ou instale-o como app (ver notificações). Depois de
entrar com a palavra-passe aparece diretamente a **Gestão**:

| Secção | Para que serve |
|---|---|
| **Agenda** | Vistas Próximas, Dia, Semana (grelha horária a deslizar) e Mês. Por cima, o **filtro de cabeleireiras** ("Todos" ou uma cabeleireira). No Dia com "Todos" aparece uma coluna por cabeleireira. Cada marcação mostro cliente, contactos, serviço, preço e cabeleireira; **WhatsApp: confirmação/lembrete** abrem o WhatsApp com a mensagem pronta; **Editar** muda cabeleireira, serviço, dia, hora e dados; **Apagar** cancela (em dois toques). |
| **Pedidos por aceitar** | Opcional (Definições → "Aprovar marcações do site"): as marcações online ficam por aceitar até as aceitar ou recusar, com mensagem pronta no WhatsApp. Desligado por defeito. |
| **Pedir avaliação** | Opcional (Definições): lista das clientes atendidos nos últimos 7 dias com botão para pedir avaliação no Google por WhatsApp. Precisa do `GOOGLE_REVIEW_URL`. |
| **Nova marcação** | Para quem liga, manda mensagem ou aparece no salão. Escolhe-se o **cabeleireira** e o serviço; só o nome da cliente é obrigatório. Mostra as horas livres dessa cabeleireira; se escolher uma hora ocupada, na folga ou bloqueada, avisa e deixa **forçar** depois de confirmar. |
| **Bloqueios** | Para **todo o salão** (fechada) ou **só uma cabeleireira**: umas horas (almoço, consulta…) ou dias inteiros (férias, faltas). Avisa se já houver marcações nesse período. |
| **Cabeleireiras** | Definições → Cabeleireiras: adicionar, editar (nome, especialidade, folga semanal), desativar, reordenar (a ordem é a que as clientes veem) e remover. Não deixa remover uma cabeleireira com marcações futuras (passe-as a outro com Editar) nem ficar sem nenhuma cabeleireira ativa. |
| **Serviços** | Criar, editar (nome, duração, preço), desativar, apagar e reordenar. Alterar um serviço não mexe nas marcações já feitas. |
| **Horário** | Abertura, fecho e pausa do salão por dia da semana, dias fechados, e as regras de marcação online (antecedência mínima e máxima, horas de X em X minutos e **intervalo entre clientes**, aplicado na agenda de cada cabeleireira). |

A sessão expira ao fim de 12 horas (configurável com `SESSION_HOURS`). **Sair** termina-a logo.

### Confirmações, lembretes, a cliente gerir a marcação e faltas

Em **Definições → Confirmações, lembretes e faltas** (só a dona):

- **Email de confirmação** logo a seguir a marcar (também nas marcações manuais com email e quando um pedido é
  aceite), com o botão **"Ver, alterar ou cancelar"**. Se o salão mudar a hora ou cancelar, a cliente recebe email.
- **Lembrete por email** 2, 3, 6, 12, 24 ou 48 horas antes (quem marca já dentro desse prazo não recebe).
- **Página da marcação** (`/marcacao/<código>`, o link dos emails e do ecrã final): a cliente vê a marcação,
  **muda o dia/hora** (mesmo serviço e cabeleireira) ou **cancela**, até X horas antes (configurável). O salão
  recebe o aviso no WhatsApp/app.
- **Faltas:** na agenda, depois da hora, "Não apareceu" (e "Afinal veio" para desfazer). As marcações mostram
  "já faltou N×" (último ano) e quem faltou não recebe pedido de avaliação. Opcionalmente, quem atingir o limite
  de faltas deixa de conseguir marcar online.

### Clientes, caixa, relatórios e marcações repetidas

- **Clientes** (separador): lista com pesquisa (nome, telemóvel ou email), visitas, faltas, última e próxima
  marcação. A **ficha** mostra os contactos (ligar/WhatsApp), totais (visitas, gasto, faltas, cliente desde),
  o serviço e a cabeleireira habituais, **notas** (ex.: "máquina 2 dos lados") e o histórico. Tocar no nome do
  cliente numa marcação abre a ficha. A cliente é reconhecido pelo telemóvel (ou email, ou nome).
- **Caixa:** "Cobrar" em cada marcação: método (dinheiro, MB Way, cartão, outro), valor (por defeito o preço) e
  gorjeta; "Anular pagamento" para corrigir.
- **Relatórios** (separador): hoje, semana, mês, mês passado, ano ou datas à escolha; faturação, recebido,
  gorjetas, taxa de faltas, por cabeleireira (com a **comissão**, definida em Cabeleireiras), caixa por método e serviços
  mais vendidos; **exportar para Excel (CSV)** para o contabilista.
- **Marcações repetidas:** na nova marcação, "Repetir" de 1 a 8 semanas, 2 a 12 vezes. As datas ocupadas são
  saltadas (e indicadas). Ao apagar, escolhe-se "só esta" ou "esta e as seguintes".
- Cada cabeleireira com conta vê só os seus clientes e o seu relatório.

### Página de apresentação, fidelização, vales e vários serviços

Tudo isto liga e desliga em **Definições → Página, fidelização e vales** (só a dona).

- **Página de apresentação:** quem abre o site vê primeiro um texto "Sobre nós", a galeria de cortes, a equipa
  (com fotos), os preços, o horário, a morada com mapa (o Google Maps só carrega quando a cliente toca em
  "Mostrar mapa"), os botões para o Google Maps e o Waze, o telefone e o Instagram. O botão "Marcar agora" está
  sempre visível. A galeria é gerida no mesmo painel (até 24 fotos quadradas, a centrar e aproximar). Desligada, o
  site abre diretamente na escolha do serviço.
- **Cartão de fidelização:** é automático e não precisa de cartão em papel. Cada visita feita conta como um
  carimbo; o 5.º, 6.º, 8.º, 10.º ou 12.º corte é grátis (à escolha). A cliente vê os carimbos no talão e na
  página da marcação. Na agenda aparece "★ corte grátis", e em "Cobrar" a opção "Usar o corte grátis". Anular o
  pagamento devolve o corte grátis.
- **Vales de oferta:** criados em Clientes → Vales (valor, para quem, oferta de quem), com validade de 3 meses
  a 2 anos. Cada vale tem uma página para imprimir ou enviar por WhatsApp (`/vale/VO-XXXX-XXXX`). Ao cobrar,
  escreve-se o código: o vale paga até ao saldo e o resto é pago por outro método. Se faltar saldo, o vale
  continua com o que sobra. Anular o pagamento devolve o saldo. Só a dona pode anular um vale.
- **Vários serviços na mesma marcação:** a cliente escolhe até 4 serviços (ex.: corte + barba), as durações e
  os preços somam-se, e só aparecem as cabeleireiras que fazem todos esses serviços.
- Não há pagamento online: tudo se paga no salão.

### Horário próprio e serviços de cada cabeleireira

Em **Definições → Cabeleireiras**, cada cabeleireira tem:
- **Horário próprio** por dia da semana (ou "igual ao salão"), além da folga semanal.
- **Serviços:** os que não faz (não aparece às clientes para esse serviço) e preço/duração próprios. As clientes
  veem o preço e a duração de cada cabeleireira ao escolher.

### Fotos das cabeleireiras

Em **Definições → Cabeleireiras → Pôr foto** (a dona, para qualquer cabeleireira) ou em **Conta e segurança → A minha
foto** (cada cabeleireira, para si): escolhe-se uma foto do telemóvel, arrasta-se para centrar e aproxima-se com a
barra, dois dedos ou a roda do rato. A foto é recortada em quadrado (400×400, JPEG) no próprio browser antes de
ser enviada e aparece no lugar das iniciais: na escolha da cabeleireira pela cliente, nos separadores e na agenda.
Fica guardada na base de dados (máx. 200 KB) e é servida em `/api/barbers/<id>/photo`, com cache.

### Contas: a dona e cada cabeleireira

- O login pergunta **"Quem é?"**. O **dona** (marcado em Cabeleireiras → "É a dona") entra com a palavra-passe da
  gestão (`ADMIN_PASSWORD_HASH`, com verificação em dois passos opcional) e vê e gere tudo.
- Cada **cabeleireira** entra com a sua palavra-passe, que a dona define em **Definições → Cabeleireiras → Acesso à
  gestão** ("Dar acesso" / "Repor" / "Tirar acesso"; mínimo 10 caracteres). A cabeleireira só vê a sua agenda, as
  suas marcações, pedidos e bloqueios; pode criar/editar/apagar as dele, bloquear a sua agenda, mudar a sua
  palavra-passe e ativar as notificações no telemóvel (recebe só as marcações dele). Não vê serviços, equipa,
  horário, regras, segurança nem o registo de notificações. Tudo isto é verificado no servidor, não só escondido.
- Desativar ou remover uma cabeleireira, repor-lhe a palavra-passe ou tirar-lhe o acesso termina logo as sessões dele.
- As notificações de cada marcação online chegam aos telemóveis da dona e da cabeleireira dessa marcação.

### Conta: palavra-passe e verificação em dois passos

Em **Gestão → Conta**:

- **Mudar palavra-passe:** pede a atual e a nova (mínimo 10 caracteres). Os outros dispositivos
  com sessão iniciada têm de voltar a entrar. A partir daqui a palavra-passe fica na base de dados
  (o `ADMIN_PASSWORD_HASH` do `.env` só serve para o primeiro acesso).
- **Verificação em dois passos (recomendado):** carregar em **Ativar**, ler o código QR com uma app
  autenticadora (Google Authenticator, Microsoft Authenticator ou a app Palavras-passe do iPhone),
  escrever o código de 6 dígitos e **guardar os 10 códigos de recuperação** que aparecem (só são
  mostrados uma vez). A partir daí o login pede a palavra-passe e o código da app. Pode marcar
  *Lembrar este dispositivo durante 30 dias*.
- **Terminar sessão nos outros dispositivos:** útil se entrou num telemóvel ou computador alheio.
  Também faz os dispositivos "lembrados" voltarem a pedir o código.

**Recuperação (no servidor):**

```bash
npm run reset-password    # esqueceu a palavra-passe: define uma nova e termina todas as sessões
npm run reset-2fa         # perdeu o telemóvel e os códigos de recuperação: desliga a 2FA
```

---

## 4. Backup da base de dados

**No Netlify (Turso):** o Turso guarda cópias automáticas e permite repor a base de dados
num momento anterior (painel do Turso → a base de dados → *Restore*). Para uma cópia própria:

```bash
turso db shell <nome-da-bd> .dump > backup-AAAA-MM-DD.sql
```

**Num servidor próprio (ficheiro local):** os dados estão em `data/salao.db` (ou `DB_FILE`).

```bash
npm run backup                     # cria backups/salao-AAAA-MM-DD_HHMM.db
npm run backup -- /mnt/disco/backups
```

O script usa `VACUUM INTO`, por isso é seguro correr com o servidor ligado. **Não copie
apenas o `.db` com o servidor a correr** (o modo WAL também usa os ficheiros `-wal`/`-shm`).
Para restaurar: pare o servidor, substitua o ficheiro (e apague os `-wal`/`-shm` antigos) e arranque.

---

## 5. Publicar

Em produção defina sempre: `NODE_ENV=production`, `BASE_URL=https://o-seu-dominio.pt`,
um `SESSION_SECRET` forte (>= 32 caracteres, **novo**, não o de desenvolvimento),
`ADMIN_PASSWORD_HASH`, `ADMIN_PATH` e chaves VAPID novas (`npm run vapid-keys`).
Com configurações inseguras o site recusa arrancar.

### Opção recomendada — Netlify (gratuito) + Turso

O site (páginas, imagens, tipos de letra) é servido pela rede do Netlify; a API corre numa
função (`netlify/functions/api.js`, o mesmo Express) e os pedidos de avaliação/limpezas numa
função agendada a cada 15 minutos (`netlify/functions/tarefas.js`). Os dados ficam no Turso.

1. **Turso** (turso.tech, plano gratuito): crie uma base de dados na região **AWS us-east-2
   (Ohio)** — a mesma das funções do Netlify, para respostas rápidas. Copie o URL
   (`libsql://…turso.io`) e crie um token (*Create Token*, leitura e escrita).
2. **GitHub:** ponha o projeto num repositório **privado** (o `.env` e `data/` já estão no `.gitignore`).
3. **Netlify:** *Add new site → Import from Git* → escolha o repositório. O `netlify.toml` já
   define tudo (build `npm run build:netlify`, pasta `dist`, funções).
4. Em *Site configuration → Environment variables* defina: `NODE_ENV=production`, `BASE_URL`,
   `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `SESSION_SECRET`, `ADMIN_PASSWORD_HASH`, `ADMIN_PATH`,
   `SHOP_NAME`, `SHOP_CONTACT`, `SHOP_ADDRESS`, `SHOP_INSTAGRAM`, `OWNER_NAME`, `GOOGLE_REVIEW_URL`,
   `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` e, se usar, `RESEND_API_KEY`,
   `EMAIL_FROM`, `SHOP_WHATSAPP`, `CALLMEBOT_APIKEY`. (`TRUST_PROXY` não é preciso: no Netlify
   o IP da cliente vem do cabeçalho próprio da Netlify.)
5. Publique (*Deploy site*). Na primeira execução as tabelas, os serviços e o horário são
   criados automaticamente.
6. **Domínio:** *Domain management → Add domain* (ex.: `barbeariacentral.pt`) e siga as instruções de
   DNS; o HTTPS é ativado sozinho. Depois atualize `BASE_URL` e publique de novo.
7. No telemóvel da gestão: abrir `https://o-dominio/<ADMIN_PATH>`, instalar no ecrã inicial
   e voltar a ativar as notificações (Definições → Notificações).

> **Créditos do plano gratuito:** o Netlify dá 300 créditos/mês e **cada publicação gasta
> cerca de 15**. O tráfego de um salão gasta muito pouco, mas evite publicar muitas vezes
> seguidas: junte as alterações e publique de uma vez. Se os créditos acabarem o site fica
> em pausa até ao mês seguinte. Pode desligar as publicações automáticas em
> *Deploys → Stop builds* e publicar só quando quiser.

Para experimentar a versão Netlify localmente: `npm run build:netlify` (gera `dist/`) e
`npx netlify-cli dev`.

### Alternativa — servidor próprio (VPS, Railway, Render…)

**VPS com Ubuntu (ex.: OVHcloud VPS-1):** está tudo pronto em [`deploy/GUIA.md`](deploy/GUIA.md).
`npm run pacote` cria o pacote e `deploy/instalar.sh` instala no VPS, de uma vez, o Node.js, o serviço,
o Nginx, o HTTPS, a firewall e as cópias diárias. Para atualizar, use `deploy/atualizar.sh`.

Noutras plataformas:

1. Node.js 20+, `npm ci --omit=dev`, crie o `.env` e arranque com `npm start` (pm2/systemd).
2. Atrás de um proxy HTTPS (Nginx + Let's Encrypt) defina `TRUST_PROXY=1`.
3. Base de dados: ficheiro local num **disco persistente** (`DB_FILE`) ou o Turso (`DATABASE_URL`).
   Em plataformas com disco efémero use o Turso, senão cada reinício apaga as marcações.

---

## 6. Segurança e privacidade (resumo)

Testado com uma bateria de ataques reais (ficheiros secretos, força bruta, CSRF, injeção SQL,
XSS, tipos de dados maliciosos, corpos gigantes, fuga de dados) e com testes automáticos.

- **Área de gestão escondida** (`ADMIN_PATH`), fora dos motores de busca (`noindex`).
  Isto só reduz tentativas casuais; a proteção real são os pontos seguintes.
- **Força bruta:** 10 tentativas falhadas por IP a cada 15 min e 100 por hora no total; com uma
  palavra-passe de 10+ caracteres e bcrypt, adivinhá-la é impraticável.
- **Verificação em dois passos** opcional (TOTP, RFC 6238): chave cifrada na BD (AES-256-GCM),
  cada código só serve uma vez, códigos de recuperação guardados só como hash. Exige um
  `SESSION_SECRET` fixo (se este mudar, use `npm run reset-2fa`).
- **Mudar a palavra-passe termina as outras sessões abertas.**
- Em produção o servidor **recusa arrancar** sem HTTPS, sem `SESSION_SECRET` forte ou sem
  palavra-passe configurada. Cookie de sessão com prefixo `__Host-` em HTTPS.
- Notificações só para serviços de push oficiais (impede usar o servidor contra terceiros).
- Limites anti-abuso nas marcações por IP, por email e por telemóvel; honeypot anti-bots.
- Nomes limpos de caracteres invisíveis (não dá para disfarçar texto na agenda).
- Os IPs das marcações são apagados ao fim de 30 dias (RGPD).
- No servidor: `.env` só legível pela dona (`chmod 600 .env`), pasta `data/` fora do alcance
  web (já é), backups guardados noutro sítio, e sistema/Node atualizados (`npm audit`).


- Palavra-passe da gestão guardada apenas como hash bcrypt; sessão em cookie `httpOnly`,
  `SameSite=Lax`, `Secure` em HTTPS, com expiração; na BD só fica o HMAC do token.
- CSRF: verificação de origem em todos os pedidos que alteram dados + token CSRF por sessão nas
  rotas de gestão.
- `helmet` (CSP restritiva, sem scripts inline), limites de pedidos (mais apertados no login e
  na criação de marcações), body limitado a 10 KB, honeypot anti-spam, limite de 3 marcações
  futuras ativas e 5 por dia por email.
- Validação de todos os dados no servidor; tudo o que é mostrado no HTML é escapado.
- A API pública só devolve serviços e horas livres; nunca dados de outras clientes.
- Tipos de letra servidos pelo próprio site (sem pedidos ao Google Fonts).
- RGPD: consentimento explícito na marcação, opt-out dos emails de review. Lembre-se de
  apagar periodicamente dados antigos que já não precise e de ter uma política de privacidade.

## 7. Limitações conhecidas

- Lembretes e confirmações saem por email; por SMS/WhatsApp automático seria preciso um serviço pago.
- Um serviço por marcação: combinações (ex.: corte + barba) criam-se como serviço próprio.
- Remarcar pelo link mantém o serviço e a cabeleireira; para mudar de cabeleireira, a cliente cancela e marca de novo.
- A verificação em dois passos existe só para a conta da dona.
- No Netlify o pedido de avaliação por email sai até 15 minutos depois da hora prevista
  (a função agendada corre a cada 15 minutos) e a primeira abertura depois de algum tempo
  parado pode demorar 1–2 segundos.
- CallMeBot sem garantias de entrega (ver acima).

## Para adaptar a um salão real

Enquanto não houver dados reais, o projeto usa valores de exemplo:

- Nome e frase (`SHOP_NAME`, `SHOP_TAGLINE`), quem assina os emails (`OWNER_NAME`).
- Cabeleireiras, folgas e especialidades (Definições → Cabeleireiras ou `src/db/seed.js`).
- Serviços, durações e preços (Definições → Serviços) e horário.
- Morada (`SHOP_ADDRESS`), contacto (`SHOP_CONTACT`), Instagram (`SHOP_INSTAGRAM`) e WhatsApp (`SHOP_WHATSAPP`).
- Link de avaliação do Google (`GOOGLE_REVIEW_URL`).
- Logótipo e cores da marca (ícones em `public/img/`, variáveis no topo de `public/styles.css`).
- Endereço da gestão em produção (`ADMIN_PATH`, algo difícil de adivinhar).

## Estrutura

```
server.js                 arranque no servidor próprio (Express + cron)
netlify/functions/        api.js (API no Netlify) e tarefas.js (função agendada)
netlify.toml              configuração do Netlify
src/config.js             variáveis de ambiente e avisos
src/app.js                Express: segurança, limites, rotas, ficheiros estáticos
src/db/                   schema.js (tabelas), ligação SQLite/Turso, seed
src/lib/                  datas/fuso, validação, relógio simulável, sessões
src/services/             disponibilidade, marcações, gestão
src/notifiers/            whatsapp.js (CallMeBot), email.js (Resend), log
src/jobs/reviewEmail.js   job do pedido de review
src/routes/               API pública, gestão, opt-out
public/                   interface (HTML, CSS, JS, logótipo)
scripts/                  hash-password, review:run, backup, build-netlify, vapid-keys, reset-*
test/                     testes (node:test)
```
