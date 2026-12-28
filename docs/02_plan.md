# Plano de execução — Bot de Rádio para Discord

Derivado de [01_spec.md](01_spec.md). Uma fase por passada via `agent-run-plan --one-phase`.

## Fase 1 — Núcleo ponta a ponta

- [x] F1-01 — Inicializar projeto Node 24 + TypeScript strict, Biome, Vitest, scripts (`build`, `start`, `check`, `deploy-commands`), `.env.example` e loader de config (`src/config.ts`) com validação de variáveis obrigatórias e checagem de `ffmpeg` no startup.
  - Arquivos: `package.json, tsconfig.json, biome.json, .env.example, src/config.ts, tests/config.test.ts`
  - Verificação: `npm run check`
  - Aceite: `tsc --noEmit`, `biome check .` e testes de `src/config.ts` (obrigatórias `DISCORD_TOKEN`/`GUILD_ID`/`DJ_ROLE_ID` e defaults `DB_PATH`, `IDLE_TIMEOUT_S=90`, `LOG_LEVEL=info`) verdes.
- [x] F1-02 — Implementar repositório SQLite (`node:sqlite`) de rádios e `seed-radios.json` com ~6 rádios brasileiras de stream público verificadas (HTTP 200 + content-type de áudio/playlist ou `ffprobe`).
  - Arquivos: `src/db/radios.ts, seed-radios.json, tests/radios.test.ts`
  - Verificação: `npx vitest run tests/radios.test.ts`
  - Aceite: tabela `radios` com `name UNIQUE COLLATE NOCASE`, seed somente quando vazia, CRUD e busca por prefixo (máx. 25) testados em banco temporário.
- [x] F1-03 — Implementar pipeline de transcodificação `ffmpeg` para Ogg/Opus (`-protocol_whitelist` restrito e término garantido do processo filho) e sessão de voz única por servidor (`@discordjs/voice` + `@snazzah/davey`) com entrada, troca de rádio/canal e parada limpa.
  - Arquivos: `src/player/ffmpeg.ts, src/player/session.ts, tests/session.test.ts`
  - Verificação: `npx vitest run tests/session.test.ts`
  - Aceite: `ffmpeg` anterior é sempre encerrado ao trocar rádio, parar ou desconectar (nunca dois simultâneos); dois `/play` seguidos fazem o último vencer; `Disconnected` segue janela de 5 s para `Signalling`/`Connecting`.
- [x] F1-04 — Implementar cliente Discord (`Guilds`, `GuildVoiceStates`), registro de comandos na guild, guarda de cargo DJ e comandos `/play` (`radio` com autocomplete ou `url`) e `/stop` em pt-BR.
  - Arquivos: `src/discord/auth.ts, src/discord/register.ts, src/discord/commands.ts, src/index.ts, tests/auth.test.ts`
  - Verificação: `npm run check && npm run build`
  - Aceite: não-DJ recebe erro efêmero; `/play` exige exatamente uma opção, usa `deferReply`, valida canal de voz e permissões `Connect`/`Speak`; `/stop` limpa sessão e status; `dist/index.js` gerado.
- [x] F1-G1 — Gate: `npm run check && npm run build`

## Fase 2 — Segurança de URL, playlists, metadados ICY e demais comandos

- [x] F2-01 — Implementar validador anti-SSRF (`src/stream/url-validator.ts`): apenas `http`/`https`, resolução DNS recusando IPs privados/loopback/link-local/CGNAT (IPv4 e IPv6), timeout 10 s, content-type permitido e até 3 redirects revalidados a cada salto.
  - Arquivos: `src/stream/url-validator.ts, tests/url-validator.test.ts`
  - Verificação: `npx vitest run tests/url-validator.test.ts`
  - Aceite: bloqueia esquemas inválidos, IPs privados/loopback/link-local/CGNAT (v4/v6), excesso de redirects e content-types não permitidos; aceita `audio/*`, `application/ogg`, `mpegurl` e playlists `.pls`/`.m3u`.
