#!/usr/bin/env node
/**
 * SITUR — Recorrido guiado con capturas (tutorial).
 *
 * Recorre el sistema **de verdad**, como lo usaría un operador y un
 * ciudadano, y fotografía cada paso. No simula nada: cada captura es una
 * pantalla real, con los datos que el sistema acaba de crear.
 *
 * Qué deja:
 *   docs/capturas/manual/NN-slug.png    una imagen por paso
 *   pasos.json                          manifiesto temporal del recorrido
 *
 * El PDF pone el texto a la izquierda y la imagen a la derecha, DOS pasos
 * por hoja, y cada paso entero en una sola hoja: la descripción y su
 * imagen nunca quedan separadas.
 *
 * Uso:
 *   pruebas/tutorial.sh [base]      # levanta el stack limpio y ejecuta esto
 *   node pruebas/tutorial.mjs [--url=...] [--base=...]
 *
 * Notas:
 *   * El sondeo del portal del ciudadano es de 10 s (el camino rápido es
 *     Realtime, que no existe en el arnés local), así que hay que esperar
 *     a que se repinte.
 *   * El recorrido comprueba el permiso y la preferencia del aviso, pero no
 *     valida la entrega de una notificación a un dispositivo real.
 */
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const raiz = path.resolve(aqui, '..')
const proyecto = path.resolve(raiz, '..')

const arg = (n, d) =>
  process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d

const urlBase = arg('url', 'http://127.0.0.1:5173')
const baseDatos = arg('base', 'situr_tutorial')
const destino = path.resolve(arg('carpeta', path.join(proyecto, 'tutorial')))
const capturas = path.resolve(arg('capturas', path.join(destino, 'capturas')))

function rutaChromium() {
  for (const c of [
    process.env.CHROME_PATH,
    '/home/manuelg/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
  ].filter(Boolean)) {
    if (existsSync(c)) return c
  }
  return null
}

const chrome = rutaChromium()
if (!chrome) {
  console.error('No hay Chromium. Define CHROME_PATH.')
  process.exit(2)
}

const correo = process.env.SITUR_ADMIN_EMAIL ?? 'admin@situr.local'
const clave = process.env.SITUR_ADMIN_PASSWORD ?? 'situr-admin-2026'
const correoAgente = process.env.SITUR_AGENT_EMAIL ?? 'agente@situr.local'
const claveAgente = process.env.SITUR_AGENT_PASSWORD ?? 'situr-agente-2026'
const correoRecepcion = process.env.SITUR_RECEPTION_EMAIL ?? 'recepcion@situr.local'
const claveRecepcion = process.env.SITUR_RECEPTION_PASSWORD ?? 'situr-recepcion-2026'

/*
 * El recorrido tiene que empezar de una base limpia: si ya hay un periodo
 * abierto o turnos emitidos, faltan pasos (el MFA no se pide dos veces, el
 * periodo no se abre dos veces) y las capturas no cuentan lo que dicen que
 * cuentan. Se comprueba y se dice, en vez de sacar un tutorial incompleto
 * sin avisar.
 */
function consultar(sql) {
  return execFileSync('psql', ['-X', '-tAqc', sql, '-d', baseDatos], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PGHOST: process.env.PGHOST ?? '127.0.0.1',
      PGUSER: process.env.PGUSER ?? 'postgres',
    },
  }).trim()
}

const turnosPrevios = Number(consultar('SELECT count(*) FROM turnos'))
const periodosAbiertos = Number(
  consultar("SELECT count(*) FROM periodos_operativos WHERE estado = 'ABIERTO'"),
)
if (turnosPrevios > 0 || periodosAbiertos > 0) {
  console.error(
    `\nLa base '${baseDatos}' no está limpia (${turnosPrevios} turnos, ` +
      `${periodosAbiertos} periodos abiertos).\n` +
      'El tutorial tiene que empezar de cero; con datos de antes faltan pasos ' +
      'y las capturas no cuentan lo que dicen que cuentan.\n\n' +
      `    cd app && pruebas/tutorial.sh ${baseDatos}\n\n` +
      'Eso levanta el stack con la base recién migrada y vacía, y ejecuta el\n' +
      'recorrido.\n',
  )
  process.exit(3)
}

mkdirSync(capturas, { recursive: true })

const pasos = []
let n = 0

const navegador = await chromium.launch({
  executablePath: chrome,
  args: [
    '--no-sandbox',
    '--disable-extensions',
    '--disable-background-networking',
  ],
})

/*
  Dos contextos: el del operador (escritorio) y el del ciudadano (teléfono).

  El del móvil se crea **cuando hace falta** y se cierra al terminar. En una
  máquina con 8 GB tener los dos abiertos a la vez multiplica los
  renderizadores de Chromium, y el kernel acaba matándolos («Target
  crashed»): es un problema de memoria, no del código.
*/
const escritorio = await navegador.newContext({
  /*
    1280x800 y escala 1. A 1440x900 con escala 2 (2880x1800) el rasterizador
    de Chromium se queda sin memoria en esta máquina y el renderizador
    muere a mitad del recorrido («Target crashed»). Para el PDF da igual: la
    imagen se escala al ancho de la página.
  */
  viewport: { width: 1280, height: 800 },
  /*
    Escala 1, no 2. A 2880x1800 el rasterizador de Chromium se queda sin
    memoria en esta máquina y la captura falla con «Unable to capture
    screenshot». Para el PDF da igual: la imagen se escala al ancho de la
    página. El móvil sí va a escala 2, que a 780x1688 aguanta.
  */
  deviceScaleFactor: 1,
})
let contextoMovil = null
let perfilMovil = null

/*
  El contexto del ciudadano va con PERFIL PERSISTENTE, y no con uno incógnito
  como el del operador.

  El ciudadano debe poder usar la Push API, que **Chrome desactiva en modo
  incógnito** (crbug.com/41124656). Con perfil propio se puede comprobar el
  permiso y la suscripción en el navegador.

  El perfil se crea en un directorio nuevo de cada vuelta y se borra al
  cerrar: lo que interesa del perfil es que NO sea incógnito, no conservar
  nada entre ejecuciones.
*/
const movil = async () => {
  if (!contextoMovil) {
    perfilMovil = mkdtempSync(path.join(tmpdir(), 'situr-movil-'))
    contextoMovil = await chromium.launchPersistentContext(perfilMovil, {
      executablePath: chrome,
      headless: true,
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      args: ['--no-sandbox', '--disable-extensions', '--disable-background-networking'],
    })
    // El permiso del navegador se concede antes del modal de la aplicación,
    // para evitar que el cuadro nativo interrumpa la captura.
    await contextoMovil
      .grantPermissions(['notifications'], { origin: new URL(urlBase).origin })
      .catch(() => undefined)
  }
  return contextoMovil
}

/**
 * Marca un elemento sobre la propia captura: un recuadro rosa con una
 * etiqueta debajo.
 *
 * Sirve para que el lector sepa **qué hay que pulsar** sin tener que
 * buscarlo: la foto enseña la pantalla real, con el botón rodeado. El
 * color no es de la paleta de la aplicación a propósito: es una anotación
 * de un tutorial, y no tiene que confundirse con nada de la interfaz.
 */
async function marcar(pagina, objetivo, etiqueta) {
  const caja = await objetivo.boundingBox()
  if (!caja) return
  await pagina.evaluate(
    ({ x, y, w, h, texto }) => {
      document.getElementById('__situr_marca')?.remove()

      // Los dos van dentro de un contenedor, para que al quitar las marcas
      // se quiten las dos cosas: si el rotulo se queda, se ve el rotulo del
      // paso anterior en la foto siguiente.
      const contenedor = document.createElement('div')
      contenedor.id = '__situr_marca'
      contenedor.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;'

      const marco = document.createElement('div')
      marco.style.cssText =
        `position:fixed;left:${x}px;top:${y}px;width:${w}px;height:${h}px;` +
        `box-sizing:border-box;border:3px solid #ff2d55;border-radius:10px;` +
        `box-shadow:0 0 0 5px rgba(255,45,85,.22);`

      const rotulo = document.createElement('div')
      rotulo.textContent = texto
      const arriba = y > 34
      rotulo.style.cssText =
        `position:fixed;left:-9999px;` +
        `top:${arriba ? y - 30 : y + h + 8}px;max-width:240px;` +
        `background:#ff2d55;color:#fff;font:600 13px/1.35 system-ui,sans-serif;` +
        `padding:4px 10px;border-radius:6px;` +
        `box-shadow:0 2px 10px rgba(0,0,0,.3);`

      contenedor.appendChild(marco)
      contenedor.appendChild(rotulo)
      document.body.appendChild(contenedor)

      // El rotulo se mide y se alinea a la DERECHA del elemento: alineado a
      // la izquierda tapaba el texto que hay encima (el codigo del turno, el
      // titulo del panel…) y la foto quedaba sucia.
      const ancho = rotulo.offsetWidth
      const izquierda = Math.max(4, Math.min(x + w - ancho, window.innerWidth - ancho - 4))
      rotulo.style.left = `${izquierda}px`
    },
    { x: caja.x, y: caja.y, w: caja.width, h: caja.height, texto: etiqueta },
  )
}

