import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const migraciones = readdirSync(path.join(raiz, 'supabase/migrations'))
  .filter((nombre) => nombre.endsWith('.sql'))
  .sort()

function ultimaDefinicion(nombre) {
  let ultima = null
  for (const archivo of migraciones) {
    const sql = readFileSync(path.join(raiz, 'supabase/migrations', archivo), 'utf8')
    const coincidencia = sql.match(
      new RegExp(`CREATE OR REPLACE FUNCTION\\s+(?:public\\.)?${nombre}\\s*\\([\\s\\S]*?\\n\\$\\$;`, 'i'),
    )
    if (coincidencia) ultima = coincidencia[0]
  }
  return ultima
}

const purga = ultimaDefinicion('purgar_tokens_caducados')
assert.ok(purga, 'Debe existir una definición de purga de tokens.')
assert.doesNotMatch(
  purga,
  /DELETE\s+FROM\s+(?:public\.)?turnos\b/i,
  'La purga no debe borrar turnos: ON DELETE CASCADE también elimina su historial.',
)
assert.match(purga, /UPDATE\s+(?:public\.)?turnos\b/i, 'La purga debe conservar el turno.')
assert.match(purga, /gen_random_bytes\s*\(\s*32\s*\)/i, 'La purga debe sustituir la credencial expirada.')
assert.match(purga, /token_publico\s+NOT\s+LIKE\s+'revoked:%'/i, 'La purga debe ser idempotente.')

const historial = ultimaDefinicion('listar_historial_paginado')
assert.ok(historial, 'Debe existir una definición del historial paginado.')
assert.match(historial, /p_fecha\s+IS\s+NULL\s+OR\s+p\.clave\s*=\s*p_fecha/i, 'La fecha debe ser opcional.')
assert.match(
  historial,
  /v_todos\s+BOOLEAN\s*:=\s*fn_es_administrador\(\)\s+OR\s+fn_es_recepcion\(\)/i,
  'Administración y recepción deben consultar todos los turnos.',
)
assert.match(
  historial,
  /jsonb_agg\(turno_completo\s+ORDER BY\s+orden\s+DESC,\s*orden_id\s+DESC\)/i,
  'Los turnos recientes deben aparecer primero.',
)
for (const campo of ['atendido_por', 'saltado_por', 'cancelado_por']) {
  assert.match(historial, new RegExp(`t\\.${campo}\\s*=\\s*v_usuario`, 'i'))
}
assert.match(historial, /h\.usuario_id\s*=\s*v_usuario/i, 'También deben incluirse los turnos donde el agente actuó.')
for (const campo of ['creado_en', 'inicio_atencion', 'finalizado_en', 'saltado_en', 'cancelado_en']) {
  assert.match(historial, new RegExp(`'${campo}'\\s*,\\s*t\\.${campo}`, 'i'))
}

const rpc = readFileSync(path.join(raiz, 'src/lib/rpc.ts'), 'utf8')
assert.match(
  rpc,
  /La fecha es obligatoria[\s\S]*?migraci[oó]n 065/i,
  'La base anterior debe informar que requiere la migración 065, no mostrar el error genérico.',
)

console.log('OK: retención, alcance por rol y datos del historial verificados.')