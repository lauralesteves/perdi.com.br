# Configuração local (túneis, segredos) fica no .env.local, fora do git.
ENV_LOCAL = set -a; . ./.env.local; set +a

.PHONY: help dev build rascunhos rascunhos\:on rascunhos\:off bot-deploy bot-logs bot-secrets bot-webhook bot-watermark watermark scout scout\:on scout\:off scout\:log destaques destaques\:on destaques\:off revisar validar

help: ## Lista os comandos
	@grep -E '^[a-z][a-z\\:-]*:.*##' $(MAKEFILE_LIST) | sed 's/\\:/:/' | awk -F':? ?## ' '{sub(/:$$/, "", $$1); printf "  %-15s %s\n", $$1, $$2}'

dev: ## Servidor local com rascunhos (127.0.0.1:1616) e o túnel dele (TUNNEL_SITE_URL no .env.local); Ctrl+C fecha os dois
	@$(ENV_LOCAL); test -n "$$TUNNEL_SITE_URL" || { echo "faltou TUNNEL_SITE_URL no .env.local"; exit 1; }; \
		url=$${TUNNEL_SITE_URL%/}; name=$$(echo "$$url" | sed -E 's#^https?://([^.]+)\..*#\1#'); mkdir -p .run; \
		nohup zsh -ic "tunnel 1616 $$name" > .run/dev-tunnel.log 2>&1 < /dev/null & tp=$$!; \
		trap 'pkill -TERM -P '$$tp' 2>/dev/null; kill '$$tp' 2>/dev/null' EXIT INT TERM; \
		echo "túnel: $$url (log em .run/dev-tunnel.log)"; \
		hugo server -D --buildFuture --bind 127.0.0.1 --port 1616 --baseURL "$$url/" --appendPort=false --liveReloadPort 443 --disableFastRender

build: ## Build de produção em public/ (o mesmo que o Cloudflare Pages roda)
	hugo --minify --gc

rascunhos: ## Servidor local (127.0.0.1:1617) do botão "aprovar" da página /rascunhos/, em primeiro plano
	node scripts/rascunhos-server.mjs

rascunhos\:on: ## Liga o servidor do "aprovar" e o túnel dele (TUNNEL_RASCUNHOS_NAME no .env.local), em segundo plano
	@mkdir -p .run
	@test ! -f .run/rascunhos.pid || { echo "já está ligado (make rascunhos:off pra desligar)"; exit 1; }
	@nohup node scripts/rascunhos-server.mjs > .run/rascunhos.log 2>&1 < /dev/null & echo $$! > .run/rascunhos.pid
	@$(ENV_LOCAL); test -n "$$TUNNEL_RASCUNHOS_NAME" || { echo "faltou TUNNEL_RASCUNHOS_NAME no .env.local"; exit 1; }; \
		nohup zsh -ic "tunnel 1617 $$TUNNEL_RASCUNHOS_NAME" > .run/rascunhos-tunnel.log 2>&1 < /dev/null & echo $$! > .run/rascunhos-tunnel.pid
	@sleep 2; kill -0 $$(cat .run/rascunhos.pid) 2>/dev/null || { cat .run/rascunhos.log; rm -f .run/rascunhos*.pid; exit 1; }
	@sleep 3; grep -o 'https://[^ ]*' .run/rascunhos-tunnel.log | head -1 | sed 's/^/ligado: /'; echo "(logs em .run/)"

rascunhos\:off: ## Desliga o servidor do "aprovar" e o túnel
	@for f in .run/rascunhos-tunnel.pid .run/rascunhos.pid; do \
		test -f $$f || continue; p=$$(cat $$f); pkill -TERM -P $$p 2>/dev/null; kill $$p 2>/dev/null; rm -f $$f; done
	@echo "desligado"

bot-deploy: ## Publica o bot no Cloudflare Workers
	cd bot && npx wrangler deploy

bot-logs: ## Acompanha os logs do bot
	cd bot && npx wrangler tail

bot-secrets: ## Manda os segredos do .env.local pro Worker
	@$(ENV_LOCAL); cd bot && for v in TELEGRAM_TOKEN TELEGRAM_SECRET ALLOWED_CHAT_IDS TURNSTILE_SECRET \
		GITHUB_APP_ID GITHUB_APP_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY; do \
		val=$$(printenv $$v); test -n "$$val" || { echo "pulei $$v (vazio no .env.local)"; continue; }; \
		printf '%s' "$$val" | npx wrangler secret put $$v >/dev/null && echo "ok $$v"; done

