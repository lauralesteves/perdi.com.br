#!/usr/bin/env bash
# Burns the perdi.com.br logo into still images (never gifs or videos), the same way the bot does: margin ~2.5%,
# opacity 0.92, logo width ~24% of the image (between 150 and 520 px, at most half) when there is room for it.
# The logo must NEVER cover or touch text, captions, speech bubbles or faces, so it gets smaller when needed,
# down to a floor of 12% of the width (never under 90 px; 70 px on images narrower than 400 px).
#
#   scripts/watermark.sh <input> <output> [bl|br|tl|tr|auto] [width_px]
#
# How the spot is picked. The image (scaled to at most 720 px wide) becomes a mask of strong edges: a
# morphological edge per RGB channel, the max of the channels, thresholded. It lights up text, outlines,
# bubbles, faces and other detail, but not flat or softly shaded areas. A candidate spot is clean when the
# rectangle the logo would cover, plus a safety padding around it (the margin, or 1/10 of the logo if larger),
# has (almost) no mask pixels.
#   1. Corners: every logo size from the largest down to the floor, in all four corners. The LARGEST clean
#      size wins; ties go to bl, then br, tl, tr.
#   2. If no corner is clean even at the floor: same search with the logo slid along the four edges (still at
#      the margin), largest size first, nearest a corner first.
#   3. If still nothing is clean: the floor size at the least busy of those spots, with a WARNING (check it).
# The chosen spot, size and score go to stderr (WM_DEBUG=1 also prints every corner score).
#
# A forced corner (3rd arg) only shrinks within that corner (no edge sliding); "auto" = automatic choice.
# A forced width (4th arg) skips the size search; with a forced corner too, nothing is measured.
#
# Needs ImageMagick 7 (magick).
set -euo pipefail

usage='usage: watermark.sh <input> <output> [bl|br|tl|tr|auto] [width_px]'
in=${1:?$usage}
out=${2:?$usage}
force=${3:-}
fwidth=${4:-}
[[ $force == auto ]] && force=
case "$force" in ''|bl|br|tl|tr) ;; *) echo "$usage" >&2; exit 2 ;; esac
[[ -z $fwidth || $fwidth =~ ^[0-9]+$ ]] || { echo "$usage" >&2; exit 2; }
here=$(cd "$(dirname "$0")/.." && pwd)
logo="$here/assets-brand/watermark.png"

case "$(magick identify -format '%m' "${in}[0]" | tr 'A-Z' 'a-z')" in
  gif) echo "skip (gif): $in" >&2; cp "$in" "$out"; exit 0 ;;
esac

read -r w h < <(magick "${in}[0]" -auto-orient -format '%w %h\n' info:)
read -r logow logoh < <(magick identify -format '%w %h\n' "$logo")

# Largest size (the bot's) and the floor.
lwmax=$(( w * 24 / 100 )); (( lwmax < 150 )) && lwmax=150; (( lwmax > 520 )) && lwmax=520
(( lwmax > w / 2 )) && lwmax=$(( w / 2 ))
lwmin=$(( w * 12 / 100 ))
if (( w < 400 )); then (( lwmin < 70 )) && lwmin=70; else (( lwmin < 90 )) && lwmin=90; fi
(( lwmin > lwmax )) && lwmin=$lwmax

m=$(( (w < h ? w : h) * 25 / 1000 )); (( m < 8 )) && m=8
# Band along the border left out of the measurement, so frames drawn on the image's very edge do not count.
band=$(( m / 4 )); (( band < 2 )) && band=2

# Tunables. WORK: width of the copy the mask is computed on (soft photo outlines get sharper, and it is
# faster). EDGE_THR: edge strength (% of full range) that counts. CLEAN_MAX: share of mask pixels (in 1/10000)
# still counted as clean, to absorb jpeg noise.
WORK=${WM_WORK:-720}
EDGE_THR=${WM_EDGE_THR:-20}
EDGE_KERNEL=${WM_EDGE_KERNEL:-Disk:1.5}
CLEAN_MAX=${WM_CLEAN_MAX:-3}
STEPS=12
ww=$(( w < WORK ? w : WORK ))

logoh_for() { echo $(( ($1 * logoh + logow - 1) / logow )); }

# Candidate sizes, largest first (or just the forced one).
sizes=()
if [[ -n $fwidth ]]; then
  sizes=( "$fwidth" )
