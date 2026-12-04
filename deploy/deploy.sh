#!/usr/bin/env bash
# Deploys one commit of main and returns to the previous image if it doesn't start.
set -euo pipefail

APP=/opt/bloommonitor
IMAGE=bloommonitor

healthy() {
  for _ in $(seq 1 30); do
    if docker compose exec -T bloommonitor node -e "
      const auth = 'Basic ' + btoa(process.env.BLOOM_USER + ':' + process.env.BLOOM_PASSWORD);
      fetch('http://127.0.0.1:3000/api/run', { headers: { authorization: auth } })
        .then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1));
    " >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

# Fails if port 3000 is published anywhere except 127.0.0.1 (Docker bypasses ufw)
local_only() {
  local ports
  ports="$(docker port "$(docker compose ps -q bloommonitor)" 3000/tcp 2>/dev/null)" || ports=""
  if [ -n "$ports" ] && ! grep -qv '^127\.0\.0\.1:' <<<"$ports"; then return 0; fi
  echo "Port 3000 is not limited to 127.0.0.1: ${ports:-not published}"
  return 1
}

# Everything is in a function so bash reads the whole file before git replaces it.
main() {
  local target="${1:-origin/main}" old has_previous=0
  cd "$APP"
  git fetch --prune origin main
  git merge-base --is-ancestor "$target" origin/main || { echo "$target is not on main"; exit 1; }

  old="$(git rev-parse HEAD)"
  if docker image tag "$IMAGE:latest" "$IMAGE:previous" 2>/dev/null; then has_previous=1; fi

  git reset --hard "$target"
  if ! docker compose build; then
    git reset --hard "$old"
    echo "Build failed. The running version was not changed."
    exit 1
  fi

  if docker compose up -d && healthy && local_only; then
    docker image prune -f >/dev/null
    docker builder prune -f --filter until=168h >/dev/null
    echo "Deployed $(git rev-parse --short HEAD)"
    exit 0
  fi

  echo "New version is not healthy. On the server: docker compose logs"
  if [ "$has_previous" = 1 ]; then
    git reset --hard "$old"
    docker image tag "$IMAGE:previous" "$IMAGE:latest"
    docker compose up -d --no-build --force-recreate
    if healthy; then echo "Rolled back to ${old:0:7}"; else echo "ROLLBACK ALSO FAILED"; fi
  fi
  exit 1
}

main "$@"
