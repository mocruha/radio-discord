# Plano de implementação — Bot de Rádio para Discord

Derivado de [01_spec.md](01_spec.md). Dividido em 4 marcos incrementais; cada marco termina com o gate verde, passe de simplificação e um commit/PR limpo.

## Marco 1 — Núcleo ponta a ponta
Menor entrega funcional capaz de subir o bot, cadastrar/semear rádios e tocar áudio no canal de voz com DAVE.

- [ ] **Scaffold e configuração:** inicializar Node 24 + TypeScript (`strict`), Biome, Vitest, scripts (`build`, `start`, `check`, `deploy-commands`), `.env.example` e `src/config.ts` (validação das variáveis obrigatórias `DISCORD_TOKEN`/`GUILD_ID`/`DJ_ROLE_ID`, defaults `DB_PATH`, `IDLE_TIMEOUT_S=90`, `LOG_LEVEL=info` e checagem de `ffmpeg` no startup) + `tests/config.test.ts`.
- [ ] **Persistência SQLite e seed:** implementar `src/db/radios.ts` (`node:sqlite`, tabela `radios` com `name UNIQUE COLLATE NOCASE`, CRUD e busca por prefixo limitada a 25) e `seed-radios.json` com ~6 rádios brasileiras de stream público verificadas + `tests/radios.test.ts`.
- [ ] **Pipeline `ffmpeg` e sessão de voz:** implementar `src/player/ffmpeg.ts` (Ogg/Opus, `-protocol_whitelist` restrito, encerramento garantido do processo filho) e `src/player/session.ts` (sessão única por servidor com `@discordjs/voice` + `@snazzah/davey`, troca de rádio/canal sem dois `ffmpeg` simultâneos, último `/play` vence e recuperação `Disconnected` com janela de 5 s) + `tests/session.test.ts`.
- [ ] **Cliente Discord e comandos básicos:** implementar `src/discord/auth.ts` (guarda de cargo DJ com erro efêmero), `src/discord/register.ts` (registro na guild), `src/discord/commands.ts` (`/play` com `radio` autocomplete ou `url`, `deferReply`, validação de canal e `Connect`/`Speak`; `/stop`) e `src/index.ts` (intents `Guilds` e `GuildVoiceStates`) + `tests/auth.test.ts`.
- **Verificação:** `npm run check && npm run build`

## Marco 2 — Segurança de URL, playlists, metadados ICY e demais comandos
Endurecimento de entrada externa, extração de metadados ao vivo e catálogo completo de comandos.

- [ ] **Validador anti-SSRF:** implementar `src/stream/url-validator.ts` (somente `http`/`https`, resolução DNS bloqueando IPs privados, loopback, link-local e CGNAT em IPv4 e IPv6, timeout de 10 s, content-type permitido e até 3 redirects revalidados a cada salto) + `tests/url-validator.test.ts`.
- [ ] **Playlists e parser ICY / HLS:** implementar `src/stream/playlist.ts` (`.pls`/`.m3u` extraindo primeira entrada `http(s)` revalidada), `src/stream/icy.ts` (`Transform` puro tratando `metaint`, metadado partido entre chunks e bloco vazio sem alterar bytes de áudio) e integrar em `src/player/stream.ts` + `src/player/session.ts` (Icecast/Shoutcast via `Icy-MetaData: 1` → `stdin`/`pipe`; HLS direto ao `ffmpeg`) + `tests/playlist.test.ts`, `tests/icy.test.ts`.
- [ ] **Comandos restantes e notificador de faixa:** adicionar `/radios` e `/nowplaying` (todos), `/radio add` e `/radio remove` (DJ + anti-SSRF + autocomplete) em `src/discord/commands.ts` e `src/player/metadata-notifier.ts` (status "Ouvindo <rádio>" + aviso no chat com antispam de 20 s e filtro de título vazio/repetido) + `tests/metadata-notifier.test.ts`.
- **Verificação:** `npm run check && npm run build`

## Marco 3 — Resiliência operacional
Comportamento autônomo em ociosidade, desconexão manual e quedas de stream.

- [ ] **Saída por ociosidade e expulsão manual:** implementar `src/player/idle-timer.ts` conectado a `voiceStateUpdate` (conta apenas ouvintes humanos, dispara após `IDLE_TIMEOUT_S`, cancela se alguém retornar, avisa ao sair) e limpeza completa de sessão quando o bot for desconectado manualmente + `tests/idle-timer.test.ts` (timers falsos).
- [ ] **Reconexão automática com backoff:** implementar `src/player/reconnect.ts` integrado a `src/player/session.ts` (`2s, 5s, 10s, 20s, 30s`, 5 tentativas em queda/erro do stream ou `ffmpeg`, reset após estabilização, cancelamento em `/stop` ou troca de rádio e aviso `<rádio> caiu` ao esgotar) + `tests/reconnect.test.ts` (timers falsos).
- **Verificação:** `npm run check && npm run build`

## Marco 4 — Containerização e deploy Podman rootless
Empacotamento seguro e fluxo reproduzível para a VPS.

- [ ] **Containerfile multi-stage:** criar `Containerfile` (`node:24-trixie-slim`, fallback `bookworm-slim`, `ffmpeg` no runtime, usuário não-root, apenas `dist/` e dependências de produção, sem portas expostas) e `.containerignore`.
- [ ] **Quadlet, script de deploy e documentação:** criar `deploy/radio-bot.container` (`ReadOnly=true`, tmpfs `/tmp`, `DropCapability=ALL`, `NoNewPrivileges=true`, `--memory=256m`, volume `/data`, `EnvironmentFile`, sem portas), `scripts/deploy.sh` (conexão SSH única parametrizada por `DEPLOY_HOST`, `git archive HEAD`, build e restart) e atualizar `README.md` com setup e deploy.
- **Verificação:** `npm run check && npm run build && bash -n scripts/deploy.sh`

## Verificação manual (pós-implementação / VPS)
Executar após os marcos de código, conforme [01_spec.md](01_spec.md) §9:
- Smoke no servidor Discord (`/play` ≤ 5 s, troca sem sair, mover de canal, `/stop`, saída por ociosidade ~90 s, atualização de faixa com antispam, bloqueio de `http://127.0.0.1` e bloqueio de não-DJ).
- Validação na VPS (`podman stats` < 200 MB RAM e CPU média < 10%, retomada após restart/reboot e 1 h contínua com RSS estável).