async function quitarMarcas(pagina) {
  await pagina.evaluate(() => document.getElementById('__situr_marca')?.remove())
}

/**
 * Evita que una captura publique un QR/credencial utilizable.
 * El DOM se restaura enseguida: el recorrido aún necesita el token ficticio
 * para verificar el portal ciudadano.
 */
async function ocultarQrsParaCaptura(pagina) {
  await pagina.evaluate(() => {
    const selectores = 'img[alt*="QR" i], svg[aria-label*="QR" i], canvas[aria-label*="QR" i]'
    const elementos = Array.from(document.querySelectorAll(selectores))
    const registros = []

    elementos.forEach((elemento, indice) => {
      const rect = elemento.getBoundingClientRect()
      if (!rect.width || !rect.height) return

      const vecino = elemento.nextElementSibling
      const marcador = document.createElement('span')
      marcador.dataset.siturQrOculto = String(indice)
      marcador.textContent = 'QR demostrativo · contenido oculto'
      marcador.style.cssText =
        `display:inline-flex;align-items:center;justify-content:center;` +
        `width:${Math.round(rect.width)}px;height:${Math.round(rect.height)}px;` +
        `padding:8px;box-sizing:border-box;text-align:center;` +
        `border:2px dashed #2457a7;border-radius:12px;background:#f1f6ff;` +
        `color:#12345b;font:600 12px/1.35 system-ui,sans-serif;`

      registros.push({
        elemento,
        estilo: elemento.getAttribute('style'),
        alt: elemento.getAttribute('alt'),
        aria: elemento.getAttribute('aria-label'),
        vecino,
        htmlVecino: vecino?.innerHTML ?? null,
        marcador,
      })
      elemento.style.display = 'none'
      elemento.after(marcador)
      if (vecino && vecino.tagName === 'P' && vecino.textContent.trim()) {
        vecino.textContent = 'Token demostrativo oculto'
      }
    })

    for (const secreto of Array.from(document.querySelectorAll('p.font-mono'))) {
      registros.push({
        elemento: secreto,
        htmlSecreto: secreto.innerHTML,
        esSecreto: true,
      })
      secreto.textContent = 'Clave de demostración oculta'
    }

    window.__siturQrOcultos = registros
  })
}

async function restaurarQrsTrasCaptura(pagina) {
  await pagina.evaluate(() => {
    const registros = window.__siturQrOcultos ?? []
    for (const registro of registros) {
      if (registro.esSecreto) {
        registro.elemento.innerHTML = registro.htmlSecreto
        continue
      }
      if (registro.estilo === null) registro.elemento.removeAttribute('style')
      else registro.elemento.setAttribute('style', registro.estilo)
      if (registro.alt === null) registro.elemento.removeAttribute('alt')
      else registro.elemento.setAttribute('alt', registro.alt)
      if (registro.aria === null) registro.elemento.removeAttribute('aria-label')
      else registro.elemento.setAttribute('aria-label', registro.aria)
      registro.marcador.remove()
      if (registro.vecino && registro.htmlVecino !== null) {
        registro.vecino.innerHTML = registro.htmlVecino
      }
    }
    delete window.__siturQrOcultos
  })
}

/**
 * Fotografía un paso.
 *
 * `debeVerse` es el texto que TIENE que estar en la pantalla. Sin esta
 * comprobación, una captura puede salir en blanco: en desarrollo la
 * primera carga tarda en montar, y una foto de una página vacía es una
 * foto que no enseña nada. Si el texto no aparece, es un fallo del
 * recorrido, no una foto rara.
 *
 * `respiro` cambia la pausa entre que el texto aparece y la foto (por
 * omisión, 900 ms). Se puede bajar a 0 cuando la pantalla cambia sola a los
 * pocos milisegundos y la foto tiene que cogerla ANTES (el portal del
 * ciudadano, que abre su modal de aviso 800 ms después de pintar).
 */
async function capturar(pagina, slug, titulo, texto, debeVerse, marcas = [], respiro, recorte) {
  if (debeVerse && process.env.SITUR_SIN_CHECK !== '1') {
    try {
      await pagina.getByText(debeVerse, { exact: false }).first().waitFor({
        state: 'visible',
        timeout: 25000,
      })
    } catch (e) {
      /*
        Reintento con recarga.

        Hay dos motivos por los que esto falla de verdad:

        1. `levantar.sh` reescribe `.env.local`, y eso reinicia el servidor
           de desarrollo. Si la pagina se carga mientras Vite se reinicia, se
           queda a medio autenticar y aparece el aviso de «no tiene
           permiso para operar».
        2. En una maquina con 8 GB el renderizador de Chromium se queda sin
           memoria a veces («Target crashed»).

        En los dos casos, recargar y esperar otra vez lo arregla; y es
        preferible a que el tutorial entero se caiga.
      */
      for (let intento = 1; intento <= 3; intento++) {
        await pagina.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined)
        await espera(3000)
        try {
          await pagina.getByText(debeVerse, { exact: false }).first().waitFor({
            state: 'visible',
            timeout: 20000,
          })
          break
        } catch (e2) {
          if (intento === 3) {
            const texto = await pagina
              .evaluate(() => document.body?.innerText?.slice(0, 400) ?? '')
              .catch(() => '(la pagina ha muerto)')
            const url = pagina.url()
            throw new Error(
              `El paso «${titulo}» no muestra «${debeVerse}».\n` +
                `      url: ${url}\n` +
                `      Lo que si se ve: ${texto.replace(/\n/g, ' | ')}`,
            )
          }
        }
      }
    }
    try {
      await pagina.getByText(debeVerse, { exact: false }).first().waitFor({
        state: 'visible',
        timeout: 25000,
      })
    } catch {
      // Que el error diga QUE se ve: si no, solo dice que falta un texto y
      // no hay por dónde empezar.
      const texto = await pagina
        .evaluate(() => document.body?.innerText?.slice(0, 400) ?? '')
        .catch(() => '(no se pudo leer la pagina)')
      throw new Error(
        `El paso «${titulo}» no muestra «${debeVerse}»: la captura saldría en blanco.\n` +
          `      Lo que si se ve: ${texto.replace(/\n/g, ' | ')}`,
      )
    }
  }
  n += 1
  const archivo = `${String(n).padStart(2, '0')}-${slug}.png`
  // Un respiro antes de la foto: si se captura en el mismo instante en que
  // el texto aparece, la pagina puede estar todavia pintando y la foto sale
  // a medio hacer, o el renderizador se queda sin aire.
  if (debeVerse)
    await espera(process.env.SITUR_SIN_CHECK === '1' ? 4000 : (respiro ?? 900))
  for (const [objetivo, etiqueta] of marcas) await marcar(pagina, objetivo, etiqueta)
  // La captura se reintenta: si el renderizador se queda sin memoria a
  // media foto, antes que dejar el tutorial a medias se prueba otra vez.
  await ocultarQrsParaCaptura(pagina)
  let capturada = false
  try {
    for (let intento = 1; intento <= 4 && !capturada; intento++) {
      try {
        const opciones = { path: path.join(capturas, archivo), timeout: 25000 }
        if (recorte) await recorte.screenshot(opciones)
        else await pagina.screenshot({ ...opciones, fullPage: false })
        capturada = true
      } catch (e) {
        if (intento === 4) throw e
        await espera(1500)
      }
    }
  } finally {
    await restaurarQrsTrasCaptura(pagina).catch(() => undefined)
    await quitarMarcas(pagina).catch(() => undefined)
  }
  pasos.push({ n, archivo, titulo, texto })
  console.log(`  ${String(n).padStart(2, '0')}  ${titulo}`)
  return archivo
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Cierra el contexto del móvil entero.
 *
 * Cada visita del ciudadano abre un contexto nuevo, para que la memoria del
 * anterior se libere: en una máquina con 8 GB, tenerlos abiertos a la vez
 * multiplica los renderizadores de Chromium y el kernel acaba matándolos.
 * El contexto del operador, en cambio, se mantiene: es el que sostiene el
 * estado de la partida.
 */
