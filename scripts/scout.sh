#!/usr/bin/env bash
# Meme scout: one unattended sweep with Claude Code headless (`claude -p`, on the logged-in subscription).
#   1. haiku follows .scout/sweep.md: finds new memes and writes them as drafts (<D>/content/memes/AAAA/rascunho-*.md).
#   2. if any draft has `traduzir: true` (and no `traduzir_falhou:`), opus follows .scout/translate.md and
#      redraws the English text of those images in pt-BR.
# Briefs, seen list, temp files and logs live in .scout/ (gitignored). Runs never overlap (lock dir).
# Log: .scout/logs/AAAA-MM-DD.log (kept 14 days). macOS notification when new drafts show up (elsewhere, SCOUT_NOTIFY_CMD
# gets the message as $1).
#
# Drafts dir D: DRAFTS_DIR (env or rascunhos/.env), else the repo root (the old Mac layout, reviewed on the Hugo
# dev page). D mirrors the repo layout (content/memes/, media/, media-originals/); its path is the first line of
# the prompt the briefs get. Drafts are checked with rascunhos/validate.mjs (no Hugo needed); with D = repo root
# and hugo installed, `hugo -D` still runs too. SCOUT_GIT_PULL=1 fast-forwards the repo first (the Pi's clone, so
# slug checks see what was published).
#
#   scripts/scout.sh            # make scout (foreground); launchd runs it every 3 h (make scout:on)
#
# No --dangerously-skip-permissions: --permission-mode dontAsk denies anything outside ALLOWED (no prompt
# can block a run); denials are listed in the log.
set -uo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo" || exit 1
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

dir=.scout
logdir=$dir/logs
mkdir -p "$logdir" "$dir/tmp"
log="$logdir/$(date +%F).log"
# Everything goes to the log; in a terminal (make scout) it is shown too.
if [[ -t 1 ]]; then exec > >(tee -a "$log") 2>&1; else exec >>"$log" 2>&1; fi

say() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }
notify() {
	if [[ $(uname) == Darwin ]]; then osascript -e "display notification \"$1\" with title \"perdi\"" >/dev/null 2>&1 || true
	elif [[ -n ${SCOUT_NOTIFY_CMD:-} ]]; then $SCOUT_NOTIFY_CMD "$1" >/dev/null 2>&1 || true; fi
}

# DRAFTS_DIR: env first, then rascunhos/.env; relative paths are from the repo root.
if [[ -z ${DRAFTS_DIR:-} && -f rascunhos/.env ]]; then
	DRAFTS_DIR=$(sed -n 's/^[[:space:]]*\(export[[:space:]]*\)\{0,1\}DRAFTS_DIR=//p' rascunhos/.env | tail -1 | sed "s/^[\"']//; s/[\"']$//")
fi
D=${DRAFTS_DIR:-.}
if [[ $D != . ]]; then
	mkdir -p "$D" && D=$(cd "$D" && pwd) || { say "ERRO: DRAFTS_DIR inválido: $DRAFTS_DIR"; exit 1; }
	[[ $D == "$repo" ]] && D=.
fi
export DRAFTS_DIR=$D

# Lock: mkdir is atomic; a lock left by a dead process is taken over.
lock=$dir/lock
if ! mkdir "$lock" 2>/dev/null; then
	old=$(cat "$lock/pid" 2>/dev/null || true)
	if [[ -n "$old" ]] && kill -0 "$old" 2>/dev/null; then
		say "outra rodada em andamento (pid $old), saindo"
		exit 0
	fi
	say "lock velho (pid ${old:-?}), assumindo"
	rm -rf "$lock" && mkdir "$lock" || { say "ERRO: não consegui pegar o lock"; exit 1; }
fi
echo $$ >"$lock/pid"
trap 'rm -rf "$lock"' EXIT

find "$logdir" -name '*.log' -mtime +14 -delete 2>/dev/null

# launchd fires a missed run right when the Mac wakes, often before the network is back: wait up to 5 min.
for _ in $(seq 30); do /usr/bin/curl -s -o /dev/null --max-time 5 https://api.anthropic.com && break; sleep 10; done
/usr/bin/curl -s -o /dev/null --max-time 5 https://api.anthropic.com || { say "ERRO: sem rede há 5 min"; notify "scout falhou: sem rede"; exit 1; }

claude_bin=$(command -v claude) || { say "ERRO: claude não está no PATH ($PATH)"; notify "scout falhou: claude não encontrado"; exit 1; }
for f in "$dir/sweep.md" "$dir/translate.md"; do
	[[ -f $f ]] || { say "ERRO: faltou $f"; notify "scout falhou: faltou $f"; exit 1; }
done

