# perdi.com.br

Memes, gifs, vídeos e zoeira. Entrou, perdeu.

Hugo estático no **Cloudflare Pages**, mídia no **R2** (`media.perdi.com.br`) e publicação por um **bot do Telegram**
(Cloudflare Worker em `bot/`). Nada roda em servidor próprio e o git só guarda texto.

```
Telegram ──▶ perdi-bot (Worker) ──▶ R2: mídia em AAAA/MM/<slug>.<ext>
                     │
                     └──▶ GitHub: content/memes/AAAA/<slug>.md ──▶ Cloudflare Pages builda ──▶ perdi.com.br/<slug>/
```

## Postando

Manda pro bot uma foto, gif ou vídeo **com legenda**:

- primeira linha: título (vira o slug da URL);
- `#tags` em qualquer lugar;
- o resto vira texto do post.

Link do YouTube numa mensagem de texto (com o título junto) também vira post. `/apagar <slug ou URL>` tira do ar e
apaga a mídia do R2. `/id` mostra o id do chat.

**Marca d'água:** toda imagem parada ganha o logo no canto inferior esquerdo (~24% da largura, entre 150 e 520 px). GIFs e vídeos
ficam sem. Se o canto tiver legenda, ponha na legenda do Telegram `#marca-se` (superior esquerdo), `#marca-sd`
(superior direito), `#marca-ie` (inferior esquerdo) ou `#marca-id` (inferior direito), e `#marca-p` pra um logo menor (~14% da largura, junta com o canto); essas hashtags não viram tag.
O script local escolhe o canto sozinho: usa o inferior esquerdo, a não ser que ele tenha bem mais texto ou detalhe
que o canto mais limpo (`scripts/watermark.sh in out [bl|br|tl|tr]` força um canto). O bot aplica com o Cloudflare Images e guarda o original intocado no bucket privado `perdi-originals` (sem acesso público nem domínio; os originais locais ficam em `media-originals/`, fora do git e do site);
pra importar na mão, `make watermark IN=meme.jpg OUT=meme-perdi.jpg` faz o mesmo localmente. O logo da marca
d'água é `assets-brand/watermark.png` (suba com `make bot-watermark` quando mudar).

Limite: o Telegram só deixa bot baixar arquivo de até **20 MB**. O Telegram converte gif em mp4, que é bem menor
(o site mostra como loop mudo, que toca só quando está na tela).

Na mão também dá: `hugo new content/memes/2026/meu-meme.md` e commit.

## Tema: le-perdi

`themes/le-perdi`, feito do zero no layout de revista com masonry, nas cores do lauraesteves.com (escuro por
padrão, claro no botão ☀️/🌙, guardado no navegador). Na home: faixa "bombando agora", slider dos posts com
`featured: true` (ou os mais recentes, se nenhum), faixa de vídeos, masonry com os mais recentes e sidebar
(meme aleatório, escolha da casa, tags). Busca no `/` ou na lupa, pelo `index.json`. Menu e quantidades no
`hugo.toml` (`[menus]`, `tickerCount`, `sliderCount`, `videoCount`). Sem dependências: um CSS e um JS.

Os posts `content/memes/2026/exemplo-*.md` são rascunhos (usam gifs do gifs.la): aparecem no `make dev`, nunca no
ar. Apague quando chegarem os memes de verdade.

## Local

```sh
make dev     # 127.0.0.1:1616 + túnel em TUNNEL_SITE_URL (.env.local), com os rascunhos; Ctrl+C fecha os dois
make build   # build de produção em public/
make rascunhos  # botão "aprovar" da página /rascunhos/ (só no dev, com -D): ouve em 127.0.0.1:1617
```

## Formato do post

```yaml
---
title: "Quando lembra que amanhã é segunda"
date: "2026-12-12T15:00:00-03:00"
tags: ["segunda"]
kind: "loop"        # image | loop (gif em mp4) | video (com som) | youtube
media: "https://media.perdi.com.br/2026/12/quando-lembra.mp4"
poster: "https://media.perdi.com.br/2026/12/quando-lembra.poster.jpg"
width: 480
height: 270
---
```

URL: `/<nome-do-arquivo>/`, sem ano. O bot garante que o slug é único entre todos os anos.

## Caçador de memes

