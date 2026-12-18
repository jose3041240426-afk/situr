#!/usr/bin/env node
/**
 * SITUR — Genera el manual PDF accesible desde la fuente Markdown y capturas.
 *
 *   node pruebas/tutorial-pdf.mjs [--fuente=docs/manual-usuario.md]
 *
 * Antes, genera las capturas actuales con `pruebas/tutorial.sh`. El PDF es
 * texto real etiquetado; las capturas se incrustan y llevan texto alternativo.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const proyecto = path.resolve(aqui, '..')
const documentos = path.join(proyecto, 'docs')
const arg = (nombre, predeterminado) =>
  process.argv.find((valor) => valor.startsWith(`--${nombre}=`))?.slice(nombre.length + 3) ??
  predeterminado

const fuente = path.resolve(arg('fuente', path.join(documentos, 'manual-usuario.md')))
const salida = path.resolve(arg('salida', path.join(documentos, 'manual-usuario.pdf')))
const htmlTemporal = path.join(documentos, `.manual-pdf-${process.pid}.html`)
const pdfTemporal = path.join(documentos, `.manual-pdf-${process.pid}-raw.pdf`)
const jsonTemporal = path.join(documentos, `.manual-pdf-${process.pid}.json`)
const pdfFinalTemporal = path.join(path.dirname(salida), `.manual-pdf-${process.pid}-final.pdf`)

if (!existsSync(fuente)) {
  console.error(`No existe la fuente editable: ${fuente}`)
  process.exit(2)
}

const markdown = readFileSync(fuente, 'utf8')
const imagenes = [...markdown.matchAll(/!\[([^\]]*)\]\(([^)]+\.png)\)/g)].map(
  ([, textoAlternativo, ruta]) => ({
    textoAlternativo: textoAlternativo.trim(),
    ruta,
    archivo: path.resolve(path.dirname(fuente), ruta),
  }),
)

const imagenesFaltantes = imagenes.filter(
  (imagen) => !imagen.textoAlternativo || !existsSync(imagen.archivo),
)
if (imagenesFaltantes.length) {
  console.error('Faltan capturas o descripciones alternativas:')
  for (const imagen of imagenesFaltantes) console.error(`  ${imagen.ruta}`)
  process.exit(2)
}

function rutaChromium() {
  for (const candidato of [
    process.env.CHROME_PATH,
    '/home/manuelg/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
  ].filter(Boolean)) {
    if (existsSync(candidato)) return candidato
  }
  return null
}

const chrome = rutaChromium()
if (!chrome) {
  console.error('No hay Chromium. Define CHROME_PATH.')
  process.exit(2)
}
try {
  execFileSync('qpdf', ['--version'], { stdio: 'ignore' })
} catch {
  console.error('Falta qpdf. Instálalo para completar la metadata accesible del PDF.')
  process.exit(2)
}

function escapar(texto) {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function enlaceSeguro(url) {
  return /^(https?:\/\/|mailto:|#)/i.test(url) ? url : '#'
}

function aHtml(texto) {
  let html = escapar(texto)
  html = html.replace(/`([^`]+)`/g, (_coincidencia, codigo) => `<code>${codigo}</code>`)
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_coincidencia, etiqueta, url) => {
    return `<a href="${enlaceSeguro(url)}">${etiqueta}</a>`
  })
  html = html.replace(/&lt;(https?:\/\/[^&]+|mailto:[^&]+)&gt;/g, (_todo, url) => {
    return `<a href="${url}">${url}</a>`
  })
  html = html.replace(/\*\*(.+?)\*\*/g, '<span class="texto-fuerte">$1</span>')
  html = html.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>')
  return html
}

