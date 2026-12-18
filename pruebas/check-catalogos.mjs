import { chromium } from 'playwright-core'

const BASE = 'http://localhost:5173'
const navegador = await chromium.launch({
  executablePath: '/usr/bin/google-chrome-stable',
  args: ['--no-sandbox', '--disable-gpu'],
})

const cuentas = [
  ['operador1@catastro.durango.gob.mx', 'Durango.Ventana.01', 'AGENTE'],
  ['recepcion@catastro.durango.gob.mx', 'Durango.Recepcion.01', 'RECEPCION'],
]

for (const [correo, clave, rol] of cuentas) {
  const contexto = await navegador.newContext({ viewport: { width: 1440, height: 900 } })
  const pagina = await contexto.newPage()
  await pagina.goto(BASE + '/', { waitUntil: 'networkidle' })
  await pagina.fill('input[type="email"]', correo)
  await pagina.fill('input[type="password"]', clave)
  await pagina.click('button[type="submit"]')

  try {
    await pagina.waitForURL(/\/admin/, { timeout: 30000 })
    await pagina.waitForTimeout(3500)
    const enlaces = await pagina.locator('a[href^="/admin/"]').evaluateAll((as) =>
      as.map((a) => a.getAttribute('href')),
    )
    console.log(`\n[${rol}] URL: ${pagina.url()}`)
    console.log('  menú:', JSON.stringify([...new Set(enlaces)]))
    console.log('  ¿ve Catálogos?:', enlaces.includes('/admin/catalogos'))

    // Intento forzar la ruta SIN recargar (la recarga pierde la sesión).
    await pagina.evaluate(() => {
      window.history.pushState({}, '', '/admin/catalogos')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await pagina.waitForTimeout(2500)
    console.log('  tras forzar /admin/catalogos →', pagina.url())
  } catch (e) {
    console.log(`\n[${rol}] login falló:`, String(e).slice(0, 120))
  }
  await contexto.close()
}

await navegador.close()
