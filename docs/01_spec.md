# Spec — Bot de Rádio para Discord

Derivada de [00_brief.md](00_brief.md). Respostas e mensagens do bot em português (pt-BR).

## 1. Stack e decisões

- **Runtime e linguagem:** Node.js 24 LTS + TypeScript (`strict`).
- **Discord e voz:** `discord.js` v14, `@discordjs/voice` (versão atual com suporte a DAVE) e `@snazzah/davey`. Criptografia de transporte AES-GCM nativa do Node; `sodium-native` só entra se `generateDependencyReport()` exigir.
- **Áudio:** `ffmpeg` do sistema transcodifica o stream para Ogg/Opus (`-c:a libopus -b:a 128k -ar 48000 -ac 2 -f ogg pipe:1`), consumido via `StreamType.OggOpus` — elimina encoder Opus em Node.
- **Persistência:** SQLite via módulo embutido `node:sqlite` (sem dependência nativa). Fallback caso haja incompatibilidade: `better-sqlite3`.
- **Ferramentas de projeto:** npm, Biome (lint + format), Vitest, `tsc`.

**Descartados:**
- Go + `disgo` + `godave`: menor RAM, mas suporte a DAVE via cgo/`libdave` é menos testado.
- Python + `discord.py` 2.7: maior consumo de RAM e CPU.
- Lavalink: exige JVM, pesado demais para um único servidor.

## 2. Configuração (variáveis de ambiente)

| Variável | Obrigatória | Padrão | Uso |
| --- | --- | --- | --- |
| `DISCORD_TOKEN` | sim | — | Token do bot no Discord Developer Portal. |
| `GUILD_ID` | sim | — | Único servidor onde os comandos são registrados e atendidos. |
| `DJ_ROLE_ID` | sim | — | Cargo autorizado a controlar reprodução e gerenciar rádios. |
| `DB_PATH` | não | `/data/radio.db` | Caminho do arquivo SQLite. |
| `IDLE_TIMEOUT_S` | não | `90` | Segundos com 0 ouvintes humanos até sair do canal. |
| `LOG_LEVEL` | não | `info` | Nível de log (`debug`, `info`, `warn`, `error`). |

Falta de variável obrigatória encerra o processo na inicialização com erro explícito.

- **Gateway intents:** apenas `Guilds` e `GuildVoiceStates`.
- **Escopos do convite:** `bot` e `applications.commands`.
- **Permissões do convite:** `View Channel`, `Connect`, `Speak`, `Send Messages`, `Embed Links`.
- **Registro de comandos:** escopado ao `GUILD_ID` (não global), para atualização imediata.

## 3. Dados

Tabela SQLite:

```sql
CREATE TABLE IF NOT EXISTS radios (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  url        TEXT NOT NULL,
  added_by   TEXT,
  created_at TEXT NOT NULL
);
```

- Na primeira execução (tabela vazia), a lista é semeada a partir de `seed-radios.json`.
- A lista inicial é curada na fase de implementação com ~6 rádios brasileiras de stream público, consultadas na API do `radio-browser.info` e verificadas com `ffprobe` antes de entrar. Candidatas: Antena 1, Alpha FM, Nova Brasil FM, Kiss FM, 89 FM A Rádio Rock, BandNews FM, CBN, Jovem Pan.

## 4. Comandos

Todas as mensagens de erro e bloqueios de permissão são respostas efêmeras.