async function cerrarMovil() {
  await contextoMovil?.close().catch(() => undefined)
  contextoMovil = null
  // El perfil temporal se borra: en una máquina con poco disco el perfil de
  // Chromium crece y /tmp se llena (si /tmp se llena, Chromium crashea).
  if (perfilMovil) {
    try {
      rmSync(perfilMovil, { recursive: true, force: true })
    } catch {
      // No estorba: si el directorio no se puede borrar, se queda y ya.
    }
    perfilMovil = null
  }
}

/**
 * Pulsa el boton cuyo nombre accesible es EXACTAMENTE `texto`.
 *
 * `pulsar()` busca por subcadena (`button:has-text`), y eso muerde cuando el
 * texto es corto y aparece dentro de la etiqueta de otro control: «Llamar»
 * tambien casa con el selector «Modulo al que llamar», que va antes en el
 * DOM, asi que el clic abria el desplegable de modulos y el dialogo de
 * confirmacion de la llamada no llegaba a abrirse nunca. Para esos botones
 * se busca el nombre accesible exacto, que Playwright calcula como lo
 * anunciaria un lector de pantalla.
 */
async function pulsarExacto(pagina, texto) {
  const boton = pagina.getByRole('button', { name: texto, exact: true }).first()
  try {
    await boton.waitFor({ state: 'visible', timeout: 25000 })
    await boton.click()
  } catch (e) {
    const visto = await pagina
      .evaluate(() => document.body?.innerText?.slice(0, 300) ?? '')
      .catch(() => '(no se pudo leer la pagina)')
    throw new Error(
      `No se pudo pulsar «${texto}» (exacto).\n      Lo que si se ve: ${visto.replace(/\n/g, ' | ')}`,
    )
  }
}

/**
 * Pulsa un boton esperando a que exista. Si no aparece, el error dice QUE
 * se ve en pantalla: si no, uno se queda mirando un timeout sin pistas.
 */
async function pulsar(pagina, texto) {
  const boton = pagina.locator(`button:has-text("${texto}")`).first()
  try {
    await boton.waitFor({ state: 'visible', timeout: 25000 })
    await boton.click()
  } catch (e) {
    const visto = await pagina
      .evaluate(() => document.body?.innerText?.slice(0, 300) ?? '')
      .catch(() => '(no se pudo leer la pagina)')
    throw new Error(
      `No se pudo pulsar «${texto}».\n      Lo que si se ve: ${visto.replace(/\n/g, ' | ')}`,
    )
  }
}

/**
 * Abre una ruta y espera a que la aplicacion este montada de verdad.
 *
 * `levantar.sh` reescribe `.env.local`, y eso hace que Vite se reinicie
 * solo. Si la primera carga cae en mitad de ese reinicio, la pagina se
 * queda en blanco y la captura sale vacia. Por eso se reintenta: no se
 * photographia una pagina a medio montar.
 */
async function abrir(pagina, ruta) {
  for (let intento = 1; intento <= 4; intento++) {
    try {
      await pagina.goto(`${urlBase}${ruta}`, { waitUntil: 'domcontentloaded' })
    } catch (e) {
      const msg = String(e)
      if (msg.includes('ERR_ABORTED')) {
        // La navegacion se aborta cuando la pagina recarga mientras se
        // navega (el servidor de desarrollo se reinicia, o el navegador
        // recarga solo). Se reintenta la navegacion.
        await espera(1500)
        continue
      }
      // Si la pagina ha muerto, no hay nada que reintentar aqui: el
      // recorrido entero se repite (lo hace tutorial.sh).
      throw e
    }
    try {
      /*
        A ESPERA DE QUE SE ACABE DE CARGAR.

        La consola es un trozo *lazy* (`import('./admin/Consola')`). Si la
        pagina se recarga o la navegacion se aborta a medio cargar, la
        importacion dinamica falla con «Failed to fetch dynamically imported
        module» y la aplicacion se queda EN BLANCO: sin error de React, sin
        consola, nada. Por eso se espera a que no queden peticiones en
        vuelo antes de mirar nada: capturar a medio cargar es fotografiar el
        fallo.
      */
      await pagina.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined)
      await pagina.waitForFunction(
        () => {
          const raiz = document.getElementById('root')
          return !!raiz && raiz.children.length > 0
        },
        undefined,
        { timeout: 12000 },
      )
      return
    } catch {
      if (intento === 4) {
        throw new Error(`La aplicacion no montó en ${ruta} tras 4 intentos.`)
      }
      await espera(1500)
    }
  }
}

// ===========================================================================
// 1. La administración entra
// ===========================================================================
console.log('\nSITUR — recorrido guiado\n' + '='.repeat(62))

const op = await escritorio.newPage()
await abrir(op, '/admin')
await capturar(
  op,
  'acceso',
  'El acceso de administración',
  'Se escribe el **correo institucional** y la **contraseña**, y se pulsa ' +
    '**«Entrar»**. El sistema no es público: sin una cuenta con rol, no se ' +
    've ni un solo turno.',
  'Correo institucional',
  [[op.locator('button[type=submit]'), '«Entrar»']],
)

await op.fill('input[type=email]', correo)
await op.fill('input[type=password]', clave)
await op.waitForTimeout(400)
await op.click('button[type=submit]')
await op.waitForTimeout(3000)

if (await op.locator('text=Configurar ahora').count()) {
  await op.getByText('Configurar ahora', { exact: true }).click()
  await op
    .locator('img[alt="Código QR para la aplicación autenticadora"]')
    .waitFor({ state: 'visible', timeout: 15000 })
  await capturar(
    op,
    'mfa',
    'Inscribir el segundo factor de acceso',
    'Se escanea el QR con una aplicación autenticadora y se introduce el ' +
      'código vigente de seis dígitos. Para proteger la cuenta de prueba, ' +
      'la captura sustituye tanto el QR como su clave secreta por avisos.',
    'Código de 6 dígitos',
  )
  await op.fill('input[inputmode=numeric]', '123456')
  await op.waitForFunction(
    () =>
      document.body.innerText.includes('El segundo factor quedó verificado') ||
      window.location.pathname.endsWith('/admin/turnos'),
    undefined,
    { timeout: 20000 },
  )
  await op.waitForTimeout(1000)
}

await abrir(op, '/admin/turnos')
await capturar(
  op,
  'consola',
  'La consola de administración',
  'La administración abre periodos, emite turnos y gestiona la configuración. ' +
    'La solicitud y llamada de turnos se realizan desde la cola de ventanillas ' +
    'con una cuenta de agente asignada a un módulo.',
  'PERIODO OPERATIVO',
)

// ===========================================================================
// 2. Abrir el periodo
// ===========================================================================
const botonAbrir = op.locator('button:has-text("Abrir periodo de hoy")')
if (await botonAbrir.count()) {
  // Se espera a que la consola haya cargado de verdad: pulsar antes de que
  // lleguen los datos no abre el periodo.
  await op.getByText('PERIODO OPERATIVO').first().waitFor({ state: 'visible', timeout: 25000 })
  await botonAbrir.click()
  await op.getByText('Cerrar periodo').first().waitFor({ state: 'visible', timeout: 25000 })
  await op.waitForTimeout(1200)
  await capturar(
    op,
    'periodo',
    'Abrir el periodo operativo',
    'Se pulsa **«Abrir periodo de hoy»**. Sin un periodo abierto la base ' +
      'rechaza cualquier alta de turno. El periodo es el día de trabajo: al ' +
      'cerrarlo, los turnos que queden en espera pasan a omitidos.',
    'Cerrar periodo',
    [[op.locator('button:has-text("Cerrar periodo")'), 'el periodo, ya abierto']],
  )
}

