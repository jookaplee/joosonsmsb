#!/usr/bin/env bash
# JOOSONS Jualan & Pemasaran: install or update the dashboard on this server so it opens at
# https://joosons.com/joosonssalesmarketing (one shared database for the team, with sign-in).
#
# On the server (Ubuntu, Debian, CentOS, AlmaLinux or Rocky), signed in with SSH, paste:
#
#   curl -fsSL https://raw.githubusercontent.com/jookaplee/joosonsmsb/HEAD/deploy/install.sh | bash
#
# and answer the questions. Paste the same line again at any time to update.
#
# What it does: installs Docker if needed, puts the code in /opt/joosons-sales, asks for the
# passwords the first time (kept in /opt/joosons-sales/.env, readable by root only), builds and
# starts the dashboard on 127.0.0.1 only, then adds /joosonssalesmarketing/ to the nginx site of
# joosons.com, whether nginx runs on the server itself or in a Docker container. Each file is
# backed up first, the change is checked with `nginx -t` and put back if anything fails, and the
# rest of the site is not touched. When it cannot do that step itself, it prints the block to
# add and a short report to send for help.
#
# Options:  --reset-data  back up the server's data, erase it and load the prospect list again
#           --skip-web    leave the web server alone
# Settings: DOMAIN (joosons.com), BASE_PATH (/joosonssalesmarketing/), APP_DIR (/opt/joosons-sales),
#           REPO, BRANCH (the repository's default branch), JOOSONS_WEB=auto|host|docker|skip,
#           JOOSONS_BUILD_ARGS (extra `docker build` arguments, e.g. for a server behind a proxy)
set -eu

SELF_URL=https://raw.githubusercontent.com/jookaplee/joosonsmsb/HEAD/deploy/install.sh
APP_DIR=${APP_DIR:-/opt/joosons-sales}
REPO=${REPO:-https://github.com/jookaplee/joosonsmsb.git}
BRANCH=${BRANCH:-}
DOMAIN=${DOMAIN:-joosons.com}
BASE=${BASE_PATH:-/joosonssalesmarketing/}
WEB=${JOOSONS_WEB:-auto}
BUILD_ARGS=${JOOSONS_BUILD_ARGS:-}
IMAGE=joosons-sales
ALIAS=joosons-sales-dashboard
MARK_BEGIN='# >>> joosonssalesmarketing (deploy/install.sh)'
MARK_END='# <<< joosonssalesmarketing'

ARGS=("$@")
RESET=''
SKIP_WEB=''
TTY=''
GENERATED=''
PORT=3001
PANEL=''
WEB_OK=''
WEB_WHY=''
WEB_DONE=''
EDITED=()
USE_DEF=0
SCAN=''
STAMP=$(date +%Y%m%d-%H%M%S)
TMP_DIR=''
TMP_SWAP=''
REPORT_TEXT=''

if [ -t 1 ]; then
  BOLD=$'\033[1m' RED=$'\033[31m' YEL=$'\033[33m' GRN=$'\033[32m' OFF=$'\033[0m'
else
  BOLD='' RED='' YEL='' GRN='' OFF=''
fi
step() { printf '\n%s%s%s\n' "$BOLD" "$*" "$OFF"; }
say() { printf '  %s\n' "$*"; }
warn() { printf '  %s%s%s\n' "$YEL" "$*" "$OFF"; }
good() { printf '  %s%s%s\n' "$GRN" "$*" "$OFF"; }
die() {
  printf '\n%s%s%s\n' "$RED" "$*" "$OFF" >&2
  report "GAGAL: $*"
  if [ -n "$REPORT_TEXT" ]; then
    printf '\n  Salin laporan ini dan hantar kepada Claude jika perlukan bantuan:\n%s\n' "$REPORT_TEXT" >&2
  fi
  exit 1
}

cleanup() {
  drop_temp_swap
  if [ -n "$TMP_DIR" ]; then rm -rf "$TMP_DIR"; fi
}

# ---------------------------------------------------------------------------- root and prompts

as_root() {
  [ "$(id -u)" = 0 ] && return 0
  if ! command -v sudo >/dev/null 2>&1; then
    echo "Perlu akses root. Tukar kepada root (su -) dan tampal arahan sekali lagi." >&2
    exit 1
  fi
  local self=${BASH_SOURCE[0]:-}
  if [ -z "$self" ] || [ ! -f "$self" ]; then
    self=$(mktemp /tmp/joosons-install.XXXXXX)
    { curl -fsSL "$SELF_URL" -o "$self" 2>/dev/null || wget -qO "$self" "$SELF_URL"; } || {
      echo "Tidak dapat memuat turun skrip pemasangan." >&2
      exit 1
    }
  fi
  echo "Perlu akses root: sudo mungkin meminta kata laluan akaun anda."
  local keep=DOMAIN,BASE_PATH,APP_DIR,REPO,BRANCH,JOOSONS_WEB,JOOSONS_BUILD_ARGS
  if sudo --preserve-env=$keep true 2>/dev/null; then
    exec sudo --preserve-env=$keep bash "$self" ${ARGS[@]+"${ARGS[@]}"}
  fi
  exec sudo bash "$self" ${ARGS[@]+"${ARGS[@]}"}
}

setup_tty() {
  if [ -t 0 ]; then
    TTY=/dev/stdin
  elif (exec </dev/tty) 2>/dev/null; then
    TTY=/dev/tty
  fi
}

# ask VAR "question" [default] [secret]: skipped when VAR is already set (non-interactive use).
ask() {
  local var=$1 q=$2 def=${3:-} secret=${4:-} ans=''
  if [ -n "${!var+x}" ]; then return 0; fi
  if [ -n "$TTY" ]; then
    if [ -n "$secret" ]; then
      read -r -s -p "  $q: " ans <"$TTY" || true
      echo
    else
      read -r -p "  $q${def:+ [$def]}: " ans <"$TTY" || true
    fi
  fi
  printf -v "$var" '%s' "${ans:-$def}"
}

confirm() {
  local a=''
  [ -n "$TTY" ] || return 1
  read -r -p "  $1 [y/T] " a <"$TTY" || true
  case $a in y | Y | ya | Ya | YA | yes | Yes) return 0 ;; *) return 1 ;; esac
}

gen_password() {
  LC_ALL=C tr -dc 'A-HJ-NP-Za-km-z2-9' < <(head -c 400 /dev/urandom) | cut -c1-14
}