else
  for (( i = 0; i <= STEPS; i++ )); do
    s=$(( lwmax - i * (lwmax - lwmin) / STEPS ))
    [[ ${#sizes[@]} -gt 0 && ${sizes[${#sizes[@]}-1]} -eq $s ]] || sizes+=( "$s" )
  done
fi
floor=${sizes[${#sizes[@]}-1]}
corners=( bl br tl tr ); [[ -n $force ]] && corners=( "$force" )

# Candidates: name, logo top-left x/y and width, in parallel arrays.
cn=(); cx=(); cy=(); cs=()
add() { cn+=( "$1" ); cx+=( "$2" ); cy+=( "$3" ); cs+=( "$4" ); }
add_corners() { # size
  local s=$1 lh c; lh=$(logoh_for "$s")
  for c in "${corners[@]}"; do
    case $c in
      bl) add bl "$m" $(( h - m - lh )) "$s" ;;
      br) add br $(( w - m - s )) $(( h - m - lh )) "$s" ;;
      tl) add tl "$m" "$m" "$s" ;;
      tr) add tr $(( w - m - s )) "$m" "$s" ;;
    esac
  done
}
add_edges() { # size: positions along each edge between the corners, nearest a corner first
  local s=$1 lh step n i a b; lh=$(logoh_for "$s"); step=$(( s / 4 )); (( step < 6 )) && step=6
  n=$(( (w - 2 * m - s) / step ))
  for (( i = 1; i < (n + 1) / 2 + 1; i++ )); do
    a=$(( m + i * step )); b=$(( w - m - s - i * step )); (( a > b )) && break
    add bottom "$a" $(( h - m - lh )) "$s"; add bottom "$b" $(( h - m - lh )) "$s"
    add top "$a" "$m" "$s"; add top "$b" "$m" "$s"
  done
  n=$(( (h - 2 * m - lh) / step ))
  for (( i = 1; i < (n + 1) / 2 + 1; i++ )); do
    a=$(( m + i * step )); b=$(( h - m - lh - i * step )); (( a > b )) && break
    add left "$m" "$b" "$s"; add left "$m" "$a" "$s"
    add right $(( w - m - s )) "$b" "$s"; add right $(( w - m - s )) "$a" "$s"
  done
}

tmp=$(mktemp -d "${TMPDIR:-/tmp}/watermark.XXXXXX"); trap 'rm -rf "$tmp"' EXIT
mask_ready=
scores=()
measure() { # scores every candidate from index $1 on, in one magick run over the cached mask
  local from=$1 i s lh pad x0 y0 x1 y1 probe=() out
  if [[ -z $mask_ready ]]; then
    # Edge mask: morphological edge per RGB channel (so color-only outlines count too), max of the channels.
    magick "${in}[0]" -auto-orient -alpha remove -alpha off -resize "${ww}x" -virtual-pixel edge \
      -morphology Edge "$EDGE_KERNEL" -separate -evaluate-sequence max -threshold "${EDGE_THR}%" "$tmp/mask.mpc"
    mask_ready=1
  fi
  for (( i = from; i < ${#cn[@]}; i++ )); do
    s=${cs[i]}; lh=$(logoh_for "$s")
    pad=$(( s / 10 > m ? s / 10 : m ))
    x0=$(( cx[i] - pad )); x1=$(( cx[i] + s + pad )); y0=$(( cy[i] - pad )); y1=$(( cy[i] + lh + pad ))
    (( x0 < band )) && x0=$band; (( y0 < band )) && y0=$band
    (( x1 > w - band )) && x1=$(( w - band )); (( y1 > h - band )) && y1=$(( h - band ))
    x0=$(( x0 * ww / w )); y0=$(( y0 * ww / w )); x1=$(( (x1 * ww + w - 1) / w )); y1=$(( (y1 * ww + w - 1) / w ))
    probe+=( \( +clone -crop "$(( x1 - x0 ))x$(( y1 - y0 ))+${x0}+${y0}" +repage
             -format '%[fx:round(10000*mean)] ' -write info: +delete \) )
  done
  read -r -a out < <(magick "$tmp/mask.mpc" "${probe[@]}" null: 2>/dev/null; echo)
  (( ${#out[@]} == ${#cn[@]} - from )) || { echo "watermark: probe failed for $in" >&2; exit 1; }
  scores+=( "${out[@]}" )
}
first_clean() { # index of the first clean candidate from $1 on, or nothing
  local i
  for (( i = $1; i < ${#cn[@]}; i++ )); do (( scores[i] <= CLEAN_MAX )) && { echo "$i"; return; }; done
  return 0
}

pick=; note=
if [[ -n $force && -n $fwidth ]]; then
  add_corners "$fwidth"; pick=0; scores=( - ); note="forced corner and width"; force=
else
  for s in "${sizes[@]}"; do add_corners "$s"; done
  measure 0
  if [[ -n ${WM_DEBUG:-} ]]; then
    for i in "${!cn[@]}"; do printf '%s:%s=%s ' "${cn[i]}" "${cs[i]}" "${scores[i]}"; done >&2; echo >&2
  fi
  pick=$(first_clean 0)
  if [[ -z $pick && -z $force ]]; then
    start=${#cn[@]}
    for s in "${sizes[@]}"; do add_edges "$s"; done
    if (( ${#cn[@]} > start )); then measure "$start"; pick=$(first_clean "$start"); fi
    [[ -n $pick ]] && note="no clean corner, slid along the edge"
  fi
  if [[ -z $pick ]]; then
    # Nothing clean: the least busy spot at the floor size.
    for i in "${!cn[@]}"; do
      (( cs[i] == floor )) || continue
      if [[ -z $pick ]] || (( scores[i] < scores[pick] )); then pick=$i; fi
    done
    note="WARNING no clean spot, least busy one - check it by eye"
  fi
fi

lw=${cs[pick]}; x=${cx[pick]}; y=${cy[pick]}
where=${cn[pick]}; [[ $where == bl || $where == br || $where == tl || $where == tr ]] || where="$where +$x+$y"
echo "watermark: $where ${lw}px ($(( lw * 100 / w ))% of ${w}px, score ${scores[pick]}${note:+, $note}${force:+, forced corner}) $in" >&2

magick "${in}[0]" -auto-orient \
  \( "$logo" -resize "${lw}x" -channel A -evaluate multiply 0.92 +channel \) \
  -gravity northwest -geometry "+${x}+${y}" -composite \
  -strip -quality 86 "$out"
