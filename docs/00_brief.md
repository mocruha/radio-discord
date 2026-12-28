# Brief — Bot de Rádio para Discord

## Problema
O dono quer ouvir rádios web/FM ao vivo junto com os membros em um canal de voz do seu servidor Discord.

## Objetivo
Um bot que, sob comando, entra no canal de voz de quem chamou e retransmite uma rádio ao vivo (Icecast, Shoutcast ou HLS), exibindo o que está tocando.

## Usuários
- **DJ (membros com o cargo configurado):** controlam a reprodução e gerenciam a lista de rádios.
- **Demais membros:** ouvem no canal de voz e consultam a lista e a faixa atual.

## Restrições
- Roda em uma VPS pessoal pequena (~2 vCPU, ~3 GB de RAM) com Podman rootless, sem abrir portas de entrada.
- Leve, responsivo e de baixo consumo de recursos.
- Compatível com o protocolo DAVE (criptografia E2EE de voz exigida pelo Discord para bots desde 2026).
- Um único servidor (guild).

## Dentro do escopo
- `/play` com rádio da lista cadastrada (autocomplete) ou URL de stream colada.
- Troca de rádio sem sair do canal de voz; se o DJ estiver em outro canal, o bot muda para o dele.
- `/stop` para encerrar a reprodução e sair do canal.
- `/radios` para listar as rádios cadastradas.
- `/nowplaying` para mostrar a rádio e a música atual.
- `/radio add` e `/radio remove` (cargo DJ), persistidos em banco local.
- Status do bot mostrando "Ouvindo <rádio>" e aviso no chat quando a música muda.
- Saída automática quando o canal de voz fica vazio por um período curto.
- Reconexão automática se o stream cair.

## Fora do escopo
- YouTube, Spotify ou pedidos de música sob demanda.
- Playlist de arquivos próprios.
- Modo 24/7.
- Comando `/volume`.
- Múltiplos servidores ou bot público/convidável.
- Painel web.
- Gravação de áudio.
- Canais de Palco (Stage).
- Qualquer integração com Instagram.

## Critério macro de sucesso
O DJ executa `/play` e em menos de 5 segundos o áudio sai no canal de voz; o bot permanece estável por horas na VPS consumindo menos de 200 MB de RAM no total (processo principal + transcodificador).