new_password() {
  local a b
  if [ -n "${DASHBOARD_PASSWORD:-}" ]; then return 0; fi
  if [ -z "$TTY" ]; then
    DASHBOARD_PASSWORD=$(gen_password)
    GENERATED=1
    return 0
  fi
  while :; do
    a='' b=''
    read -r -s -p "  Kata laluan (sekurang-kurangnya 8 aksara; kosong = saya jana untuk anda): " a <"$TTY" || true
    echo
    if [ -z "$a" ]; then
      DASHBOARD_PASSWORD=$(gen_password)
      GENERATED=1
      return 0
    fi
    case $a in *"'"*)
      warn "Jangan guna tanda ' dalam kata laluan."
      continue
      ;;
    esac
    if [ ${#a} -lt 8 ]; then
      warn "Terlalu pendek: sekurang-kurangnya 8 aksara."
      continue
    fi
    read -r -s -p "  Ulang kata laluan: " b <"$TTY" || true
    echo
    if [ "$a" = "$b" ]; then
      DASHBOARD_PASSWORD=$a
      return 0
    fi
    warn "Kata laluan tidak sama. Cuba sekali lagi."
  done
}

# 0 = accepted, 1 = rejected, 2 = could not check. The key goes to Anthropic only, on stdin.
key_ok() {
  local code
  code=$(printf 'x-api-key: %s\n' "$1" | curl -s -o /dev/null -w '%{http_code}' --max-time 20 \
    -H @- -H 'anthropic-version: 2023-06-01' https://api.anthropic.com/v1/models 2>/dev/null) || code=000
  case $code in 200) return 0 ;; 401) return 1 ;; *) return 2 ;; esac
}

ask_api_key() {
  local tries=0 r
  while :; do
    ask ANTHROPIC_API_KEY "Kunci API Anthropic (sk-ant-...; kosong = langkau)" '' secret
    [ -n "$ANTHROPIC_API_KEY" ] || return 0
    r=0
    key_ok "$ANTHROPIC_API_KEY" || r=$?
    case $r in
      0)
        good "Kunci API sah."
        return 0
        ;;
      1) warn "Anthropic menolak kunci ini." ;;
      *)
        warn "Kunci API tidak dapat disemak sekarang; ia disimpan seperti dimasukkan."
        return 0
        ;;
    esac
    tries=$((tries + 1))
    if [ $tries -ge 3 ] || [ -z "$TTY" ]; then
      warn "Kunci tidak disimpan. Boleh ditambah kemudian dalam $APP_DIR/.env."
      ANTHROPIC_API_KEY=''
      return 0
    fi
    unset ANTHROPIC_API_KEY
  done
}

# ------------------------------------------------------------------------------ .env settings

env_get() {
  local v
  v=$(sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1)
  case $v in
    \'*\') v=${v#\'} v=${v%\'} ;;
    \"*\") v=${v#\"} v=${v%\"} ;;
  esac
  printf '%s' "$v"
}

env_set() {
  case $2 in *"'"*) die "Nilai $1 tidak boleh mengandungi tanda petik tunggal (')." ;; esac
  K=$1 V=$2 Q="'" awk 'BEGIN { k = ENVIRON["K"]; line = k "=" ENVIRON["Q"] ENVIRON["V"] ENVIRON["Q"]; done = 0 }
    index($0, k "=") == 1 { if (!done) print line; done = 1; next }
    { print }
    END { if (!done) print line }' .env >.env.tmp
  cat .env.tmp >.env
  rm -f .env.tmp
}

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
app_running() { [ -n "$(docker compose ps -q app 2>/dev/null)" ]; }

settings() {
  local first='' user port k was
  [ -f .installed ] || first=1
  [ -f .env ] || cp .env.example .env
  chmod 600 .env
  # Values given on the command line (VAR=... bash install.sh) replace the saved ones.
  for k in DASHBOARD_USER DASHBOARD_PASSWORD DATASET_PASSWORD ANTHROPIC_API_KEY; do
    if [ -n "${!k+x}" ]; then env_set "$k" "${!k}"; fi
  done

  if [ -z "$(env_get DASHBOARD_PASSWORD)" ]; then
    say "Log masuk pasukan (semua staf guna nama pengguna dan kata laluan ini):"
    user=$(env_get DASHBOARD_USER)
    ask DASHBOARD_USER "Nama pengguna" "${user:-admin}"
    new_password
    env_set DASHBOARD_USER "$DASHBOARD_USER"
    env_set DASHBOARD_PASSWORD "$DASHBOARD_PASSWORD"
  else
    say "Log masuk: dikekalkan (nama pengguna: $(env_get DASHBOARD_USER))."
  fi

  if [ -n "$first" ]; then
    if [ -z "$(env_get DATASET_PASSWORD)" ]; then
      if [ -z "${DATASET_PASSWORD+x}" ]; then
        echo
        say "Senarai prospek anda dikunci. Masukkan kata laluan akaun anda (sama seperti log masuk pautan Safari)."
      fi
      ask DATASET_PASSWORD "Kata laluan akaun atau senarai prospek (kosong = guna data demo)" '' secret
      env_set DATASET_PASSWORD "$DATASET_PASSWORD"
    fi
    if [ -z "$(env_get ANTHROPIC_API_KEY)" ]; then
      if [ -z "${ANTHROPIC_API_KEY+x}" ]; then
        echo
        say "Kunci API Anthropic membolehkan server membaca kad nama dan menjalankan ejen AI"
        say "(dapatkan di platform.claude.com → Settings → API keys; boleh juga ditambah kemudian)."
      fi
      ask_api_key
      env_set ANTHROPIC_API_KEY "$ANTHROPIC_API_KEY"
    fi
  fi

  [ -n "$(env_get BASE_PATH)" ] || env_set BASE_PATH "$BASE"
  BASE=$(env_get BASE_PATH)
  case $BASE in /*) ;; *) BASE=/$BASE ;; esac
  case $BASE in */) ;; *) BASE=$BASE/ ;; esac

  port=$(env_get HOST_PORT)
  port=${port:-3001}
  if [ -n "$first" ] && port_busy "$port" && ! app_running; then
    was=$port
    while port_busy "$port"; do port=$((port + 1)); done
    say "Port $was sedang digunakan oleh program lain; papan pemuka akan guna port $port."
  fi
  env_set HOST_PORT "$port"
  PORT=$port
}

# ------------------------------------------------------------------------------ Docker and code

pkg_install() {
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q "$@" >/dev/null
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q "$@" >/dev/null
  else
    return 1
  fi
}

