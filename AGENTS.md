# AGENTS.md

> Delta técnico do projeto. Políticas globais e de workflow vivem em `~/.config/agent-common/`.

## O projeto
Bot Discord de rádio ao vivo (Icecast, Shoutcast e HLS) para um único servidor: entra no canal de voz do DJ, transcodifica via `ffmpeg` (Ogg/Opus) com voz DAVE e publica metadados ICY. Spec completa em `docs/01_spec.md`.

## Stack
- Node.js 24 LTS + TypeScript (`strict`), `discord.js` v14, `@discordjs/voice` + `@snazzah/davey`.
- Transcodificação via `ffmpeg` do sistema (`Ogg/Opus`), persistência via `node:sqlite`.
- Lint/format com Biome, testes com Vitest, deploy em Podman rootless (Quadlet).

## Comandos
- Setup: `npm ci`
- Gate de verificação: `npm run check` (`tsc --noEmit && biome check . && vitest run`)
- Build e execução: `npm run build && npm start`

## Antes de concluir uma entrega
1. Rodar `npm run check` e `npm run build` e conferir a saída real (sem erros).
2. Confirmar que não há segredos, `.env`, arquivos `.db` ou dados privados de infra no diff (repositório público).

## Restrições do domínio
- Toda URL externa (`/play url:`, `/radio add` e redirects) passa pela validação anti-SSRF (`docs/01_spec.md` §6).
- O processo filho `ffmpeg` deve ser sempre encerrado ao trocar rádio, parar ou desconectar (nunca dois simultâneos).
- Restringir `-protocol_whitelist` do `ffmpeg` (`pipe` para Icecast/Shoutcast; `http,https,tcp,tls,crypto,hls` para HLS).

## Ações que exigem confirmação do dono
- Deploy na VPS, alterar permissões/token do bot no Discord, merge ou push em `main`.
