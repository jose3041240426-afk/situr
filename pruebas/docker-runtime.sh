#!/usr/bin/env bash
set -euo pipefail

APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP"

ENGINE="${CONTAINER_ENGINE:-}"
if [ -z "$ENGINE" ]; then
  if command -v docker >/dev/null 2>&1; then
    ENGINE=docker
  elif command -v podman >/dev/null 2>&1; then
    ENGINE=podman
  else
    printf 'Se requiere Docker o Podman para probar la imagen.\n' >&2
    exit 2
  fi
fi

IMAGEN="${SITUR_DOCKER_TAG:-situr:1.5.0}"
PUERTO="${SITUR_RUNTIME_TEST_PORT:-18080}"
NOMBRE="situr-docker-test-$(date +%s)-$$"
BASE="http://127.0.0.1:$PUERTO"

limpiar() {
  "$ENGINE" stop --time 2 "$NOMBRE" >/dev/null 2>&1 || true
  "$ENGINE" rm --force "$NOMBRE" >/dev/null 2>&1 || true
}
trap limpiar EXIT INT TERM

printf '==> Construyendo %s con %s\n' "$IMAGEN" "$ENGINE"
if [ "$ENGINE" = 'podman' ]; then
  "$ENGINE" build --format docker --tag "$IMAGEN" .
else
  "$ENGINE" build --tag "$IMAGEN" .
fi

printf '==> Iniciando pruebas aisladas en el puerto %s\n' "$PUERTO"
"$ENGINE" run --detach \
  --name "$NOMBRE" \
  --publish "127.0.0.1:$PUERTO:8080" \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --cap-drop=ALL \
  --security-opt=no-new-privileges \
  --env SUPABASE_URL=https://supabase.example.invalid \
  --env SUPABASE_ANON_KEY=PUBLIC_ANON_TEST_VALUE \
  --env VAPID_PUBLIC_KEY=PUBLIC_VAPID_TEST_VALUE \
  --env SUPABASE_SERVICE_ROLE_KEY=PRIVATE_SERVICE_TEST_VALUE \
  --env VAPID_PRIVATE_KEY=PRIVATE_VAPID_TEST_VALUE \
  --env CRON_SECRET=PRIVATE_CRON_TEST_VALUE \
  "$IMAGEN" >/dev/null

disponible=0
for _ in $(seq 1 30); do
  if curl --fail --silent --show-error --output /dev/null "$BASE/healthz" 2>/dev/null; then
    disponible=1
    break
  fi
  sleep 1
done
if [ "$disponible" -ne 1 ]; then
  printf 'El contenedor no inició o /healthz no respondió.\n' >&2
  exit 1
fi

[ "$(curl --fail --silent "$BASE/healthz")" = 'ok' ]
html="$(curl --fail --silent "$BASE/admin")"
case "$html" in
  *PUBLIC_ANON_TEST_VALUE*PUBLIC_VAPID_TEST_VALUE*) ;;
  *) printf 'La configuración pública no se inyectó en la SPA.\n' >&2; exit 1 ;;
esac
case "$html" in
  *PRIVATE_SERVICE_TEST_VALUE*|*PRIVATE_VAPID_TEST_VALUE*|*PRIVATE_CRON_TEST_VALUE*)
    printf 'Una clave privada apareció en la respuesta HTML.\n' >&2
    exit 1
    ;;
esac

for prueba in \
  '200|/turno/token-ficticio-sin-credencial' \
  '400|/api/turno' \
  '404|/api/ruta-inexistente' \
  '404|/assets/archivo-inexistente.js'; do
  esperado="${prueba%%|*}"
  ruta="${prueba#*|}"
  codigo="$(curl --silent --output /dev/null --write-out '%{http_code}' "$BASE$ruta")"
  if [ "$codigo" != "$esperado" ]; then
    printf 'Se esperaba HTTP %s para %s y se recibió %s.\n' "$esperado" "$ruta" "$codigo" >&2
    exit 1
  fi
done

for intento in $(seq 1 10); do
  codigo="$(curl --silent --output /dev/null --write-out '%{http_code}' \
    --request POST --header 'content-type: application/json' --data '{invalido' \
    "$BASE/api/login")"
  if [ "$codigo" != '400' ]; then
    printf 'Respuesta HTTP inesperada en el intento de login %s: %s.\n' "$intento" "$codigo" >&2
    exit 1
  fi
done
codigo="$(curl --silent --output /dev/null --write-out '%{http_code}' \
  --request POST --header 'content-type: application/json' --data '{invalido' \
  "$BASE/api/login")"
if [ "$codigo" != '429' ]; then
  printf 'El límite de intentos de login no respondió HTTP 429.\n' >&2
  exit 1
fi

logs="$("$ENGINE" logs "$NOMBRE" 2>&1)"
case "$logs" in
  *PRIVATE_SERVICE_TEST_VALUE*|*PRIVATE_VAPID_TEST_VALUE*|*PRIVATE_CRON_TEST_VALUE*)
    printf 'Una clave privada apareció en los logs del contenedor.\n' >&2
    exit 1
    ;;
esac

usuario="$("$ENGINE" exec "$NOMBRE" id -un)"
if [ "$usuario" != 'node' ]; then
  printf 'El contenedor corre con el usuario inesperado: %s.\n' "$usuario" >&2
  exit 1
fi

printf 'Pruebas Docker correctas: salud, SPA, rutas API, límite 429 y secretos fuera de HTML/logs.\n'