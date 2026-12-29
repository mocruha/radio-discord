# radio-discord

Bot de rádio ao vivo (Icecast, Shoutcast e HLS) para um único servidor Discord. Entra no canal de voz de quem chamou, transcodifica o áudio via `ffmpeg` (Ogg/Opus) com suporte ao protocolo DAVE e publica metadados ICY.

## Requisitos

- Node.js 24 LTS
- `ffmpeg` disponível no `PATH`
- Aplicação/bot criado no Discord Developer Portal

## Configuração no Discord

1. Crie uma aplicação e um bot no Discord Developer Portal.
2. Ative apenas os intents **Guilds** e **GuildVoiceStates** (nenhum privileged intent é necessário).
3. Convide o bot com os escopos `bot` e `applications.commands` e as permissões:
   - `View Channel`
   - `Connect`
   - `Speak`
   - `Send Messages`
   - `Embed Links`
4. Crie um cargo (ex.: `DJ`) e anote os IDs do servidor (`GUILD_ID`) e do cargo (`DJ_ROLE_ID`).

## Variáveis de ambiente

Copie `.env.example` para `.env` (nunca commite `.env`) e preencha:

| Variável | Obrigatória | Padrão | Descrição |
| --- | --- | --- | --- |
| `DISCORD_TOKEN` | sim | — | Token do bot. |
| `GUILD_ID` | sim | — | ID do servidor Discord. |
| `DJ_ROLE_ID` | sim | — | ID do cargo autorizado a controlar o bot. |
| `DB_PATH` | não | `/data/radio.db` | Caminho do banco SQLite. |
| `IDLE_TIMEOUT_S` | não | `90` | Segundos com o canal vazio até sair. |
| `LOG_LEVEL` | não | `info` | `debug`, `info`, `warn` ou `error`. |

## Comandos do bot

| Comando | Acesso | Descrição |
| --- | --- | --- |
| `/play radio:<nome>` ou `/play url:<url>` | DJ | Toca uma rádio da lista ou URL direta (com validação anti-SSRF). |
| `/stop` | DJ | Encerra a reprodução e sai do canal. |
| `/radios` | Todos | Lista as rádios cadastradas. |
| `/nowplaying` | Todos | Mostra a rádio atual e a música tocando. |
| `/radio add nome:<nome> url:<url>` | DJ | Valida a URL e salva a rádio no SQLite. |
| `/radio remove nome:<nome>` | DJ | Remove uma rádio da lista. |

## Desenvolvimento local

`npm start` lê `process.env` diretamente (não carrega `.env` sozinho). Para rodar localmente, sobrescreva `DB_PATH` (o padrão é `/data/radio.db`) e passe `--env-file=.env` para o Node:

```bash
cp .env.example .env
# Preencha DISCORD_TOKEN, GUILD_ID, DJ_ROLE_ID e defina DB_PATH=./radio.db
npm ci
npm run check   # tsc --noEmit && biome check . && vitest run
npm run build
node --env-file=.env dist/index.js
```

Para registrar comandos manualmente sem subir o bot:

```bash
node --env-file=.env dist/discord/register.js
```

## Deploy na VPS (`vps-infra`)

A cada push na `main` (após `npm run check` e `npm run build` passarem), o workflow `.github/workflows/ci.yml` publica uma GitHub Release contendo:

- `radio-discord-linux-amd64.tar.gz` (`dist/`, `node_modules/` de produção, `package.json` e `seed-radios.json`);
- `checksums.sha256`.

O deploy na VPS é feito de forma declarativa e determinística (pull-deploy sem build no servidor): o agente de deploy baixa a release mais recente, verifica o SHA256, extrai em um diretório versionado, atualiza o symlink atômico `current`, faz snapshot do SQLite (WAL) e reinicia o serviço systemd endurecido.
