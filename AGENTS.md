# AGENTS.md

## O projeto
Bot Discord de rádio ao vivo (Icecast/Shoutcast/HLS) para um servidor: entra no canal de voz do DJ, transcodifica via `ffmpeg` (Ogg/Opus) com DAVE e publica metadados ICY. Spec: `docs/01_spec.md`.

## Comandos
    npm ci
    npm run build && npm start

## Antes de dizer "pronto"
1. `npm run check` — `tsc --noEmit`, `biome check .` e `vitest run` verdes.

## Pegadinhas
<!-- TODO: colher na fase 4 -->

## Ações que exigem minha confirmação
- Deploy na VPS, alterar permissões/token do bot no Discord, merge ou push em `main`.

## Git
- Repo público (sem segredos ou infra da VPS). Branch derivada da `main` com o prefixo do harness ativo; PR sem merge.
