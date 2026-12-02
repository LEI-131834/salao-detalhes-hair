# Detalhes Hair Beauty: marcações e gestão de um salão

App web feita à medida de um salão de cabeleireiro em Mira de Aire. Está em uso real desde novembro de 2026 em **[detalheshair.com](https://detalheshair.com)**.

As clientes pedem marcação pelo telemóvel. O salão aceita ou recusa num painel de gestão que funciona como app no telemóvel, e cada pedido é confirmado por WhatsApp à cliente. Além da agenda, a app guarda a ficha de cada cliente: alergias, fórmulas de cor, notas, fotos de cada visita e ficha de anamnese capilar.

<p>
  <img src="docs/imagens/marcar.jpg" width="260" alt="Página de marcação: escolha do serviço">
  <img src="docs/imagens/ficha-cliente.jpg" width="260" alt="Gestão: ficha de uma cliente (dados de demonstração)">
  <img src="docs/imagens/ficha-anamnese.jpg" width="260" alt="Ficha de anamnese capilar que a cliente preenche">
</p>

<sub>A ficha da cliente tem dados de demonstração.</sub>

## O problema

O salão é gerido por duas cabeleireiras. As marcações chegavam por telefone, Instagram e WhatsApp. As fichas das clientes, com as fórmulas de cor e os tratamentos, estavam espalhadas pelas notas do Google Contactos. Elas queriam:

- controlar a agenda sem que as clientes vissem as horas ocupadas;
- avisar as clientes pelo WhatsApp do salão, sem trabalho manual;
- ter o historial de cada cliente num só sítio, também no telemóvel.

## O que a app faz

**Para as clientes**
- **Pedido de marcação em 4 passos:** serviços (pode escolher mais de um), dia, hora e dados. As clientes não veem a agenda: é o salão que aceita o pedido.
- **Confirmação por WhatsApp:** a mensagem sai do número oficial do salão. Há modelos aprovados pela Meta para pedido recebido, marcação confirmada, lembrete e proposta de outra hora.
- **Gerir a marcação:** um link pessoal permite mudar ou cancelar e guardar no calendário.
- **Ficha de anamnese capilar:** 4 passos sobre a saúde do couro cabeludo e do cabelo, com consentimento RGPD. Cada cliente recebe um link pessoal, por isso as respostas ficam sempre na ficha certa.

**Para o salão (app de gestão instalável no telemóvel)**
- **Agenda:** vistas próximas, dia, semana e mês. Os pedidos por aceitar mostram um aviso de conflito antes de aceitar.
- **Uma conta para duas cabeleireiras:** permite até duas marcações à mesma hora e atribui o lugar livre automaticamente.
- **Fichas de clientes:** alergias em destaque, cor e fórmula, notas, fotos por visita, produtos usados, dívidas e cartão de fidelização.
- **Importação do Google Contactos (CSV):** junta as fichas às clientes que já existem, sem duplicar. O NIF, a terra e os números estrangeiros passam para as notas.
- **Pedido de avaliação no Google:** botão com a mensagem já escrita. Não gasta a quota mensal de mensagens automáticas.
- **Outras áreas:** serviços por grupos, bloqueios e férias, relatórios de faturação, vales de oferta e stock de produtos.
- **Notificações no telemóvel (Web Push)** sempre que chega um pedido.

## Tecnologia

| | |
|---|---|
| **Backend** | Node.js 22, Express 5, SQLite (`node:sqlite`), `node-cron` |
| **Frontend** | HTML, CSS e JavaScript sem framework, PWA instalável, compactado com esbuild |
| **WhatsApp** | WhatsApp Business API (via YCloud) em modo coexistência: a app e o telemóvel do salão usam o mesmo número. Modelos aprovados, webhook com assinatura verificada |
| **Alojamento** | VPS Ubuntu com systemd e Nginx, HTTPS (Let's Encrypt), atrás da Cloudflare (proxy e cache). Cópias diárias da base de dados |
| **Testes** | Mais de 250 testes com `node:test`: disponibilidade, conflitos, concorrência, mudanças de hora, mensagens, permissões e importação |

### Decisões técnicas
- **Datas em UTC na base de dados, mostradas na hora de Lisboa:** as mudanças de hora de verão e inverno estão cobertas por testes.
- **Sem dupla marcação:** as marcações são criadas numa transação. Um teste com 8 pedidos simultâneos para a mesma hora confirma que só 1 entra.
- **Segurança:** palavra-passe com bcrypt e verificação em dois passos (TOTP), CSRF por sessão, CSP restritiva (sem scripts inline), limites de pedidos por IP, telemóvel e email, e cookies `__Host-`.
- **Mensagens não bloqueiam marcações:** os envios correm à parte, com novas tentativas e registo. Nos testes, nenhum envio real sai, mesmo com as chaves configuradas.
- **Desempenho em rede móvel:** CSS e JS compactados, endereços com versão para a cache da Cloudflare e imagens otimizadas.

## Correr localmente

```bash
npm install
cp .env.example .env     # preencher SESSION_SECRET e ADMIN_PASSWORD_HASH (npm run hash-password)
npm run seed             # serviços e horário de exemplo
npm start                # http://localhost:3000
npm test
```

Sem chaves de WhatsApp ou email configuradas, nada é enviado: as mensagens aparecem na consola. O manual completo (instalação, configuração, publicação na VPS e WhatsApp) está em [`docs/MANUAL.md`](docs/MANUAL.md) e [`deploy/`](deploy/).

## Autor

Feito por **Pedro Razões** ([razoes.dev](https://razoes.dev)): levantamento com as donas, desenho, desenvolvimento, publicação e acompanhamento.
