/**
 * SITUR — Set limpio de cuentas.
 *
 * Borra TODAS las cuentas existentes (Auth + `usuarios`) y crea un set nuevo:
 *   1 administrador, 1 recepción y 2 operadores.
 *
 * Se borra primero para que ningún password viejo quede colgado y para no
 * chocar con los índices únicos (`email`, `numero_empleado`, `auth_uid` y la
 * combinación de persona). Todas las FK que apuntan a `usuarios` son
 * SET NULL / CASCADE, así que turnos, historial y auditoría quedan intactos.
 *
 * Uso:
 *   node scripts/crear-cuentas-limpias.mjs
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const secretos = {}
for (const linea of readFileSync(
  fileURLToPath(new URL('../secretos.env', import.meta.url)),
  'utf8',
).split('\n')) {
  const m = linea.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) secretos[m[1]] = m[2].trim()
}

const URL_ = secretos.SUPABASE_URL
const SR = secretos.SUPABASE_SERVICE_ROLE_KEY

const CUENTAS = [
  {
    correo: 'admin@catastro.durango.gob.mx',
    clave: 'Durango.Catastro.01',
    nombres: 'Administrador',
    apellido: 'GENERAL',
    numero_empleado: 'ADM-001',
    rol: 'ADMINISTRADOR',
    modulo: null,
  },
  {
    correo: 'recepcion@catastro.durango.gob.mx',
    clave: 'Durango.Recepcion.01',
    nombres: 'Recepción',
    apellido: 'RECEPCION',
    numero_empleado: 'RCP-001',
    rol: 'RECEPCION',
    modulo: null,
  },
  {
    correo: 'operador1@catastro.durango.gob.mx',
    clave: 'Durango.Ventana.01',
    nombres: 'Operador 1',
    apellido: 'OPERADOR',
    numero_empleado: 'OP-001',
    rol: 'AGENTE',
    modulo: 'V1',
  },
  {
    correo: 'operador2@catastro.durango.gob.mx',
    clave: 'Durango.Ventana.02',
    nombres: 'Operador 2',
    apellido: 'VENTANILLA',
    numero_empleado: 'OP-002',
    rol: 'AGENTE',
    modulo: 'V2',
  },
]

const encabezados = {
  apikey: SR,
  Authorization: `Bearer ${SR}`,
  'Content-Type': 'application/json',
}

async function auth(ruta, cuerpo, metodo = 'POST') {
  const r = await fetch(`${URL_}/auth/v1${ruta}`, {
    method: metodo,
    headers: encabezados,
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  })
  const t = await r.text()
  let j = null
  try {
    j = JSON.parse(t)
  } catch {
    /* no era JSON */
  }
  return { status: r.status, j, t }
}

async function sql(comando) {
  const { execFileSync } = await import('node:child_process')
  const psql = fileURLToPath(new URL('./psql-supabase.sh', import.meta.url))
  return execFileSync('bash', [psql, '-tA', '-c', comando], { encoding: 'utf8' })
}

console.log('═══ 1) Borrando cuentas existentes ═══')

// Borrar todas las cuentas de Auth
const lista = await (await fetch(`${URL_}/auth/v1/admin/users?page=1&per_page=200`, {
  headers: encabezados,
})).json()
for (const u of lista?.users ?? []) {
  const r = await auth(`/admin/users/${u.id}`, null, 'DELETE')
  console.log(`  · auth ${u.email}: ${r.status === 200 ? 'borrada' : `HTTP ${r.status}`}`)
}

// Borrar todas las fichas de `usuarios`
const borrados = await sql('DELETE FROM public.usuarios')
console.log(`  · usuarios: ${String(borrados).trim() || '0 fila(s) borrada(s)'}`)

console.log('\n═══ 2) Creando el set limpio ═══')

for (const c of CUENTAS) {
  const creado = await auth('/admin/users', {
    email: c.correo,
    password: c.clave,
    email_confirm: true,
  })
  const uid = creado.j?.id
  if (!uid) {
    console.error(`  ✗ ${c.correo}: no se pudo crear en Auth — ${creado.t}`)
    continue
  }

  const sqlIns = `
    INSERT INTO public.usuarios
      (auth_uid, nombres, apellido_paterno_id, email, numero_empleado,
       rol_id, modulo_id, activo, mfa_habilitado)
    VALUES (
      '${uid}',
      '${c.nombres}',
      (SELECT id FROM public.apellidos WHERE apellido = '${c.apellido}'),
      '${c.correo}',
      '${c.numero_empleado}',
      (SELECT id FROM public.roles WHERE clave = '${c.rol}'),
      ${c.modulo ? `(SELECT id FROM public.modulos WHERE codigo = '${c.modulo}')` : 'NULL'},
      true,
      false
    );
  `
  try {
    await sql(sqlIns)
    console.log(`  ✓ ${c.correo} · ${c.rol}${c.modulo ? ` · ${c.modulo}` : ''} · MFA off`)
  } catch (e) {
    console.error(`  ✗ ${c.correo}: ficha no creada — ${e.message}`)
  }
}

console.log('\n═══ CUENTAS FINALES ═══')
for (const c of CUENTAS) {
  console.log(`${c.correo}\n    ${c.clave}   (${c.rol}${c.modulo ? ` · ${c.modulo}` : ''})`)
}
