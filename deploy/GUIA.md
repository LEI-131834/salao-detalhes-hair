# Pôr a app num VPS (OVHcloud VPS-1 ou outro com Ubuntu)

São cerca de 20 minutos. Do seu lado só precisa de copiar e colar comandos.

**O que vai precisar**
- O VPS. O VPS-1 da OVH (2 vCores, 4 GB, 40 GB) chega e sobra. Na encomenda escolha **Ubuntu 24.04**.
- Um **domínio**, por exemplo `salao-exemplo.pt`. Sem domínio não há HTTPS, e sem HTTPS a gestão e as notificações não funcionam.
- Um email seu, para o certificado HTTPS e para os avisos.

---

## 1. Encomendar o VPS

1. Na OVH escolha o **VPS-1** e, como sistema, **Ubuntu 24.04**. A localização pode ser França (Gravelines ou Estrasburgo), que fica perto.
2. Chega-lhe um email com o **IP** do VPS (ex.: `51.75.12.34`), o utilizador (`ubuntu`) e a palavra-passe.

## 2. Apontar o domínio para o VPS

No sítio onde comprou o domínio (OVH, PTisp, Amen…), na zona **DNS**, crie:

| Tipo | Nome | Valor |
|---|---|---|
| A | `@` (o domínio sem nada) | o IP do VPS |
| A | `www` *(opcional)* | o IP do VPS |

Pode demorar de alguns minutos a umas horas. Para confirmar, numa janela do PowerShell no seu PC:

```bash
nslookup salao-exemplo.pt
```

Quando aparecer o IP do VPS, está pronto.

## 3. Criar o pacote da app (no seu PC)

Na pasta do projeto:

```bash
npm run pacote
```

Cria o ficheiro `salao-app.tar.gz`. Leva só a app: **não** leva as marcações de teste, o `.env` nem as palavras-passe de teste. O VPS começa com uma base de dados nova.

## 4. Enviar o pacote para o VPS

No PowerShell, na pasta do projeto (troque o IP):

```bash
scp salao-app.tar.gz ubuntu@51.75.12.34:~
```

Escreva a palavra-passe do email da OVH. Na primeira ligação responda `yes`.

## 5. Entrar no VPS e instalar

```bash
ssh ubuntu@51.75.12.34
```

Já dentro do VPS (troque o domínio e o email):

```bash
mkdir -p app && tar -xzf salao-app.tar.gz -C app && cd app
sudo bash deploy/instalar.sh salao-exemplo.pt o-seu-email@exemplo.pt
```

O script pede a **palavra-passe da dona** para a gestão, com pelo menos 10 caracteres. Use uma frase, por exemplo `tesoura-azul-de-2027`. Depois instala e configura tudo sozinho:
- o Node.js;
- a app, que arranca sozinha com o servidor e se reinicia se falhar;
- o Nginx;
- o HTTPS (Let's Encrypt), que se renova sozinho;
- a firewall;
- uma cópia de segurança da base de dados todos os dias às 03:30, guardada durante 30 dias.

No fim aparece:

```
Pronto!  Site:    https://salaocentral.pt
         Gestão:  https://salaocentral.pt/gestao
```

> Se o domínio ainda não apontava para o VPS, o script avisa e diz o comando para ativar o HTTPS mais tarde, por exemplo `sudo certbot --nginx -d salao-exemplo.pt --redirect`.

## 6. Primeiros passos na gestão

Abra `https://o-seu-dominio/gestao`, escolha a dona e entre. Depois:

1. **Definições → Cabeleireiras:** troque as cabeleireiras de exemplo pelas verdadeiras e dê a cada um a sua palavra-passe.
2. **Serviços**, **Horário e regras** e **Página, fidelização e vales:** os preços, o horário, as fotos e o texto do salão.
3. **Conta e segurança:** ligue a **verificação em dois passos** da dona.
4. No telemóvel de cada cabeleireira: instale a app (ver o README, "Notificações na app da gestão") e toque em **Ativar** as notificações.

## 7. Dados do salão e emails

```bash
sudo nano /opt/salao/.env
```

Preencha:
- `SHOP_NAME`, `SHOP_ADDRESS`, `SHOP_CONTACT` e `SHOP_INSTAGRAM`;
- `RESEND_API_KEY` e `EMAIL_FROM`, para os emails às clientes. Crie a conta em resend.com e verifique lá o domínio; a Resend diz que registos DNS deve criar;
- `GOOGLE_REVIEW_URL`, para os pedidos de avaliação.

Para guardar no `nano`: Ctrl+O, Enter, Ctrl+X. Depois:

```bash
sudo systemctl restart salao
```

> Não mude o `SESSION_SECRET` nem as chaves `VAPID_*`. Se mudar, a verificação em dois passos e as notificações deixam de funcionar.

## 8. Atualizar a app mais tarde

No seu PC: `npm run pacote` e envie o pacote como no passo 4. No VPS:

```bash
sudo bash /opt/salao/deploy/atualizar.sh ~/salao-app.tar.gz
```

O script faz primeiro uma cópia da base de dados e mantém o `.env`. Se a versão nova não arrancar, volta sozinho à versão anterior.

## Comandos úteis (no VPS)

| Para… | Comando |
|---|---|
| Ver se está a correr | `sudo systemctl status salao` |
| Ver os registos (erros, marcações) | `sudo journalctl -u salao -n 100` |
| Reiniciar | `sudo systemctl restart salao` |
| Ver as cópias de segurança | `sudo ls -lh /var/backups/salao` |
| Fazer uma cópia agora | `cd /opt/salao && sudo -u salao node scripts/backup.js /var/backups/salao` |

**Guardar uma cópia no seu PC**. É boa ideia fazê-lo de vez em quando. No VPS:

```bash
sudo cp "$(sudo ls -t /var/backups/salao/*.db | head -1)" ~/copia.db && sudo chown ubuntu ~/copia.db
```

No PowerShell do PC:

```bash
scp ubuntu@51.75.12.34:~/copia.db .
```

**Repor uma cópia** (substitui os dados atuais):

```bash
sudo systemctl stop salao
sudo cp /var/backups/salao/salao-AAAA-MM-DD_HHMM.db /var/lib/salao/salao.db
sudo rm -f /var/lib/salao/salao.db-wal /var/lib/salao/salao.db-shm
sudo chown salao:salao /var/lib/salao/salao.db
sudo systemctl start salao
```

## Onde fica cada coisa

| | |
|---|---|
| App | `/opt/salao` |
| Configuração (segredos) | `/opt/salao/.env` (só o utilizador da app a lê) |
| Base de dados | `/var/lib/salao/salao.db` |
| Cópias diárias | `/var/backups/salao` |
| Nginx | `/etc/nginx/sites-available/salao` |
| Serviço | `/etc/systemd/system/salao.service` |