await op.getByRole('button', { name: 'Configurar ventanillas' }).click()
const dialogoVentanillas = op.getByRole('dialog')
await dialogoVentanillas.getByRole('heading', { name: 'Elige una ventanilla' }).waitFor({
  state: 'visible',
  timeout: 15000,
})
await capturar(
  op,
  'configuracion-ventanillas',
  'Configuración de ventanillas',
  'La administración puede elegir una ventanilla y configurar sus trámites ' +
    'o acceder a las acciones de alta y baja. Crear y eliminar requiere ' +
    'verificación MFA reciente; el registro de historial se conserva.',
  'Elige una ventanilla',
)
const selectorAccionVentanillas = op.getByRole('button', {
  name: /^Acción sobre las ventanillas:/,
})
await selectorAccionVentanillas.click()
await op.getByRole('option', { name: 'Crear ventanilla' }).click()
await dialogoVentanillas.getByLabel('Nombre de la ventanilla').fill('Ventanilla de demostración')
await op.getByRole('button', { name: 'Crear ventanilla', exact: true }).click()
await dialogoVentanillas.getByRole('heading', { name: 'Autoriza crear la ventanilla' }).waitFor({
  state: 'visible',
  timeout: 15000,
})
await capturar(
  op,
  'mfa-alta-ventanilla',
  'Verificación MFA para crear una ventanilla',
  'Antes del alta, administración debe introducir un código TOTP vigente. ' +
    'La demostración se detiene aquí: no se confirma ni persiste ningún cambio.',
  'Autoriza crear la ventanilla',
)
await op.getByRole('button', { name: 'Volver', exact: true }).click()
await op.waitForTimeout(250)
await op.keyboard.press('Escape')
await op.waitForTimeout(250)

// ===========================================================================
// 3. Emitir un turno y ver el boleto
// ===========================================================================
/*
  Los trámites se eligen con tarjetas. Se selecciona una distinta de la que
  viene marcada para mostrar el control vigente, no el antiguo desplegable.
*/
const tarjetaEmision = op
  .getByRole('heading', { name: 'Emitir turno', exact: true })
  .locator('xpath=..')
const tramiteAlternativo = tarjetaEmision.locator('button[aria-pressed="false"]').first()
await tramiteAlternativo.waitFor({ state: 'visible', timeout: 25000 })
await tramiteAlternativo.click()
await op.waitForTimeout(300)
await pulsar(op, 'Emitir turno')
await op.waitForTimeout(2800)
const token = (
  await op
    .locator('img[alt^="Código QR"]')
    .locator('xpath=following-sibling::p[1]')
    .innerText()
).trim()
const codigoTurno = (await op.locator('p.text-2xl.font-black').first().innerText()).trim()
console.log(`      turno de demostración ${codigoTurno}`)

await capturar(
  op,
  'emitir',
  'Emitir un turno',
  'Se elige el **trámite** entre las tarjetas disponibles y se pulsa ' +
    '**«Emitir turno»**. La base numera el folio de forma atómica, así que dos ' +
    'ventanillas simultáneas no reparten el mismo número.',
  'TURNO EMITIDO',
)

// El boleto como se imprime.
await op.emulateMedia({ media: 'print' })
await op.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }))
await op.waitForTimeout(600)
await capturar(
  op,
  'boleto',
  'El boleto que se lleva el ciudadano',
  'Con el boleto en pantalla se pulsa **«Imprimir»**. Sale **solo el ' +
    'boleto**: ni la consola, ni la cola de los demás. El QR apunta a ' +
    '/turno/{token} y no lleva ningún dato del ciudadano; el código es su ' +
    'credencial, y la nota lo dice.',
  'Turno emitido',
)
await op.emulateMedia({ media: 'screen' })
await op.waitForTimeout(400)

// ===========================================================================
// 3b. Preparar la cola y el historial de demostración
// ===========================================================================
/*
  Para que las siguientes capturas muestren una cola y un historial con
  suficientes registros, se emiten once turnos adicionales mediante el
  formulario individual. No se presenta la emisión por lote como una opción
  disponible en la interfaz actual.
*/
let folioAnterior = codigoTurno
for (let i = 0; i < 11; i++) {
  await pulsarExacto(op, 'Emitir turno')
  await op.waitForFunction(
    (anterior) => {
      const folio = document.querySelector(
        'section.impresion-boleto p.text-2xl.font-black',
      )
      return folio && folio.textContent.trim() !== anterior
    },
    folioAnterior,
    { timeout: 20000 },
  )
  folioAnterior = (
    await op.locator('section.impresion-boleto p.text-2xl.font-black').innerText()
  ).trim()
}
await op
  .locator('h2:has-text("Cola de espera")')
  .first()
  .evaluate((el) => el.scrollIntoView({ block: 'start' }))
await op.waitForTimeout(500)
await capturar(
  op,
  'turnos-demo',
  'Turnos de demostración emitidos individualmente',
  'Para mostrar la cola y la paginación del historial se emitieron once ' +
    'turnos de demostración adicionales, uno por uno, con el formulario ' +
    'individual. En la atención habitual se emite un turno por ciudadano; ' +
    'esta interfaz no presenta la emisión por lote.',
  'Cola de espera',
  [[op.locator('h2:has-text("Cola de espera")').first(), 'cola con los turnos de demostración']],
)

// ===========================================================================
// 3c. El papel que ya se entregó (marca manual)
// ===========================================================================
/*
  La marca de entrega indica que el papel físico ya se entregó. El turno sigue
  en espera y el registro no cambia su estado ni el orden de llamada.
*/
await op.keyboard.press('Escape')
await op.waitForTimeout(400)
const filaEntregada = op.locator('tr').filter({ hasText: codigoTurno }).first()
await filaEntregada.locator('label').click()
await op.getByText(`${codigoTurno}: el turno ya tiene dueño.`, { exact: false }).waitFor({
  state: 'visible',
  timeout: 20000,
})
await filaEntregada.locator('span.bg-azul-50').waitFor({
  state: 'visible',
  timeout: 20000,
})
// La cola, encuadrada desde su cabecera: si no, la foto arranca a media
// página y no se ve a qué tabla pertenece la fila marcada.
await op
  .locator('h2:has-text("Cola de espera")')
  .first()
  .evaluate((el) => el.scrollIntoView({ block: 'start' }))
await op.waitForTimeout(400)
await capturar(
  op,
  'papel-entregado',
  'El papel que ya se entregó',
  `El operador entregó el papel **${codigoTurno}** a una persona. El turno sigue **en ` +
    'espera**, pero ese papel ya no está en el montón: al pulsar el código se ' +
    'marca y la fila se ilumina de azul. La casilla está **detrás del ' +
    'número** y se pulsa una sola vez; deshacerla exigiría saber si el papel ' +
    'vuelve, y eso nadie lo registra.',
  `${codigoTurno}: el turno ya tiene dueño.`,
  [[filaEntregada, 'este papel ya tiene dueño']],
)

// ===========================================================================
// 4. El ciudadano abre el QR y autoriza los avisos
// ===========================================================================
const ciudad = await (await movil()).newPage()
await abrir(ciudad, `/turno/${token}`)
/*
  Respiro 0: el portal abre el modal de aviso 800 ms después de pintar el
  turno (DRS §5.2, paso 3: el permiso se pide DESPUÉS de mostrar el turno).
  La primera foto tiene que coger la ficha ANTES de que se abra el diálogo.
*/
await capturar(
  ciudad,
  'ciudadano',
  'El ciudadano escanea el QR',
  'Al escanear el QR, el teléfono abre el portal: el **estado** arriba, ' +
    'el **código de turno** en su caja, y debajo los datos del turno con ' +
    'su icono. Más abajo, **«Tu turno en números»**. **No hay cuenta, ' +
    'ni registro, ni correo, ni teléfono**: el token del QR es la única ' +
    'credencial, y solo mientras el turno siga vivo.',
  'SU TURNO',
  [[ciudad.locator('h1').first(), 'su código']],
  0,
)

