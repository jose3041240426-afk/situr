#!/usr/bin/env bash
# ============================================================================
# SITUR — Genera el tutorial con capturas, de principio a fin.
#
#   pruebas/tutorial.sh [base]
#
# Hace las tres cosas, en este orden:
#   1. Crea una base temporal nueva con nombre exclusivo y puertos aislados.
#   2. Compila la app en una carpeta temporal; no toca `.env.local` ni `dist/`.
#   3. Recorre el build y guarda capturas actuales en `docs/capturas/manual/`.
#   4. Al terminar detiene solo los procesos que inició y elimina su base.
# ============================================================================
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$(dirname "$DIR")"
cd "$APP"

# Nunca reutilizar por defecto una base de tutorial existente: ya hay
# instalaciones locales llamadas situr_tutorial y situr_app.
BASE="${1:-situr_tutorial_junie_$(date +%Y%m%d%H%M%S)_$$}"
PUERTO_PROXY="${SITUR_TUTORIAL_PROXY_PORT:-55321}"
PUERTO_PREVIEW="${SITUR_TUTORIAL_PREVIEW_PORT:-5205}"
PUERTO_PGRST="${PGRST_PORT:-3000}"
VUELTAS="${SITUR_TUTORIAL_VUELTAS:-3}"
CAPTURAS="$APP/docs/capturas/manual"

verde() { printf '\033[32m%s\033[0m\n' "$1"; }
rojo()  { printf '\033[31m%s\033[0m\n' "$1"; }

if [[ ! "$BASE" =~ ^situr_tutorial_[a-z0-9_]+$ ]]; then
  rojo "La base debe tener un nombre nuevo con prefijo situr_tutorial_."
  exit 2
fi

export PGHOST="${PGHOST:-127.0.0.1}"
export PGUSER="${PGUSER:-postgres}"
export SITUR_ADMIN_EMAIL='admin@situr.local'
export SITUR_ADMIN_PASSWORD='situr-admin-2026'
export SITUR_AGENT_EMAIL='agente@situr.local'
export SITUR_AGENT_PASSWORD='situr-agente-2026'
export SITUR_RECEPTION_EMAIL='recepcion@situr.local'
export SITUR_RECEPTION_PASSWORD='situr-recepcion-2026'
if ! psql -X -q -d postgres -c 'SELECT 1' >/dev/null 2>&1; then
  rojo "No responde PostgreSQL local en $PGHOST para el rol $PGUSER."
  exit 1
fi
if [ "$(psql -X -tAqc "SELECT count(*) FROM pg_database WHERE datname = '$BASE'" -d postgres)" != "0" ]; then
  rojo "La base '$BASE' ya existe; se conserva intacta. Elige un nombre nuevo."
  exit 2
fi

RUN_DIR="$(mktemp -d "$APP/.tutorial-run.XXXXXX")"
BUILD_DIR="$RUN_DIR/dist"
LOG_DIR="$RUN_DIR/logs"
STACK_PID=""
PREVIEW_PID=""
BASE_PROPIA=1

limpiar() {
  set +e
  if [ -n "$PREVIEW_PID" ]; then
    kill -TERM "$PREVIEW_PID" 2>/dev/null || true
    wait "$PREVIEW_PID" 2>/dev/null || true
  fi
  if [ -n "$STACK_PID" ]; then
    kill -TERM "$STACK_PID" 2>/dev/null || true
    wait "$STACK_PID" 2>/dev/null || true
  fi
  if [ "$BASE_PROPIA" = "1" ] && [ "${SITUR_TUTORIAL_KEEP_DB:-0}" != "1" ]; then
    psql -X -q -d postgres -c \
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$BASE' AND pid <> pg_backend_pid();" \
      >/dev/null 2>&1 || true
    psql -X -q -d postgres -c "DROP DATABASE IF EXISTS $BASE;" >/dev/null 2>&1 || true
  fi
  case "$RUN_DIR" in
    "$APP"/.tutorial-run.*) rm -rf -- "$RUN_DIR" ;;
  esac
}
trap limpiar EXIT INT TERM

# `levantar.sh` confirma que sus puertos estén libres. Se le indica además
# que no termine procesos existentes, que use solo las migraciones de app y
# que no lea/escriba el .env.local de la persona.
echo "==> Iniciando arnés aislado con la base nueva '$BASE'"
SITUR_NO_KILL=1 \
SITUR_NO_ENV_FILE=1 \
SITUR_TUTORIAL_SOLO_APP=1 \
SITUR_LOG_DIR="$LOG_DIR" \
PGRST_PORT="$PUERTO_PGRST" \
setsid bash "$DIR/levantar.sh" "$BASE" "$PUERTO_PROXY" >"$RUN_DIR/stack.log" 2>&1 &
STACK_PID=$!