`scripts/scout.sh` roda o Claude Code sem interface (`claude -p`, na assinatura logada, sem chave de API): o
haiku segue `.scout/sweep.md`, acha memes novos e cria rascunhos `content/memes/AAAA/rascunho-*.md`; se algum
tiver `traduzir: true`, o opus segue `.scout/translate.md` e redesenha o texto da imagem em pt-BR. As
permissões são uma lista fechada (`--permission-mode dontAsk`): o que não está nela é negado e aparece no log
como `NEGADO`. Quando surgem rascunhos novos, chega uma notificação do macOS; a revisão é em `/rascunhos/`.

```sh
make scout       # roda uma vez agora, em primeiro plano
make scout:on    # agenda a cada 3 h (launchd, ~/Library/LaunchAgents/br.com.perdi.scout.plist)
make scout:off   # desliga o agendamento
make scout:log   # acompanha o log mais recente
```

A pasta `.scout/` fica fora do git: briefs, lista de memes já vistos (`seen.txt`), temporários e logs
(`.scout/logs/AAAA-MM-DD.log`, guardados por 14 dias). Uma rodada nunca começa se outra ainda estiver rodando.

Com `DRAFTS_DIR` (env ou `rascunhos/.env`), os rascunhos vão pra essa pasta em vez do repo, e a revisão é na
página sem Hugo de `rascunhos/server.mjs` (`make revisar`, com `DRY_RUN=1` pra só simular): **aprovar** sobe a
mídia pro R2 e faz o commit do post na `main` pelo GitHub App; **deletar** manda pra `DRAFTS_DIR/.trash/`. A
checagem dos rascunhos é `make validar`. É assim que roda no Raspberry Pi; a instalação lá fica documentada no repositório privado do servidor.

## Destaques da home

`scripts/destaques.mjs` troca os destaques (o slider da home e a "escolha da casa" da lateral) duas vezes por
dia, às 12h e às 18h. Cada rodada atualiza a `main` (`git pull --ff-only`), escolhe `sliderCount` memes
(`hugo.toml`) que ficam bons no slider (imagem, loop ou vídeo com poster, sem rascunhos), puxando mais pros
recentes mas misturando uns mais antigos e variando as categorias, sem repetir o que foi destaque nas últimas
3 trocas. Tira o `featured: true` de todos os destaques atuais (inclusive os do `#destaque` do bot), põe nos
escolhidos, faz o commit só desses arquivos (`chore(destaques): rotate homepage highlights`) e o push; o
Cloudflare Pages publica sozinho. Se já houver algo staged ou o pull falhar, não faz nada.

```sh
make destaques                 # troca agora (commit + push)
make destaques ARGS=--dry-run  # só mostra os escolhidos e o diff, não muda nada
make destaques ARGS=--no-push  # faz o commit mas não sobe
make destaques:on              # agenda às 12h e 18h (launchd, ~/Library/LaunchAgents/br.com.perdi.destaques.plist)
make destaques:off             # desliga o agendamento
```

O log fica em `.scout/logs/destaques-AAAA-MM-DD.log`; uma troca nunca começa se outra ainda estiver rodando.

## Setup (uma vez)

1. **R2:** criar o bucket `perdi-media` e ligar o domínio público `media.perdi.com.br` nele; criar o bucket
   `perdi-originals` (privado, sem domínio); `make bot-watermark` pra subir o logo da marca d'água.
2. **Pages:** conectar o repo, framework Hugo, build `hugo --minify --gc`, saída `public`, variável
   `HUGO_VERSION=0.170.1`. Domínio `perdi.com.br`.
3. **Bot:** criar no @BotFather e preencher no `.env.local` (fora do git) `TELEGRAM_TOKEN`, `TELEGRAM_SECRET`
   (`openssl rand -hex 32`), `ALLOWED_CHAT_IDS` (manda /id pro bot) e `TURNSTILE_SECRET`. Pro GitHub, um
   **GitHub App** (Contents read/write, instalado só neste repo; os commits saem como o bot do app):
   `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` e `GITHUB_APP_PRIVATE_KEY`, esta convertida localmente pra
   PKCS#8 em base64 numa linha: `openssl pkcs8 -topk8 -nocrypt -in key.pem -outform DER | base64 | tr -d '\n'`.
   Depois:
   ```sh
   make bot-deploy     # publica em bot.perdi.com.br
   make bot-secrets    # manda os segredos do .env.local pro Worker
   make bot-webhook    # aponta o Telegram pra https://bot.perdi.com.br/telegram
   ```

Repo público: nenhum segredo entra aqui, todos ficam nos secrets do Worker.
