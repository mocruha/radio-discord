# radio-discord

Bot de rádio ao vivo (Icecast, Shoutcast e HLS) para um único servidor Discord. Entra no canal de voz de quem chamou, transcodifica o áudio via `ffmpeg` (Ogg/Opus) com suporte ao protocolo DAVE e publica metadados ICY.

## Requisitos

- Node.js 24 LTS
- `ffmpeg` disponível no `PATH` (local) ou via container (`Containerfile`)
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

```bash
npm ci
npm run check   # tsc --noEmit && biome check . && vitest run
npm run build
npm start
```

Para registrar comandos manualmente sem subir o bot:

```bash
npm run deploy-commands
```

## Deploy com Podman rootless (Quadlet)

Na máquina remota (uma única vez):

1. Crie `~/.config/radio-bot/radio-bot.env` (permissão `0600`) com as variáveis acima.
2. Copie `deploy/radio-bot.container` para `~/.config/containers/systemd/radio-bot.container`.
3. Recarregue e habilite o serviço:

```bash
chmod 600 ~/.config/radio-bot/radio-bot.env
systemctl --user daemon-reload
systemctl --user enable radio-bot.service
```

Para publicar uma nova versão a partir do PC (em uma única sessão SSH, sem credencial GitHub no servidor):

```bash
DEPLOY_HOST=seu-alias-ssh ./scripts/deploy.sh
```