# Shared by both steps. Bash patterns are prefix matches; piped/chained commands need every part allowed.
ALLOWED=(
	Read Write Edit Glob Grep WebFetch
	'Bash(curl:*)' 'Bash(jq:*)' 'Bash(magick:*)' 'Bash(identify:*)' 'Bash(file:*)' 'Bash(hugo:*)'
	'Bash(node rascunhos/validate.mjs:*)'
	'Bash(scripts/watermark.sh:*)' 'Bash(./scripts/watermark.sh:*)' 'Bash(python3 .scout/ttcsplit.py:*)'
	'Bash(mkdir:*)' 'Bash(mv:*)' 'Bash(cp:*)' 'Bash(ls:*)' 'Bash(cat:*)' 'Bash(head:*)' 'Bash(tail:*)'
	'Bash(wc:*)' 'Bash(grep:*)' 'Bash(sort:*)' 'Bash(uniq:*)' 'Bash(date:*)' 'Bash(echo:*)' 'Bash(printf:*)'
	'Bash(test:*)' 'Bash(sed:*)' 'Bash(awk:*)' 'Bash(find:*)' 'Bash(basename:*)'
	'Bash(fc-list:*)' 'Bash(fc-query:*)' 'Bash(mdls:*)'
)

# run_step <name> <model> <brief> <timeout_s>
run_step() {
	local name=$1 model=$2 brief=$3 secs=$4 out="$dir/tmp/$1.json" rc extra=()
	[[ $D != . ]] && extra=(--add-dir "$D")
	say "== $name ($model) começou"
	timeout "$secs" "$claude_bin" -p \
		--model "$model" \
		--permission-mode dontAsk \
		--allowedTools "${ALLOWED[@]}" \
		--disallowedTools Agent Task \
		--strict-mcp-config \
		--no-session-persistence \
		--output-format json \
		${extra[@]+"${extra[@]}"} \
		< <(printf 'D = %s\n\n' "$D"; cat "$brief") >"$out"
	rc=$?
	if [[ -s $out ]] && jq -e . "$out" >/dev/null 2>&1; then
		jq -r '.result // "(sem resultado)"' "$out"
		jq -r '"turnos: \(.num_turns // "?"), duração: \((.duration_ms // 0) / 1000 | floor)s, erro: \(.is_error // false)"' "$out"
		jq -r '(.permission_denials // [])[] | "NEGADO: \(.tool_name) \(.tool_input.command // .tool_input.file_path // "" )"' "$out"
		[[ $(jq -r '.is_error // false' "$out") == true && $rc -eq 0 ]] && rc=1
	else
		cat "$out" 2>/dev/null
	fi
	[[ $rc -eq 124 ]] && say "ERRO: $name estourou o tempo (${secs}s)"
	say "== $name terminou (saída $rc)"
	return "$rc"
}

drafts() { find "$D/content" -name 'rascunho-*.md' 2>/dev/null | sort; }
pending_translation() {
	local f
	drafts | while IFS= read -r f; do
		grep -q '^traduzir: true' "$f" && ! grep -q '^traduzir_falhou:' "$f" && echo "$f"
	done
}

if [[ ${SCOUT_GIT_PULL:-} == 1 ]]; then
	git pull -q --ff-only && say "repo atualizado ($(git log -1 --format=%h))" || say "AVISO: git pull falhou, sigo com o clone como está"
fi

before=$(drafts)
failed=0
say "### scout começou (claude $("$claude_bin" --version 2>/dev/null | head -1), rascunhos em $D)"

find "$dir/tmp" -mindepth 1 -delete 2>/dev/null
run_step sweep haiku "$dir/sweep.md" 2700 || failed=1

todo=$(pending_translation)
if [[ -n $todo ]]; then
	say "pra traduzir: $(echo "$todo" | wc -l | tr -d ' ')"
	run_step translate opus "$dir/translate.md" 3600 || failed=1
else
	say "nada pra traduzir"
fi

new=$(comm -13 <(echo "$before") <(drafts) | sed '/^$/d')
n=$(echo -n "$new" | grep -c . || true)
say "rascunhos novos: $n"
[[ -n $new ]] && echo "$new" | sed 's/^/  + /'

if node rascunhos/validate.mjs "$D" >"$dir/tmp/validate.log" 2>&1; then
	say "rascunhos válidos ($(tail -1 "$dir/tmp/validate.log"))"
else
	say "ERRO: validação dos rascunhos falhou"; cat "$dir/tmp/validate.log"; failed=1
fi
# Old Mac flow: drafts inside the repo are also reviewed on the Hugo dev page, so the build must still pass.
if [[ $D == . ]] && command -v hugo >/dev/null; then
	if hugo --quiet -D -d "$dir/tmp/build" >"$dir/tmp/hugo.log" 2>&1; then
		say "hugo -D ok"
	else
		say "ERRO: hugo -D falhou"; cat "$dir/tmp/hugo.log"; failed=1
	fi
fi

if [[ $n -gt 0 ]]; then
	if [[ $n -eq 1 ]]; then notify "perdi: 1 rascunho novo"; else notify "perdi: $n rascunhos novos"; fi
fi
[[ $failed -eq 1 ]] && notify "scout com erro (make scout:log)"
say "### scout terminou (erro: $failed)"
exit "$failed"