install_compose_binary() {
  local a
  case $(uname -m) in
    x86_64 | amd64) a=x86_64 ;;
    aarch64 | arm64) a=aarch64 ;;
    armv7l) a=armv7 ;;
    *) return 1 ;;
  esac
  mkdir -p /usr/local/lib/docker/cli-plugins
  curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-$a" \
    -o /usr/local/lib/docker/cli-plugins/docker-compose && chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
}

ensure_docker() {
  local t
  for t in curl git; do
    command -v "$t" >/dev/null 2>&1 || pkg_install "$t" || die "Tidak dapat memasang $t. Pasang $t dan jalankan semula."
  done
  if ! command -v docker >/dev/null 2>&1; then
    say "Memasang Docker (beberapa minit)..."
    if ! curl -fsSL https://get.docker.com | sh >/tmp/joosons-docker-install.log 2>&1; then
      # Distributions the Docker script does not cover (Amazon Linux, openSUSE) ship their own.
      pkg_install docker >>/tmp/joosons-docker-install.log 2>&1 ||
        die "Docker tidak dapat dipasang secara automatik (log: /tmp/joosons-docker-install.log). Pasang Docker (https://docs.docker.com/engine/install/) dan jalankan semula."
    fi
  fi
  if command -v systemctl >/dev/null 2>&1; then systemctl enable --now docker >/dev/null 2>&1 || true; fi
  docker info >/dev/null 2>&1 || die "Docker dipasang tetapi tidak berjalan (arahan 'docker info' gagal)."
  if ! docker compose version >/dev/null 2>&1; then
    pkg_install docker-compose-plugin >/dev/null 2>&1 || install_compose_binary || true
  fi
  docker compose version >/dev/null 2>&1 || die "Docker Compose tiada. Pasang pakej docker-compose-plugin dan jalankan semula."
  good "$(docker --version)"
}

get_code() {
  local self
  if [ -z "$BRANCH" ]; then
    BRANCH=$(git ls-remote --symref "$REPO" HEAD 2>/dev/null | sed -n 's|^ref: refs/heads/\(.*\)[[:space:]]HEAD$|\1|p' | head -n 1)
    BRANCH=${BRANCH:-main}
  fi
  if [ -d "$APP_DIR/.git" ]; then
    git -C "$APP_DIR" fetch -q --depth 1 "$REPO" "$BRANCH" || die "Tidak dapat memuat turun kod dari $REPO ($BRANCH)."
    git -C "$APP_DIR" checkout -q -f -B "$BRANCH" FETCH_HEAD
  elif [ -e "$APP_DIR" ] && [ -n "$(ls -A "$APP_DIR" 2>/dev/null)" ]; then
    die "$APP_DIR sudah wujud dan bukan salinan kod ini. Pindahkan folder itu atau tetapkan APP_DIR=/folder/lain."
  else
    git clone -q --depth 1 -b "$BRANCH" "$REPO" "$APP_DIR" || die "Tidak dapat memuat turun kod dari $REPO ($BRANCH)."
  fi
  good "Versi: $(git -C "$APP_DIR" log -1 --format='%h, %cd: %s' --date=short)"

  # A copy of this script run from a file: carry on with the version just downloaded.
  self=${BASH_SOURCE[0]:-}
  if [ -z "${JOOSONS_REEXEC:-}" ] && [ -n "$self" ] && [ -f "$self" ] && [ -f "$APP_DIR/deploy/install.sh" ] &&
    ! cmp -s "$self" "$APP_DIR/deploy/install.sh"; then
    say "Skrip pemasangan sudah dikemas kini; menyambung dengan versi baharu..."
    export JOOSONS_REEXEC=1 BRANCH
    cleanup
    exec bash "$APP_DIR/deploy/install.sh" ${ARGS[@]+"${ARGS[@]}"}
  fi
}

# ----------------------------------------------------------------------------- build and start

add_temp_swap() {
  local f=/joosons-build.swap
  [ -e "$f" ] && return 0
  say "Memori server kecil: menambah swap sementara 2 GB semasa membina."
  if { fallocate -l 2G "$f" 2>/dev/null || dd if=/dev/zero of="$f" bs=1M count=2048 status=none 2>/dev/null; } &&
    chmod 600 "$f" && mkswap "$f" >/dev/null 2>&1 && swapon "$f" 2>/dev/null; then
    TMP_SWAP=$f
  else
    rm -f "$f"
    warn "Swap sementara tidak dapat ditambah; binaan mungkin gagal jika memori tidak cukup."
  fi
}

drop_temp_swap() {
  [ -n "$TMP_SWAP" ] || return 0
  swapoff "$TMP_SWAP" 2>/dev/null || true
  rm -f "$TMP_SWAP"
  TMP_SWAP=''
}

docker_build() {
  # shellcheck disable=SC2086
  if docker buildx version >/dev/null 2>&1; then
    docker build $BUILD_ARGS -t "$IMAGE" .
  else
    DOCKER_BUILDKIT=0 docker build $BUILD_ARGS -t "$IMAGE" .
  fi
}

# run_logged LOG COMMAND...: runs it in the background with a running clock.
run_logged() {
  local log=$1 pid s=0 rc=0
  shift
  "$@" >"$log" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ -t 1 ]; then printf '\r  ... %d:%02d ' $((s / 60)) $((s % 60)); fi
    sleep 5
    s=$((s + 5))
  done
  if [ -t 1 ]; then printf '\r               \r'; fi
  wait "$pid" || rc=$?
  return $rc
}

build_image() {
  local log=/tmp/joosons-build.log mem swap disk
  mem=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null || echo 0)
  swap=$(awk '/^SwapTotal:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null || echo 0)
  disk=$(df -Pm /var/lib/docker 2>/dev/null | awk 'NR == 2 { print $4 }' || true)
  [ -n "$disk" ] || disk=$(df -Pm / | awk 'NR == 2 { print $4 }')
  if [ "${disk:-0}" -lt 2500 ]; then warn "Ruang cakera tinggal ${disk} MB; binaan perlukan kira-kira 2 GB."; fi
  # The build needs about 1 GB of memory on top of what the server already uses.
  if [ $((mem + swap)) -lt 2500 ] && [ "${disk:-0}" -gt 4500 ]; then add_temp_swap; fi
  say "Membina papan pemuka (kali pertama biasanya 3-10 minit)..."
  if ! run_logged "$log" docker_build; then
    drop_temp_swap
    tail -n 25 "$log" | sed 's/^/    /'
    die "Binaan gagal. Log penuh: $log"
  fi
  drop_temp_swap
  good "Siap dibina."
}

