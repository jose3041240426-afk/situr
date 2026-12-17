/**
 * SITUR — prueba de «Crear ventanilla» / «Eliminar ventanilla».
 *
 * La única cuenta ADMINISTRADOR tiene MFA inscrito y sin el código TOTP no se
 * puede automatizar, así que el guion crea una cuenta admin TEMPORAL sin
 * factor (por eso `mfa_habilitado = true`: así no aparece el aviso de RF-026
 * que mandaría a configurar el segundo factor).
 *
 * Al final borra TODO lo que creó: la ventanilla de prueba, la cuenta de Auth
 * y su ficha en `usuarios`. También se borra si algo falla a media prueba.
 */
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

/**
 * La interfaz contra la que se prueba. Por defecto la local; `SITUR_BASE`
 * la cambia a producción para comprobar el paquete ya desplegado. La base
 * de datos es siempre la de `secretos.env`, así que el recorrido es el mismo.
 */
const BASE = process.env.SITUR_BASE || 'http://localhost:5173'
const CORREO = 'prueba.config@catastro.durango.gob.mx'
const CLAVE = 'Durango.Prueba.01'

const secretos = {}
for (const linea of readFileSync(fileURLToPath(new URL('../secretos.env', import.meta.url)), 'utf8').split('\n')) {
  const m = linea.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) secretos[m[1]] = m[2].trim()
}
const URL_ = secretos.SUPABASE_URL
const SR = secretos.SUPABASE_SERVICE_ROLE_KEY
const encabezados = { apikey: SR, Authorization: `Bearer ${SR}`, 'Content-Type': 'application/json' }

async function auth(ruta, cuerpo, metodo = 'POST') {
  const r = await fetch(`${URL_}/auth/v1${ruta}`, {
    method: metodo,
    headers: encabezados,
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  })
  const t = await r.text()
  try {
    return { status: r.status, j: JSON.parse(t) }
  } catch {
    return { status: r.status, j: null, t }
  }
}

function sql(comando) {
  const psql = fileURLToPath(new URL('../scripts/psql-supabase.sh', import.meta.url))
  return execFileSync('bash', [psql, '-tA', '-c', comando], { encoding: 'utf8' }).trim()
}

const resultados = []
function comprobar(nombre, cond, extra = '') {
  resultados.push([cond ? '  OK  ' : 'FALLO ', nombre, extra])
}

async function limpiar() {
  try {
    sql(`DELETE FROM public.modulos WHERE codigo IN ('V5','V6','V99')`)
  } catch (e) {
    console.log('  · (nada que borrar en modulos)', e.message.slice(0, 60))
  }
  try {
    const lista = await (await fetch(`${URL_}/auth/v1/admin/users?page=1&per_page=200`, { headers: encabezados })).json()
    for (const u of lista?.users ?? []) {
      if (u.email === CORREO) await auth(`/admin/users/${u.id}`, null, 'DELETE')
    }
    sql(`DELETE FROM public.usuarios WHERE email = '${CORREO}'`)
  } catch (e) {
    console.log('  · (aviso al limpiar la cuenta)', e.message.slice(0, 100))
  }
}

/** Espera a que aparezca un texto y devuelve si apareció. */
async function aparece(pagina, texto, ms = 20000) {
  try {
    await pagina.waitForFunction(
      (t) => document.body.innerText.includes(t),
      texto,
      { timeout: ms },
    )
    return true
  } catch {
    return false
  }
}

/**
 * Repite una condición hasta que dé cierta.
 *
 * Las listas del diálogo se repintan con `cargar()`, que corre DESPUÉS de
 * pintar el aviso: un `waitForTimeout` fijo o no da tiempo o es tiempo de más.
 */
async function esperar(condicion, ms = 15000, cada = 250) {
  const limite = Date.now() + ms
  for (;;) {
    if (await condicion()) return true
    if (Date.now() > limite) return false
    await new Promise((r) => setTimeout(r, cada))
  }
}

let navegador = null
let pagina = null

