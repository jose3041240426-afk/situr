import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'
import { POST as consideraciones } from '../api/consideraciones.ts'
import { POST as login } from '../api/login.ts'
import { POST as mfaLimpiar } from '../api/mfa-limpiar.ts'
import { POST as push } from '../api/push.ts'
import { GET as probarAvisoGet, POST as probarAvisoPost } from '../api/probar-aviso.ts'
import { POST as suscripcionPost, DELETE as suscripcionDelete } from '../api/suscripcion.ts'
import { GET as turno } from '../api/turno.ts'
import { GET as ultimasLlamadas } from '../api/ultimas-llamadas.ts'
import { POST as verificarClave } from '../api/verificar-clave.ts'

const puerto = Number.parseInt(process.env.PORT ?? '8080', 10)
if (!Number.isInteger(puerto) || puerto < 1024 || puerto > 65535) {
  throw new Error('PORT debe ser un entero entre 1024 y 65535.')
}
const directorioDist = path.resolve(
  process.env.SITUR_DIST_DIR ?? path.join(process.cwd(), 'dist'),
)
const maximoCuerpo = 1024 * 1024
const rutas = new Map([
  ['/api/consideraciones', { POST: consideraciones }],
  ['/api/login', { POST: login }],
  ['/api/mfa-limpiar', { POST: mfaLimpiar }],
  ['/api/push', { POST: push }],
  ['/api/probar-aviso', { GET: probarAvisoGet, POST: probarAvisoPost }],
  ['/api/suscripcion', { POST: suscripcionPost, DELETE: suscripcionDelete }],
  ['/api/turno', { GET: turno }],
  ['/api/ultimas-llamadas', { GET: ultimasLlamadas }],
  ['/api/verificar-clave', { POST: verificarClave }],
])

process.env.SUPABASE_URL ||= process.env.VITE_SUPABASE_URL ?? ''
process.env.SUPABASE_ANON_KEY ||= process.env.VITE_SUPABASE_ANON_KEY ?? ''
process.env.VAPID_PUBLIC_KEY ||= process.env.VITE_VAPID_PUBLIC_KEY ?? ''

const valorUpstash = (nombre) => {
  const valor = process.env[nombre]?.trim()
  return valor && valor.toUpperCase() !== 'REEMPLAZAR' ? valor : ''
}
const urlUpstash = valorUpstash('UPSTASH_REDIS_REST_URL')
const tokenUpstash = valorUpstash('UPSTASH_REDIS_REST_TOKEN')
if (Boolean(urlUpstash) !== Boolean(tokenUpstash)) {
  throw new Error('Configura juntos UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN.')
}
const redis = urlUpstash && tokenUpstash ? Redis.fromEnv() : null
const limitadores = new Map()
const ventanasLocales = new Map()
let ultimaLimpieza = 0

const tipos = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.gif', 'image/gif'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.wasm', 'application/wasm'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
])

function respuestaJson(datos, estado = 200, cabeceras = {}) {
  return new Response(JSON.stringify(datos), {
    status: estado,
    headers: { 'content-type': 'application/json; charset=utf-8', ...cabeceras },
  })
}

function prefijoRed(direccion) {
  let ip = String(direccion ?? 'desconocido').trim().toLowerCase().split('%')[0]
  if (ip.startsWith('::ffff:')) ip = ip.slice(7)

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    return `${ip.split('.').slice(0, 3).join('.')}.0/24`
  }

  if (ip.includes(':')) {
    const [izquierda, derecha = ''] = ip.split('::')
    const antes = izquierda ? izquierda.split(':') : []
    const despues = derecha ? derecha.split(':') : []
    const faltan = Math.max(0, 8 - antes.length - despues.length)
    const grupos = [...antes, ...Array(faltan).fill('0'), ...despues]
    return `${grupos.slice(0, 4).map((grupo) => grupo || '0').join(':')}::/64`
  }

  return 'desconocido'
}

function prefijoIp(req) {
  const cabeceraReenviada = req.headers['x-forwarded-for']
  const primerReenviado = Array.isArray(cabeceraReenviada)
    ? cabeceraReenviada[0]
    : cabeceraReenviada
  const reenviado =
    process.env.SITUR_TRUST_PROXY === '1'
      ? primerReenviado?.split(',')[0]?.trim() ??
        req.headers['x-real-ip'] ??
        ''
      : ''
  return prefijoRed(reenviado || req.socket.remoteAddress || 'desconocido')
}

async function campoJson(peticion, nombre) {
  try {
    const cuerpo = await peticion.clone().json()
    const valor = cuerpo?.[nombre]
    return typeof valor === 'string' ? valor : ''
  } catch {
    return ''
  }
}