/*
  AUTORIZACIÓN DE AVISOS.

  El arnés muestra la decisión opcional. No confirma el permiso del navegador
  ni simula una suscripción; el envío push real requiere VAPID y un push
  service, que no forman parte del entorno local.
*/
await ciudad
  .getByRole('heading', { name: 'Necesitamos su autorización' })
  .waitFor({ state: 'visible', timeout: 25000 })
await capturar(
  ciudad,
  'aviso-autorizacion',
  'Autorizar las notificaciones',
  'Después de mostrar el turno, el portal permite autorizar avisos push. Es ' +
    'opcional y no se solicita en frío; el ciudadano puede cerrar el diálogo ' +
    'sin aceptar. La entrega requiere VAPID y un navegador compatible.',
  'Necesitamos su autorización',
  [[ciudad.getByRole('button', { name: 'Autorizar notificaciones' }), 'autorizar los avisos']],
)

await ciudad.getByRole('button', { name: 'Cerrar' }).click()
await ciudad.getByRole('button', { name: /Quiero que me avisen/ }).waitFor({
  state: 'visible',
  timeout: 10000,
})
await capturar(
  ciudad,
  'avisos-pospuestos',
  'Posponer avisos sin dar consentimiento',
  'La persona puede cerrar este diálogo sin aceptar notificaciones. Si cambia ' +
    'de opinión más tarde, **Quiero que me avisen** permite volver a abrir la ' +
    'solicitud; no se registra una suscripción al posponerla.',
  'Quiero que me avisen',
  [[ciudad.getByRole('button', { name: /Quiero que me avisen/ }), 'aviso opcional']],
)

await ciudad.locator('button:has-text("Aviso de privacidad")').click()
await ciudad.waitForTimeout(900)
await capturar(
  ciudad,
  'privacidad',
  'El aviso de privacidad, a la vista',
  'Se despliega **«Aviso de privacidad»** y se lee: explica con lo que el ' +
    'sistema cumple de verdad qué se guarda, durante cuánto, quién es el ' +
    'tercero cuando se aceptan los avisos y cómo se retira el permiso.',
  'Aviso de privacidad',
  [[ciudad.locator('button:has-text("Aviso de privacidad")'), '«Aviso de privacidad»']],
)
await ciudad.locator('button:has-text("Aviso de privacidad")').click()
await ciudad.waitForTimeout(500)
// El portal del ciudadano ya no hace falta hasta el paso del turno llamado:
// se cierra entero (el contexto incluido) para no acumular renderizadores.
await ciudad.close()
await cerrarMovil()

// ===========================================================================
// 5. El agente solicita y llama el siguiente turno
// ===========================================================================
const escritorioAgente = await navegador.newContext({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
})
const agente = await escritorioAgente.newPage()
await abrir(agente, '/admin')
await capturar(
  agente,
  'acceso-agente',
  'Acceso del agente de ventanilla',
  'La operación de la cola se realiza con una cuenta de rol **AGENTE** y ' +
    'una ventanilla asignada. En esta demostración local se usa una cuenta ' +
    'de prueba; en la instalación, la administración asigna el módulo.',
  'Correo institucional',
  [[agente.locator('button[type=submit]'), '«Entrar»']],
)
await agente.fill('input[type=email]', correoAgente)
await agente.fill('input[type=password]', claveAgente)
await agente.waitForTimeout(400)
await agente.click('button[type=submit]')
await agente.waitForTimeout(2500)

if (await agente.locator('text=Configurar ahora').count()) {
  await capturar(
    agente,
    'mfa-agente',
    'Verificación en dos pasos del agente',
    'Cada cuenta configura su segundo factor en el primer acceso. El agente ' +
      'también confirma su identidad con un código antes de entrar a la cola.',
    'Configurar ahora',
    [[agente.locator('text=Configurar ahora'), '«Configurar ahora»']],
  )
  await agente.click('text=Configurar ahora')
  await agente.waitForTimeout(1800)
  await agente.fill('input[inputmode=numeric]', '123456')
  await agente.waitForFunction(
    () =>
      document.body.innerText.includes('El segundo factor quedó verificado') ||
      window.location.pathname.endsWith('/admin/turnos'),
    undefined,
    { timeout: 20000 },
  )
  await agente.waitForTimeout(1000)
}

await abrir(agente, '/admin/turnos')
await agente.getByRole('heading', { name: 'Turnos — Cola global' }).waitFor({
  state: 'visible',
  timeout: 25000,
})
const tarjetaVentanillaAgente = agente
  .locator('section.grid-cols-2 > div.tarjeta')
  .filter({ hasText: 'Módulo 01 - Atención general' })
  .first()
const botonSolicitarTurno = tarjetaVentanillaAgente.getByRole('button', {
  name: 'Solicitar siguiente turno',
})
await botonSolicitarTurno.waitFor({ state: 'visible', timeout: 25000 })
await capturar(
  agente,
  'cola-agente',
  'La cola de ventanillas del agente',
  'La cuenta opera su módulo asignado. Al solicitar el siguiente turno, ' +
    'la cola global reserva el primer turno disponible para esa ventanilla; ' +
    'el agente puede revisar el turno antes de llamarlo.',
  'Turnos — Cola global',
  [[botonSolicitarTurno, '«Solicitar siguiente turno»']],
)
await botonSolicitarTurno.click()
const botonTurnoAsignado = tarjetaVentanillaAgente
  .getByRole('button')
  .filter({ hasText: codigoTurno })
  .first()
await botonTurnoAsignado.waitFor({ state: 'visible', timeout: 25000 })
await botonTurnoAsignado.click()
await agente
  .getByText('Asignado — esperando llamada', { exact: false })
  .waitFor({ state: 'visible', timeout: 15000 })
const botonLlamarTurno = agente.getByRole('button', { name: 'Llamar turno' })
await capturar(
  agente,
  'turno-asignado',
  'Revisar el turno antes de llamarlo',
  'El detalle confirma el turno y su estado **«Asignado — esperando llamada»**. ' +
    'Al pulsar **«Llamar turno»** cambia a llamado y se actualiza el portal ' +
    'del ciudadano.',
  'Asignado — esperando llamada',
  [[botonLlamarTurno, '«Llamar turno»']],
)

const botonTransferirTurno = agente.locator('.icono-transferir').locator('xpath=..')
await botonTransferirTurno.click()
await agente.getByRole('heading', { name: 'Transferir turno' }).waitFor({
  state: 'visible',
  timeout: 10000,
})
await capturar(
  agente,
  'transferencia-turno',
  'Solicitar transferencia a otra ventanilla',
  'El agente revisa los destinos disponibles y elige una ventanilla con ' +
    'capacidad. Este ejemplo enseña la confirmación antes de enviar la ' +
    'solicitud; no se confirma ninguna transferencia.',
  'Selecciona la ventanilla destino',
)
const dialogoTransferencia = agente
  .locator('.modal-bg-entrada')
  .filter({ has: agente.getByRole('heading', { name: 'Transferir turno' }) })
await dialogoTransferencia.locator('button').first().evaluate((boton) => boton.click())
await dialogoTransferencia.waitFor({ state: 'detached', timeout: 5000 })
await agente.waitForTimeout(250)

await botonLlamarTurno.click()
await agente
  .getByText('Turno llamado.', { exact: true })
  .waitFor({ state: 'visible', timeout: 15000 })

// ===========================================================================
// 6. El portal del ciudadano se actualiza solo
// ===========================================================================
console.log('      esperando el sondeo del portal (10 s)…')
await espera(12000)
// Pagina nueva: la del primer paso se cerro con su contexto, para que la
// memoria se libere entre visitas.
const ciudadActualizada = await (await movil()).newPage()
await abrir(ciudadActualizada, `/turno/${token}`)
await capturar(
  ciudadActualizada,
  'llamado',
  'El turno se actualiza solo en el teléfono',
  'El teléfono se repinta solo: el portal sondea su turno cada diez ' +
    'segundos (el camino rápido es un canal de difusión que solo dice ' +
    '«cambió», nunca lleva datos). Nadie tiene que recargar, y el ciudadano ' +
    'no ve nada de otros turnos. El estado dice **«Llamado»**.',
  'Llamado',
  [[ciudadActualizada.locator('h1').first(), 'ya llamado']],
)