function slug(titulo) {
  return titulo
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function esInicioBloque(linea) {
  return (
    !linea.trim() ||
    /^#{1,6}\s/.test(linea) ||
    /^```/.test(linea) ||
    /^!\[[^\]]*\]\(/.test(linea) ||
    /^\s*\|/.test(linea) ||
    /^\s*>/.test(linea) ||
    /^\s*(?:[-*+]\s|\d+\.\s)/.test(linea) ||
    /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(linea)
  )
}

function celdasTabla(linea) {
  return linea
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((celda) => celda.trim())
}

function convertirMarkdown(origen) {
  const lineas = origen.split(/\r?\n/)
  const html = []
  let indice = 0

  while (indice < lineas.length) {
    const linea = lineas[indice]
    if (!linea.trim()) {
      indice += 1
      continue
    }

    const cerca = linea.match(/^```\s*([\w-]*)\s*$/)
    if (cerca) {
      const codigo = []
      indice += 1
      while (indice < lineas.length && !/^```\s*$/.test(lineas[indice])) {
        codigo.push(lineas[indice])
        indice += 1
      }
      if (indice < lineas.length) indice += 1
      const idioma = cerca[1] ? ` class="language-${escapar(cerca[1])}"` : ''
      html.push(`<pre><code${idioma}>${escapar(codigo.join('\n'))}</code></pre>`)
      continue
    }

    const figura = linea.match(/^!\[([^\]]*)\]\(([^)]+\.png)\)$/)
    if (figura) {
      const alt = figura[1].trim()
      const ruta = figura[2]
      html.push(
        `<div class="captura"><img src="${escapar(ruta)}" alt="${escapar(alt)}">` +
          `<p class="pie-captura">${aHtml(alt)}</p></div>`,
      )
      indice += 1
      continue
    }

    if (/^\s*\|/.test(linea)) {
      const filas = []
      while (indice < lineas.length && /^\s*\|/.test(lineas[indice])) {
        const fila = celdasTabla(lineas[indice])
        if (!fila.every((celda) => /^:?-{3,}:?$/.test(celda))) filas.push(fila)
        indice += 1
      }
      if (filas.length) {
        const [encabezados, ...cuerpo] = filas
        html.push(
          `<table><thead><tr>${encabezados.map((celda) => `<th scope="col">${aHtml(celda)}</th>`).join('')}</tr></thead>` +
            `<tbody>${cuerpo
              .map(
                (fila) =>
                  `<tr>${fila
                    .map((celda, numero) =>
                      numero === 0
                        ? `<th scope="row">${aHtml(celda)}</th>`
                        : `<td>${aHtml(celda)}</td>`,
                    )
                    .join('')}</tr>`,
              )
              .join('')}</tbody></table>`,
        )
      }
      continue
    }

    const titulo = linea.match(/^(#{1,6})\s+(.+)$/)
    if (titulo) {
      const nivel = titulo[1].length
      const texto = titulo[2].trim()
      html.push(`<h${nivel} id="${slug(texto)}">${aHtml(texto)}</h${nivel}>`)
      indice += 1
      continue
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(linea)) {
      html.push('<hr>')
      indice += 1
      continue
    }

    if (/^\s*>/.test(linea)) {
      const cita = []
      while (indice < lineas.length && /^\s*>/.test(lineas[indice])) {
        cita.push(lineas[indice].replace(/^\s*>\s?/, '').trim())
        indice += 1
      }
      html.push(`<blockquote><p>${aHtml(cita.join(' '))}</p></blockquote>`)
      continue
    }

    const lista = linea.match(/^\s*([-*+]|\d+\.)\s+(.+)$/)
    if (lista) {
      const ordenada = /^\d/.test(lista[1])
      const etiqueta = ordenada ? 'ol' : 'ul'
      const elementos = []
      while (indice < lineas.length) {
        const elemento = lineas[indice].match(/^\s*([-*+]|\d+\.)\s+(.+)$/)
        if (!elemento || /^\d/.test(elemento[1]) !== ordenada) break
        elementos.push(`<li>${aHtml(elemento[2].trim())}</li>`)
        indice += 1
      }
      html.push(`<${etiqueta}>${elementos.join('')}</${etiqueta}>`)
      continue
    }

    const parrafo = []
    while (indice < lineas.length && !esInicioBloque(lineas[indice])) {
      parrafo.push(lineas[indice].trim())
      indice += 1
    }
    if (parrafo.length) html.push(`<p>${aHtml(parrafo.join(' '))}</p>`)
  }

  return html.join('\n')
}

const tituloDocumento = markdown.match(/^#\s+(.+)$/m)?.[1] ?? 'SITUR — Manual'
const contenido = convertirMarkdown(markdown)
const html = `<!doctype html>
<html lang="es-MX">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="author" content="Dirección de Catastro · Durango">
  <meta name="description" content="Manual de usuario y despliegue de SITUR, con capturas actuales y configuración Supabase/Vercel.">
  <title>${escapar(tituloDocumento)}</title>
  <style>
    @page { size: Letter; margin: 15mm 14mm 16mm; }
    * { box-sizing: border-box; }
    html { color-scheme: light; }
    body {
      color: #152b46;
      font: 10pt/1.48 Arial, 'Noto Sans', sans-serif;
      margin: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    main { width: 100%; }
    h1 { color: #102f55; font-size: 25pt; line-height: 1.12; margin: 0 0 8mm; }
    h2 { color: #153b68; font-size: 17pt; margin: 10mm 0 4mm; break-after: avoid; }
    h3 { color: #1d4777; font-size: 12pt; margin: 7mm 0 3mm; break-after: avoid; }
    h4, h5, h6 { color: #1d4777; margin: 5mm 0 2mm; break-after: avoid; }
    p { margin: 0 0 3mm; orphans: 3; widows: 3; }
    a { color: #075fc5; text-decoration: underline; overflow-wrap: anywhere; }
    .texto-fuerte { color: #102f55; font-weight: 700; }
    code {
      background: #eef3f8;
      border-radius: 2px;
      font: 0.9em/1.35 'DejaVu Sans Mono', monospace;
      padding: 0.5px 2px;
      overflow-wrap: anywhere;
    }
    pre {
      background: #f1f5f9;
      border: 1px solid #d6e0eb;
      border-radius: 4px;
      font: 8.5pt/1.35 'DejaVu Sans Mono', monospace;
      margin: 3mm 0 5mm;
      padding: 3mm;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      break-inside: avoid;
    }
    pre code { background: transparent; padding: 0; }
    ul, ol { margin: 1mm 0 4mm; padding-left: 7mm; }
    li { margin: 0 0 1.5mm; padding-left: 1mm; }
    blockquote {
      background: #f1f6fc;
      border-left: 3px solid #1670df;
      margin: 3mm 0 5mm;
      padding: 3mm 4mm;
      break-inside: avoid;
    }
    blockquote p:last-child { margin-bottom: 0; }
    .captura {
      margin: 4mm 0 7mm;
      text-align: center;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .captura img {
      display: block;
      height: auto;
      margin: 0 auto;
      max-height: 158mm;
      max-width: 100%;
      width: 100%;
      object-fit: contain;
      border: 1px solid #d6e0eb;
      border-radius: 3px;
    }
    .pie-captura { color: #415975; font-size: 8.5pt; margin: 1.5mm 0 0; text-align: left; }
    table {
      border-collapse: collapse;
      font-size: 8.8pt;
      margin: 2mm 0 5mm;
      width: 100%;
      break-inside: auto;
    }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border: 1px solid #cbd7e4; padding: 2mm; text-align: left; vertical-align: top; }
    thead th { background: #eaf1f8; color: #173d68; }
    tbody th { background: #f3f6fa; }
    hr { border: 0; border-top: 1px solid #d6e0eb; margin: 6mm 0; }
    @media print {
      h1, h2, h3, h4 { break-after: avoid; }
      img { page-break-inside: avoid; }
    }
  </style>
</head>
<body><main>${contenido}</main></body>
</html>`

writeFileSync(htmlTemporal, html, 'utf8')
mkdirSync(path.dirname(salida), { recursive: true })
let navegador
try {
  navegador = await chromium.launch({
    executablePath: chrome,
    args: ['--no-sandbox', '--disable-gpu', '--disable-extensions', '--disable-background-networking'],
  })
  const pagina = await navegador.newPage()
  await pagina.goto(pathToFileURL(htmlTemporal).href, { waitUntil: 'networkidle' })
  await pagina.evaluate(async () => {
    await Promise.all(
      [...document.images].map(async (imagen) => {
        if (!imagen.complete) {
          await new Promise((resolver) => {
            imagen.onload = resolver
            imagen.onerror = resolver
          })
        }
        if (imagen.naturalWidth === 0 || imagen.naturalHeight === 0) {
          throw new Error(`No se pudo cargar la imagen ${imagen.getAttribute('src')}`)
        }
        await imagen.decode()
      }),
    )
  })

  const imagenesCargadas = await pagina.locator('.captura img').count()
  if (imagenesCargadas !== imagenes.length) {
    throw new Error(`El HTML contiene ${imagenesCargadas} imágenes; se esperaban ${imagenes.length}.`)
  }

  await pagina.pdf({
    path: pdfTemporal,
    format: 'Letter',
    printBackground: true,
    preferCSSPageSize: true,
    tagged: true,
    outline: true,
    margin: { top: '15mm', bottom: '16mm', left: '14mm', right: '14mm' },
  })

  const datosQpdf = JSON.parse(
    execFileSync('qpdf', ['--json', pdfTemporal], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    }),
  )
  const objetos = datosQpdf.qpdf?.[1]
  const trailer = objetos?.trailer?.value
  const referenciaInfo = trailer?.['/Info']
  const info = referenciaInfo ? objetos[`obj:${referenciaInfo}`]?.value : null
  if (!info) throw new Error('No se encontró el diccionario de información PDF para añadir autor.')
  info['/Author'] = 'u:Dirección de Catastro · Durango'
  info['/Subject'] = 'u:Manual de usuario, operación y despliegue de SITUR'
  info['/Keywords'] = 'u:SITUR, manual de usuario, Supabase, Vercel, Docker'

  writeFileSync(jsonTemporal, JSON.stringify(datosQpdf))
  execFileSync(
    'qpdf',
    [`--update-from-json=${jsonTemporal}`, pdfTemporal, pdfFinalTemporal],
    { stdio: 'pipe' },
  )
  renameSync(pdfFinalTemporal, salida)
  await pagina.close()
  console.log(`Manual PDF: ${salida}`)
  console.log(`Fuente: ${fuente}; capturas incrustadas: ${imagenesCargadas}`)
} finally {
  if (navegador) await navegador.close().catch(() => undefined)
  for (const temporal of [htmlTemporal, pdfTemporal, jsonTemporal, pdfFinalTemporal]) {
    if (existsSync(temporal)) unlinkSync(temporal)
  }
}