setup_check() {
  docker compose run --rm -T --no-deps app node --disable-warning=ExperimentalWarning server/setup-check-cli.ts 2>/dev/null | tail -n 1 || true
}

reset_data() {
  mkdir -p "$APP_DIR/backups"
  docker compose stop >/dev/null 2>&1 || true
  docker compose run --rm -T --no-deps -v "$APP_DIR/backups:/out" app \
    sh -c "if [ -f /data/afm.db ]; then cp /data/afm.db /out/joosons-sebelum-reset-$STAMP.db; fi" >/dev/null 2>&1 || true
  docker compose down -v >/dev/null 2>&1 || true
  if [ -f "$APP_DIR/backups/joosons-sebelum-reset-$STAMP.db" ]; then
    say "Salinan data lama: $APP_DIR/backups/joosons-sebelum-reset-$STAMP.db"
  fi
}

wait_healthy() {
  local _
  for _ in $(seq 1 75); do
    if curl -fsS --noproxy '*' -o /dev/null "http://127.0.0.1:${PORT}${BASE}api/health" 2>/dev/null; then return 0; fi
    sleep 2
  done
  return 1
}

start_app() {
  local res start db tries=0 logs
  if [ -n "$RESET" ]; then
    warn "--reset-data: semua data di server akan dipadam (salinan sandaran dibuat dahulu)."
    if [ -n "$TTY" ] && ! confirm "Teruskan?"; then die "Dibatalkan."; fi
    reset_data
  fi
  while :; do
    res=$(setup_check)
    start=$(printf '%s' "$res" | sed -n 's/.*"start":"\([a-z_]*\)".*/\1/p')
    db=$(printf '%s' "$res" | sed -n 's/.*"db":"\([a-z_]*\)".*/\1/p')
    [ -n "$start" ] || die "Semakan tetapan gagal. Cuba: cd $APP_DIR && docker compose run --rm app npm run setup-check"
    [ "$start" = wrong_password ] || break
    warn "Kata laluan senarai prospek tidak betul."
    tries=$((tries + 1))
    if [ -z "$TTY" ] || [ $tries -ge 3 ]; then
      die "Kata laluan senarai prospek salah. Betulkan DATASET_PASSWORD dalam $APP_DIR/.env (atau kosongkan untuk data demo) dan jalankan semula."
    fi
    unset DATASET_PASSWORD
    ask DATASET_PASSWORD "Cuba lagi (kosong = guna data demo)" '' secret
    env_set DATASET_PASSWORD "$DATASET_PASSWORD"
  done
  case "$start/$db" in
    crm/demo)
      warn "Server sedang menggunakan data demo, tetapi kata laluan senarai prospek kini betul."
      if confirm "Tukar kepada senarai prospek? Data di server dipadam (salinan sandaran dibuat dahulu)."; then reset_data; fi
      ;;
    crm/*) good "Senarai prospek dibuka dengan kata laluan." ;;
    demo/none | demo/empty | demo/demo) say "Tiada kata laluan senarai prospek: papan pemuka menggunakan data demo." ;;
  esac

  if ! docker compose up -d --remove-orphans >/tmp/joosons-up.log 2>&1; then
    sed 's/^/    /' /tmp/joosons-up.log | tail -n 15
    die "Papan pemuka tidak dapat dimulakan (docker compose up)."
  fi
  say "Menunggu papan pemuka bermula..."
  if ! wait_healthy; then
    logs=$(docker compose logs --tail 40 app 2>&1 || true)
    printf '%s\n' "$logs" | sed 's/^/    /'
    case $logs in
      *"DATASET_PASSWORD does not open"*) die "Kata laluan senarai prospek salah (DATASET_PASSWORD dalam $APP_DIR/.env)." ;;
      *"Set DASHBOARD_PASSWORD"*) die "DASHBOARD_PASSWORD kosong dalam $APP_DIR/.env." ;;
      *EADDRINUSE*) die "Port sudah digunakan. Tukar HOST_PORT dalam $APP_DIR/.env dan jalankan semula." ;;
    esac
    die "Papan pemuka tidak bermula. Log: cd $APP_DIR && docker compose logs app"
  fi
  touch .installed
  good "Berjalan di http://127.0.0.1:${PORT}${BASE} (hanya dari server ini)."
}

# ------------------------------------------------------------------------------- web server

write_awk() {
  cat >"$TMP_DIR/nginx.awk" <<'AWK'
# Finds the nginx server blocks for a domain (server_name DOMAIN, www.DOMAIN or .DOMAIN), or with
# JS_DEF=1 nginx's default sites (listen ... default_server, or server_name _).
#   JS_MODE=scan: input is `nginx -T` output; prints "FILE<TAB>1" for each such block that
#                 listens for HTTPS, "FILE<TAB>0" for the others.
#   JS_MODE=edit: input is one config file; prints it without earlier joosonssalesmarketing
#                 blocks and with the block in JS_BLOCK after the server_name line (or the first
#                 listen line) of each such block; only the HTTPS ones when JS_WANT=https.
BEGIN {
  dom = ENVIRON["JS_DOM"]; mode = ENVIRON["JS_MODE"]; want = ENVIRON["JS_WANT"]; usedef = (ENVIRON["JS_DEF"] == "1")
  re = "(^|[ \t])[.]?(www\\.)?" dom "([ \t;]|$)"
  if (mode == "edit") while ((getline l < ENVIRON["JS_BLOCK"]) > 0) blk[++nb] = l
  file = "-"
}
function delta(s,   t, o) { t = s; sub(/#.*/, "", t); o = gsub(/[{]/, "", t); return o - gsub(/[}]/, "", t) }
function indent(s,   t) { t = s; sub(/[^ \t].*$/, "", t); return t }
function flush(   i, j, q, at, ind) {
  q = usedef ? isdef : isdom
  at = sn ? sn : ln; ind = sn ? snind : lnind
  if (mode == "scan") { if (q && at) print file "\t" https }
  else for (i = 1; i <= n; i++) {
    print buf[i]
    if (q && i == at && (want != "https" || https)) for (j = 1; j <= nb; j++) print ind blk[j]
  }
  n = 0; inserver = 0; opened = 0; sn = 0; ln = 0; isdom = 0; isdef = 0; https = 0
}
mode == "scan" && /^# configuration file / {
  if (inserver) flush()
  file = $0; sub(/^# configuration file /, "", file); sub(/:$/, "", file); depth = 0; skip = 0; next
}
/# >>> joosonssalesmarketing/ { skip = 1; next }
skip { if (/# <<< joosonssalesmarketing/) skip = 0; next }
{
  if (!inserver && $0 ~ /^[ \t]*server[ \t]*([{]|$)/) { inserver = 1; sdepth = depth; n = 0 }
  depth += delta($0)
  if (!inserver) { if (mode == "edit") print; next }
  buf[++n] = $0
  if ($0 ~ /^[ \t]*server_name[ \t]/) {
    if (!sn) { sn = n; snind = indent($0) }
    if ($0 ~ re) isdom = 1
    if ($0 ~ /^[ \t]*server_name[ \t]+_[ \t]*;/) isdef = 1
  }
  if ($0 ~ /^[ \t]*listen[ \t]/) {
    if (!ln) { ln = n; lnind = indent($0) }
    if ($0 ~ /(443|[ \t]ssl|[ \t]quic)/) https = 1
    if ($0 ~ /[ \t]default(_server)?[ \t;]/) isdef = 1
  }
  if (depth > sdepth) opened = 1
  if (opened && depth <= sdepth) flush()
}
END { if (inserver && mode == "edit") for (i = 1; i <= n; i++) print buf[i] }
AWK
}

nginx_awk() {
  JS_DOM=$(printf '%s' "$DOMAIN" | sed 's/\./\\./g') JS_MODE=$1 JS_WANT=${2:-all} JS_DEF=$USE_DEF \
    JS_BLOCK=$TMP_DIR/block awk -f "$TMP_DIR/nginx.awk"
}

# find_blocks DUMPFILE [DEFAULTS]: sets SCAN to the domain's server blocks in an `nginx -T` dump.
# With DEFAULTS and no block for the domain, uses nginx's default sites instead (USE_DEF=1).
find_blocks() {
  USE_DEF=0
  SCAN=$(nginx_awk scan <"$1")
  if [ -z "$SCAN" ] && [ -n "${2:-}" ]; then
    USE_DEF=1
    SCAN=$(nginx_awk scan <"$1")
    [ -n "$SCAN" ] || USE_DEF=0
  fi
}

proxy_lines() {
  if [ -n "${2:-}" ]; then
    printf '    resolver 127.0.0.11 valid=10s ipv6=off;\n    set $joosons_sales %s;\n    proxy_pass $joosons_sales;\n' "$1"
  else
    printf '    proxy_pass %s;\n' "$1"
  fi
  printf '%s\n' '    proxy_http_version 1.1;' \
    '    proxy_set_header Host $host;' \
    '    proxy_set_header X-Real-IP $remote_addr;' \
    '    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;' \
    '    proxy_set_header X-Forwarded-Proto $scheme;' \
    '    client_max_body_size 60m;' \
    '    proxy_read_timeout 120s;'
}

# nginx_block UPSTREAM [docker]: the locations for the dashboard (both go to the dashboard,
# which redirects /joosonssalesmarketing to /joosonssalesmarketing/ itself).
nginx_block() {
  printf '%s\n' "$MARK_BEGIN"
  printf 'location = %s {\n' "${BASE%/}"
  proxy_lines "$@"
  printf '}\n'
  printf 'location ^~ %s {\n' "$BASE"
  proxy_lines "$@"
  printf '}\n'
  printf '%s\n' "$MARK_END"
}

backup_path() { printf '%s/backups/nginx-%s%s' "$APP_DIR" "$STAMP" "$1"; }

# HestiaCP rewrites its domain files but includes nginx.ssl.conf_* and nginx.conf_* beside them.
hestia_dir() {
  case $1 in /home/*/conf/web/*/nginx.ssl.conf | /home/*/conf/web/*/nginx.conf) dirname "$1" ;; esac
}

# edit_conf WANT FILE: puts the block into FILE's matching server blocks. The backup goes to
# $APP_DIR/backups, never next to the file (nginx would load the copy as configuration too).
edit_conf() {
  local want=$1 f=$2 b
  b=$(backup_path "$f")
  mkdir -p "$(dirname "$b")"
  if ! cp -p "$f" "$b"; then
    WEB_WHY="Tidak dapat membuat salinan $f."
    return 1
  fi
  if ! nginx_awk edit "$want" <"$b" >"$f"; then
    cat "$b" >"$f"
    rm -f "$b"
    WEB_WHY="Tidak dapat menulis $f."
    return 1
  fi
  if cmp -s "$f" "$b"; then rm -f "$b"; else EDITED+=("$f"); fi
}

# put_include FILE: writes the block to a file of its own (backed up first if it exists).
put_include() {
  local f=$1 b
  b=$(backup_path "$f")
  if [ -f "$f" ]; then
    cmp -s "$f" "$TMP_DIR/block" && return 0
    mkdir -p "$(dirname "$b")"
    cp -p "$f" "$b" || return 1
  fi
  cat "$TMP_DIR/block" >"$f" || return 1
  EDITED+=("$f")
}

# apply_block WANT FILE...: adds the block for each file, or puts everything back on failure.
apply_block() {
  local want=$1 f real dir
  shift
  EDITED=()
  WEB_WHY=''
  for f in "$@"; do
    real=$(readlink -f "$f" 2>/dev/null || printf '%s' "$f")
    dir=$(hestia_dir "$real")
    if [ -z "$dir" ]; then
      edit_conf "$want" "$f" && continue
    else
      case $real in
        */nginx.ssl.conf) put_include "$dir/nginx.ssl.conf_joosonssalesmarketing" && continue ;;
        *) { [ "$want" = https ] || put_include "$dir/nginx.conf_joosonssalesmarketing"; } && continue ;;
      esac
    fi
    restore_edits
    WEB_WHY=${WEB_WHY:-"Tidak dapat menulis konfigurasi nginx ($f)."}
    return 1
  done
}