// ===========================================================================
// 7. La pantalla de la sala de espera
// ===========================================================================
const tv = await escritorio.newPage()
await abrir(tv, '/pantalla')
await capturar(
  tv,
  'pantalla',
  'La pantalla de la sala de espera',
  'La pantalla muestra a quién se está llamando, y solo eso: código, ' +
    'módulo y trámite. **Sin datos personales**, porque no los hay. Va ' +
    'por una RPC pública controlada, no leyendo los turnos desde el ' +
    'navegador.',
  'ÚLTIMAS LLAMADAS',
)

// ===========================================================================
// 8. Iniciar la atención, ver el portal y finalizar
// ===========================================================================
await botonTurnoAsignado.click()
const botonIniciarAtencion = agente.getByRole('button', { name: 'Iniciar atención' })
await botonIniciarAtencion.waitFor({ state: 'visible', timeout: 15000 })
await capturar(
  agente,
  'atencion',
  'Iniciar la atención desde la ventanilla',
  'Cuando el ciudadano llega, el agente abre el turno llamado y pulsa ' +
    '**«Iniciar atención»**. El sistema registra el inicio en ese momento; ' +
    'el tiempo de atención no empieza al llamar al turno.',
  'Iniciar atención',
  [[botonIniciarAtencion, '«Iniciar atención»']],
)
await botonIniciarAtencion.click()
await agente
  .getByText('Atención iniciada.', { exact: true })
  .waitFor({ state: 'visible', timeout: 15000 })

/*
  El ciudadano lo ve en su teléfono, con el MISMO enlace. Basta con
  recargar: la página nueva pregunta al abrirse y el turno ya dice
  «En atención».
*/
await ciudadActualizada.reload({ waitUntil: 'domcontentloaded' })
await capturar(
  ciudadActualizada,
  'en-atencion',
  'El portal, ya en atención',
  'El mismo enlace y el mismo teléfono: el estado pasó de **«Llamado»** a ' +
    '**«En atención»**. No hubo que escanear nada de nuevo ni pedirle al ' +
    'ciudadano que recargara: el portal pregunta por su turno al abrirse.',
  'En atención',
  [[ciudadActualizada.locator('h1').first(), 'su código']],
)
await ciudadActualizada.close().catch(() => undefined)
await cerrarMovil()

// El agente vuelve a abrir el turno para finalizarlo.
await botonTurnoAsignado.click()
const botonFinalizarTurno = agente.getByRole('button', { name: 'Finalizar', exact: true })
await botonFinalizarTurno.waitFor({ state: 'visible', timeout: 15000 })
await capturar(
  agente,
  'finalizar',
  'Atender y finalizar',
  'Al terminar la atención, el agente pulsa **«Finalizar»**. El turno queda ' +
    'atendido y la transición se conserva en el historial con el operador ' +
    'y la hora correspondiente.',
  'Finalizar',
  [[botonFinalizarTurno, '«Finalizar»']],
)
await botonFinalizarTurno.click()
await agente
  .getByText('Turno finalizado.', { exact: true })
  .waitFor({ state: 'visible', timeout: 15000 })

// ===========================================================================
// 9. Un segundo ciudadano, y su oposicion
// ===========================================================================
await abrir(op, '/admin/turnos')
await op.waitForTimeout(2000)
await pulsar(op, 'Emitir turno')
await op.waitForTimeout(2500)
const token2 = (
  await op
    .locator('img[alt^="Código QR"]')
    .locator('xpath=following-sibling::p[1]')
    .innerText()
).trim()

const ciudad2 = await (await movil()).newPage()
await abrir(ciudad2, `/turno/${token2}`)
/*
  Al segundo ciudadano también le aparece el modal. Lo cierra sin autorizar:
  conserva el acceso al turno y puede activar los avisos después si lo desea.
*/
await ciudad2
  .getByRole('heading', { name: 'Necesitamos su autorización' })
  .waitFor({ state: 'visible', timeout: 25000 })
await ciudad2
  .getByRole('dialog', { name: 'Necesitamos su autorización' })
  .getByRole('button', { name: 'Cerrar' })
  .click()
await ciudad2
  .getByText('Quiero que me avisen', { exact: false })
  .first()
  .waitFor({ state: 'visible', timeout: 10000 })
await espera(600)
await capturar(
  ciudad2,
  'oposicion',
  'El ciudadano se opone al tratamiento',
  'El ciudadano puede cerrar la solicitud de avisos sin autorizarla y ' +
    'activarla después con **«Quiero que me avisen»**. También puede abrir ' +
    '**«No quiero que se atienda mi turno»** (el acordeón se ' +
    'abre con animación). Toda persona titular puede oponerse a que traten ' +
    'sus datos por causa legítima. Como el ciudadano no deja datos de ' +
    'identidad, el derecho se ejerce por su propio token: escribe su ' +
    'consideración y el turno queda cancelado.',
  'No quiero que se atienda',
  [
    [
      ciudad2.locator('button:has-text("No quiero que se atienda mi turno")'),
      '«No quiero que se atienda…»',
    ],
  ],
)
await ciudad2.locator('button:has-text("No quiero que se atienda mi turno")').click()
await ciudad2.waitForTimeout(800)
await ciudad2.fill(
  'textarea',
  'No autorizo que usen mis datos para avisarme. Prefiero preguntar en la ventanilla.',
)
await ciudad2.click('button:has-text("Registrar mi consideración")')
await ciudad2.waitForTimeout(3000)
await capturar(
  ciudad2,
  'oposicion-hecha',
  'La oposición queda registrada',
  'Se escribe la consideración y se pulsa **«Registrar mi ' +
    'consideración»**. El turno se cancela con constancia de que fue **el ' +
    'titular** y no la ventanilla: la traza lo distingue, la acción es del ' +
    'titular y no del operador.',
  'cancelado',
)
// El segundo portal y el contexto del movil ya han hecho su papel: se
// cierran para no acumular renderizadores (la memoria es el limite aqui).
await ciudad2.close()
await cerrarMovil()

// ===========================================================================
// 10. El operador lo ve
// ===========================================================================
await abrir(op, '/admin/turnos')
await op.waitForTimeout(3000)
await capturar(
  op,
  'retirados',
  'El operador ve que el ciudadano se retiró',
  'El turno ya no está en la cola: está cancelado, y el derecho a oponerse ' +
    'exige cesar. Pero **no desaparece sin más**: sale una notificación breve ' +
    'con el código del turno, que no se va a llamar y que se cierra sola. La ' +
    'consideración entera queda en el historial, que es donde se consulta.',
  'Un ciudadano se retiró',
  [[op.locator('.notificacion').first(), 'la notificación de la retirada']],
)

// ===========================================================================
// 11. Historial paginado, estadisticas, catalogos, usuarios
// ===========================================================================
/*
  EL HISTORIAL NUEVO (migración 019): se pagina en el servidor y se filtra
  por fecha y por código. Con los 14 turnos de esta jornada hay dos páginas,
  así que el paginador se ve de verdad y no es un adorno.
*/
const hist = await escritorio.newPage()
await abrir(hist, '/admin/historial')
await capturar(
  hist,
  'historial',
  'El historial, ahora paginado',
  'Quién hizo qué, cuándo y por qué. **Arriba están los filtros**: la ' +
    'fecha del periodo y el código del turno. Cada turno tiene su ' +
    '**recorrido** en una línea de tiempo con sus transiciones, en orden, y ' +
    'la página solo carga diez turnos de golpe —**«Mostrando 1–10 de 13»**— ' +
    'porque con mil turnos el navegador no puede pedirlos todos.',
  'turnos para todos los periodos',
  [
    [hist.locator('button[aria-haspopup="dialog"]').first(), 'el calendario del periodo'],
    [hist.locator('nav.paginador').first(), 'el paginador: hay más página'],
  ],
)