listo=0
for _ in $(seq 1 60); do
  if curl -sS -o /dev/null "http://127.0.0.1:$PUERTO_PROXY/" 2>/dev/null; then
    listo=1
    break
  fi
  if ! kill -0 "$STACK_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [ "$listo" -ne 1 ]; then
  rojo "El arnés aislado no respondió. Diagnóstico sin mostrar claves:"
  if [ -f "$RUN_DIR/stack.log" ]; then
    sed -E 's/(ANON_KEY|SERVICE_ROLE_KEY)=.*/\1=[oculto]/' "$RUN_DIR/stack.log" | tail -25
  fi
  exit 1
fi

ANON_KEY="$(sed -n 's/^\[arnés\] ANON_KEY=//p' "$LOG_DIR/arnes.log" | head -n 1)"
SERVICE_ROLE="$(sed -n 's/^\[arnés\] SERVICE_ROLE_KEY=//p' "$LOG_DIR/arnes.log" | head -n 1)"
if [ -z "$ANON_KEY" ] || [ -z "$SERVICE_ROLE" ]; then
  rojo "El arnés no produjo claves de prueba; se detiene sin mostrar sus logs."
  exit 1
fi

mapfile -t CLAVES_VAPID < <(
  node --input-type=module -e \
    "import webpush from 'web-push'; const k = webpush.generateVAPIDKeys(); process.stdout.write(k.publicKey + '\\n' + k.privateKey + '\\n')"
)
if [ "${#CLAVES_VAPID[@]}" -lt 2 ]; then
  rojo "No se pudieron crear las claves VAPID efímeras del tutorial."
  exit 1
fi

# La configuración de prueba solo existe en el entorno de este proceso; no
# se incrusta en .env.local, en dist/ ni en el repositorio.
export VITE_SUPABASE_URL="http://127.0.0.1:$PUERTO_PROXY"
export VITE_SUPABASE_ANON_KEY="$ANON_KEY"
export VITE_VAPID_PUBLIC_KEY="${CLAVES_VAPID[0]}"
export SUPABASE_URL="$VITE_SUPABASE_URL"
export SUPABASE_ANON_KEY="$ANON_KEY"
export SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE"
export VAPID_PUBLIC_KEY="${CLAVES_VAPID[0]}"
export VAPID_PRIVATE_KEY="${CLAVES_VAPID[1]}"
export VAPID_SUBJECT='mailto:manual@example.invalid'
export CRON_SECRET='solo-tutorial-no-valido-en-produccion'
echo "==> Compilando el build de producción en un directorio temporal"
npm run build -- --outDir="$BUILD_DIR"

echo "==> Iniciando vista previa en el puerto $PUERTO_PREVIEW"
setsid "$APP/node_modules/.bin/vite" preview --outDir "$BUILD_DIR" \
  --port "$PUERTO_PREVIEW" --host 127.0.0.1 >"$RUN_DIR/preview.log" 2>&1 &
PREVIEW_PID=$!
preview_listo=0
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null "http://127.0.0.1:$PUERTO_PREVIEW/" 2>/dev/null; then
    preview_listo=1
    break
  fi
  if ! kill -0 "$PREVIEW_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [ "$preview_listo" -ne 1 ]; then
  rojo "La vista previa no arrancó; revisa el log temporal sin compartir secretos."
  exit 1
fi

mkdir -p "$CAPTURAS"
URL_TUTORIAL="http://127.0.0.1:$PUERTO_PREVIEW"
verde "   build aislado disponible en $URL_TUTORIAL"

echo "==> Recorriendo la aplicación y regenerando las capturas actuales"
recorrido=1
while [ "$recorrido" -le "$VUELTAS" ]; do
  echo "    vuelta $recorrido de $VUELTAS"
  if node "$DIR/tutorial.mjs" --base="$BASE" --url="$URL_TUTORIAL" \
    --carpeta="$RUN_DIR" --capturas="$CAPTURAS"; then
    break
  fi
  if [ "$recorrido" -lt "$VUELTAS" ]; then
    echo "    se prepara de nuevo únicamente la base de prueba propia"
    bash "$DIR/reiniciar-base.sh" "$BASE" >/dev/null
    sleep 5
  fi
  recorrido=$((recorrido + 1))
done

if [ "$recorrido" -gt "$VUELTAS" ]; then
  rojo "No se completó el recorrido en $VUELTAS intentos; no se generó PDF."
  exit 1
fi

node --input-type=module -e \
  "import fs from 'node:fs'; import path from 'node:path'; const [m, d] = process.argv.slice(1); const pasos = JSON.parse(fs.readFileSync(m, 'utf8')); const faltan = pasos.filter(p => !fs.existsSync(path.join(d, p.archivo))); if (!pasos.length || faltan.length) { console.error('Manifiesto incompleto o capturas ausentes:', faltan.map(p => p.archivo)); process.exit(1) } console.log('Capturas verificadas:', pasos.length)" \
  "$RUN_DIR/pasos.json" "$CAPTURAS"

verde "Capturas actuales guardadas en docs/capturas/manual/. El arnés temporal se cerrará sin tocar servicios preexistentes."