function reglaDeLimite(url, metodo) {
  if (url.pathname === '/api/turno' && metodo === 'GET') {
    const token = url.searchParams.get('token') ?? ''
    return { nombre: 'consulta-api', maximo: 30, ventana: '1 m', id: token.slice(0, 12) }
  }
  if (url.pathname.startsWith('/turno/') && metodo === 'GET') {
    const token = url.pathname.slice('/turno/'.length)
    return { nombre: 'consulta', maximo: 30, ventana: '1 m', id: token.slice(0, 12) }
  }
  if (url.pathname === '/api/login' && metodo === 'POST') {
    return { nombre: 'login', maximo: 10, ventana: '10 m', id: 'desconocida' }
  }
  if (url.pathname === '/api/suscripcion' && ['POST', 'DELETE'].includes(metodo)) {
    const token = url.searchParams.get('token') ?? ''
    return { nombre: 'suscripcion', maximo: 10, ventana: '1 m', id: token.slice(0, 12) }
  }
  if (url.pathname === '/api/push') {
    return { nombre: 'push', maximo: 10, ventana: '1 m', id: '' }
  }
  if (url.pathname === '/api/ultimas-llamadas' && metodo === 'GET') {
    return { nombre: 'pantalla', maximo: 120, ventana: '1 m', id: '' }
  }
  return null
}

function limiteLocal(nombre, id, maximo, ventanaMs) {
  const ahora = Date.now()
  if (ahora - ultimaLimpieza > 60000) {
    for (const [clave, marcas] of ventanasLocales) {
      if (marcas[marcas.length - 1] < ahora - 2 * ventanaMs) ventanasLocales.delete(clave)
    }
    ultimaLimpieza = ahora
  }

  const clave = `${nombre}:${id}`
  const marcas = (ventanasLocales.get(clave) ?? []).filter((marca) => marca > ahora - ventanaMs)
  if (marcas.length >= maximo) {
    ventanasLocales.set(clave, marcas)
    const reinicio = marcas[0] + ventanaMs
    return { success: false, limit: maximo, reset: reinicio }
  }

  marcas.push(ahora)
  ventanasLocales.set(clave, marcas)
  if (ventanasLocales.size > 20000) {
    const primera = ventanasLocales.keys().next().value
    if (primera) ventanasLocales.delete(primera)
  }
  return { success: true, limit: maximo, reset: ahora + ventanaMs }
}

async function limitar(peticion, req, url, metodo) {
  const regla = reglaDeLimite(url, metodo)
  if (!regla) return null

  let id = regla.id
  if (regla.nombre === 'login') {
    id = ((await campoJson(peticion, 'email')) || 'desconocida').toLowerCase()
  } else if (regla.nombre === 'suscripcion' && !id) {
    id = (await campoJson(peticion, 'token')).slice(0, 12)
  }
  id = `${prefijoIp(req)}:${id}`

  let resultado
  if (redis) {
    let limitador = limitadores.get(regla.nombre)
    if (!limitador) {
      limitador = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(regla.maximo, regla.ventana),
        prefix: `situr:${regla.nombre}`,
        analytics: true,
      })
      limitadores.set(regla.nombre, limitador)
    }
    resultado = await limitador.limit(id)
  } else {
    const ventanaMs = regla.ventana === '10 m' ? 10 * 60 * 1000 : 60 * 1000
    resultado = limiteLocal(regla.nombre, id, regla.maximo, ventanaMs)
  }

  if (resultado.success) return null
  const espera = Math.max(0, Math.ceil((resultado.reset - Date.now()) / 1000))
  return respuestaJson(
    { error: 'Demasiadas peticiones. Inténtelo de nuevo en unos segundos.' },
    429,
    {
      'retry-after': String(espera),
      'x-ratelimit-limit': String(resultado.limit),
      'x-ratelimit-reset': String(resultado.reset),
    },
  )
}

async function leerCuerpo(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined
  const partes = []
  let longitud = 0
  for await (const parte of req) {
    longitud += parte.length
    if (longitud > maximoCuerpo) {
      req.resume()
      throw Object.assign(new Error('El cuerpo excede el límite permitido.'), { status: 413 })
    }
    partes.push(parte)
  }
  return longitud ? Buffer.concat(partes) : undefined
}

async function crearPeticion(req, cuerpo, puertoLocal) {
  const cabeceras = new Headers()
  for (const [nombre, valor] of Object.entries(req.headers)) {
    if (valor !== undefined) cabeceras.set(nombre, Array.isArray(valor) ? valor.join(', ') : valor)
  }

  const origen = `http://127.0.0.1:${puertoLocal}`
  const url = new URL(req.url ?? '/', origen)
  return new Request(url, {
    method: req.method ?? 'GET',
    headers: cabeceras,
    body: cuerpo,
  })
}

function configuracionParaNavegador() {
  return {
    supabaseUrl: process.env.SUPABASE_URL ?? '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY ?? '',
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? '',
  }
}

let htmlIndex
async function leerIndexConConfiguracion() {
  if (htmlIndex) return htmlIndex
  const original = await readFile(path.join(directorioDist, 'index.html'), 'utf8')
  const json = JSON.stringify(configuracionParaNavegador())
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
  const script = `<script>window.__SITUR_CONFIG__=${json};</script>`
  if (!original.includes('</head>')) throw new Error('El index.html compilado no tiene el cierre de head.')
  htmlIndex = original.replace('</head>', `${script}</head>`)
  return htmlIndex
}