- [x] F2-02 — Implementar resolvedor de playlists `.pls`/`.m3u` e parser ICY (`Transform` puro), integrando Icecast/Shoutcast (`Icy-MetaData: 1` → `stdin` do `ffmpeg` com `pipe`) e HLS (URL direta ao `ffmpeg` com `http,https,tcp,tls,crypto,hls`).
  - Arquivos: `src/stream/playlist.ts, src/stream/icy.ts, src/player/stream.ts, src/player/session.ts, tests/playlist.test.ts, tests/icy.test.ts`
  - Verificação: `npx vitest run tests/playlist.test.ts tests/icy.test.ts`
  - Aceite: parser ICY trata `metaint`, metadado partido entre chunks e bloco vazio sem alterar bytes de áudio; `.pls`/`.m3u` extraem primeira URL `http(s)` revalidada; HLS vai direto ao `ffmpeg`.
- [x] F2-03 — Implementar comandos `/radios`, `/nowplaying`, `/radio add` e `/radio remove` (DJ + validação anti-SSRF + autocomplete) e notificador de faixa (status "Ouvindo <rádio>" + aviso no chat com antispam de 20 s e filtro de título vazio/repetido).
  - Arquivos: `src/discord/commands.ts, src/player/metadata-notifier.ts, tests/metadata-notifier.test.ts`
  - Verificação: `npm run check`
  - Aceite: `/radios` e `/nowplaying` abertos a todos; `/radio add|remove` só DJ com recusa de duplicata e URL bloqueada; antispam de 20 s coberto com timers falsos.
- [x] F2-G1 — Gate: `npm run check && npm run build`

## Fase 3 — Resiliência operacional

- [x] F3-01 — Implementar saída por ociosidade em `voiceStateUpdate` (`IDLE_TIMEOUT_S` com 0 ouvintes humanos, cancela se alguém entrar, avisa ao sair) e limpeza de sessão em expulsão manual do bot.
  - Arquivos: `src/player/idle-timer.ts, src/player/session.ts, src/index.ts, tests/idle-timer.test.ts`
  - Verificação: `npx vitest run tests/idle-timer.test.ts`
  - Aceite: testes com timers falsos comprovam disparo após `IDLE_TIMEOUT_S`, cancelamento com retorno de humano, bots ignorados na contagem e encerramento limpo se desconectado manualmente.
- [x] F3-02 — Implementar reconexão automática do stream com backoff (`2s, 5s, 10s, 20s, 30s`, 5 tentativas) em queda/erro do stream ou `ffmpeg`; ao esgotar, avisar `<rádio> caiu`, sair do canal e limpar status.
  - Arquivos: `src/player/reconnect.ts, src/player/session.ts, tests/reconnect.test.ts`
  - Verificação: `npm run check`
  - Aceite: testes com timers falsos validam os 5 intervalos, reset após estabilização, cancelamento em `/stop` ou troca de rádio e encerramento limpo após a 5ª falha.
- [x] F3-G1 — Gate: `npm run check && npm run build`

## Fase 4 — Containerização e deploy Podman rootless

- [ ] F4-01 — Criar `Containerfile` multi-stage (`node:24-trixie-slim`, fallback `bookworm-slim`, `ffmpeg` no runtime, usuário não-root, somente `dist/` e deps de produção) e `.containerignore`.
  - Arquivos: `Containerfile, .containerignore`
  - Verificação: `test -f Containerfile && grep -q ffmpeg Containerfile && grep -q '^USER ' Containerfile`
  - Aceite: imagem sem segredos, sem porta exposta e rodando sem root.
- [ ] F4-02 — Criar Quadlet (`deploy/radio-bot.container`), script de deploy em conexão SSH única (`scripts/deploy.sh` parametrizado por `DEPLOY_HOST`) e atualizar `README.md` com instruções de configuração e deploy.
  - Arquivos: `deploy/radio-bot.container, scripts/deploy.sh, README.md`
  - Verificação: `bash -n scripts/deploy.sh && grep -q 'ReadOnly=true' deploy/radio-bot.container && grep -q 'DropCapability=ALL' deploy/radio-bot.container`
  - Aceite: Quadlet atende à seção 8 da spec (`ReadOnly=true`, `DropCapability=ALL`, `NoNewPrivileges=true`, `--memory=256m`, volume `/data`, `EnvironmentFile`, sem portas); `scripts/deploy.sh` exige `DEPLOY_HOST` sem host hardcoded.
- [ ] F4-G1 — Gate: `npm run check && npm run build && bash -n scripts/deploy.sh`

## Bloqueios

Nenhum no momento.