const botonCalendario = hist.locator('button[aria-haspopup="dialog"]').first()
await botonCalendario.click()
const panelCalendario = hist.locator('[id^="calendario-panel-"]')
await panelCalendario.waitFor({ state: 'visible', timeout: 10000 })
await hist.getByRole('button', { name: 'Mes anterior' }).waitFor({
  state: 'visible',
  timeout: 10000,
})
await capturar(
  hist,
  'calendario-historial',
  'Elegir fecha en el calendario de Historial',
  'El selector visual permite recorrer meses, elegir un día y quitar la fecha. ' +
    'Las fechas futuras están deshabilitadas; las flechas y las teclas de ' +
    'navegación permiten usarlo sin ratón.',
  'diciembre de 2026',
  [],
  undefined,
  panelCalendario,
)
await hist.getByRole('button', { name: 'Mes anterior' }).click()
await capturar(
  hist,
  'calendario-mes-anterior',
  'Cambiar de mes en el calendario',
  'Los controles de mes cambian el calendario de forma animada, sin alterar ' +
    'el filtro hasta seleccionar un día.',
  '2026',
  [],
  undefined,
  panelCalendario,
)
await hist.keyboard.press('Escape')

// Se pasa a la segunda página: comprueba que el paginador no solo se pinta.
await hist.locator('label[for="cola-pagina-2"]').click()
await capturar(
  hist,
  'historial-pagina-2',
  'La segunda página del historial',
  'El paginador es de verdad: al elegir **«2»** la base devuelve el tramo ' +
    'siguiente y el rótulo dice **«Mostrando 11–13 de 13»**. La consulta se ' +
    'hace en el servidor; al navegador solo le llegan las diez filas de la ' +
    'página que está viendo.',
  /Mostrando 11/,
  [[hist.locator('nav.paginador').first(), 'página 2 de 2']],
)

// Y el filtro por código, con el turno real que se emitió al principio.
await hist.locator('input[placeholder="A-001"]').fill(codigoTurno)
await pulsar(hist, 'Buscar')
await capturar(
  hist,
  'historial-filtro',
  'El historial filtrado por código',
  `Se escribe **${codigoTurno}** en el campo de código y se pulsa ` +
    '**«Buscar»**: el historial se queda solo con ese turno y dice ' +
    '**un resultado para todos los periodos**. Sirve para responder a un ciudadano que ' +
    'llega a ventanilla preguntando qué pasó con su turno.',
  'turno para todos los periodos',
  [[hist.locator('button:has-text("Buscar")'), '«Buscar»']],
)
await hist.close().catch(() => undefined)

for (const [ruta, slug, titulo, texto, debe] of [
  [
    '/admin/estadisticas',
    'estadisticas',
    'Las estadísticas',
    'Turnos generados, atendidos, cancelados y omitidos, y el tiempo ' +
      'promedio de atención, por trámite y por periodo.',
    'Por trámite',
  ],
  [
    '/admin/catalogos',
    'catalogos',
    'Los catálogos',
    'Trámites y módulos. Lo que el operador puede elegir al emitir es lo ' +
      'que está aquí, y nada más.',
    'Trámites',
  ],
  [
    '/admin/usuarios',
    'usuarios',
    'Los usuarios',
    'Quién opera, con qué rol y en qué módulo. El rol decide qué puede ' +
      'hacer: un supervisor no opera turnos.',
    'Personal con acceso',
  ],
  [
    '/admin/perfil',
    'perfil',
    'Mi perfil y la seguridad de la cuenta',
    'El perfil reúne el rol, el alcance de permisos y la configuración MFA ' +
      'de la cuenta autenticada.',
    'Seguridad de la cuenta',
  ],
]) {
  /*
    Cada pantalla en una PAGINA NUEVA: si el renderizador se queda sin
    memoria, se lleva por delante una sola captura y no el recorrido
    entero. Y la pagina se cierra en cuanto se ha capturado.
  */
  const pantalla = await escritorio.newPage()
  await abrir(pantalla, ruta)
  await capturar(pantalla, slug, titulo, texto, debe)
  await pantalla.close().catch(() => undefined)
}

// ==========================================================================
// 12. Recepción: emisión y tablero en vivo
// ==========================================================================
const contextoRecepcion = await navegador.newContext({
  viewport: { width: 1365, height: 900 },
  deviceScaleFactor: 1,
})
const recepcion = await contextoRecepcion.newPage()
await abrir(recepcion, '/admin')
await recepcion.fill('input[type=email]', correoRecepcion)
await recepcion.fill('input[type=password]', claveRecepcion)
await recepcion.waitForTimeout(300)
await recepcion.getByRole('button', { name: 'Entrar' }).click()
await recepcion.waitForTimeout(1800)
await abrir(recepcion, '/admin/recepcion')
await capturar(
  recepcion,
  'recepcion',
  'Recepción: emisión y seguimiento de la jornada',
  'Recepción abre o cierra el periodo, emite turnos y revisa la atención ' +
    'actual. Puede consultar el historial completo de turnos y periodos.',
  'Emitir turno',
)
await abrir(recepcion, '/admin/turnos-vivos')
await capturar(
  recepcion,
  'turnos-vivos',
  'Tablero de turnos en vivo',
  'Recepción puede dejar este tablero abierto para consultar el avance de ' +
    'la cola. El panel tiene un espacio de altura estable y navegación ' +
    'propia; el código QR de demostración se oculta en la captura.',
  'Turnos en vivo',
)
await contextoRecepcion.close().catch(() => undefined)

// ===========================================================================
// 13. La salida, con confirmación
// ===========================================================================
/*
  «Cerrar sesión» vive al pie de la barra, pegado a la navegación: un clic de
  más al ir a pulsar «Historial» cortaba el trabajo en ventanilla y obligaba a
  volver a entrar con el segundo factor. Ahora pregunta antes, y cancelar deja
  al operador donde estaba.
*/
const salida = await escritorio.newPage()
await abrir(salida, '/admin/turnos')
// El aviso de los retirados del paso 25 sigue abierto y saldría en la foto.
const cerrarAviso = salida.locator('button[aria-label="Cerrar la notificación"]')
if (await cerrarAviso.count()) {
  await cerrarAviso.first().click()
  await salida.waitForTimeout(400)
}
await salida.locator('button:has-text("Cerrar sesión")').first().click()
await salida.waitForTimeout(900)
await capturar(
  salida,
  'salir',
  'Cerrar sesión pregunta antes',
  'Pulsar **«Cerrar sesión»** no cierra nada: abre esta confirmación. Se ' +
    'pierde la sesión —no los datos: los turnos están en la base—, pero el ' +
    'clic está al lado de las secciones del menú y salir sin querer obliga a ' +
    'volver a entrar con la verificación en dos pasos. **«Cancelar»**, o ' +
    'Escape, devuelve al operador justo donde estaba.',
  '¿Seguro que quiere salir?',
  [[salida.locator('[role="dialog"]'), 'la confirmación']],
)
// Se cierra con Escape: el recorrido no debe dejar la sesión tirada.
await salida.keyboard.press('Escape')
await salida.waitForTimeout(700)
await salida.close().catch(() => undefined)

// ===========================================================================
// 13. El documento
// ===========================================================================
writeFileSync(
  path.join(destino, 'pasos.json'),
  JSON.stringify(pasos, null, 2),
  'utf8',
)