function cabecerasSeguras(res) {
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin')
}

async function servirApi(req, res, url) {
  const permitidos = rutas.get(url.pathname)
  if (!permitidos) {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ error: 'La ruta API no existe.' }))
    return
  }

  const metodo = (req.method ?? 'GET').toUpperCase()
  const manejador = permitidos[metodo]
  if (!manejador) {
    res.writeHead(405, {
      allow: Object.keys(permitidos).join(', '),
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(JSON.stringify({ error: 'Método no permitido.' }))
    return
  }

  try {
    const cuerpo = await leerCuerpo(req)
    const peticion = await crearPeticion(req, cuerpo, puerto)
    const bloqueo = await limitar(peticion, req, url, metodo)
    const respuesta = bloqueo ?? (await manejador(peticion))
    const cabeceras = new Headers(respuesta.headers)
    cabeceras.set('x-content-type-options', 'nosniff')
    cabeceras.set('cache-control', cabeceras.get('cache-control') ?? 'no-store')
    res.writeHead(respuesta.status, Object.fromEntries(cabeceras.entries()))
    if (metodo === 'HEAD' || !respuesta.body) {
      res.end()
      return
    }
    res.end(Buffer.from(await respuesta.arrayBuffer()))
  } catch (error) {
    const estado = error?.status === 413 ? 413 : 500
    console.error(`[situr/api] ${metodo} ${url.pathname}:`, error instanceof Error ? error.message : 'error interno')
    res.writeHead(estado, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end(
      JSON.stringify({
        error: estado === 413 ? 'El cuerpo excede el límite permitido.' : 'No se pudo completar la operación.',
      }),
    )
  }
}

async function servirArchivo(req, res, url) {
  let ruta
  try {
    ruta = decodeURIComponent(url.pathname)
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Ruta inválida.')
    return
  }
  const rutaSolicitada = path.resolve(directorioDist, `.${ruta}`)
  if (!rutaSolicitada.startsWith(`${directorioDist}${path.sep}`) && rutaSolicitada !== directorioDist) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Ruta inválida.')
    return
  }

  let archivo = rutaSolicitada
  let estado
  try {
    estado = await stat(archivo)
    if (estado.isDirectory()) archivo = path.join(archivo, 'index.html')
    estado = await stat(archivo)
  } catch {
    if (path.extname(ruta)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('No encontrado.')
      return
    }
    archivo = path.join(directorioDist, 'index.html')
    try {
      estado = await stat(archivo)
    } catch {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Falta el build de la aplicación.')
      return
    }
  }

  const nombre = path.basename(archivo)
  const tipo = tipos.get(path.extname(archivo).toLowerCase()) ?? 'application/octet-stream'
  res.setHeader('content-type', tipo)
  res.setHeader('content-length', String(estado.size))
  cabecerasSeguras(res)

  if (url.pathname === '/sw.js') {
    res.setHeader('cache-control', 'public, max-age=0, must-revalidate')
    res.setHeader('service-worker-allowed', '/')
  } else if (url.pathname.startsWith('/turno/')) {
    res.setHeader('x-robots-tag', 'noindex, nofollow')
    res.setHeader('cache-control', 'no-store')
  } else if (nombre === 'index.html') {
    res.setHeader('cache-control', 'no-store')
  } else if (url.pathname.startsWith('/assets/')) {
    res.setHeader('cache-control', 'public, max-age=31536000, immutable')
  }

  if (nombre === 'index.html') {
    const contenido = await leerIndexConConfiguracion()
    res.setHeader('content-length', String(Buffer.byteLength(contenido)))
    res.end(req.method === 'HEAD' ? undefined : contenido)
    return
  }

  res.end(req.method === 'HEAD' ? undefined : await readFile(archivo))
}

const servidor = createServer(async (req, res) => {
  cabecerasSeguras(res)
  let url
  try {
    url = new URL(req.url ?? '/', `http://127.0.0.1:${puerto}`)
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Solicitud inválida.')
    return
  }

  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end('ok')
    return
  }
  if (url.pathname.startsWith('/api/')) {
    await servirApi(req, res, url)
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
    res.end('Método no permitido.')
    return
  }
  try {
    await servirArchivo(req, res, url)
  } catch (error) {
    console.error('[situr/http] error al servir recurso:', error instanceof Error ? error.message : 'error interno')
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('No se pudo servir el recurso.')
  }
})

servidor.requestTimeout = 15000
servidor.headersTimeout = 10000
servidor.keepAliveTimeout = 5000
servidor.listen(puerto, '0.0.0.0', () => {
  console.log(`[situr] servidor listo en el puerto ${puerto}`)
  console.log(`[situr] límite de tasa: ${redis ? 'Upstash compartido' : 'memoria local del proceso'}`)
})

for (const senal of ['SIGINT', 'SIGTERM']) {
  process.on(senal, () => {
    servidor.close(() => process.exit(0))
    setTimeout(() => process.exit(1), 10000).unref()
  })
}