| Comando | Acesso | Comportamento |
| --- | --- | --- |
| `/play radio:<autocomplete>` ou `/play url:<url>` | DJ | Exige exatamente uma das duas opções. Quem chamou deve estar em um canal de voz. Se o bot estiver fora de canal, entra e toca; se no mesmo canal, troca a rádio sem sair; se em outro canal, move para o canal de quem chamou. O canal de texto da interação torna-se o canal de avisos da sessão. Usa `deferReply` (abertura do stream pode demorar). |
| `/stop` | DJ | Para o áudio, mata o `ffmpeg`, sai do canal e limpa o status. |
| `/radios` | Todos | Embed listando nome e host da URL de cada rádio cadastrada. |
| `/nowplaying` | Todos | Exibe a rádio atual e o título ICY mais recente (ou "sem metadado"). |
| `/radio add nome:<texto> url:<url>` | DJ | Valida a URL (seção 6) antes de gravar. Nome duplicado (case-insensitive) retorna erro. |
| `/radio remove nome:<autocomplete>` | DJ | Remove a rádio pelo nome. Nome inexistente retorna erro. |

- Membro sem o cargo DJ executando comando restrito recebe resposta efêmera informando que precisa do cargo DJ.
- Autocomplete retorna no máximo 25 itens, filtrados pelo texto digitado (case-insensitive).

## 5. Comportamento do player

Uma única sessão ativa por servidor.

- **Resolução da URL:** se terminar em `.pls` ou `.m3u` (ou retornar content-type de playlist correspondente), baixa e usa a primeira entrada `http(s)` encontrada.
- **Icecast/Shoutcast:** Node faz `fetch` com header `Icy-MetaData: 1`. Um parser ICY (`Transform` puro, coberto por teste unitário) separa os blocos de metadados e envia apenas os bytes de áudio ao `stdin` do `ffmpeg`.
- **HLS (`.m3u8` ou content-type `mpegurl`):** a URL é passada diretamente ao `ffmpeg` (sem metadado ICY).
- **Segurança do `ffmpeg`:** `-protocol_whitelist` restrito (`pipe` quando recebe via `stdin`; `http,https,tcp,tls,crypto,hls` para HLS).
- **Metadados e avisos:** quando `StreamTitle` muda, atualiza o status do bot ("Ouvindo <rádio>", com o título no texto do status) e publica aviso no canal de avisos da sessão. Antispam: ignora título vazio ou igual ao anterior e limita avisos no chat a no máximo 1 a cada 20 s.
- **Saída por ociosidade:** em `voiceStateUpdate`, conta membros não-bot no canal atual do bot. Ao chegar a 0, inicia timer de `IDLE_TIMEOUT_S`; se um humano entrar, cancela o timer; ao disparar, sai do canal, limpa o status e avisa no canal de avisos.
- **Queda do stream:** fim inesperado ou erro do stream/`ffmpeg` aciona reconexão com backoff de `2s, 5s, 10s, 20s, 30s` (5 tentativas). Esgotadas as tentativas, avisa "<rádio> caiu", sai do canal e limpa o status.
- **Queda da conexão de voz:** comportamento padrão do `@discordjs/voice` — ao entrar em `Disconnected`, aguarda `Signalling`/`Connecting` por 5 s; sem recuperação, destrói a conexão e encerra a sessão.
- **Ciclo de vida do `ffmpeg`:** o processo filho é sempre encerrado ao trocar de rádio, parar, sair ou encerrar a sessão, sem deixar processo órfão.

## 6. Validação de URL (anti-SSRF)

Aplicada tanto em `/play url:` quanto em `/radio add url:` (e revalidada a cada redirect):

- Aceita apenas esquemas `http` e `https`.
- Resolve o DNS e recusa endereços privados, loopback, link-local ou CGNAT (IPv4 e IPv6).
- Timeout de conexão de 10 s.
- Content-type permitido: `audio/*`, `application/ogg`, `mpegurl` (`application/vnd.apple.mpegurl`, `application/x-mpegurl`, `audio/mpegurl`) ou playlist (`.pls`/`.m3u`).
- No máximo 3 redirects; cada destino é revalidado pelas mesmas regras antes de seguir.

## 7. Casos de borda e erro