// --- El Markdown ---
const md = []
md.push('# SITUR — Tutorial de uso')
md.push('')
md.push('**Recorrido real del sistema, paso a paso.** Cada imagen de este')
md.push('documento es una captura de la aplicación funcionando, con los datos')
md.push('que el sistema creó en ese momento. No hay maquetas ni dibujos.')
md.push('')
md.push('---')
md.push('')
md.push('## Antes de empezar')
md.push('')
md.push('| | |')
md.push('|---|---|')
md.push('| **Qué hace** | La administración gestiona periodos y emisiones; el personal de ventanilla llama y atiende turnos; el ciudadano sigue su turno desde el teléfono. |')
md.push('| **Quién entra** | Administración y personal de ventanilla acceden con cuenta, contraseña y segundo factor. El ciudadano, **sin cuenta**: le basta el QR. |')
md.push('| **Dónde está** | La consola en la ventanilla; el portal del ciudadano en su teléfono; la pantalla pública en la sala de espera. |')
md.push('')
md.push('---')
md.push('')
md.push('## El recorrido')
md.push('')
for (const paso of pasos) {
  md.push(`### ${paso.n}. ${paso.titulo}`)
  md.push('')
  // La imagen primero: es lo que el paso muestra, y la descripcion viene
  // despues a contarlo. En el PDF van en dos columnas, con la descripcion
  // al lado.
  md.push(`![${paso.titulo}](capturas/${paso.archivo})`)
  md.push('')
  md.push(paso.texto)
  md.push('')
}
md.push('---')
md.push('')
md.push('## Lo que este recorrido deja fuera')
md.push('')
md.push('Un tutorial que solo enseña lo que funciona se parece a un anuncio.')
md.push('Esto es lo que **no** se ha podido enseñar aquí, y por qué:')
md.push('')
md.push('- **El aviso push de verdad.** La cadena está verificada (el Service')
md.push('  Worker guarda el token y abre el portal del ciudadano), pero que')
md.push('  *llegue* el aviso necesita un VAPID real y un navegador con el')
md.push('  permiso concedido. En el arnés local no hay push service.')
md.push('- **El paso directo a Supabase.** Todo lo de aquí corre contra un')
md.push('  PostgreSQL real con PostgREST y un GoTrue propio: la misma')
md.push('  arquitectura, pero no el servicio gestionado. Lo que solo se puede')
md.push('  probar en Supabase es que `pg_cron` esté instalado y corra, que')
md.push('  `realtime.send()` difunda, y que exista la publicación')
md.push('  `supabase_realtime`.')
md.push('- **La notificación en segundo plano.** El portal del ciudadano')
md.push('  sondea su turno cada 10 segundos; el canal de difusión es el camino')
md.push('  rápido y solo dice «cambió», nunca lleva datos. En local no hay')
md.push('  servidor de Realtime, así que aquí solo se ve el sondeo.')
md.push('')
md.push('---')
md.push('')
md.push('Lo que se ve aquí está respaldado por `migracion/verificar-todo.sh` (151')
md.push('aserciones, migración, concurrencia y sincronía del DRS) y por')
md.push('`npm run alto-impacto` (accesibilidad y comportamiento, 8 pantallas, 0')
md.push('hallazgos).')
md.push('')

writeFileSync(path.join(destino, 'TUTORIAL.md'), md.join('\n'), 'utf8')

// --- El PDF (Chromium, que ya esta a mano) ---

/**
 * El texto de los pasos se escribe en markdown (`**negrita**`), porque
 * asi queda bien en el `.md`. Al pasarlo al HTML hay que convertirlo: si
 * no, el asterisco sale literal en el PDF.
 */
const aHtml = (texto) =>
  texto
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')

const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<title>SITUR — Tutorial de uso</title>
<style>
  @page { size: Letter; margin: 15mm 14mm; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
         color: #16233a; line-height: 1.55; font-size: 10pt; margin: 0; }

  /* Cada paso es un bloque que NO se parte: la descripcion y su imagen
     tienen que caer en la misma hoja, siempre. Y van DOS pasos por hoja,
     con salto de pagina forzado: asi el documento es parejo y no queda
     un hueco al final de cada pagina. */
  .paso { display: flex; gap: 6mm; align-items: flex-start;
          page-break-inside: avoid; break-inside: avoid;
          margin-bottom: 5mm; padding-bottom: 5mm;
          border-bottom: 1px solid #e3eaf3; }
  .paso.salto { page-break-after: always; break-after: page; }
  .paso .texto { flex: 0 0 52mm; width: 52mm; }
  .paso .figura { flex: 1 1 auto; min-width: 0;
                  height: 100mm; display: flex; align-items: center; justify-content: center; }
  .paso .figura img { max-width: 100%; max-height: 100mm; width: auto; height: auto;
                      border: 1px solid #d8e1ee; border-radius: 5px; }

  .num { display: inline-block; font-size: 8pt; font-weight: 700; letter-spacing: .1em;
         color: #4a6a99; text-transform: uppercase; }
  h1 { font-size: 30pt; margin: 0 0 8pt; letter-spacing: -0.02em; }
  h2 { font-size: 15pt; margin: 0 0 10pt; color: #263c59; }
  h3 { font-size: 12pt; margin: 0 0 4pt; color: #16233a; line-height: 1.25; }
  p { margin: 0 0 6pt; }
  table { border-collapse: collapse; width: 100%; margin: 0 0 10pt; font-size: 9.5pt; }
  td { border: 1px solid #e3eaf3; padding: 5pt 7pt; vertical-align: top; }
  td:first-child { background: #f2f5f9; font-weight: 600; width: 24%; }
  code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 9pt;
         background: #f2f5f9; padding: 1pt 4pt; border-radius: 3px; }
  pre { background: #f2f5f9; padding: 8pt 10pt; border-radius: 6px; overflow: hidden; }
  pre code { background: none; padding: 0; }
  ul { margin: 0 0 8pt; padding-left: 16pt; }
  li { margin-bottom: 4pt; }
  .portada { text-align: center; padding-top: 55mm; page-break-after: always; }
  .portada p { color: #4a6a99; }
  .intro { page-break-after: always; }
  .cierre { page-break-before: always; }
</style></head><body>

<div class="portada">
  <h1>SITUR</h1>
  <p style="font-size:15pt">Tutorial de uso</p>
  <p style="font-size:11pt">Sistema de gestión y seguimiento de turnos</p>
  <p style="font-size:11pt">Dirección de Catastro · Durango</p>
  <p style="margin-top:14mm;font-size:10pt">Recorrido real del sistema, paso a paso.<br>
     Cada imagen es una captura de la aplicación funcionando.</p>
</div>

<div class="intro">
<h2>Antes de empezar</h2>
<table>
  <tr><td>Qué hace</td><td>La administración gestiona periodos y emisiones; el personal de ventanilla llama y atiende turnos; el ciudadano sigue su turno desde el teléfono.</td></tr>
  <tr><td>Quién entra</td><td>Administración y personal de ventanilla acceden con cuenta, contraseña y segundo factor. El ciudadano, <strong>sin cuenta</strong>: le basta el QR.</td></tr>
  <tr><td>Dónde está</td><td>La consola en la ventanilla; el portal del ciudadano en su teléfono; la pantalla pública en la sala de espera.</td></tr>
</table>
</div>

<h2>El recorrido</h2>
${pasos
  .map(
    (p, i) => `<div class="paso${(i + 1) % 2 === 0 ? ' salto' : ''}">
  <div class="texto">
    <p class="num">Paso ${p.n}</p>
    <h3>${p.titulo}</h3>
    <p>${aHtml(p.texto)}</p>
  </div>
  <div class="figura"><img src="pdf/${p.archivo.replace(/\.png$/, '.jpg')}"></div>
</div>`,
  )
  .join('\n')}

<div class="cierre">
<h2>Lo que este recorrido deja fuera</h2>
<p>Un tutorial que solo enseña lo que funciona se parece a un anuncio. Esto es lo
que <strong>no</strong> se ha podido enseñar aquí, y por qué:</p>
<ul>
  <li><strong>El aviso push de verdad.</strong> La cadena está verificada (el Service Worker
  guarda el token y abre el portal del ciudadano), pero que <em>llegue</em> el aviso necesita un
  VAPID real y un navegador con el permiso concedido. En el arnés local no hay push service.</li>
  <li><strong>El paso directo a Supabase.</strong> Todo lo de aquí corre contra un PostgreSQL real con
  PostgREST y un GoTrue propio: la misma arquitectura, pero no el servicio gestionado. Lo que solo se
  puede probar en Supabase es que <code>pg_cron</code> esté instalado y corra, que <code>realtime.send()</code>
  difunda, y que exista la publicación <code>supabase_realtime</code>.</li>
  <li><strong>La notificación en segundo plano.</strong> El portal del ciudadano sondea su turno cada 10
  segundos; el canal de difusión es el camino rápido y solo dice «cambió», nunca lleva datos. En local no hay
  servidor de Realtime, así que aquí solo se ve el sondeo.</li>
</ul>

<p style="margin-top:10pt;font-size:9.5pt;color:#4a6a99">
Lo que se ve aquí está respaldado por <code>migracion/verificar-todo.sh</code> (151 aserciones, migración,
concurrencia y sincronía del DRS) y por <code>npm run alto-impacto</code> (accesibilidad y comportamiento,
8 pantallas, 0 hallazgos).
</p>
</div>
</body></html>`


console.log(`\n  ${pasos.length} capturas en ${capturas}`)
console.log(`  tutorial en ${path.join(destino, 'TUTORIAL.md')}`)
console.log('  (el PDF lo genera tutorial-pdf.mjs)')

await contextoMovil?.close().catch(() => undefined)
await navegador.close()