# Puts the backups back in place (same file, so single-file Docker mounts see it) and removes
# files this run created.
restore_edits() {
  local f b
  for f in ${EDITED[@]+"${EDITED[@]}"}; do
    b=$(backup_path "$f")
    if [ -f "$b" ]; then cat "$b" >"$f"; else rm -f "$f"; fi
  done
  EDITED=()
}

# The addresses nginx may listen on here (some panels listen on the server's own IP only).
probe_ips() {
  {
    echo 127.0.0.1
    hostname -I 2>/dev/null | tr ' ' '\n'
    ip -4 -o addr show scope global 2>/dev/null | awk '{ sub(/\/.*/, "", $4); print $4 }'
  } | grep -E '^[0-9]+(\.[0-9]+){3}$' | awk '!seen[$0]++' | head -n 4
}

# probe_ip IP PATH [BODYFILE]: final HTTP status of DOMAIN/PATH when DOMAIN points to IP.
probe_ip() {
  local ip=$1 out=${3:-/dev/null} code s
  for s in http https; do
    code=$(curl -sk --noproxy '*' -o "$out" -w '%{http_code}' --connect-timeout 5 --max-time 15 -L --max-redirs 4 \
      --resolve "$DOMAIN:80:$ip" --resolve "$DOMAIN:443:$ip" --resolve "www.$DOMAIN:80:$ip" --resolve "www.$DOMAIN:443:$ip" \
      "$s://$DOMAIN$2" 2>/dev/null) || true
    case ${code:-000} in 000) ;; *)
      printf '%s' "$code"
      return 0
      ;;
    esac
  done
  printf '000'
}