- Autor do `/play` fora de canal de voz → erro efêmero.
- Bot sem permissão `Connect` ou `Speak` no canal → erro efêmero, sem deixar sessão quebrada.
- Rádio inexistente no `/play radio:` ou `/radio remove` → erro efêmero.
- URL inválida, bloqueada pela seção 6 ou inacessível → erro efêmero.
- Dois `/play` em sequência rápida → o último vence e o `ffmpeg` anterior é encerrado (nunca dois `ffmpeg` simultâneos).
- Bot expulso/desconectado manualmente do canal → encerra a sessão de forma limpa (mata `ffmpeg`, cancela timers, limpa status).
- `DISCORD_TOKEN` inválido → encerra o processo com erro claro.
- `ffmpeg` ausente no ambiente → falha logo na inicialização com erro explícito.

## 8. Deploy (nativo via `vps-infra`)

- **Empacotamento no CI (`.github/workflows/ci.yml`):** em todo PR roda `npm ci`, `npm run check` e `npm run build`. No push em `main`, executa `npm prune --omit=dev` e publica uma GitHub Release com `radio-discord-linux-amd64.tar.gz` (`dist/`, `node_modules/`, `package.json`, `seed-radios.json`) e `checksums.sha256`.
- **Execução no servidor:** serviço systemd endurecido (`Type=simple`, usuário dedicado sem privilégios, `NoNewPrivileges=true`, `ProtectSystem=strict`, `ProtectHome=true`, `PrivateTmp=true`, `PrivateDevices=true`, `MemoryMax=256M`, `Restart=on-failure`), usando Node.js 24 LTS e `ffmpeg` do sistema, **sem porta HTTP exposta**.
- **Persistência e backup:** SQLite aberto com `PRAGMA journal_mode = WAL` e `busy_timeout = 5000` para suportar backup a quente read-only (`VACUUM INTO`). O carregamento de `seed-radios.json` é resolvido relativo a `import.meta.url`, independente de `WorkingDirectory`.
- **Fluxo de deploy:** pull-deploy determinístico valida o SHA256 da release, extrai com proteção contra path traversal, ajusta permissões de leitura/execução para o grupo do serviço, faz backup pré-deploy do SQLite, troca o symlink atômico da versão ativa e reinicia a unit com rollback automático em caso de falha.
- **Rede de saída direta:** o bot não usa proxy de saída; precisa de UDP para a voz do Discord e de acesso a hosts de rádio arbitrários.
- **Pré-requisitos do dono:** criar a aplicação/bot no Discord Developer Portal, convidar o bot para o servidor e criar o cargo DJ. Valores necessários no arquivo de ambiente do serviço: `DISCORD_TOKEN`, `GUILD_ID`, `DJ_ROLE_ID`.

## 9. Critérios de aceite

1. `npm run check` (`tsc --noEmit && biome check . && vitest run`) passa sem erros.
2. Testes unitários cobrem:
   - Parser ICY (`metaint`, metadado partido entre chunks, bloco vazio).
   - Resolução de playlists `.pls` e `.m3u`.
   - Validação de URL (esquemas, IPs privados/loopback/link-local/CGNAT em IPv4 e IPv6, redirects).
   - Regra de autorização por cargo DJ.
   - Timer de ociosidade (com timers falsos).
   - Sequência de backoff de reconexão (`2s, 5s, 10s, 20s, 30s`).
3. Smoke manual no servidor Discord:
   - `/play` de rádio da lista inicia áudio em ≤ 5 s.
   - Troca de rádio ocorre sem sair do canal.
   - `/play` de DJ em outro canal move o bot.
   - `/stop` encerra e sai do canal.
   - Canal vazio desconecta em ~90 s.
   - Troca de música atualiza status e publica aviso (respeitando o limite de 20 s).
   - `/play url:http://127.0.0.1` e `/radio add` com IP local são recusados.
   - Usuário sem cargo DJ é recusado em comandos restritos.
4. Na VPS: serviço systemd mostra < 200 MB de RAM e CPU média < 10% durante reprodução; o serviço sobe novamente após `systemctl restart` e após reboot.
5. Uma hora contínua tocando sem queda nem vazamento de memória (RSS estável).
