#!/usr/bin/env bash
# Checks from outside that Indebtio works. Run by
# .github/workflows/uptime.yml, which emails the maintainer when it fails. Keep
# the checks in step with apps/uptime/src/uptime.ts.
set -u
failed=0

# check <what> <expected status> <url>
check() {
	local status
	status=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$3") || true
	if [ "$status" != "$2" ]; then
		# Once more after a moment, so a network hiccup isn't an alarm.
		sleep "${RETRY_AFTER:-20}"
		status=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$3") || true
	fi
	if [ "$status" = "$2" ]; then
		echo "ok    $1"
	else
		echo "FAIL  $1: expected $2, got $status ($3)"
		failed=1
	fi
}

app=${APP_URL:-https://indebt.io}
site=${SITE_URL:-https://indebtio.com}
check "the app answers" 200 "$app/health"
# Looks the link up in the database; an error there would be a 500. A link shorter
# than 16 characters is turned away without looking.
check "the database answers" 404 "$app/d/uptime-check-no-such-debt"
# Without a token, the MCP server asks for one.
check "assistants can connect" 401 "$app/mcp"
check "sign-in discovery works" 200 "$app/.well-known/oauth-authorization-server"
check "the landing page is up" 200 "$site/"
exit $failed