bot-webhook: ## Aponta o webhook do Telegram pro bot (https://bot.perdi.com.br/telegram)
	@$(ENV_LOCAL); test -n "$$TELEGRAM_TOKEN" -a -n "$$TELEGRAM_SECRET" || { echo "faltou TELEGRAM_TOKEN ou TELEGRAM_SECRET no .env.local"; exit 1; }; \
		curl -s "https://api.telegram.org/bot$$TELEGRAM_TOKEN/setWebhook" \
		--data-urlencode "url=$${BOT_URL:-https://bot.perdi.com.br}/telegram" \
		--data-urlencode "secret_token=$$TELEGRAM_SECRET" \
		--data-urlencode 'allowed_updates=["message"]' \
		--data-urlencode "drop_pending_updates=true"; echo

bot-watermark: ## Sobe o logo da marca d'água pro R2 (o bot lê de lá)
	cd bot && npx wrangler r2 object put perdi-media/brand/watermark.png --file ../assets-brand/watermark.png --content-type image/png --remote

# Uso: make watermark IN=meme.jpg OUT=meme-perdi.jpg
watermark: ## Aplica a marca d'água numa imagem local (gif fica sem)
	@scripts/watermark.sh "$(IN)" "$(OUT)"

SCOUT_PLIST = $(HOME)/Library/LaunchAgents/br.com.perdi.scout.plist

scout: ## Roda o caçador de memes uma vez agora (claude -p), em primeiro plano; rascunhos em content/memes/
	@scripts/scout.sh

scout\:on: ## Agenda o caçador de memes a cada 3 h (launchd, :17 de 0h, 3h, ..., 21h)
	@test -f $(SCOUT_PLIST) || { echo "faltou $(SCOUT_PLIST)"; exit 1; }
	@launchctl bootstrap gui/$$(id -u) $(SCOUT_PLIST) 2>/dev/null || { launchctl print gui/$$(id -u)/br.com.perdi.scout >/dev/null 2>&1 && echo "já está ligado"; } || exit 1
	@launchctl print gui/$$(id -u)/br.com.perdi.scout | grep -m1 -E 'state =' | sed 's/^[[:space:]]*/agendado: /'

scout\:off: ## Desliga o agendamento do caçador de memes
	@launchctl bootout gui/$$(id -u)/br.com.perdi.scout 2>/dev/null && echo "desligado" || echo "já estava desligado"

scout\:log: ## Acompanha o log mais recente do caçador de memes (.scout/logs/)
	@f=$$(ls -t .scout/logs/2*.log 2>/dev/null | head -1); test -n "$$f" || { echo "sem log ainda"; exit 1; }; echo "$$f"; tail -n 80 -f "$$f"

DESTAQUES_PLIST = $(HOME)/Library/LaunchAgents/br.com.perdi.destaques.plist

destaques: ## Troca os destaques da home agora (commit + push na main); ARGS=--dry-run só mostra, ARGS=--no-push não sobe
	@node scripts/destaques.mjs $(ARGS)

destaques\:on: ## Agenda a troca dos destaques às 12h e às 18h (launchd)
	@test -f $(DESTAQUES_PLIST) || { echo "faltou $(DESTAQUES_PLIST)"; exit 1; }
	@launchctl bootstrap gui/$$(id -u) $(DESTAQUES_PLIST) 2>/dev/null || { launchctl print gui/$$(id -u)/br.com.perdi.destaques >/dev/null 2>&1 && echo "já está ligado"; } || exit 1
	@launchctl print gui/$$(id -u)/br.com.perdi.destaques | grep -m1 -E 'state =' | sed 's/^[[:space:]]*/agendado: /'

destaques\:off: ## Desliga o agendamento da troca dos destaques
	@launchctl bootout gui/$$(id -u)/br.com.perdi.destaques 2>/dev/null && echo "desligado" || echo "já estava desligado"

revisar: ## Página dos rascunhos sem Hugo (rascunhos/server.mjs, DRAFTS_DIR do env ou rascunhos/.env); DRY_RUN=1 só simula
	@node rascunhos/server.mjs

validar: ## Confere os rascunhos de DRAFTS_DIR (front matter, campos, imagem e dimensões) e testa o SigV4
	@node rascunhos/validate.mjs && node --test rascunhos/ 2>&1 | grep -E '^ℹ (pass|fail)'
