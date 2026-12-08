#!/usr/bin/env bash
# Install each BPanel mode from a clean state and verify the result.
# Intended for the disposable dev VPS only.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
LOG=/var/log/bpanel-mode-test.log
: > "$LOG"

say() { echo "[test] $*" | tee -a "$LOG"; }

verify_panel() {
  systemctl is-active --quiet bpanel-api || return 1
  for port in 7000 8080; do
    code=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "http://127.0.0.1:$port/healthz" || true)
    say "panel health :$port=$code"
    if [[ "$code" == "200" ]]; then return 0; fi
  done
  return 1
}

verify_agent() {
  systemctl is-active --quiet bpanel-agent || return 1
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 8 -X POST -d '{}' http://127.0.0.1:8443/v1/ping || true)
  say "agent ping=$code (401 expected)"
  [[ "$code" == "401" || "$code" == "400" ]]
}

run_mode() {
  mode=$1
  say "===== reset before $mode ====="
  bash "$REPO/scripts/dev-reset.sh" 2>&1 | tee -a "$LOG" || return 1

  say "===== installing mode=$mode ====="
  env \
    BPANEL_MODE="$mode" \
    BPANEL_SOURCE_DIR="$REPO" \
    BPANEL_DOMAIN=bandrewdb.eu.org \
    BPANEL_ADMIN_EMAIL=admin@bandrewdb.eu.org \
    BPANEL_ALLOW_HTTP=1 \
    BPANEL_NODE_ID="mode-test-$mode" \
    BPANEL_NODE_SECRET="mode-test-secret-0123456789abcdef" \
    BPANEL_PHP_VERSIONS=8.3 \
    BPANEL_INSTALL_WP_CLI=0 \
    BPANEL_MAIL_AV=0 \
    DEBIAN_FRONTEND=noninteractive \
    bash "$REPO/install.sh" 2>&1 | tee -a "$LOG"
  rc=${PIPESTATUS[0]}
  say "install rc=$rc"
  [[ $rc -eq 0 ]] || return 1

  case "$mode" in
    panel) verify_panel ;;
    agent) verify_agent ;;
    both)  verify_panel && verify_agent ;;
  esac
}

overall=0
for m in panel agent both; do
  if run_mode "$m"; then
    say "RESULT $m: PASS"
  else
    say "RESULT $m: FAIL"
    overall=1
    break
  fi
done

say "===== done overall=$overall ====="
exit "$overall"