try {
  /* ───────────────────── 1. Cuenta admin temporal ───────────────────── */
  console.log('═══ 1) Cuenta admin temporal ═══')
  await limpiar()

  const creado = await auth('/admin/users', { email: CORREO, password: CLAVE, email_confirm: true })
  const uid = creado.j?.id
  if (!uid) throw new Error(`Auth devolvió ${creado.status}: ${creado.t ?? ''}`)
  sql(`
    INSERT INTO public.usuarios
      (auth_uid, nombres, apellido_paterno_id, email, numero_empleado,
       rol_id, modulo_id, activo, mfa_habilitado)
    VALUES (
      '${uid}',
      'Prueba Config',
      (SELECT id FROM public.apellidos WHERE apellido = 'GENERAL'),
      '${CORREO}',
      'ADM-999',
      (SELECT id FROM public.roles WHERE clave = 'ADMINISTRADOR'),
      NULL,
      true,
      true
    );
  `)
  console.log(`  ✓ ${CORREO} · ADMINISTRADOR · MFA off`)

  /* ───────────────────── 2. Recorrido en el navegador ───────────────── */
  console.log('\n═══ 2) Navegador ═══')
  navegador = await chromium.launch({
    executablePath: '/usr/bin/google-chrome-stable',
    args: ['--no-sandbox', '--disable-gpu'],
  })

  const contexto = await navegador.newContext({ viewport: { width: 1440, height: 900 } })
  pagina = await contexto.newPage()

  await pagina.goto(BASE + '/', { waitUntil: 'networkidle' })
  await pagina.fill('input[type="email"]', CORREO)
  await pagina.fill('input[type="password"]', CLAVE)
  await pagina.click('button[type="submit"]')
  await pagina.waitForURL(/\/admin\/turnos/, { timeout: 30000 })
  await pagina.waitForTimeout(4000)
  comprobar('el admin sin MFA entra a la consola', pagina.url().includes('/admin/turnos'))

  await pagina.getByRole('button', { name: 'Configurar ventanillas' }).click()
  const dlg = pagina.getByRole('dialog')
  await dlg.waitFor({ timeout: 15000 })
  comprobar('se abre el diálogo «Configurar ventanillas»', true)

  const selector = () => dlg.getByRole('button', { name: /^Acción sobre las ventanillas/ })
  comprobar('está el selector de acción', (await selector().count()) === 1)

  // Abrir y leer las opciones (sin Escape: cierra el diálogo entero).
  await selector().click()
  const opciones = await dlg.getByRole('option').allInnerTexts()
  comprobar(
    'las opciones dicen crear / eliminar',
    opciones.includes('Crear ventanilla') && opciones.includes('Eliminar ventanilla'),
    JSON.stringify(opciones),
  )

  /*
   * La tarjeta de la lista cambia de etiqueta según el paso: `<span>` cuando
   * se configura y `<p>` cuando se elimina. Se busca por texto y no por
   * etiqueta, y se espera en vez de contar milisegundos: el repinte viene de
   * `cargar()`, que corre después de pintar el aviso.
   */
  const enLaLista = () => dlg.getByText('Ventanilla 5', { exact: true })

  // ── Crear ──
  await dlg.getByRole('option', { name: 'Crear ventanilla' }).click({ timeout: 8000 })
  await dlg.locator('input[placeholder*="Módulo"]').fill('Módulo 05 - Prueba temporal')
  await dlg.getByRole('button', { name: 'Crear ventanilla', exact: true }).click()
  comprobar('crear avisa «Ventanilla 5 creada»', await aparece(pagina, 'Ventanilla 5 creada'))
  comprobar('la ventanilla nueva aparece en la lista', await esperar(async () => (await enLaLista().count()) > 0))

  // ── Eliminar ──
  await selector().click()
  await dlg.getByRole('option', { name: 'Eliminar ventanilla' }).click()
  const fila = dlg.locator('p:text-is("Ventanilla 5")').locator('xpath=../..')
  comprobar('la ventanilla se ofrece para eliminar', (await fila.count()) === 1)
  await fila.getByRole('button', { name: 'Eliminar', exact: true }).click()
  comprobar(
    'pregunta antes de borrar (sin confirm() del navegador)',
    (await fila.getByRole('button', { name: 'Sí, eliminar' }).count()) === 1,
  )
  await fila.getByRole('button', { name: 'Sí, eliminar' }).click()
  comprobar('eliminar avisa «Ventanilla 5 eliminada»', await aparece(pagina, 'Ventanilla 5 eliminada'))
  comprobar('desaparece de la lista', await esperar(async () => (await enLaLista().count()) === 0))

  const bd = sql(`SELECT activo FROM public.modulos WHERE codigo = 'V5'`)
  comprobar('en la base queda desactivada (no borrada)', bd === 'f', `activo=${bd || 'sin fila'}`)

  await contexto.close()

  /* ───────────── 3. Controles: quién NO puede tocar ventanillas ────────── */
  console.log('\n═══ 3) Controles de permiso ═══')

  /*
   * a) Interfaz. `/admin/turnos` enruta al AGENTE a su cola, que es otra
   *    pantalla: ahí no existe el botón que abre el diálogo, luego no existe
   *    tampoco el selector de acción ni la lista que se configura.
   */
  const ctx2 = await navegador.newContext({ viewport: { width: 1440, height: 900 } })
  const p2 = await ctx2.newPage()
  await p2.goto(BASE + '/', { waitUntil: 'networkidle' })
  await p2.fill('input[type="email"]', 'operador1@catastro.durango.gob.mx')
  await p2.fill('input[type="password"]', 'Durango.Ventana.01')
  await p2.click('button[type="submit"]')
  await p2.waitForURL(/\/admin\/turnos/, { timeout: 30000 })
  await p2.waitForTimeout(4000)
  comprobar(
    'el AGENTE no tiene el botón «Configurar ventanillas»',
    (await p2.getByRole('button', { name: /Configurar ventanillas/ }).count()) === 0,
  )
  comprobar(
    'el AGENTE no ve el selector de acción',
    (await p2.getByRole('button', { name: /^Acción sobre las ventanillas/ }).count()) === 0,
  )
  await ctx2.close()

  /*
   * b) Base. La defensa de verdad es la RLS: `p_admin` es la única política
   *    de `modulos` y su `WITH CHECK` es `fn_es_administrador()`. Aunque
   *    alguien escribiera a mano contra la API con su propio token, el alta
   *    tiene que volver 42501.
   */
  const sesion = await auth('/token?grant_type=password', {
    email: 'operador1@catastro.durango.gob.mx',
    password: 'Durango.Ventana.01',
  })
  let codigoRls = 'sin sesión'
  if (sesion.j?.access_token) {
    const r = await fetch(`${URL_}/rest/v1/modulos`, {
      method: 'POST',
      headers: {
        apikey: secretos.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${sesion.j.access_token}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({ codigo: 'V99', denominacion: 'prueba RLS' }),
    })
    const cuerpo = await r.json().catch(() => null)
    codigoRls = cuerpo?.code ?? `HTTP ${r.status}`
  }
  comprobar('la base rechaza el alta de un agente (RLS)', codigoRls === '42501', codigoRls)
} catch (e) {
  comprobar('el recorrido completo', false, String(e.message).replace(/\x1b\[[0-9;]*m/g, '').replace(/\n/g, ' | ').slice(0, 900))
  if (pagina) {
    try {
      await pagina.screenshot({ path: '/tmp/opencode/ventanillas-fallo.png', fullPage: true })
      console.log('  · captura en /tmp/opencode/ventanillas-fallo.png')
      console.log('  · URL:', pagina.url())
      console.log('  · diálogo abierto:', (await pagina.getByRole('dialog').count()) > 0)
      console.log('  · opciones visibles:', await pagina.getByRole('option').allInnerTexts())
    } catch {
      /* la captura es best-effort */
    }
  }
} finally {
  if (navegador) await navegador.close().catch(() => {})
  console.log('\n═══ 4) Limpieza ═══')
  await limpiar()
  try {
    console.log(`  · ventanillas de prueba en la base: ${sql(`SELECT count(*)::text FROM public.modulos WHERE codigo IN ('V5','V6','V99')`)}`)
    console.log(`  · fichas de la cuenta temporal: ${sql(`SELECT count(*)::text FROM public.usuarios WHERE email = '${CORREO}'`)}`)
  } catch (e) {
    console.log('  · (no se pudo comprobar la limpieza)', e.message.slice(0, 100))
  }
}

console.log('\n═══ RESULTADOS ═══')
for (const [estado, nombre, extra] of resultados) {
  console.log(`${estado} ${nombre}${extra ? `  → ${extra}` : ''}`)
}
const fallos = resultados.filter(([e]) => e.startsWith('FALLO')).length
console.log(`\n${resultados.length - fallos}/${resultados.length} comprobaciones correctas`)
process.exit(fallos === 0 ? 0 : 1)