# home_codes: the home page's status at each address ("IP=CODE ..."), to compare afterwards.
home_codes() {
  local ip
  for ip in $(probe_ips); do printf '%s=%s ' "$ip" "$(probe_ip "$ip" /)"; done
}

home_broken() {
  local pair ip
  for pair in $1; do
    ip=${pair%%=*}
    case ${pair#*=} in 2* | 3*) ;; *) continue ;; esac
    case $(probe_ip "$ip" /) in 5* | 000) return 0 ;; esac
  done
  return 1
}

login_served() {
  local ip
  for ip in $(probe_ips); do
    if [ "$(probe_ip "$ip" "${BASE}login" "$TMP_DIR/login.html")" = 200 ] && grep -q 'name="password"' "$TMP_DIR/login.html"; then
      return 0
    fi
  done
  return 1
}

find_nginx() {
  local c
  for c in "$(command -v nginx 2>/dev/null || true)" /usr/sbin/nginx /usr/local/sbin/nginx \
    /www/server/nginx/sbin/nginx /usr/local/nginx/sbin/nginx /opt/nginx/sbin/nginx; do
    if [ -n "$c" ] && [ -x "$c" ]; then
      printf '%s' "$c"
      return 0
    fi
  done
  return 1
}

panel_of() {
  case $1 in
    */var/www/vhosts/system/* | */etc/nginx/plesk.conf.d/*) echo plesk ;;
    */etc/nginx/conf.d/users/*) echo cpanel ;;
    *) echo '' ;;
  esac
}

reload_host_nginx() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nginx 2>/dev/null; then
    systemctl reload nginx
  else
    "$1" -s reload
  fi
}

# done_note WHERE: what was changed, for the summary and the report.
done_note() {
  WEB_DONE="$1: ${EDITED[*]:-tiada perubahan diperlukan}"
  if [ "$USE_DEF" = 1 ]; then WEB_DONE="$WEB_DONE (laman lalai nginx)"; fi
  local f
  for f in ${EDITED[@]+"${EDITED[@]}"}; do
    if [ -f "$(backup_path "$f")" ]; then say "Dikemas kini: $f (salinan: $(backup_path "$f"))"; else say "Ditambah: $f"; fi
  done
  [ ${#EDITED[@]} -gt 0 ] || say "nginx sudah menghala ${BASE} ke papan pemuka; tiada perubahan."
  if [ "$USE_DEF" = 1 ]; then
    warn "Tiada blok nginx khusus untuk $DOMAIN di sini, jadi ${BASE} ditambah pada laman lalai nginx."
  fi
}

host_nginx() {
  local bin files want home
  bin=$(find_nginx) || {
    WEB_WHY="nginx tidak dipasang terus pada server ini."
    return 1
  }
  if ! "$bin" -T >"$TMP_DIR/dump" 2>/dev/null; then
    WEB_WHY="Konfigurasi nginx di server ini tidak dapat dibaca ($bin -T gagal)."
    return 1
  fi
  find_blocks "$TMP_DIR/dump" defaults
  if [ -z "$SCAN" ]; then
    WEB_WHY="nginx di server ini ($bin) tiada blok server untuk $DOMAIN."
    return 1
  fi
  files=$(printf '%s\n' "$SCAN" | cut -f1 | sort -u)
  PANEL=$(panel_of "$files")
  if [ -n "$PANEL" ]; then
    WEB_WHY="Konfigurasi nginx $DOMAIN diurus oleh panel hosting ($PANEL); perubahan terus pada failnya akan ditimpa."
    return 1
  fi
  if printf '%s\n' "$SCAN" | cut -f2 | grep -q 1; then want=https; else want=all; fi
  nginx_block "http://127.0.0.1:${PORT}" >"$TMP_DIR/block"
  home=$(home_codes)
  # shellcheck disable=SC2086
  apply_block "$want" $files || return 1
  if ! "$bin" -t >"$TMP_DIR/nginx-t.log" 2>&1; then
    restore_edits
    WEB_WHY="Ujian nginx gagal selepas perubahan, jadi fail asal dipulihkan: $(tail -n 2 "$TMP_DIR/nginx-t.log" | tr '\n' ' ')"
    return 1
  fi
  if command -v getenforce >/dev/null 2>&1 && [ "$(getenforce 2>/dev/null)" = Enforcing ]; then
    setsebool -P httpd_can_network_connect 1 2>/dev/null || true
  fi
  if ! reload_host_nginx "$bin" >/dev/null 2>&1; then
    restore_edits
    WEB_WHY="nginx di server ini ($bin) tidak berjalan; laman $DOMAIN mungkin disajikan oleh program lain."
    return 1
  fi
  sleep 1
  if home_broken "$home"; then
    restore_edits
    reload_host_nginx "$bin" >/dev/null 2>&1 || true
    WEB_WHY="Halaman utama $DOMAIN terjejas selepas perubahan, jadi fail asal dipulihkan."
    return 1
  fi
  done_note "nginx di server ini ($bin, $("$bin" -v 2>&1 | sed 's/^nginx version: //'))"
  if login_served; then WEB_OK=1; else WEB_OK=unverified; fi
  return 0
}

host_path() {
  docker inspect -f '{{range .Mounts}}{{.Destination}}|{{.Source}}{{"\n"}}{{end}}' "$1" 2>/dev/null |
    awk -F'|' -v f="$2" '$1 != "" && (f == $1 || index(f, $1 "/") == 1) && length($1) > best { best = length($1); src = $2; dst = $1 }
      END { if (best) print src substr(f, length(dst) + 1) }'
}

write_override() {
  cat >docker-compose.override.yml <<EOF
# Written by deploy/install.sh: the nginx container "$2" reaches the dashboard as $ALIAS:3001.
services:
  app:
    networks:
      default: {}
      edge:
        aliases: [$ALIAS]
networks:
  edge:
    name: $1
    external: true
EOF
}

# public_edge ID: the container serves the web directly (host network, or host port 80/443).
public_edge() {
  case " $(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$1" 2>/dev/null)" in *" host "*) return 0 ;; esac
  docker port "$1" 2>/dev/null | grep -Eq -- '-> .*:(80|443)$'
}

docker_nginx() {
  local id edge='' pass name want cf real hf files=() nets net='' n upstream dns='' home
  # First a container whose nginx names the domain; failing that, the default site of a container
  # that serves the web directly.
  for pass in domain defaults; do
    for id in $(docker ps -q 2>/dev/null); do
      [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$id" 2>/dev/null)" = "$APP_DIR" ] && continue
      [ $pass = domain ] || public_edge "$id" || continue
      docker exec "$id" nginx -T >"$TMP_DIR/dump" 2>/dev/null || continue
      if [ $pass = domain ]; then find_blocks "$TMP_DIR/dump"; else find_blocks "$TMP_DIR/dump" defaults; fi
      if [ -n "$SCAN" ]; then
        edge=$id
        break 2
      fi
    done
  done
  if [ -z "$edge" ]; then
    WEB_WHY="${WEB_WHY:+$WEB_WHY }Tiada bekas Docker dengan nginx untuk $DOMAIN."
    return 1
  fi
  name=$(docker inspect -f '{{.Name}}' "$edge" | sed 's|^/||')
  if printf '%s\n' "$SCAN" | cut -f2 | grep -q 1; then want=https; else want=all; fi
  for cf in $(printf '%s\n' "$SCAN" | cut -f1 | sort -u); do
    real=$(docker exec "$edge" readlink -f "$cf" 2>/dev/null || printf '%s' "$cf")
    hf=$(host_path "$edge" "$real")
    if [ -z "$hf" ] || [ ! -f "$hf" ]; then
      WEB_WHY="Konfigurasi nginx dalam bekas Docker '$name' ($cf) tidak disimpan pada folder server, jadi tidak boleh diubah dengan selamat."
      return 1
    fi
    files+=("$hf")
  done
  nets=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$edge")
  case " $nets " in
    *" host "*) upstream="http://127.0.0.1:${PORT}" ;;
    *)
      for n in $nets; do
        case $n in bridge | none) ;; *)
          net=$n
          break
          ;;
        esac
      done
      if [ -z "$net" ]; then
        WEB_WHY="Bekas Docker '$name' hanya pada rangkaian Docker lalai (bridge)."
        return 1
      fi
      write_override "$net" "$name"
      if ! { docker compose up -d >/tmp/joosons-up.log 2>&1 && wait_healthy; }; then
        rm -f docker-compose.override.yml
        docker compose up -d >/dev/null 2>&1 || true
        WEB_WHY="Papan pemuka tidak dapat disambungkan ke rangkaian Docker '$net'."
        return 1
      fi
      upstream="http://$ALIAS:3001"
      dns=1
      ;;
  esac
  nginx_block "$upstream" $dns >"$TMP_DIR/block"
  home=$(home_codes)
  apply_block "$want" "${files[@]}" || return 1
  if ! docker exec "$edge" nginx -t >"$TMP_DIR/nginx-t.log" 2>&1; then
    restore_edits
    WEB_WHY="Ujian nginx dalam bekas '$name' gagal selepas perubahan, jadi fail asal dipulihkan: $(tail -n 2 "$TMP_DIR/nginx-t.log" | tr '\n' ' ')"
    return 1
  fi
  if ! docker exec "$edge" nginx -s reload >/dev/null 2>&1; then
    restore_edits
    WEB_WHY="nginx dalam bekas '$name' tidak dapat dimuat semula."
    return 1
  fi
  sleep 1
  if home_broken "$home"; then
    restore_edits
    docker exec "$edge" nginx -s reload >/dev/null 2>&1 || true
    WEB_WHY="Halaman utama $DOMAIN terjejas selepas perubahan, jadi fail asal dipulihkan."
    return 1
  fi
  done_note "nginx dalam bekas Docker '$name' ($(docker exec "$edge" nginx -v 2>&1 | sed 's/^nginx version: //'))"
  if public_edge "$edge" && login_served; then WEB_OK=1; else WEB_OK=unverified; fi
  return 0
}

# The server's own nginx took the block but the link could not be checked: when an nginx
# container serves the domain instead, use that one and take the block out of the server's nginx.
docker_instead() {
  local host_edits=(${EDITED[@]+"${EDITED[@]}"}) ok=$WEB_OK done_before=$WEB_DONE bin
  WEB_OK=''
  if docker_nginx && [ "$WEB_OK" = 1 ]; then
    EDITED=(${host_edits[@]+"${host_edits[@]}"})
    restore_edits
    if bin=$(find_nginx); then reload_host_nginx "$bin" >/dev/null 2>&1 || true; fi
    say "(Blok sementara pada nginx server ini dibuang semula: laman $DOMAIN disajikan oleh bekas Docker.)"
    return 0
  fi
  WEB_OK=$ok WEB_DONE=$done_before
}

manual_web() {
  echo
  warn "$1"
  echo
  say "Papan pemuka sudah berjalan di server ini. Untuk membukanya di https://${DOMAIN}${BASE},"
  say "tambah blok ini dalam konfigurasi nginx bagi $DOMAIN (di dalam server { ... } untuk port 443),"
  say "kemudian muat semula nginx:"
  echo
  nginx_block "http://127.0.0.1:${PORT}" | sed 's/^/      /'
  echo
  case $PANEL in
    plesk) say "Plesk: Websites & Domains -> $DOMAIN -> Apache & nginx Settings -> Additional nginx directives -> tampal blok di atas -> OK." ;;
    cpanel) say "cPanel/WHM: tambah blok di atas melalui tetapan nginx tersuai bagi $DOMAIN dalam panel." ;;
  esac
  say "Jika laman anda di belakang Traefik, Caddy, Apache atau proksi lain, halakan ${BASE} ke http://127.0.0.1:${PORT}."
}

web_setup() {
  if [ -n "$SKIP_WEB" ] || [ "$WEB" = skip ]; then
    say "Langkah web server dilangkau (--skip-web)."
    WEB_WHY="Dilangkau atas permintaan."
    return 0
  fi
  if [ "$WEB" = auto ] || [ "$WEB" = host ]; then
    if host_nginx; then
      if [ "$WEB_OK" != 1 ] && [ "$WEB" = auto ]; then docker_instead; fi
      return 0
    fi
  fi
  if { [ "$WEB" = auto ] || [ "$WEB" = docker ]; } && [ -z "$PANEL" ]; then
    docker_nginx && return 0
  fi
  manual_web "${WEB_WHY:-Tidak menjumpai nginx yang menyajikan $DOMAIN.}"
}

# ------------------------------------------------------------------------------------ report

report() {
  local f=$APP_DIR/install-report.txt bin
  [ -n "$TMP_DIR" ] || return 0
  {
    echo "===== LAPORAN PEMASANGAN JOOSONS ($STAMP) ====="
    echo "keputusan: $1"
    echo "domain: ${DOMAIN}${BASE}  port: ${PORT}  folder: ${APP_DIR}  cawangan: ${BRANCH:-?}"
    echo "web: ${WEB_DONE:-${WEB_WHY:-?}}"
    echo "os: $(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-?}") $(uname -m)"
    echo "alamat server ini: $(probe_ips | tr '\n' ' ')"
    echo "DNS $DOMAIN: $(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{ print $1 }' | sort -u | tr '\n' ' ')"
    echo "docker: $(docker --version 2>/dev/null || echo tiada) / compose $(docker compose version --short 2>/dev/null || echo tiada)"
    if [ -d "$APP_DIR" ]; then
      echo "papan pemuka: $(cd "$APP_DIR" 2>/dev/null && docker compose ps --format '{{.Name}} {{.Status}}' 2>/dev/null | head -n 2 | tr '\n' ' ')"
    fi
    echo "kesihatan: $(curl -s --noproxy '*' --max-time 5 "http://127.0.0.1:${PORT}${BASE}api/health" 2>/dev/null || echo tiada jawapan)"
    echo "port 80/443:"
    (ss -ltnpH 2>/dev/null || true) | awk '$4 ~ /:(80|443)$/ { print "  " $4, $NF }' | sort -u | head -n 8
    bin=$(find_nginx 2>/dev/null || true)
    if [ -n "$bin" ]; then
      echo "nginx: $bin $("$bin" -v 2>&1 | head -n 1)"
      ("$bin" -T 2>/dev/null || true) | awk '/^# configuration file / { f = $4 } $1 == "server_name" { print "  " f " " $0 }' | head -n 15
    else
      echo "nginx: tiada pada server"
    fi
    echo "bekas docker:"
    (docker ps --format '  {{.Names}} | {{.Image}} | {{.Ports}}' 2>/dev/null || true) | head -n 12
    for p in /www/server/panel /usr/local/psa /usr/local/cpanel /home/clp /usr/local/CyberCP /usr/local/hestia /data/coolify; do
      if [ -e "$p" ]; then echo "panel: $p"; fi
    done
    echo "====="
  } >"$TMP_DIR/report" 2>&1 || true
  if [ -d "$APP_DIR" ]; then cp "$TMP_DIR/report" "$f" 2>/dev/null || true; fi
  REPORT_TEXT=$(cat "$TMP_DIR/report" 2>/dev/null || true)
}

finish() {
  local user
  user=$(env_get DASHBOARD_USER)
  step "Siap"
  case $WEB_OK in
    1) good "Buka: https://${DOMAIN}${BASE}" ;;
    unverified)
      good "nginx sudah dikemas kini. Buka: https://${DOMAIN}${BASE}"
      warn "(Semakan dari server ini tidak dapat mengesahkannya; jika masih 404, hantar laporan di bawah.)"
      ;;
    *) warn "Papan pemuka berjalan, tetapi https://${DOMAIN}${BASE} belum disambungkan (lihat di atas)." ;;
  esac
  if [ -n "$GENERATED" ]; then
    say "Log masuk: $user / $DASHBOARD_PASSWORD   <- kata laluan dijana; simpan di tempat selamat."
  else
    say "Log masuk: $user dengan kata laluan yang anda tetapkan."
  fi
  say "Telefon: buka pautan, kemudian Kongsi -> Tambah ke Skrin Utama (iPhone) atau Pasang aplikasi (Android)."
  say "Data dari pautan Safari: Eksport perubahan di sana, kemudian Import perubahan di sini."
  say "Kemas kini kemudian: tampal arahan pemasangan yang sama sekali lagi."
  say "Sandaran: cd $APP_DIR && docker compose exec app npm run backup"
  say "Tetapan: $APP_DIR/.env (selepas mengubahnya: cd $APP_DIR && docker compose up -d)"
  if [ "$WEB_OK" != 1 ]; then
    report "papan pemuka berjalan; web: ${WEB_DONE:-${WEB_WHY:-?}}"
    echo
    say "Salin laporan ini dan hantar kepada Claude jika perlukan bantuan:"
    printf '%s\n' "$REPORT_TEXT"
  else
    report "berjaya"
  fi
}

# -------------------------------------------------------------------------------------- main

main() {
  local a
  for a in ${ARGS[@]+"${ARGS[@]}"}; do
    case $a in
      --reset-data) RESET=1 ;;
      --skip-web) SKIP_WEB=1 ;;
      -h | --help)
        if [ -f "${BASH_SOURCE[0]:-}" ]; then sed -n '2,23p' "${BASH_SOURCE[0]}"; else echo "Lihat $SELF_URL"; fi
        exit 0
        ;;
      *)
        echo "Pilihan tidak dikenali: $a (guna --reset-data atau --skip-web)" >&2
        exit 1
        ;;
    esac
  done
  as_root
  setup_tty
  TMP_DIR=$(mktemp -d /tmp/joosons-install.XXXXXX)
  trap cleanup EXIT
  write_awk
  case $BASE in /*) ;; *) BASE=/$BASE ;; esac
  case $BASE in */) ;; *) BASE=$BASE/ ;; esac

  printf '%sJOOSONS Jualan & Pemasaran -> https://%s%s%s\n' "$BOLD" "$DOMAIN" "$BASE" "$OFF"
  step "1/6  Docker"
  ensure_docker
  step "2/6  Kod ($APP_DIR)"
  get_code
  cd "$APP_DIR"
  mkdir -p backups
  chmod 700 backups # copies of the database and of web server files
  step "3/6  Tetapan"
  settings
  step "4/6  Bina"
  build_image
  step "5/6  Mulakan"
  start_app
  step "6/6  Web server (${DOMAIN}${BASE})"
  web_setup
  finish
}

main
