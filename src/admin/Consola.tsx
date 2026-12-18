import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertBanner } from '../components/ui/alert-banner'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { OtpInput, type OtpStatus } from '../components/ui/otp-input'
import BotonChispa from '../components/BotonChispa'
import BotonEmitir from '../components/BotonEmitir'
import BotonRepartir from '../components/BotonRepartir'
import Selector from '../components/Selector'
import NotificacionLote from '../components/NotificacionLote'
import NotificacionRetirados from '../components/NotificacionRetirados'
import Paginador from '../components/Paginador'
import CodigoQR from '../components/CodigoQR'
import {
  Aviso,
  Campo,
  Chip,
  ChipEstado,
  EsqueletoTabla,
  Modal,
  Vacio,
} from '../components/ui'
import {
  asignarUsuarioVentanilla,
  listarUsuariosParaAsignacion,
  type UsuarioParaAsignacion,
} from '../lib/rpc'
import {
  ErrorSitur,
  abrirPeriodo,
  cancelarTurno,
  configurarTramitesVentanilla,
  crearVentanilla,
  eliminarVentanilla,
  tramitesPermitidosModulo,
  cerrarPeriodo,
  formatearFecha,
  formatearFechaHora,
  formatearSoloHora,
  finalizarTurno,
  generarTurno,
  generarTurnosMasivos,
  programarAvisoSiguiente,
  cancelarAvisoSiguiente,
  opcionesAviso,
  maximoEnAtencion,
  iniciarAtencion,
  tokenDeTurno,
  listarCola,
  listarModulos,
  obtenerPeriodoAbierto,
  listarTramites,
  listarCifrasDelPeriodo,
  listarTurnosActuales,
  listarTurnosRetirados,
  marcarTurnoReclamado,
  omitirTurno,
  repetirLlamada,
} from '../lib/rpc'
import type {
  CifrasPeriodo,
  FilaActual,
  FilaCola,
  FilaRetirado,
  LoteTurnos,
  Modulo,
  PeriodoOperativo,
  RespuestaProgramarAviso,
  Tramite,
} from '../lib/tipos'
import { useAuth } from '../lib/auth'
import { supabase } from '../lib/supabase'

/**
 * SITUR — Consola del operador.
 *
 * Es la pantalla donde se trabaja en ventanilla. El orden de las acciones
 * sigue el recorrido del turno (DRS Figura 13):
 *
 *   periodo abierto → emitir turno → llamar → atender → finalizar
 *
 * Cada botón llama a una RPC y **nunca** cambia el estado en el navegador:
 * lo que la pantalla muestra es lo que la base respondió (RF-008, RN-011).
 */
function nombreVentanilla(codigo: string | null | undefined): string {
  if (!codigo) return 'la ventanilla'
  const coincidencia = codigo.match(/^V(\d+)$/i)
  return coincidencia ? `Ventanilla ${coincidencia[1]}` : codigo
}

type AccionMfaVentanilla =
  | { tipo: 'crear' }
  | { tipo: 'eliminar'; moduloId: string; codigo: string }

export default function Consola() {
  /*
    Sin `operador` en el desestructurado: no se usa aquí (el nombre del
    operador lo pinta `Disposicion`, en la barra lateral). Con él, `tsc -b`
    fallaba con TS6133 (`noUnusedLocals`) y `npm run build` no llegaba a
    compilar, lo que a su vez paraba `pruebas/tutorial.sh` en su paso 3.
  */
  const { sesion, puedeOperar, esAdministrador, mfaPendiente, verificarMfa } = useAuth()
  const navegar = useNavigate()
  const reducirMovimiento = useReducedMotion()

  const [periodoAbierto, setPeriodoAbierto] = useState<PeriodoOperativo | null>(null)
  /*
   * Bandera propia del periodo, separada de `cargando`.
   *
   * El periodo ya no viaja en el bloque grande: llega antes. Si se atara a
   * `cargando`, el chip seguiría en esqueleto esperando a las otras seis
   * consultas y se perdería la mejora.
   */
  const [periodoListo, setPeriodoListo] = useState(false)
  const [cola, setCola] = useState<FilaCola[]>([])
  /** Turnos que el titular retiró oponiéndose (RF-033). */
  const [retirados, setRetirados] = useState<FilaRetirado[]>([])
  /**
   * Si el operador ya cerró el aviso de los retirados.
   *
   * La lista se refresca cada 15 s y el array cambia de identidad en cada
   * vuelta, así que el reinicio se hace comparando los identificadores: si
   * aparece un retirado nuevo, el aviso vuelve a salir; si es el mismo, no.
   */
  const [retiradosVistos, setRetiradosVistos] = useState(false)
  const claveRetirados = retirados.map((r) => r.turno_id).join(',')
  useEffect(() => {
    setRetiradosVistos(false)
  }, [claveRetirados])
  /** Las cifras del dia, para la fila de tarjetas (RF-022). */
  const [cifras, setCifras] = useState<CifrasPeriodo | null>(null)
  const [actuales, setActuales] = useState<FilaActual[]>([])
  /**
   * Tope de turnos abiertos a la vez (migración 010).
   *
   * Físicamente un operador tiene UNA ventanilla: un turno SERVING es alguien
   * sentado delante y los CALLED son ciudadanos caminando hacia ella. Sin
   * tope, llamar varias veces sin cerrar los anteriores hace crecer el panel
   * «En atención ahora» hasta empujar «Llamar» fuera de la pantalla.
   *
   * Se lee de `configuracion` (3 por defecto): es una política de la
   * dependencia, no una preferencia del operador.
   */
  const [maximoAtencion, setMaximoAtencion] = useState(3)

  /*
   * ¿Se alcanzó el tope de turnos abiertos? (migración 010)
   *
   * `actuales` son justo los CALLED + SERVING del operador, que es lo que
   * cuenta el límite. Cuando se llega, «Llamar» se deshabilita y se explica
   * por qué: dejar que el servidor rechace la llamada daría un error sin
   * contexto («límite excedido») cuando el operador solo quería llamar al
   * siguiente.
   */
  const topeAtencion = actuales.length >= maximoAtencion

  const [tramites, setTramites] = useState<Tramite[]>([])
  const [modulos, setModulos] = useState<Modulo[]>([])
  const [modalConfigTramites, setModalConfigTramites] = useState(false)
  const [configModuloId, setConfigModuloId] = useState('')
  const [configTramiteIds, setConfigTramiteIds] = useState<string[]>([])
  const [configPasoLista, setConfigPasoLista] = useState(true)
  /**
   * Qué se hace con las ventanillas en ese momento.
   *
   * «configurar» es el recorrido de siempre (elegir ventanilla → trámites);
   * «crear» y «eliminar» son las otras dos opciones del mismo selector. El
   * selector solo se ofrece a administradores: crear y eliminar son
   * operaciones de catálogo y la RLS (`p_admin`) las rechazaría a cualquier
   * otro rol — un botón que no puede funcionar no es una opción, es una
   * trampa.
   */
  const [accionVentanilla, setAccionVentanilla] = useState<'configurar' | 'crear' | 'eliminar'>('configurar')
  const [nuevaVentanilla, setNuevaVentanilla] = useState('')
  const [guardandoVentanilla, setGuardandoVentanilla] = useState(false)
  /** La ventanilla cuyo botón de borrado está en modo «¿de verdad?». */
  const [eliminandoId, setEliminandoId] = useState<string | null>(null)
  const [accionMfaVentanilla, setAccionMfaVentanilla] = useState<AccionMfaVentanilla | null>(null)
  const [verificandoMfaVentanilla, setVerificandoMfaVentanilla] = useState(false)
  const [estadoMfaVentanilla, setEstadoMfaVentanilla] = useState<OtpStatus>('idle')
  const [errorMfaVentanilla, setErrorMfaVentanilla] = useState<string | null>(null)
  const [modalAsignarUsuario, setModalAsignarUsuario] = useState(false)
  const [usuariosAsignacion, setUsuariosAsignacion] = useState<UsuarioParaAsignacion[]>([])
  const [cargandoUsuarios, setCargandoUsuarios] = useState(false)
  const [asignandoUsuario, setAsignandoUsuario] = useState(false)

  const [aviso, setAviso] = useState<{ tono: 'ok' | 'alerta' | 'peligro'; texto: string } | null>(null)
  const [cargando, setCargando] = useState(true)
  const [ocupado, setOcupado] = useState(false)
  /**
   * Cuándo se leyó la cola por última vez (Nielsen H1: visibilidad del
   * estado del sistema). Sin esto, si la red se cae el operador sigue
   * viendo una cola vieja y no lo sabe: llama a un turno que ya no está.
   */
  const [actualizado, setActualizado] = useState<Date | null>(null)

  // Emisión
  const [tramiteId, setTramiteId] = useState('')
  const [emitido, setEmitido] = useState<{ codigo: string; token: string } | null>(null)

  // Emisión masiva (migración 009). Un renglón por trámite con su cantidad.
  // Oculto visualmente: el radiogroup no se muestra, pero el estado se mantiene.
  const [modoMasivo, _setModoMasivo] = useState(false)
  const [lotes, setLotes] = useState<LoteTurnos[]>([])
  /** Qué se emitió en el último lote, para poder imprimir o dictar los folios. */
  const [loteEmitido, setLoteEmitido] = useState<
    { total: number; turnos: Array<{ codigo: string; tramite: string }> } | null
  >(null)

  // Aviso programado al siguiente (migración 009).
const [minutosAviso, setMinutosAviso] = useState<number[]>([])
  const [modalMotivo, setModalMotivo] = useState<
    { turno: FilaActual; accion: 'omitir' | 'cancelar' } | null
  >(null)
  /** Turno en atención al que el operador quiere avisar (P13). */
  const [avisando, setAvisando] = useState<FilaActual | null>(null)
  /*
   * ¿Ya se sabe el estado del periodo?
   *
   * Mientras `cargando` es true, `periodoAbierto` vale `null` —que significa
   * «no hay periodo abierto», no «todavía no lo sé»—. Sin esta bandera, al
   * entrar se pintaba «Cerrado» y el botón verde «Abrir periodo de hoy», y un
   * instante después saltaba a «Abierto» y «Cerrar periodo». El operador veía
   * un cambio de estado que nunca ocurrió.
   *
   * La distinción importa: `null` es un DATO (no hay periodo), no un
   * «cargando».
   */
  /*
   * El esqueleto se mantiene hasta que TODO está listo: el periodo y las
   * consultas de la consola.
   *
   * Antes solo miraba `periodoListo`. Como esa consulta es la más rápida,
   * podía terminar antes que las demás y la barra pintaba su contenido real
   * con la cola todavía cargando: la pantalla seguía «a medio hacer» justo el
   * instante en que el operador estaba mirando. Esperando a las dos, el
   * esqueleto cubre el total y desaparece de una vez.
   */
  const estadoPeriodoListo = periodoListo && !cargando
  /** Confirmación del cierre de periodo (Nielsen H5: acción destructiva). */
  const [confirmandoCierre, setConfirmandoCierre] = useState(false)
  /** Un turno en espera que el operador quiere cancelar (trámite equivocado). */
  const [cancelando, setCancelando] = useState<FilaCola | null>(null)

  /*
   * La cola se muestra por páginas de 10.
   *
   * Un día normal deja decenas de turnos en espera, y la tabla entera
   * empujaba hacia abajo las confirmaciones y los avisos. 10 es el tramo que
   * cabe en una pantalla de ventanilla sin desplazarse.
   */
  const POR_PAGINA = 10
  const [paginaCola, setPaginaCola] = useState(1)

  /*
   * Turno cuyo QR se está mostrando, con su token ya resuelto. Se guarda el
   * código para el encabezado y el token para pintar el código.
   */
  const [qrTurno, setQrTurno] = useState<{ codigo: string; token: string } | null>(null)

  /** Confirma que el enlace se copió, durante unos segundos. */
  const [copiadoQr, setCopiadoQr] = useState(false)

  /*
   * Filtro por trámite de la cola. Cadena vacía = todos.
   *
   * Existe porque el operador en ventanilla solo puede atender ciertos
   * trámites (los de su módulo), y con 40 turnos mezclados tiene que buscar a
   * ojo cuál es el suyo. Filtrando, la primera fila ya es un candidato real.
   */
  const [filtroTramite, setFiltroTramite] = useState('')

  const urlQr = qrTurno ? `${window.location.origin}/turno/${qrTurno.token}` : ''

  /*
   * El tramo visible. Si la cola se acorta (se atendieron turnos) y la página
   * actual se queda vacía, se retrocede a la última que existe: sin esto, el
   * operador vería una tabla en blanco sin saber por qué.
   */
  /*
   * La cola filtrada. Se filtra ANTES de paginar para que las páginas
   * correspondan a lo que se está viendo, no al total.
   */
  const colaFiltrada = filtroTramite
    ? cola.filter((f) => f.clave_tramite === filtroTramite)
    : cola

  /*
   * Los trámites que de verdad tienen turnos esperando, con cuántos. Se
   * calcula sobre la cola completa y no sobre lo filtrado: así el operador ve
   * de un golpe dónde hay trabajo y cuánto.
   */
  const tramitesEnCola = useMemo(() => {
    const mapa = new Map<string, { clave: string; denominacion: string; n: number }>()
    for (const f of cola) {
      const previo = mapa.get(f.clave_tramite)
      if (previo) previo.n += 1
      else
        mapa.set(f.clave_tramite, {
          clave: f.clave_tramite,
          denominacion: f.denominacion_tramite,
          n: 1,
        })
    }
    return [...mapa.values()].sort((a, b) => b.n - a.n || a.clave.localeCompare(b.clave))
  }, [cola])

  const paginasCola = Math.max(1, Math.ceil(colaFiltrada.length / POR_PAGINA))
  const paginaActual = Math.min(paginaCola, paginasCola)
  const colaPagina = colaFiltrada.slice(
    (paginaActual - 1) * POR_PAGINA,
    paginaActual * POR_PAGINA,
  )

  /*
   * Dirección del último cambio de página, para que el barrido de la tabla
   * vaya hacia donde se movió el operador.
   *
   * Sin esto la animación siempre entraría por el mismo lado, y pasar de la
   * página 3 a la 2 se sentiría como avanzar. Se guarda la página anterior en
   * una ref y se compara al cambiar.
   */
  /**
   * Candado del refresco periódico.
   *
   * Con la base lenta, una vuelta de `cargar()` puede tardar más que los 15 s
   * del intervalo y encadenarse con la siguiente: siete consultas encima de
   * otras siete, y el panel sin terminar de pintar nunca. Con esto, si hay una
   * vuelta en curso, la siguiente se salta: el dato llegará igual.
   */
  const refrescoEnCurso = useRef(false)
  const paginaAnterior = useRef(paginaActual)
  const scrollRef = useRef<HTMLDivElement>(null)
  const direccion = paginaActual > paginaAnterior.current ? 'derecha' : 'izquierda'
  useEffect(() => {
    paginaAnterior.current = paginaActual
  }, [paginaActual])

  const hoy = useMemo(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate(),
    ).padStart(2, '0')}`
  }, [])

  /*
   * El periodo se carga en su PROPIA petición, aparte del bloque grande.
   *
   * Antes iba dentro del `Promise.all` con las otras seis consultas, así que
   * el estado del periodo —y con él su botón— esperaba a la más lenta: medio
   * segundo en local. Estando fuera, aparece en cuanto llega su consulta, que
   * es la más ligera de todas.
   */
  const cargar = useCallback(async () => {
    try {
      /*
       * El periodo se pide SUELTO, no dentro del `Promise.all`.
       *
       * Se lanza aquí pero se pinta con su propio `.then`, así que el chip y
       * el botón aparecen en cuanto llega esa consulta —la más ligera— sin
       * esperar a las otras seis. Una sola petición: antes se pedía dos veces
       * (una por el efecto y otra por este bloque).
       */
      obtenerPeriodoAbierto()
        .then((p) => {
          setPeriodoAbierto(p)
          setPeriodoListo(true)
          return p
        })
        .catch(() => {
          /* Si falla, el chip se queda en esqueleto: pintar «Cerrado» por un
             error de red ofrecería abrir un periodo que ya está abierto. */
          return null
        })

      const [c, a, ts, ms, rt, cf] = await Promise.all([
        listarCola(),
        listarTurnosActuales(),
        listarTramites(),
        listarModulos(),
        listarTurnosRetirados(),
        listarCifrasDelPeriodo(),
      ])
      setCola(c)
      setActuales(a)
      setRetirados(rt)
      setCifras(cf)
      setTramites(ts)
      setModulos(ms)
      setActualizado(new Date())
      if (!tramiteId && ts.length > 0) setTramiteId(ts[0].id)

      /*
       * El tope de turnos abiertos (migración 010). Si falla, se queda en 3:
       * la consola nunca debe quedarse sin límite por un error de red, y 3 es
       * el valor por defecto de la dependencia.
       */
      try {
        setMaximoAtencion(await maximoEnAtencion())
      } catch {
        setMaximoAtencion(3)
      }
    } catch (e) {
      setAviso({
        tono: 'peligro',
        texto: e instanceof ErrorSitur ? e.message : 'No se pudo cargar la consola.',
      })
    } finally {
      setCargando(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    void cargar()
  }, [cargar])

  // Opciones de aviso (5, 10, 15). Las decide la dependencia en `configuracion`,
  // así que no se codifican aquí: si cambian en la base, la consola cambia sola.
  useEffect(() => {
    opcionesAviso()
      .then((m) => setMinutosAviso(m))
      .catch(() => setMinutosAviso([5, 10, 15]))
  }, [])

  /*
   * Refresco periódico: la base es la autoridad y el panel refleja lo que hay,
   * sin depender de que llegue un evento.
   *
   * Con la pestaña OCULTA no se pregunta. El navegador de la ventanilla se
   * queda abierto toda la mañana y muchas veces detrás de otras ventanas;
   * siete consultas cada 15 segundos a una pestaña que nadie mira son
   * PostgREST, base y batería del portátil para nada. Al volver a la pestaña
   * se refresca de inmediato, así que no se pierde ningún cambio.
   *
   * El candado evita que dos vueltas se solapen (ver `refrescoEnCurso`).
   */
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (refrescoEnCurso.current) return
      refrescoEnCurso.current = true
      void cargar().finally(() => {
        refrescoEnCurso.current = false
      })
    }, 15000)

    const alVolver = () => {
      if (document.visibilityState === 'visible') void cargar()
    }
    document.addEventListener('visibilitychange', alVolver)

    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', alVolver)
    }
  }, [cargar])

  // Se suscribe a los cambios de `turnos`; el evento solo avisa de que algo
  // cambió: el panel vuelve a leer las vistas (no se transportan datos).
  useEffect(() => {
    const canal = supabase.channel(`situr-consola-${Math.random().toString(36).slice(2)}`)
    canal
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'turnos' },
        () => void cargar(),
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(canal)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cargar])

  useEffect(() => {
    if (!aviso) return
    const t = window.setTimeout(() => setAviso(null), 4000)
    return () => window.clearTimeout(t)
  }, [aviso])

  // ------------------------------------------------------------------ acciones

  /**
   * Ejecuta una operación y avisa del resultado.
   *
   * Devuelve `true` si salió bien y `false` si falló. Cuando la operación
   * devuelve datos de interés (los turnos a los que se programó un aviso,
   * por ejemplo), van también en la segunda parte: hay casos en los que el
   * aviso se pide después, turno por turno.
   */
  async function ejecutar(fn: () => Promise<unknown>, exito: string) {
    setOcupado(true)
    setAviso(null)
    try {
      const resultado = await fn()
      setAviso({ tono: 'ok', texto: exito })
      await cargar()
      return { ok: true, resultado }
    } catch (e) {
      setAviso({
        tono: 'peligro',
        texto: e instanceof ErrorSitur ? e.message : 'La operación no se pudo completar.',
      })
      return { ok: false, resultado: undefined }
    } finally {
      setOcupado(false)
    }
  }

  /**
   * Marca el papel de un turno como entregado (migración 020).
   *
   * La casilla está detrás del código, en la cola de espera: se pulsa una vez
   * y el número se queda azul. No se deshace a propósito —nadie registra si
   * el papel vuelve al montón— y la base es idempotente, así que un doble
   * clic accidental no cambia nada.
   *
   * Se pinta la fila antes de la recarga para que el gesto tenga respuesta
   * inmediata; la recarga de `ejecutar()` confirma el dato real.
   */
  async function marcarReclamado(f: FilaCola) {
    await ejecutar(
      async () => {
        await marcarTurnoReclamado(f.turno_id)
        setCola((actual) =>
          actual.map((x) =>
            x.turno_id === f.turno_id
              ? { ...x, reclamado_en: new Date().toISOString() }
              : x,
          ),
        )
      },
      `${f.codigo_turno}: el turno ya tiene dueño.`,
    )
  }

  function abrirModalConfig() {
    setConfigModuloId('')
    setConfigTramiteIds([])
    setConfigPasoLista(true)
    setAccionVentanilla('configurar')
    setNuevaVentanilla('')
    setEliminandoId(null)
    setAccionMfaVentanilla(null)
    setErrorMfaVentanilla(null)
    setEstadoMfaVentanilla('idle')
    setModalConfigTramites(true)
  }

  /**
   * El código que le toca a la ventanilla nueva: el siguiente número libre.
   *
   * Se calcula con TODOS los módulos, incluidos los eliminados. Si se
   * reutilizara el código de una ventanilla que ya existió, `uq_modulos_codigo`
   * rechazaría el alta y el mensaje de Postgres no diría nada útil.
   */
  const siguienteCodigo = useMemo(() => {
    const numeros = modulos
      .map((m) => Number(m.codigo.match(/^V(\d+)$/i)?.[1] ?? 0))
      .filter((n) => Number.isFinite(n))
    return `V${(numeros.length ? Math.max(...numeros) : 0) + 1}`
  }, [modulos])

  function solicitarMfaVentanilla(accion: AccionMfaVentanilla) {
    if (accion.tipo === 'crear' && !nuevaVentanilla.trim()) {
      setAviso({ tono: 'peligro', texto: 'Escribe el nombre de la ventanilla.' })
      return
    }
    setErrorMfaVentanilla(null)
    setEstadoMfaVentanilla('idle')
    setAccionMfaVentanilla(accion)
  }

  function cancelarMfaVentanilla() {
    setAccionMfaVentanilla(null)
    setErrorMfaVentanilla(null)
    setEstadoMfaVentanilla('idle')
  }

  async function confirmarMfaVentanilla(codigo: string) {
    const accion = accionMfaVentanilla
    if (!accion || verificandoMfaVentanilla) return

    setVerificandoMfaVentanilla(true)
    setErrorMfaVentanilla(null)
    try {
      if (mfaPendiente) {
        throw new Error('Configura la verificación en dos pasos desde tu perfil antes de continuar.')
      }

      const { data: factores, error } = await supabase.auth.mfa.listFactors()
      if (error) throw new Error('No se pudo consultar el factor de verificación.')
      const factor = factores.totp.find((f) => f.status === 'verified')
      if (!factor) {
        throw new Error('No hay un factor MFA activo. Configúralo desde tu perfil antes de continuar.')
      }

      await verificarMfa(factor.id, codigo)
      setEstadoMfaVentanilla('success')
      if (accion.tipo === 'crear') {
        await manejarCrearVentanilla()
      } else {
        await manejarEliminarVentanilla(accion.moduloId)
      }
      setAccionMfaVentanilla(null)
    } catch (e) {
      setEstadoMfaVentanilla('error')
      setErrorMfaVentanilla(e instanceof Error ? e.message : 'No se pudo verificar el código.')
    } finally {
      setVerificandoMfaVentanilla(false)
    }
  }

  async function manejarCrearVentanilla() {
    const nombre = nuevaVentanilla.trim()
    if (!nombre) {
      setAviso({ tono: 'peligro', texto: 'Escribe el nombre de la ventanilla.' })
      return
    }
    setGuardandoVentanilla(true)
    try {
      await crearVentanilla(siguienteCodigo, nombre)
      setNuevaVentanilla('')
      setAccionVentanilla('configurar')
      setAviso({ tono: 'ok', texto: 'Ventanilla creada.' })
      await cargar()
    } catch (e) {
      setAviso({
        tono: 'peligro',
        texto: e instanceof ErrorSitur ? e.message : 'No se pudo crear la ventanilla.',
      })
    } finally {
      setGuardandoVentanilla(false)
    }
  }

  /**
   * Eliminar pedida por la lista: el botón primero pasa a preguntar
   * «¿de verdad?» (sin `confirm()` del navegador, como el resto del panel) y
   * solo la segunda pulsación ejecuta.
   */
  async function manejarEliminarVentanilla(moduloId: string) {
    setGuardandoVentanilla(true)
    try {
      await eliminarVentanilla(moduloId)
      setEliminandoId(null)
      setAviso({ tono: 'ok', texto: 'Ventanilla eliminada.' })
      await cargar()
    } catch (e) {
      setEliminandoId(null)
      setAviso({
        tono: 'peligro',
        texto: e instanceof ErrorSitur ? e.message : 'No se pudo eliminar la ventanilla.',
      })
    } finally {
      setGuardandoVentanilla(false)
    }
  }

  async function seleccionarModuloConfig(moduloId: string) {
    setConfigModuloId(moduloId)
    setConfigPasoLista(false)
    try {
      const ids = await tramitesPermitidosModulo(moduloId)
      setConfigTramiteIds(ids ?? [])
    } catch {
      setConfigTramiteIds([])
    }
  }

  async function guardarConfigTramites() {
    if (!configModuloId) return
    try {
      await configurarTramitesVentanilla(configModuloId, configTramiteIds)
      setModalConfigTramites(false)
      setConfigPasoLista(true)
    } catch (e) {
      console.error(e)
    }
  }

  async function abrirModalAsignarUsuario() {
    setModalAsignarUsuario(true)
    setCargandoUsuarios(true)
    try {
      const usuarios = await listarUsuariosParaAsignacion()
      setUsuariosAsignacion(usuarios)
    } catch (e) {
      console.error(e)
      setUsuariosAsignacion([])
    } finally {
      setCargandoUsuarios(false)
    }
  }

  async function asignarUsuario(usuarioId: string) {
    setAsignandoUsuario(true)
    try {
      await asignarUsuarioVentanilla(usuarioId, configModuloId)
      setModalAsignarUsuario(false)
      setAviso({ tono: 'ok', texto: 'Usuario asignado a la ventanilla.' })
    } catch (e) {
      console.error(e)
      setAviso({ tono: 'peligro', texto: e instanceof ErrorSitur ? e.message : 'No se pudo asignar.' })
    } finally {
      setAsignandoUsuario(false)
    }
  }

  async function desasignarUsuario(usuarioId: string) {
    setAsignandoUsuario(true)
    try {
      await asignarUsuarioVentanilla(usuarioId, null)
      setModalAsignarUsuario(false)
      setAviso({ tono: 'ok', texto: 'Usuario desasignado de la ventanilla.' })
    } catch (e) {
      console.error(e)
      setAviso({ tono: 'peligro', texto: e instanceof ErrorSitur ? e.message : 'No se pudo desasignar.' })
    } finally {
      setAsignandoUsuario(false)
    }
  }

  /**
   *
   * Es lo que le faltaba al operador: se podía programar un aviso, pero
   * no se podía quitar. Con el aviso puesto, programar un aviso nuevo
   * daba error y el operador quedaba sin salida.
   */
  async function cancelarAviso(f: FilaCola) {
    await ejecutar(
      async () => {
        await cancelarAvisoSiguiente(f.turno_id)
        setCola((actual) =>
          actual.map((x) =>
            x.turno_id === f.turno_id
              ? { ...x, aviso_programado_en: null, tiene_aviso_programado: false }
              : x,
          ),
        )
      },
      `${f.codigo_turno}: aviso programado cancelado.`,
    )
  }

  async function abrir() {
    await ejecutar(() => abrirPeriodo(hoy), `Periodo ${hoy} abierto.`)
  }

  async function cerrar() {
    if (!periodoAbierto) return
    await ejecutar(
      () => cerrarPeriodo(periodoAbierto.id),
      `Periodo ${formatearFecha(periodoAbierto.clave)} cerrado. Los turnos en espera se omitieron.`,
    )
  }

  async function emitir() {
    if (!tramiteId) return
    setOcupado(true)
    setAviso(null)
    try {
      const r = await generarTurno(tramiteId)
      setEmitido({ codigo: r.codigo_turno, token: r.token_publico })
      await cargar()
    } catch (e) {
      setAviso({
        tono: 'peligro',
        texto: e instanceof ErrorSitur ? e.message : 'No se pudo emitir el turno.',
      })
    } finally {
      setOcupado(false)
    }
  }

  /**
   * Emite un lote de turnos (migración 009).
   *
   * Se envía solo lo que el operador llenó: los renglones con cantidad 0 no
   * viajan. La base es atómica, así que un error aquí deja la cola intacta.
   */
  async function emitirMasivo() {
    const pedido = lotes.filter((l) => l.cantidad > 0)
    if (pedido.length === 0) return

    setOcupado(true)
    setAviso(null)
    try {
      const r = await generarTurnosMasivos(pedido)
      setLoteEmitido({
        total: r.total,
        turnos: r.turnos.map((t) => ({ codigo: t.codigo, tramite: t.tramite })),
      })
      setLotes([])
      await cargar()
    } catch (e) {
      setAviso({
        tono: 'peligro',
        texto: e instanceof ErrorSitur ? e.message : 'No se pudo emitir el lote.',
      })
    } finally {
      setOcupado(false)
    }
  }

  /**
   * Pide que se avise a un turno AHORA, sin esperar al cron.
   *
   * El aviso no espera a la base: la base lo dispara cada minuto, y un
   * minuto es demasiado para alguien que está en la ventanilla sin saber
   * si le toca. Se pide desde aquí, con el token del operador.
   *
   * Se llama en las tres situaciones en las que el ciudadano necesita saber
   * algo ya:
   *
   *   · se llama a un turno nuevo;
   *   · se repite la llamada a uno que ya estaba llamado;
   *   · se programa el aviso de los que siguen en la cola, para que no
   *     esperen a que se llame al siguiente.
   *
   * Antes el aviso se mandaba solo en la primera, y el turno repetido se
   * quedaba esperando al cron: el aviso se turnaba, y quien no lo recibía
   * se enteraba un minuto después, o nunca.
   *
   * Si falla (sin red, sin suscripción, token caducado) no se interrumpe la
   * operación: el cron es el respaldo y volverá a intentarlo.
   */
  async function avisarTurnoAhora(turnoId: string | undefined): Promise<void> {
    if (!turnoId) return
    /*
      El aviso se manda con un token FRESCO: el de `sesion` puede tener una
      hora de antigüedad y el endpoint lo rechazaría con 401 sin que el
      operador se enterara (el `.catch` se traga el error). Se pide una
      sesión nueva aquí, que el cliente de Supabase renueva solo si hace
      falta; si ya no hay sesión, no se manda y el cron es el respaldo.
    */
    try {
      const { data: { session: sesionFresca } } = await supabase.auth.getSession()
      const tokenOperador = sesionFresca?.access_token ?? sesion?.access_token
      if (!tokenOperador) {
        console.info('[situr] no hay sesión para avisar; el cron lo intentará')
        return
      }
      await fetch(`/api/push?turno_id=${encodeURIComponent(turnoId)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOperador}` },
      }).then(async (res) => {
        if (!res.ok) {
          const texto = await res.text().catch(() => '')
          console.error('[situr] push al llamar falló:', res.status, texto)
        } else {
          const d = await res.json().catch(() => ({}))
          console.info('[situr] push al llamar:', d)
        }
      }).catch((e) => console.error('[situr] push al llamar (red):', e))
    } catch (e) {
      console.error('[situr] push al llamar (excepción):', e)
    }
  }

  async function conTurno(fn: () => Promise<unknown>, exito: string) {
    await ejecutar(fn, exito)
  }

  /**
   * Redirigir la llamada a un turno concreto de la cola (P10).
   *
   * Es lo que evita tener que omitir al que "no toca": omitir quema el turno
   * de ese ciudadano. Aquí los demás siguen intactos.
   */
  /**
   * Abre el QR de un turno de la cola.
   *
   * El token se pide en ese momento y no al cargar la cola: pedir un token
   * por cada fila visible serían diez consultas para algo que casi nunca se
   * usa. Aquí es una sola, y solo cuando el operador la pide.
   */
  async function abrirQr(f: FilaCola) {
    setOcupado(true)
    setAviso(null)
    try {
      const token = await tokenDeTurno(f.turno_id)
      setQrTurno({ codigo: f.codigo_turno, token })
    } catch (e) {
      setAviso({
        tono: 'peligro',
        texto: e instanceof ErrorSitur ? e.message : 'No se pudo obtener el código QR.',
      })
    } finally {
      setOcupado(false)
    }
  }

  /**
   * Copia el enlace del turno al portapapeles.
   *
   * `navigator.clipboard` solo existe en contextos seguros (HTTPS o
   * localhost). En una ventanilla servida por HTTP plano no está, así que hay
   * un respaldo con un `textarea` temporal: sin él, el botón fallaría en
   * silencio justo en el entorno donde más se usa.
   */
  async function copiarQr() {
    if (!urlQr) return
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(urlQr)
      } else {
        const area = document.createElement('textarea')
        area.value = urlQr
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.top = '-1000px'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        document.body.removeChild(area)
      }
      setCopiadoQr(true)
      window.setTimeout(() => setCopiadoQr(false), 2500)
    } catch {
      setAviso({ tono: 'peligro', texto: 'No se pudo copiar el enlace.' })
    }
  }

  // ------------------------------------------------------------------ pantalla

  if (!puedeOperar) {
    return (
      <AlertBanner
        variant="warning"
        title="Su cuenta no tiene permiso para operar turnos. Consulte con el administrador."
        onDismiss={() => {}}
      />
    )
  }

  return (
    <>
      {mfaPendiente && (
        <div className="mb-4">
          <AlertBanner
            variant="warning"
            title="Debe configurar la verificación en dos pasos antes de operar (RF-026)."
            onDismiss={() => {}}
            primaryAction={{ label: 'Configurarla', onClick: () => navegar('/admin') }}
          />
        </div>
      )}

      {/*
        Mientras no se sabe el estado del periodo se dibuja la barra entera
        como esqueleto, con la misma forma que la real.
        Sustituye a un texto «Comprobando periodo…» y a un chip gris suelto:
        ambos seguían siendo un cambio visible en el sitio más mirado de la
        pantalla. Un esqueleto con la forma final no cambia de tamaño ni de
        composición al llegar los datos, así que no se percibe el salto.
      */}
      {!estadoPeriodoListo ? (
        <section className="tarjeta mb-6 p-6" aria-busy="true" aria-live="polite">
          <span className="sr-only">Comprobando el periodo operativo…</span>
          <div className="flex flex-wrap items-center justify-between gap-5">
            <div className="min-w-48">
              <div className="esqueleto-bloque mb-2 h-3 w-32 rounded" />
              <div className="flex items-center gap-2">
                <div className="esqueleto-bloque h-6 w-24 rounded" />
                <div className="esqueleto-bloque h-5 w-16 rounded-full" />
              </div>
              <div className="esqueleto-bloque mt-2 h-3 w-28 rounded" />
            </div>
            {/* Mismo alto que el botón con chispa, para que nada se mueva. */}
            <div className="esqueleto-bloque h-11 w-44 rounded-xl" />
          </div>
        </section>
      ) : (
      <section className="tarjeta transicion-datos mb-6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-gris-500">
              Periodo operativo
            </p>
            <p className="mt-1 flex items-center gap-2 text-lg font-bold text-navy-800">
              {formatearFecha(periodoAbierto ? periodoAbierto.clave : hoy)}
              {periodoAbierto ? (
                <Chip tono="ok">Abierto</Chip>
              ) : (
                <Chip tono="peligro">Cerrado</Chip>
              )}
            </p>
            {periodoAbierto?.hora_inicio && (
              <p className="mt-1 text-xs text-gris-500">
                Abierto a las {formatearSoloHora(periodoAbierto.hora_inicio)}
              </p>
            )}
          </div>
          {/*
            El color sigue al estado, no al botón: con el periodo abierto la
            acción es cerrar (rojo, destructiva); con el periodo cerrado la
            acción es abrir (verde, habilita la jornada). Así el operador sabe
            qué va a pasar antes de leer el texto.

            Solo el administrador ve estos dos botones. Abrir y cerrar la
            jornada es suyo (RF-025) y las RPC lo comprueban; para un AGENTE
            el botón siempre acabaría en «Solo administradores…». Un botón que
            no puede funcionar no es una opción: es una trampa. Al operador se
            le dice quién puede hacerlo en vez de ofrecerle la puerta cerrada.
          */}
          <div className="flex items-center gap-2">
            <a
              href="/admin/turnos-vivos"
              target="_blank"
              rel="noopener noreferrer"
              className="group inline-flex items-center rounded-xl border border-gris-200 bg-gris-50 py-2 pr-3 text-sm font-semibold text-azul-600 hover:bg-azul-50 overflow-hidden whitespace-nowrap transition-all duration-500 motion-reduce:transition-none"
              style={{ paddingLeft: 12 }}
            >
              <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 group-hover:max-w-xs group-hover:opacity-100 transition-all duration-500 motion-reduce:transition-none">
                Pantalla de turnos
              </span>
              <span className="flex-shrink-0 ml-0 group-hover:ml-2 transition-all duration-500 motion-reduce:transition-none">
                <svg xmlns="http://www.w3.org/2000/svg" width="1.4em" height="1.4em" viewBox="0 0 48 48">
                  <rect width="39" height="25" x="4.5" y="9.75" fill="none" stroke="currentColor" stroke-width="4" strokeLinecap="round" strokeLinejoin="round" rx="4" ry="4" />
                  <path fill="none" stroke="currentColor" stroke-width="4" strokeLinecap="round" strokeLinejoin="round" d="M16 38.25h16" />
                </svg>
              </span>
            </a>
            {modulos.length > 0 && (
              <button
                type="button"
                onClick={abrirModalConfig}
                className="group inline-flex items-center rounded-xl border border-gris-200 bg-gris-50 py-2 pr-3 text-sm font-semibold text-gris-700 hover:bg-gris-100 overflow-hidden whitespace-nowrap transition-all duration-500 motion-reduce:transition-none"
                style={{ paddingLeft: 12 }}
              >
                <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 group-hover:max-w-xs group-hover:opacity-100 transition-all duration-500 motion-reduce:transition-none">
                  Configurar ventanillas
                </span>
                <span className="flex-shrink-0 ml-0 group-hover:ml-2 transition-all duration-500 motion-reduce:transition-none">
                  <svg xmlns="http://www.w3.org/2000/svg" width="1.2em" height="1.2em" viewBox="0 0 24 24">
                    <path fill="currentColor" d="M12 7.25a4.75 4.75 0 1 0 0 9.5a4.75 4.75 0 0 0 0-9.5" />
                    <path fill="currentColor" fillRule="evenodd" d="M11.46 1.838a.75.75 0 0 1 1.08 0L15.111 4.5h3.638a.75.75 0 0 1 .75.75v3.638l2.662 2.573a.75.75 0 0 1 0 1.078L19.5 15.112v3.638a.75.75 0 0 1-.75.75h-3.638l-2.573 2.661a.75.75 0 0 1-1.078 0L8.888 19.5H5.25a.75.75 0 0 1-.75-.75v-3.64l-2.661-2.57a.75.75 0 0 1 0-1.078L4.5 8.888V5.25a.75.75 0 0 1 .75-.75h3.638zM12 7.25a4.75 4.75 0 1 0 0 9.5a4.75 4.75 0 0 0 0-9.5" clipRule="evenodd" />
                  </svg>
                </span>
              </button>
            )}
            {createPortal(
              modalConfigTramites ? (
                <Modal
                  titulo="Configurar ventanillas"
                  ancho="max-w-2xl"
                  onCerrar={() => {
                    setModalConfigTramites(false)
                    cancelarMfaVentanilla()
                  }}
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {accionMfaVentanilla ? (
                    <motion.div
                      key="verificacion-mfa-ventanilla"
                      initial={reducirMovimiento ? false : { opacity: 0, y: 16, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -12, scale: 0.98 }}
                      transition={reducirMovimiento
                        ? { duration: 0 }
                        : { type: 'spring', stiffness: 420, damping: 36 }}
                      className="space-y-5"
                    >
                      <div className="rounded-2xl border border-ambar-500/30 bg-ambar-50/70 p-5">
                        <p className="mb-1 text-xs font-bold uppercase tracking-[0.16em] text-ambar-600">
                          Verificación adicional
                        </p>
                        <h3 className="text-lg font-bold text-navy-900">
                          {accionMfaVentanilla.tipo === 'crear'
                            ? 'Autoriza crear la ventanilla'
                            : `Autoriza eliminar ${nombreVentanilla(accionMfaVentanilla.codigo)}`}
                        </h3>
                        <p className="mt-1 text-sm text-gris-600">
                          Ingresa el código actual de seis dígitos de tu aplicación autenticadora. Se solicitará de nuevo para cada alta o eliminación.
                        </p>
                      </div>

                      {mfaPendiente ? (
                        <div className="space-y-3">
                          <Aviso tono="alerta">
                            Primero debes activar la verificación en dos pasos desde tu perfil.
                          </Aviso>
                          <button
                            type="button"
                            onClick={() => navegar('/admin/perfil')}
                            className="rounded-lg border border-azul-200 bg-white px-4 py-2.5 text-sm font-semibold text-azul-700 transition-colors duration-300 motion-reduce:transition-none hover:bg-azul-50"
                          >
                            Configurar MFA
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="flex justify-center py-3">
                            <OtpInput
                              length={6}
                              mode="numeric"
                              autoFocus
                              disabled={verificandoMfaVentanilla}
                              status={estadoMfaVentanilla}
                              onComplete={(codigo) => void confirmarMfaVentanilla(codigo)}
                              onChange={() => {
                                setErrorMfaVentanilla(null)
                                setEstadoMfaVentanilla('idle')
                              }}
                              errorMessage={errorMfaVentanilla ?? 'El código no es correcto.'}
                              successMessage="Código aceptado."
                              hint="El que muestra tu aplicación autenticadora."
                              label="Código de verificación MFA"
                            />
                          </div>
                          {verificandoMfaVentanilla && (
                            <p className="text-center text-sm text-gris-500" role="status">
                              {estadoMfaVentanilla === 'success' ? 'Autorizando la acción…' : 'Verificando…'}
                            </p>
                          )}
                        </>
                      )}

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={cancelarMfaVentanilla}
                          disabled={verificandoMfaVentanilla}
                          className="rounded-lg border border-gris-200 bg-white px-4 py-2.5 text-sm font-semibold text-gris-700 transition-colors duration-300 motion-reduce:transition-none hover:bg-gris-50 disabled:opacity-50"
                        >
                          Volver
                        </button>
                      </div>
                    </motion.div>
                  ) : configPasoLista ? (
                    <motion.div key="configurar-ventanillas-lista" className="space-y-5">
                      <div className="rounded-2xl border border-azul-100 bg-gradient-to-br from-azul-50 via-white to-violeta-50 p-5">
                        <p className="mb-1 text-xs font-bold uppercase tracking-[0.16em] text-azul-700">
                          Administración de atención
                        </p>
                        <h3 className="text-lg font-bold text-navy-900">
                          {accionVentanilla === 'configurar'
                            ? 'Elige una ventanilla'
                            : accionVentanilla === 'crear'
                              ? 'Crear ventanilla'
                              : 'Eliminar ventanilla'}
                        </h3>
                        <p className="mt-1 text-sm text-gris-500">
                          {accionVentanilla === 'configurar'
                            ? 'Configura qué trámites puede atender cada puesto y quién lo opera.'
                            : accionVentanilla === 'crear'
                              ? 'Da de alta una ventanilla nueva; el sistema le asigna el siguiente número.'
                              : 'La ventanilla deja de aparecer en la consola y en los catálogos. Su historial se conserva.'}
                        </p>
                      </div>

                      {/*
                        * Las dos operaciones de catálogo, en un selector para que
                        * no se pierdan entre las tarjetas. Solo para
                        * administradores: crear y eliminar los rechaza la RLS
                        * (`p_admin`) y un botón que no puede funcionar no es una
                        * opción, es una trampa.
                        */}
                      {esAdministrador && (
                        <Campo etiqueta="Acción sobre las ventanillas" grupo>
                          <Selector
                            etiqueta="Acción sobre las ventanillas"
                            valor={accionVentanilla}
                            onCambiar={(valor) => {
                              setAccionVentanilla(valor as 'configurar' | 'crear' | 'eliminar')
                              setEliminandoId(null)
                              cancelarMfaVentanilla()
                            }}
                            opciones={[
                              { valor: 'configurar', etiqueta: 'Configurar ventanilla' },
                              { valor: 'crear', etiqueta: 'Crear ventanilla' },
                              { valor: 'eliminar', etiqueta: 'Eliminar ventanilla' },
                            ]}
                          />
                        </Campo>
                      )}

                      {accionVentanilla === 'crear' && (
                        <div className="space-y-4 rounded-2xl border border-gris-200 bg-white p-4">
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                            <div className="sm:w-36">
                              <Campo etiqueta="Código">
                                <input
                                  type="text"
                                  readOnly
                                  value={siguienteCodigo}
                                  aria-describedby="ayuda-codigo-ventanilla"
                                  className="w-full rounded-xl border border-gris-200 bg-gris-50 px-3.5 py-2.5 font-mono text-sm text-gris-700 outline-none"
                                />
                              </Campo>
                              <p id="ayuda-codigo-ventanilla" className="mt-1 text-xs text-gris-500">
                                Siguiente disponible.
                              </p>
                            </div>
                            <div className="flex-1">
                              <Campo etiqueta="Nombre de la ventanilla">
                                <input
                                  type="text"
                                  value={nuevaVentanilla}
                                  onChange={(evento) => setNuevaVentanilla(evento.target.value)}
                                  maxLength={120}
                                  placeholder={`Módulo ${siguienteCodigo.replace(/^V/i, '').padStart(2, '0')} - Atención general`}
                                  className="w-full rounded-xl border border-azul-200 bg-white px-3.5 py-2.5 text-sm text-navy-900 outline-none transition focus:border-azul-500 focus:ring-2 focus:ring-azul-500/25"
                                />
                              </Campo>
                            </div>
                          </div>
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setAccionVentanilla('configurar')}
                              className="rounded-lg border border-gris-200 bg-white px-4 py-2.5 text-sm font-semibold text-gris-700 transition-colors duration-300 motion-reduce:transition-none hover:bg-gris-50"
                            >
                              Volver
                            </button>
                            <button
                              type="button"
                              onClick={() => solicitarMfaVentanilla({ tipo: 'crear' })}
                              disabled={guardandoVentanilla}
                              className="boton-primario px-5 py-2.5 text-sm transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                            >
                              {guardandoVentanilla ? 'Creando…' : 'Crear ventanilla'}
                            </button>
                          </div>
                        </div>
                      )}

                      {accionVentanilla === 'eliminar' && (
                        <div className="space-y-3 rounded-2xl border border-gris-200 bg-white p-4">
                          {modulos.filter((m) => m.activo).length === 0 ? (
                            <p className="py-6 text-center text-sm text-gris-500">No hay ventanillas activas.</p>
                          ) : (
                            modulos.filter((m) => m.activo).map((m) => (
                              <motion.div
                                key={m.id}
                                layout={!reducirMovimiento}
                                transition={{
                                  layout: reducirMovimiento
                                    ? { duration: 0 }
                                    : { type: 'spring', stiffness: 460, damping: 36 },
                                }}
                                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gris-200 bg-gris-50/60 p-3"
                              >
                                <div className="min-w-0">
                                  <p className="truncate font-semibold text-gris-900">
                                    {nombreVentanilla(m.codigo)}
                                  </p>
                                  <p className="truncate text-xs text-gris-500">{m.denominacion}</p>
                                </div>
                                <AnimatePresence mode="wait" initial={false}>
                                  {eliminandoId === m.id ? (
                                    <motion.div
                                      key="confirmar-eliminacion"
                                      initial={reducirMovimiento ? false : { opacity: 0, y: 10 }}
                                      animate={{ opacity: 1, y: 0 }}
                                      exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -6 }}
                                      transition={reducirMovimiento
                                        ? { duration: 0 }
                                        : { type: 'spring', stiffness: 480, damping: 34 }}
                                      className="flex items-center gap-2"
                                    >
                                      <span className="text-xs font-semibold text-rojo-600">¿Eliminarla?</span>
                                      <button
                                        type="button"
                                        onClick={() => solicitarMfaVentanilla({
                                          tipo: 'eliminar',
                                          moduloId: m.id,
                                          codigo: m.codigo,
                                        })}
                                        disabled={guardandoVentanilla}
                                        className="rounded-lg bg-rojo-600 px-3 py-2 text-sm font-semibold text-white transition-colors duration-300 motion-reduce:transition-none hover:bg-rojo-700 disabled:opacity-50"
                                      >
                                        {guardandoVentanilla ? 'Eliminando…' : 'Sí, eliminar'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEliminandoId(null)}
                                        disabled={guardandoVentanilla}
                                        className="rounded-lg border border-gris-200 bg-white px-3 py-2 text-sm font-semibold text-gris-700 transition-colors duration-300 motion-reduce:transition-none hover:bg-gris-50 disabled:opacity-50"
                                      >
                                        No
                                      </button>
                                    </motion.div>
                                  ) : (
                                    <motion.div
                                      key="boton-eliminar"
                                      initial={reducirMovimiento ? false : { opacity: 0, y: -6 }}
                                      animate={{ opacity: 1, y: 0 }}
                                      exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: 8 }}
                                      transition={reducirMovimiento
                                        ? { duration: 0 }
                                        : { type: 'spring', stiffness: 480, damping: 34 }}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => setEliminandoId(m.id)}
                                        disabled={guardandoVentanilla}
                                        className="rounded-lg border border-rojo-200 bg-white px-3 py-2 text-sm font-semibold text-rojo-600 transition-colors duration-300 motion-reduce:transition-none hover:bg-rojo-50 disabled:opacity-50"
                                      >
                                        Eliminar
                                      </button>
                                    </motion.div>
                                  )}
                                </AnimatePresence>
                              </motion.div>
                            ))
                          )}
                        </div>
                      )}

                      {accionVentanilla === 'configurar' && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          {modulos.filter((m) => m.activo).length === 0 ? (
                            <p className="col-span-full rounded-2xl border border-dashed border-gris-200 bg-gris-50/60 px-4 py-8 text-center text-sm text-gris-500">
                              No hay ventanillas activas.
                            </p>
                          ) : (
                            modulos.filter((m) => m.activo).map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => void seleccionarModuloConfig(m.id)}
                                className="group flex min-h-24 items-center gap-4 rounded-2xl border border-gris-200 bg-white p-4 text-left shadow-sm transition-all duration-300 motion-reduce:transition-none hover:-translate-y-0.5 hover:border-azul-300 hover:bg-azul-50/60 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azul-500"
                              >
                                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-azul-100 text-lg font-bold text-azul-700 transition-colors duration-300 motion-reduce:transition-none group-hover:bg-azul-600 group-hover:text-white" aria-hidden="true">
                                  {m.codigo.match(/^V(\d+)$/i)?.[1] ?? '•'}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block font-bold text-gris-900">{nombreVentanilla(m.codigo)}</span>
                                </span>
                                <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="1.2em" height="1.2em" viewBox="0 0 24 24" className="shrink-0 text-gris-400 transition-all duration-300 motion-reduce:transition-none group-hover:translate-x-1 group-hover:text-azul-600">
                                  <path d="M0 0h24v24H0z" fill="none" />
                                  <path fill="currentColor" d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z" />
                                </svg>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </motion.div>
                  ) : (
                    <motion.div key="configurar-ventanilla-detalle" className="space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-azul-100 bg-azul-50/70 p-4">
                        <div>
                          <p className="text-xs font-bold uppercase tracking-wide text-azul-700">Ventanilla seleccionada</p>
                          <p className="mt-0.5 text-lg font-bold text-navy-900">
                            {nombreVentanilla(modulos.find((m) => m.id === configModuloId)?.codigo)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfigPasoLista(true)}
                          className="inline-flex items-center gap-2 rounded-lg border border-azul-200 bg-white px-3 py-2 text-sm font-semibold text-azul-700 transition-colors duration-300 motion-reduce:transition-none hover:bg-azul-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azul-500"
                        >
                          <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24">
                            <path d="M0 0h24v24H0z" fill="none" />
                            <path fill="currentColor" d="M12 4l1.41 1.41L7.83 11H20v2H7.83l5.58 5.59L12 20l-8-8z" />
                          </svg>
                          Cambiar
                        </button>
                      </div>
                      <div className="space-y-3">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex items-start gap-3">
                            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-azul-100 text-azul-700" aria-hidden="true">
                              <svg xmlns="http://www.w3.org/2000/svg" width="1.35em" height="1.35em" viewBox="0 0 24 24">
                                <path fill="currentColor" d="M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2m0 2v14h10V5zm2 3h6v2H9zm0 4h6v2H9z" />
                              </svg>
                            </span>
                            <div>
                              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-azul-700">Alcance de atención</p>
                              <h3 className="mt-0.5 text-base font-bold text-gris-900">Trámites permitidos</h3>
                              <p className="mt-0.5 text-sm text-gris-500">Elige cuáles puede atender esta ventanilla.</p>
                            </div>
                          </div>
                          <span className={`inline-flex w-fit items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${configTramiteIds.length === 0 ? 'border-azul-200 bg-azul-50 text-azul-700' : 'border-gris-200 bg-white text-gris-700'}`}>
                            <span className={`h-2 w-2 rounded-full ${configTramiteIds.length === 0 ? 'bg-azul-500' : 'bg-gris-400'}`} aria-hidden="true" />
                            {configTramiteIds.length === 0
                              ? 'Todos los trámites'
                              : `${configTramiteIds.length} ${configTramiteIds.length === 1 ? 'trámite seleccionado' : 'trámites seleccionados'}`}
                          </span>
                        </div>
                        <div className="grid max-h-64 gap-2 overflow-y-auto rounded-2xl border border-gris-200 bg-gris-50/70 p-2.5 sm:grid-cols-2">
                          {tramites.some((t) => t.activo) ? (
                            tramites.filter((t) => t.activo).map((t) => (
                              <label key={t.id} className="group flex min-h-[72px] cursor-pointer items-center gap-3 rounded-xl border border-gris-200 bg-white p-3 text-sm shadow-sm transition-all duration-200 motion-reduce:transition-none hover:border-azul-200 hover:shadow-md has-[:checked]:border-azul-400 has-[:checked]:bg-azul-50/70 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-azul-500">
                                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-azul-100 text-xs font-extrabold tracking-wide text-azul-700">{t.prefijo}</span>{' '}
                                <span className="min-w-0 flex-1 font-semibold leading-snug text-gris-800">{t.denominacion}</span>
                                <input
                                  type="checkbox"
                                  checked={configTramiteIds.includes(t.id)}
                                  onChange={(e) => {
                                    setConfigTramiteIds((prev) =>
                                      e.target.checked ? [...prev, t.id] : prev.filter((x) => x !== t.id)
                                    )
                                  }}
                                  className="h-4 w-4 shrink-0 accent-azul-600"
                                />
                              </label>
                            ))
                          ) : (
                            <p className="col-span-full px-3 py-6 text-center text-sm text-gris-500">No hay trámites activos para configurar.</p>
                          )}
                        </div>
                        <div className="flex items-start gap-3 rounded-xl border border-azul-100 bg-azul-50/70 px-4 py-3">
                          <svg className="mt-0.5 shrink-0 text-azul-600" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="1.1em" height="1.1em" viewBox="0 0 24 24">
                            <path fill="currentColor" d="M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20m0 4a1.25 1.25 0 1 1 0 2.5A1.25 1.25 0 0 1 12 6m1.5 12h-3v-1.5h.75v-4h-.75V11h2.25v5.5h.75z" />
                          </svg>
                          <p className="text-xs leading-relaxed text-azul-700">
                            Si no seleccionas ningún trámite, la ventanilla podrá atenderlos todos.
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col-reverse gap-3 border-t border-gris-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
                        <button
                          type="button"
                          onClick={() => void abrirModalAsignarUsuario()}
                          className="inline-flex items-center justify-center gap-2 rounded-lg border border-violeta-200 bg-violeta-50 px-4 py-2.5 text-sm font-semibold text-violeta-700 transition-colors duration-300 motion-reduce:transition-none hover:bg-violeta-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violeta-500 focus-visible:ring-offset-2"
                        >
                          <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24">
                            <path d="M0 0h24v24H0z" fill="none" />
                            <path fill="currentColor" d="M12 2a5 5 0 1 1-5 5a5 5 0 0 1 5-5m0 2a3 3 0 1 0 3 3a3 3 0 0 0-3-3m0 4c-4.42 0-8 2.57-8 5.76V19h16v-5.24c0-3.19-3.58-5.76-8-5.76" />
                          </svg>
                          Asignar usuario
                        </button>
                        <div className="flex gap-2 sm:justify-end">
                          <button
                            type="button"
                            onClick={() => setModalConfigTramites(false)}
                            className="flex-1 rounded-lg border border-gris-200 bg-white px-4 py-2.5 text-sm font-semibold text-gris-700 transition-colors duration-300 motion-reduce:transition-none hover:bg-gris-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gris-400 focus-visible:ring-offset-2 sm:flex-none"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            onClick={() => void guardarConfigTramites()}
                            className="boton-primario flex-1 px-5 py-2.5 text-sm transition-colors duration-300 motion-reduce:transition-none sm:flex-none"
                          >
                            Guardar cambios
                          </button>
                        </div>
                      </div>
                    </motion.div>
                    )}
                  </AnimatePresence>
                </Modal>
              ) : null,
              document.body,
            )}
            {/* Sub-modal: Asignar usuario a ventanilla */}
            {createPortal(
              modalAsignarUsuario ? (
                <Modal titulo={`Asignar usuario a ${nombreVentanilla(modulos.find((m) => m.id === configModuloId)?.codigo)}`} onCerrar={() => setModalAsignarUsuario(false)}>
                  <p className="mb-4 text-sm text-gris-700">
                    Selecciona el usuario que será asignado a esta ventanilla. Si ya tiene otra, se reasignará.
                  </p>
                  {cargandoUsuarios ? (
                    <div className="py-8 text-center text-sm text-gris-500">Cargando usuarios…</div>
                  ) : usuariosAsignacion.length === 0 ? (
                    <Vacio titulo="No hay usuarios disponibles" />
                  ) : (
                    <div className="flex flex-col gap-2 max-h-80 overflow-y-auto">
                      {usuariosAsignacion.map((u) => {
                        const nombreCompleto = `${u.nombres} ${u.apellido_paterno} ${u.apellido_materno}`.trim()
                        const yaAsignado = u.modulo_id === configModuloId
                        const tieneVentanilla = u.modulo_id !== null
                        return (
                          <button
                            key={u.id}
                            type="button"
                            onClick={() => yaAsignado ? void desasignarUsuario(u.id) : void asignarUsuario(u.id)}
                            disabled={asignandoUsuario}
                            className="flex items-center justify-between rounded-xl border border-gris-200 bg-white p-3 text-left hover:bg-azul-50 hover:border-azul-200 transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                          >
                            <div>
                              <div className="font-semibold text-gris-900">{nombreCompleto}</div>
                              <div className="text-xs text-gris-500">{u.email} · {u.numero_empleado}</div>
                              <div className="text-xs text-gris-400">Rol: {u.rol}</div>
                              {tieneVentanilla && (
                                <div className="text-xs text-azul-600 mt-1">
                                  {nombreVentanilla(u.modulo_codigo)}
                                  {u.modulo_denominacion ? ` · ${u.modulo_denominacion}` : ''}
                                </div>
                              )}
                            </div>
                            <div className="text-xs">
                              {yaAsignado ? (
                                <span className="rounded-full bg-rojo-100 px-2 py-1 text-rojo-700">Desasignar</span>
                              ) : (
                                <span className="rounded-full bg-verde-100 px-2 py-1 text-verde-700">Asignar</span>
                              )}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </Modal>
              ) : null,
              document.body,
            )}
            {!esAdministrador ? (
              <p className="max-w-56 text-right text-xs leading-relaxed text-gris-500">
                Solo un administrador abre o cierra la jornada.
              </p>
            ) : periodoAbierto ? (
              <BotonChispa
                tono="rojo"
                onClick={() => setConfirmandoCierre(true)}
                disabled={ocupado}
              >
                Cerrar periodo
              </BotonChispa>
            ) : (
              <BotonChispa tono="verde" onClick={() => void abrir()} disabled={ocupado}>
                Abrir periodo de hoy
              </BotonChispa>
            )}
          </div>
        </div>
      </section>
      )}

      {createPortal(
        <AnimatePresence>
          {aviso && (
            <div className="fixed left-1/2 top-4 z-[9999] w-full max-w-2xl -translate-x-1/2 px-4">
              <AlertBanner
                variant={aviso.tono === 'ok' ? 'success' : aviso.tono === 'peligro' ? 'destructive' : 'warning'}
                title={aviso.texto}
                onDismiss={() => setAviso(null)}
              />
            </div>
          )}
        </AnimatePresence>,
        document.body,
      )}

      {/*
        LA FILA DE CIFRAS.

        Lo primero que mira el operador al llegar a la ventanilla: qué turno
        tiene delante, a cuál le toca ahora y cómo va la mañana. Antes eso
        estaba repartido en tres sitios (la propuesta, «En atención ahora» y
        las estadísticas); aquí está junto, arriba, y se lee de un vistazo.

        La primera tarjeta va en azul: es la que mira, la que cambia.
      */}
      {cargando ? (
        /*
         * Esqueleto de las tres tarjetas mientras llegan los datos.
         *
         * Sin esto se pintaban con «—» y «No hay turnos en espera»: mensajes
         * que AFIRMAN algo falso. Un guion no significa «cargando», significa
         * «no hay».
         */
        <div className="mb-6 grid gap-5 sm:grid-cols-3" aria-busy="true">
          <span className="sr-only">Cargando el resumen del día…</span>
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} aria-hidden="true" className="tarjeta p-6">
              <div className="esqueleto-bloque mb-3 h-3 w-24 rounded" />
              <div className="esqueleto-bloque mb-3 h-8 w-28 rounded" />
              <div className="esqueleto-bloque h-3 w-2/3 rounded" />
            </div>
          ))}
        </div>
      ) : (
      <div className="transicion-datos mb-6 grid gap-5 sm:grid-cols-3">
        <TarjetaCifra
          rotulo="Turnos en cola"
          valor={String(cola.length)}
          pie={
            cola.length > 0
              ? `${cola.length} turno${cola.length !== 1 ? 's' : ''} esperando atención`
              : 'No hay turnos en espera'
          }
          icono="lista"
          destacado
        />
        <TarjetaCifra
          rotulo="Ventanillas operativas"
          valor={
            cargando
              ? '—'
              : String(
                  modulos
                    .filter((m) => m.activo)
                    .filter((m) => actuales.some((t) => t.modulo_id === m.id))
                    .length
                )
          }
          pie={
            cargando
              ? 'Cargando…'
              : `${modulos.filter((m) => m.activo).length} ventanillas activas en total`
          }
          icono="lista"
        />
        <TarjetaCifra
          rotulo="Atendidos hoy"
          valor={cifras ? String(cifras.atendidos) : '—'}
          pie={
            cifras
              ? `${cifras.generados} generados · ${cifras.en_espera} en espera`
              : 'Cargando…'
          }
          icono="grafico"
        />
      </div>
      )}

      {/* `min-w-0` en los hijos: sin eso, un hijo de la rejilla no baja del
          ancho de su contenido (un <select> con opciones largas) y la pagina
          desborda en horizontal a 320 px (WCAG 1.4.10). */}
      <div className="grid gap-5 xl:grid-cols-[22rem_1fr]">
        {/* ------------------------------------------------ emitir turno */}
        <div className="min-w-0 space-y-5">
          <section className="tarjeta p-6">
            <h2 className="text-sm font-bold text-gris-700">
              Emitir turno
            </h2>

            {cargando ? (
              /* Si aún no se sabe el estado del periodo, avisar de que «no hay
                 periodo abierto» sería afirmar algo que quizá no es cierto. */
              <div className="mt-4 space-y-3" aria-busy="true">
                <span className="sr-only">Cargando la emisión de turnos…</span>
                <div aria-hidden="true" className="esqueleto-bloque h-4 w-40 rounded" />
                <div aria-hidden="true" className="esqueleto-bloque h-10 w-full rounded-lg" />
                <div aria-hidden="true" className="esqueleto-bloque h-10 w-40 rounded-lg" />
              </div>
            ) : !periodoAbierto ? (
              <p className="mt-4 rounded-xl bg-ambar-50 px-4 py-3 text-sm text-ambar-600">
                No hay periodo abierto. Sin él, la base rechaza cualquier alta de turno
                (RF-025).
              </p>
            ) : (
              <div className="mt-5 space-y-5">{/* space-y-5: con 16px el campo
                de Prioridad y el texto de RN-017 quedaban a la misma
                distancia que su propia etiqueta, y no se distinguía a qué
                campo pertenecía cada texto. */}
                {/* Dos modos: un turno, o un lote. Se separan en vez de meter
                    un campo «cantidad» en el formulario de siempre, porque
                    emitir 100 turnos no es lo mismo que emitir uno y no debe
                    parecerlo. */}
                {/*
                  Selector de modo de emisión eliminado visualmente.
                  "Un turno" y "Varios turnos" ya no se muestran porque no tiene
                  sentido un selector de una sola opción.
                  El código de emisión masiva se mantiene para futura reactivación.
                */}
                {/* Radiogroup oculto: {!modoMasivo ? ( */}
                {!modoMasivo ? (
                  /*
                   * Contenedores cuadrados por trámite, 2 por fila: el mismo
                   * patrón que Recepción, sin acordeón ni desplegable. El
                   * operador ve todos los trámites de un vistazo y elige con
                   * un toque.
                   */
                  <div className="space-y-5">
                    <div>
                      <p className="mb-3 text-xs font-semibold text-gris-500">
                        Elige el trámite
                      </p>
                      <div className="grid grid-cols-2 gap-3">
                        {tramites
                          .filter((t) => t.activo)
                          .map((t) => {
                            const seleccionado = tramiteId === t.id
                            return (
                              <button
                                key={t.id}
                                type="button"
                                onClick={() => setTramiteId(t.id)}
                                disabled={ocupado || !periodoAbierto}
                                aria-pressed={seleccionado}
                                className={[
                                  'relative aspect-square rounded-2xl border-2 border-transparent bg-white p-3 text-center',
                                  'flex flex-col items-center justify-center gap-2',
                                  'transition-shadow duration-200 disabled:opacity-50',
                                  seleccionado
                                    ? 'shadow-[0_0_0_4px_rgba(59,130,246,0.15),0_8px_24px_rgba(0,0,0,0.12)]'
                                    : 'shadow-[0_8px_24px_rgba(0,0,0,0.10)]',
                                ].join(' ')}
                              >
                                {seleccionado && (
                                  <motion.span
                                    layoutId="selector-borde-tramite"
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-0 rounded-2xl border-2 border-azul-500"
                                    transition={{
                                      layout: reducirMovimiento
                                        ? { duration: 0 }
                                        : { type: 'spring', stiffness: 500, damping: 38 },
                                    }}
                                  />
                                )}
                                <span
                                  className={[
                                    'flex h-10 w-10 items-center justify-center rounded-xl text-sm font-bold',
                                    seleccionado
                                      ? 'bg-azul-600 text-white'
                                      : 'bg-azul-50 text-azul-600',
                                  ].join(' ')}
                                >
                                  {t.prefijo}
                                </span>
                                <span className="text-xs font-semibold leading-tight text-gris-700">
                                  {t.denominacion}
                                </span>
                              </button>
                            )
                          })}
                      </div>
                    </div>

                    <BotonEmitir
                      onClick={() => void emitir()}
                      disabled={ocupado || !tramiteId}
                      className="w-full"
                    >
                      Emitir turno
                    </BotonEmitir>
                  </div>
                ) : (
                  <EmisionMasiva
                    tramites={tramites}
                    lotes={lotes}
                    onCambiar={setLotes}
                    onEmitir={() => void emitirMasivo()}
                    ocupado={ocupado}
                  />
                )}
              </div>
            )}
          </section>

          {emitido && (
            <section className="tarjeta p-6 impresion-boleto">
              <div className="flex items-start justify-between">
                <div>
                  <h2 className="text-sm font-bold text-gris-700">
                    Turno emitido
                  </h2>
                  <p className="mt-1 text-2xl font-black text-navy-800">
                    {emitido.codigo}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEmitido(null)}
                  className="no-imprimir rounded-lg p-1 text-gris-500 hover:bg-gris-50"
                  aria-label="Cerrar"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <div className="mt-3 flex flex-col items-center">
                <CodigoQR valor={`${window.location.origin}/turno/${emitido.token}`} />
                <p className="mt-2 max-w-[15rem] break-all text-center font-mono text-[10px] text-gris-500">
                  {emitido.token}
                </p>
              </div>

              {/*
                El token impreso en el boleto es la credencial del
                ciudadano: con el cualquiera puede ver su turno. Por eso
                el QR va con una nota que lo dice.
              */}
              <p className="mx-auto mt-3 max-w-[15rem] text-[10px] leading-relaxed text-gris-500">
                Este código es la credencial de su turno: no lo comparta ni
                lo muestre en público.
              </p>

              <div className="no-imprimir mt-4 flex gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="boton-secundario flex-1"
                >
                  Imprimir
                </button>
                <a
                  href={`/turno/${emitido.token}`}
                  target="_blank"
                  rel="noreferrer"
                  className="boton-secundario flex-1"
                >
                  Ver
                </a>
              </div>
</section>
          )}

        </div>

        {/* ------------------------------------------------ atención */}
        <div className="min-w-0 space-y-5">
          {/*
            «En atención ahora» va PRIMERO.

            Antes estaba debajo de «Llamar siguiente», y el orden contaba la
            historia al revés: arriba la acción de llamar y abajo el estado
            actual. Pero un operador trabaja al revés —mira qué está atendiendo
            y después decide a quién llama— y además la acción ocupaba el sitio
            de más peso visual, que es el del estado.

            Este panel es ahora el ÚNICO lugar donde se gestiona un turno ya
            llamado: aquí viven Repetir, Omitir, Cancelar, Iniciar atención y
            Finalizar.
          */}
          {/* En atención ahora — vista por ventanilla */}
          <section className="tarjeta overflow-hidden">
            <div className="border-b border-gris-100 px-6 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-gris-700">
                  En atención ahora
                </h2>
                {/*
                  El contador hace visible el límite antes de chocar con él:
                  «2 de 3» explica por sí solo por qué el próximo es el
                  último que se puede llamar.
                */}
                {!cargando && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                      topeAtencion
                        ? 'bg-ambar-50 text-ambar-600'
                        : 'bg-gris-100 text-gris-700'
                    }`}
                  >
                    {actuales.length} de {maximoAtencion}
                  </span>
                )}
              </div>
            </div>
            {cargando ? (
              /* Mientras carga no se puede afirmar «no hay turnos»: eso es un
                 dato, no un estado de espera. */
              <div className="space-y-3 px-6 py-4" aria-busy="true">
                <span className="sr-only">Cargando turnos en curso…</span>
                {Array.from({ length: 2 }).map((_, i) => (
                  <div key={i} aria-hidden="true" className="flex items-center gap-4">
                    <div className="esqueleto-bloque h-5 w-28 rounded" />
                    <div className="esqueleto-bloque h-4 w-40 rounded" />
                    <div className="esqueleto-bloque ml-auto h-8 w-28 rounded-lg" />
                  </div>
                ))}
              </div>
            ) : (
              <>
                {/*
                  Al llegar al tope se dice QUÉ hacer, no solo que está lleno.
                  El límite existe para que nadie acumule ciudadanos llamados
                  sin atenderlos, así que la salida siempre es cerrar uno.
                */}
                {topeAtencion && actuales.length > 0 && (
                  <div className="flex items-start gap-2 border-b border-azul-500/30 bg-azul-500 px-6 py-3">
                    <span className="mt-0.5 shrink-0 text-white" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                        <path d="M12 8v5M12 16.5v.5" />
                        <circle cx="12" cy="12" r="9" />
                      </svg>
                    </span>
                    <p className="text-sm font-medium leading-snug text-white">
                      Ya tiene <strong>{actuales.length}</strong> turnos abiertos, el
                      máximo permitido. Finalice, omita o cancele uno para poder llamar
                      al siguiente.
                    </p>
                  </div>
                )}
                {/*
                  Grid de ventanillas: se muestran todas las ventanillas activas
                  aunque no tengan turnos, para que el operador vea el estado
                  completo de la sala. Navegación con flechas en lugar de scroll
                  nativo.
                */}
                <div className="transicion-datos p-5">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => scrollRef.current?.scrollBy({ left: -300, behavior: 'smooth' })}
                      className="flex-shrink-0 rounded-full bg-azul-500 p-2 text-white hover:bg-azul-600"
                      title="Ver ventanillas anteriores"
                      aria-label="Ver ventanillas anteriores"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
                    </button>
                    <div
                      ref={scrollRef}
                      className="flex gap-4 overflow-x-auto scrollbar-hide"
                      style={{ scrollbarWidth: 'none', msOverflowStyle: 'none', flex: 1 }}
                    >
                  <AnimatePresence initial={false}>
                    {modulos
                    .filter((m) => m.activo)
                    .map((m) => {
                      const turnosVentanilla = actuales.filter(
                        (t) => t.modulo_id === m.id
                      )
                      return (
                        <motion.div
                          key={m.id}
                          layout={!reducirMovimiento}
                          initial={reducirMovimiento ? false : { opacity: 0, y: 14, scale: 0.98 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.98 }}
                          transition={reducirMovimiento
                            ? { duration: 0 }
                            : { type: 'spring', stiffness: 380, damping: 32 }}
                          className="flex-shrink-0 rounded-xl border border-gris-200 bg-white p-5 shadow-md"
                          style={{ minWidth: '220px', width: 'min-content' }}
                        >
                          <div className="mb-3 flex items-center justify-between border-b border-gris-100 pb-2">
                            <span className="text-sm font-bold text-navy-800">
                              Ventanilla {m.codigo.replace(/[^0-9]/g, '')}
                            </span>
                          </div>
                          <AnimatePresence mode="wait" initial={false}>
                            {turnosVentanilla.length === 0 ? (
                              <motion.p
                                key="sin-turnos"
                                initial={reducirMovimiento ? false : { opacity: 0, y: 6 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -6 }}
                                transition={reducirMovimiento ? { duration: 0 } : { duration: 0.2 }}
                                className="py-4 text-center text-sm text-gris-400"
                              >
                                Sin turnos
                              </motion.p>
                            ) : (
                              <motion.div
                                key="turnos-activos"
                                initial={reducirMovimiento ? false : { opacity: 0, y: 6 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -6 }}
                                transition={reducirMovimiento ? { duration: 0 } : { duration: 0.2 }}
                                className="space-y-3"
                              >
                                <AnimatePresence initial={false}>
                                  {turnosVentanilla.map((t) => (
                                  <motion.div
                                    key={t.turno_id}
                                    layout={!reducirMovimiento}
                                    initial={reducirMovimiento ? false : { opacity: 0, y: 12, scale: 0.98 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.98 }}
                                    transition={reducirMovimiento
                                      ? { duration: 0 }
                                      : { type: 'spring', stiffness: 420, damping: 34 }}
                                    className="rounded-lg border border-gris-100 bg-gris-50 p-3"
                                  >
                                  <div className="flex items-center gap-2">
                                    <span className="text-base font-bold text-navy-800">
                                      {t.codigo_turno}
                                    </span>
                                    <AnimatePresence mode="wait" initial={false}>
                                      <motion.span
                                        key={t.estado}
                                        initial={reducirMovimiento ? false : { opacity: 0, y: 5 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -5 }}
                                        transition={reducirMovimiento ? { duration: 0 } : { duration: 0.18 }}
                                      >
                                        <ChipEstado estado={t.estado} />
                                      </motion.span>
                                    </AnimatePresence>
                                  </div>
                                  <p className="mt-0.5 text-xs text-gris-600">
                                    {t.denominacion_tramite}
                                  </p>
                                  {t.nombre_trabajador && (
                                    <p className="text-xs text-gris-500">
                                      {t.nombre_trabajador}
                                    </p>
                                  )}
                                  {/*
                                    Las acciones del turno llamado viven AQUÍ,
                                    en la lista persistente, y no solo en el
                                    panel que aparece justo después de pulsar
                                    «Llamar». Antes, si la página se recargaba,
                                    un turno llamado pero no atendido se quedaba
                                    sin «Repetir», sin «Omitir» y sin «Cancelar»:
                                    solo «Atender» (Nielsen H3).
                                  */}
                                  <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                                    {t.estado === 'CALLED' && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void (async () => {
                                              /*
                                               * El aviso lo encola la base
                                               * al cambiar `llamado_en`
                                               * (mig 61): el navegador no
                                               * lo manda, para que no suene
                                               * dos veces.
                                               */
                                              await ejecutar(
                                                () => repetirLlamada(t.turno_id),
                                                'Llamada repetida.',
                                              )
                                              })()
                                          }
                                          disabled={ocupado}
                                          className="boton-secundario px-2.5 py-1.5"
                                          title="Volver a llamar a este ciudadano"
                                          aria-label={`Repetir la llamada al turno ${t.codigo_turno}`}
                                        >
                                          <span
                                            className="coolicons--repeat-fill text-base"
                                            aria-hidden="true"
                                          />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setModalMotivo({
                                              turno: t,
                                              accion: 'omitir',
                                            })
                                          }
                                          disabled={ocupado}
                                          className="boton-secundario px-2.5 py-1.5"
                                          title="El ciudadano no se presentó. El turno queda omitido y no se repone."
                                          aria-label={`Omitir el turno ${t.codigo_turno}`}
                                        >
                                          <span
                                            className="bi--skip-forward-circle-fill text-base"
                                            aria-hidden="true"
                                          />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setModalMotivo({
                                              turno: t,
                                              accion: 'cancelar',
                                            })
                                          }
                                          disabled={ocupado}
                                          className="boton-peligro px-2.5 py-1.5"
                                          title="Se cancela la solicitud del ciudadano. No se puede reponer."
                                          aria-label={`Cancelar el turno ${t.codigo_turno}`}
                                        >
                                          <span
                                            className="ix--cancelled text-base"
                                            aria-hidden="true"
                                          />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void conTurno(
                                              () =>
                                                iniciarAtencion(t.turno_id),
                                              'Atención iniciada.',
                                            )
                                          }
                                          disabled={ocupado}
                                          className="boton-primario whitespace-nowrap px-3 py-1.5 text-xs"
                                          title="El ciudadano ya está en la ventanilla. Empieza a contar el tiempo de atención."
                                        >
                                          <svg
                                            xmlns="http://www.w3.org/2000/svg"
                                            width="1em"
                                            height="1em"
                                            viewBox="0 0 1024 1024"
                                            style={{ display: 'block' }}
                                          >
                                            <path
                                              d="M0 0h1024v1024H0z"
                                              fill="none"
                                            />
                                            <path
                                              fill="currentColor"
                                              d="M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448s448-200.6 448-448S759.4 64 512 64m144.1 454.9L437.7 677.8a8.02 8.02 0 0 1-12.7-6.5V353.7a8 8 0 0 1 12.7-6.5L656.1 506a7.9 7.9 0 0 1 0 12.9"
                                            />
                                          </svg>
                                        </button>
                                      </>
                                    )}
                                    {t.estado === 'SERVING' && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => setAvisando(t)}
                                          disabled={ocupado}
                                          className="boton-reloj"
                                          title="Preparar al siguiente turno de la cola"
                                          aria-label="Preparar al siguiente turno de la cola"
                                        >
                                          <span
                                            className="andrsrxn--clock text-lg"
                                            aria-hidden="true"
                                          />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void conTurno(
                                              () =>
                                                finalizarTurno(t.turno_id),
                                              'Turno finalizado.',
                                            )
                                          }
                                          disabled={ocupado}
                                          className="boton-finalizar px-3 py-1.5 text-xs"
                                        >
                                          Finalizar
                                        </button>
                                      </>
                                    )}
                                  </div>
                                  </motion.div>
                                  ))}
                                </AnimatePresence>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </motion.div>
                      )
                    })}
                  </AnimatePresence>
                    </div>
                    <button
                      type="button"
                      onClick={() => scrollRef.current?.scrollBy({ left: 300, behavior: 'smooth' })}
                      className="flex-shrink-0 rounded-full bg-azul-500 p-2 text-white hover:bg-azul-600"
                      title="Ver siguientes ventanillas"
                      aria-label="Ver siguientes ventanillas"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6"/></svg>
                    </button>
                  </div>
                </div>

                {/* Diagnóstico oculto: ayuda a depurar sin ensuciar la UI */}
                {import.meta.env.DEV && (
                  <div className="px-5 pb-3 text-xs text-gris-400">
                    Turnos en atención: {actuales.length} / {maximoAtencion}
                    {' '}|{' '}
                    Cola: {cola.length}
                    {' '}|{' '}
                    Ventanillas: {modulos.filter(m => m.activo).length}
                  </div>
                )}
              </>
            )}
          </section>
          <section className="tarjeta p-6">
            {/*
              ============================ COLA DE ESPERA ============

              Solo se muestra la cola de turnos en espera. La función de
              "Llamar siguiente" se eliminó porque ahora cada ventanilla
              gestiona sus propios turnos desde "En atención ahora".
            */}
              <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-bold text-gris-700">
            Cola de espera
          </h2>
          <span className="text-xs text-gris-500">
            {cargando ? (
              <span className="esqueleto-bloque inline-block h-3 w-20 rounded align-middle" aria-hidden="true" />
            ) : (
              <>
                {actualizado ? (
                  <span title="Última lectura de la cola">
                    Actualizado en{' '}
                    {actualizado.toLocaleTimeString('es-MX', {
                      timeZone: 'America/Mazatlan',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                ) : (
                  'Cargando...'
                )}
              </>
            )}
          </span>
        </div>
        {/*
          FILTRO POR TRÁMITE.

          Un operador solo puede atender ciertos trámites (los de su módulo), y
          con 40 turnos mezclados tenía que buscar a ojo cuál era el suyo. Con
          el filtro, la primera fila de la tabla ya es un candidato real.

          Los botones llevan el número de turnos de cada trámite para que se
          vea de un golpe dónde hay trabajo, sin tener que filtrar para
          averiguarlo.

          `aria-pressed` y no un `role="tab"`: no hay paneles que se
          intercambien, es el mismo listado filtrado. Un lector de pantalla
          anuncia «Módulo, botón, activado» y funciona.
        */}
        {/*
          BUSCADOR DE PAPEL.

          Va encima de la tabla porque resuelve una duda que la tabla NO puede:
          la lista solo muestra turnos en espera, así que un papel ya tomado no
          aparece en ninguna parte. Aquí el operador teclea el código impreso
          y sabe si todavía vale.

          Se busca por CÓDIGO y no por folio: el folio se reinicia por trámite,
          así que «folio 1» existe varias veces el mismo día.

          Va FUERA del condicional de los filtros: sirve igual cuando solo hay
          un trámite en la cola, que es justo cuando más se usa.
        */}
        {cola.length > 0 && tramitesEnCola.length > 1 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-b border-gris-100 bg-gris-50/60 px-0 py-3">
            <span className="text-xs font-semibold uppercase tracking-wide text-gris-500">
              Trámite
            </span>
            <button
              type="button"
              onClick={() => {
                setFiltroTramite('')
                setPaginaCola(1)
              }}
              aria-pressed={filtroTramite === ''}
              className={`etiqueta cursor-pointer transition-colors ${
                filtroTramite === ''
                  ? 'bg-navy-800 text-white'
                  : 'bg-white text-gris-700 ring-1 ring-gris-200 hover:ring-gris-500'
              }`}
            >
              Todos
              {/*
                El número iba con `opacity-70`, que sobre el navy-800 del chip
                activo o el blanco del inactivo caía a 4.14:1 (mínimo 4.5).
                En vez de translucidez, un tono explícito por estado: el texto
                hereda el color del chip y se aclara solo cuando el chip es
                oscuro.
              */}
              <span
                className={`tabular-nums ${
                  filtroTramite === ''
                    ? 'text-white/85'
                    : 'text-gris-500'
                }`}
              >
                {cola.length}
              </span>
            </button>
            {tramitesEnCola.map((t) => {
              const activo = filtroTramite === t.clave
              return (
                <button
                  key={t.clave}
                  type="button"
                  onClick={() => {
                    // Al cambiar de filtro se vuelve a la primera página: si
                    // se quedara en la 3 y el filtro deja 4 turnos, la tabla
                    // saldría vacía.
                    setFiltroTramite(activo ? '' : t.clave)
                    setPaginaCola(1)
                  }}
                  aria-pressed={activo}
                  title={t.denominacion}
                  className={`etiqueta cursor-pointer transition-colors ${
                    activo
                      ? 'bg-navy-800 text-white'
                      : 'bg-white text-gris-700 ring-1 ring-gris-200 hover:ring-gris-500'
                  }`}
                >
                  {t.clave}
                  <span
                    className={`tabular-nums ${
                      activo ? 'text-white/85' : 'text-gris-500'
                    }`}
                  >
                    {t.n}
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {cargando ? (
          /* Mismo esqueleto que la tabla real: 6 columnas, 10 filas. Al llegar
             los datos no hay salto de altura. */
          <EsqueletoTabla columnas={5} filas={10} />
        ) : cola.length === 0 ? (
          <Vacio
            titulo="No hay nadie en espera"
            detalle="Los turnos emitidos y no atendidos se ordenan aquí por fecha de llegada."
          />
        ) : (
          <div className="transicion-datos overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gris-50 text-left text-xs text-gris-700">
                <tr>
                  <th
                    className="px-3 py-2 font-medium whitespace-nowrap"
                    title="Orden real de llamada (RN-017)"
                  >
                    Llamada
                  </th>
                  <th className="px-3 py-2 font-medium whitespace-nowrap">Folio</th>
                  <th className="px-3 py-2 font-medium">Trámite</th>
                  <th className="px-3 py-2 font-medium whitespace-nowrap">Emitido</th>
                  <th className="px-3 py-2 font-medium">
                    <span className="sr-only">Acciones</span>
                  </th>
                </tr>
              </thead>
              {/*
                `key` por página: React reutiliza las filas si solo cambian los
                datos, y entonces la animación de barrido no se volvería a
                disparar. Al cambiar la clave, el `tbody` se remonta y la
                animación CSS corre de nuevo en cada cambio de página.
              */}
              <tbody
                key={`pagina-${paginaActual}`}
                className={`divide-y divide-gris-100 ${
                  direccion === 'derecha' ? 'barrido-derecha' : 'barrido-izquierda'
                }`}
              >
                {colaPagina.map((f) => (
                  <tr
                    key={f.turno_id}
                    /*
                      El papel ya entregado se ilumina de azul, también en la
                      fila: en una tabla de diez, mirando solo el número azul
                      hay que barrer la columna; con la fila entera se ve de un
                      golpe cuántos papeles quedan en el montón.
                    */
                    className={`hover:bg-gris-50 ${
                      f.reclamado_en ? 'bg-azul-50/50' : ''
                    }`}
                  >
                    <td className="px-3 py-2.5">
                      {/*
                        El círculo se reserva para el que decide a quién
                        se llama. «Su pos.» es un dato de apoyo: va en
                        texto plano, con el numero claro pero sin gastar
                        un círculo y un borde.
                      */}
                      <span
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${
                          f.posicion_global === 1
                            ? 'bg-verde-50 text-verde-600 ring-2 ring-verde-500/40'
                            : 'bg-gris-100 text-gris-700'
                        }`}
                      >
                        {f.posicion_global}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {f.reclamado_en ? (
                        /*
                          El papel ya se entregó: el número se queda azul, con
                          la palomita y la fecha en el tooltip. No hay casilla
                          que desmarcar —la marca es de un solo sentido— y por
                          eso aquí ya no queda nada que pulsar.
                        */
                        <span
                          className="inline-flex items-center gap-1.5 rounded-lg bg-azul-50 px-2 py-1 font-bold text-azul-600"
                          title={`Este papel se entregó el ${formatearFechaHora(f.reclamado_en)}`}
                        >
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M20 6L9 17l-5-5" />
                          </svg>
                          {f.codigo_turno}
                          <span className="sr-only">, papel ya entregado</span>
                        </span>
                      ) : (
                        /*
                          LA CASILLA ESCONDIDA.

                          El papel del montón se entrega a alguien y el turno
                          sigue en WAITING: nada más lo distingue de los otros
                          once. El operador lo marca pulsando el propio código
                          (la casilla está detrás, invisible, para que el
                          nombre accesible sea «Marcar el turno C-002» y se
                          pueda hacer con el teclado). Se pulsa una vez y ya.

                          Un `<input type="checkbox">` de verdad y no un
                          `<span>`: así funciona con el teclado, con lectores
                          de pantalla y con el modo de alto contraste.
                        */
                        <label
                          className="inline-flex cursor-pointer items-center rounded-lg px-1 py-1 hover:bg-azul-50"
                          title="Pulse el código para marcar que este papel ya se entregó"
                        >
                          <input
                            type="checkbox"
                            className="peer sr-only"
                            disabled={ocupado}
                            onChange={() => void marcarReclamado(f)}
                            aria-label={`Marcar el turno ${f.codigo_turno}: el turno ya tiene dueño`}
                          />
                          <span className="rounded font-bold text-navy-800 peer-focus-visible:ring-2 peer-focus-visible:ring-azul-500 peer-focus-visible:ring-offset-2">
                            {f.codigo_turno}
                          </span>
                        </label>
                      )}
                    </td>
                    <td className="min-w-[9rem] px-3 py-2.5 text-gris-700">
                      {f.denominacion_tramite}
                      
                    </td>
                    <td
                      className="px-3 py-2.5 whitespace-nowrap text-xs tabular-nums text-gris-700"
                      title={formatearFechaHora(f.creado_en)}
                    >
                      {formatearSoloHora(f.creado_en)}
                    </td>
                    <td className="px-3 py-2.5">
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {/*
                        REDIRIGIR (P10). Antes, la única manera de atender
                        a otro que no era el siguiente era omitir al
                        llamado: es decir, quemar el turno de ese
                        ciudadano. Aquí se llama a quien sea, y los demás
                        siguen en la cola.
                      */}
                      <div className="flex justify-end gap-1.5">
                        {/*
                          QR DEL TURNO (RF-006).

                          El lote no puede traer QR: de una emisión masiva
                          salen cientos de folios y no hay nadie delante para
                          escanearlos. El código se pide aquí, cuando el
                          ciudadano ya está en la ventanilla.

                          Va primero porque es justo lo que se hace al
                          entregar el turno al ciudadano.
                        */}
                        <button
                          type="button"
                          onClick={() => void abrirQr(f)}
                          disabled={ocupado}
                          className="boton-secundario px-2.5 py-1.5"
                          title="Mostrar el código QR de este turno para entregarlo"
                          aria-label={`Mostrar el código QR del turno ${f.codigo_turno}`}
                        >
                          <span
                            className="bi--qr-code-scan text-xl"
                            aria-hidden="true"
                          />
                        </button>

                        {/*
                          CANCELAR EL AVISO PROGRAMADO.

                          El aviso que el operador programa a los que siguen
                          en la cola se puede quitar: cambió de opinión con
                          los minutos, o la cola cambió y ya no tiene
                          sentido avisar a ese turno. Antes no había forma
                          de hacerlo desde la consola, y eso dejaba al
                          operador atrapado: el botón de «Preparar al
                          siguiente» daba error y no había salida.
                        */}
                        {f.tiene_aviso_programado && (
                          <button
                            type="button"
                            onClick={() => void cancelarAviso(f)}
                            disabled={ocupado}
                            className="boton-secundario whitespace-nowrap px-3 py-1.5 text-xs"
                            title={`Quitar el aviso programado de ${f.codigo_turno}`}
                            aria-label={`Cancelar el aviso programado del turno ${f.codigo_turno}`}
                          >
                            Quitar aviso
                          </button>
                        )}

                        {/*
                          Un turno emitido por error (trámite equivocado)
                          no se podía cancelar: había que llamarlo y
                          cancelarlo, dejando un rastro absurdo. La base
                          sí lo permite (WAITING -> CANCELLED); faltaba
                          el botón (Nielsen H3).
                        */}
                        <button
                          type="button"
                          onClick={() => setCancelando(f)}
                          disabled={ocupado || !periodoAbierto}
                          className="rounded-lg px-2 py-1.5 text-gris-500 transition-colors hover:bg-rojo-50 hover:text-rojo-600"
                          title="Cancelar este turno (el ciudadano verá que su turno fue cancelado)"
                          aria-label={`Cancelar el turno ${f.codigo_turno}`}
                        >
                          <span
                            className="bi--trash-fill text-base"
                            aria-hidden="true"
                          />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/*
          El paginador va dentro de la tarjeta, al pie de la tabla, para que se
          lea como parte de ella y no como una sección aparte.
        */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-gris-100 px-0 py-4">
          <p className="text-xs text-gris-500" role="status" aria-live="polite">
            {colaFiltrada.length === 0
              ? 'Sin turnos en espera'
              : `Mostrando ${(paginaActual - 1) * POR_PAGINA + 1}–${Math.min(
                  paginaActual * POR_PAGINA,
                  colaFiltrada.length,
                )} de ${colaFiltrada.length}`}
          </p>
          <Paginador
            total={colaFiltrada.length}
            pagina={paginaActual}
            porPagina={POR_PAGINA}
            onCambiar={setPaginaCola}
          />
        </div>

          </section>
        </div>
      </div>


      {/*
        LOS RETIRADOS (RF-033).

        Cuando el titular se opone al tratamiento, el turno se cancela: el
        derecho a oponerse exige cesar, no esperar. Por eso **no está en la
        cola de espera** (esa solo trae los que esperan) y, sin ningún aviso,
        el turno desaparecía de la pantalla sin dejar rastro: el operador no
        sabía si el ciudadano se había retirado o si el sistema lo había
        perdido.

        Antes esto era una tarjeta en mitad de la página, con el texto que
        había escrito el ciudadano. Ocupaba sitio todo el día para un suceso
        ocasional, y una opinión ajena acababa presidiendo la consola. Ahora
        es una notificación flotante y breve: dice qué turno se retiró, no se
        llama, y se va sola. La constancia con la consideración entera sigue
        en el historial, que es donde se consulta.
      */}
      {retirados.length > 0 && !retiradosVistos && (
        <NotificacionRetirados
          retirados={retirados}
          onCerrar={() => setRetiradosVistos(true)}
        />
      )}



      {/*
        CIERRE DE PERIODO (Nielsen H5: prevención de errores).
        Cerrar el periodo marca como OMITIDOS todos los turnos en espera y los
        llamados, y no tiene vuelta atrás. Con un solo clic se quemaba la cola
        entera de la jornada. Ahora pide confirmación y dice exactamente
        cuántos turnos se van a perder.
      */}
      {/*
        QR DEL TURNO (RF-006).

        Se muestra en un diálogo y no en la fila de la tabla: el código
        necesita tamaño para escanearse desde un teléfono, y la tabla ya va
        apretada. Aquí se puede imprimir o dejar en pantalla para que el
        ciudadano lo escanee.
      */}
      {qrTurno && (
        <Modal titulo={`Código QR · ${qrTurno.codigo}`} onCerrar={() => setQrTurno(null)}>
          {/*
            `impresion-boleto`: al imprimir, el CSS deja visible SOLO esta
            tarjeta y oculta el resto de la página. Es el mismo mecanismo del
            boleto recién emitido, para que el papel salga igual en los dos
            casos.
          */}
          <div className="impresion-boleto space-y-4 text-center">
            <p className="text-sm text-gris-700">
              Entregue este código al ciudadano. Al escanearlo verá su turno y su
              posición en la fila.
            </p>

            {/*
              El QR con «abrir enlace» anclado en su esquina superior derecha.

              Va aquí y no en la fila de botones porque su significado es
              «abrir ESTO»: pegado al código, la relación se entiende sin
              leer nada. Es la salida de emergencia (QR borroso, impresora
              caída, ciudadano sin cámara), por eso se queda discreto y con
              nombre accesible propio.
            */}
            <div className="relative mx-auto w-fit rounded-xl bg-gris-50 p-4 no-imprimir">
              <CodigoQR valor={urlQr} tamano={240} />
              <a
                href={urlQr}
                target="_blank"
                rel="noreferrer"
                className="absolute right-2 top-2 rounded-lg bg-white/90 p-1 text-gris-700 shadow-sm transition-colors hover:bg-white hover:text-azul-600"
                aria-label="Abrir el enlace del turno en otra pestaña. Solo si el QR no sirvió."
                title="Solo si el QR no sirvió. Abre el turno en otra pestaña."
              >
                <span className="ci--external-link" aria-hidden="true" />
              </a>
            </div>

            {/* El QR que se imprime, sin el botón encima. */}
            <div className="hidden print:flex justify-center rounded-xl bg-gris-50 p-4">
              <CodigoQR valor={urlQr} tamano={240} />
            </div>

            <p className="font-mono text-2xl font-black tracking-tight text-navy-800">
              {qrTurno.codigo}
            </p>

            {/*
              COPIAR, pegado al enlace que copia. El botón va encima del texto
              y no en la fila inferior: antes había que adivinar qué copiaba.
              Ahora está donde está lo que copia.
            */}
            <div className="mx-auto w-full max-w-md">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-gris-500">
                  Enlace del turno
                </span>
                <button
                  type="button"
                  onClick={() => void copiarQr()}
                  className="rounded-lg p-1.5 text-gris-700 transition-colors hover:bg-gris-50 hover:text-azul-600"
                  aria-label="Copiar el enlace del turno"
                  title="Copiar el enlace del turno"
                >
                  <span className="andrsrxn--copy" aria-hidden="true" />
                </button>
              </div>
              <p className="break-all rounded-lg bg-gris-50 px-3 py-2 font-mono text-xs text-azul-600 no-imprimir">
                {urlQr}
              </p>
            </div>
            <p className="text-xs text-gris-500">
              No contiene datos personales: solo el número aleatorio del turno.
            </p>

            <div className="no-imprimir flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setQrTurno(null)} className="boton-secundario">
                Cerrar
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="boton-primario whitespace-nowrap"
              >
                Imprimir QR
              </button>
            </div>

            {/*
              `role="status"`: el aviso de copiado aparece sin recargar, y un
              lector de pantalla no se enteraría de que la acción se hizo
              (WCAG 4.1.3).
            */}
            <p role="status" aria-live="polite" className="sr-only">
              {copiadoQr ? 'Enlace copiado al portapapeles' : ''}
            </p>
          </div>
        </Modal>
      )}

      {confirmandoCierre && periodoAbierto && (
        <Modal titulo="Cerrar el periodo" onCerrar={() => setConfirmandoCierre(false)}>
          <div className="space-y-4">
            <p className="text-sm text-gris-700">
              Al cerrar el periodo <strong>{formatearFecha(periodoAbierto.clave)}</strong>:
            </p>
            <ul className="space-y-2 rounded-lg bg-ambar-50 p-3 text-sm text-ambar-600">
              <li>
                <strong>{cola.length}</strong>{' '}
                {cola.length === 1 ? 'turno en espera' : 'turnos en espera'} quedarán como
                omitidos.
              </li>
              <li>
                <strong>{actuales.length}</strong>{' '}
                {actuales.length === 1 ? 'turno' : 'turnos'} en atención o llamados
                quedarán sin resolver.
              </li>
              <li>No se podrán emitir más turnos hoy.</li>
            </ul>
            <p className="text-xs text-gris-500">
              Los ciudadanos afectados verán que su turno no fue atendido. Si desean
              otro turno, deberán pedirlo de nuevo.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmandoCierre(false)}
                className="boton-secundario"
              >
                Volver
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmandoCierre(false)
                  void cerrar()
                }}
                disabled={ocupado}
                className="boton-peligro"
              >
                Sí, cerrar el periodo
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/*
        CANCELAR UN TURNO EN ESPERA (Nielsen H3: control del usuario).
        La base lo permite (WAITING -> CANCELLED) y el operador no tenía
        cómo: un turno emitido con el trámite equivocado obligaba a
        llamarlo y luego cancelarlo, dejando un rastro absurdo.
      */}
      {cancelando && (
        <Modal titulo={`Cancelar el turno ${cancelando.codigo_turno}`} onCerrar={() => setCancelando(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const motivo = (
                document.getElementById('motivo-turno') as HTMLTextAreaElement | null
              )?.value
              if (!motivo?.trim() || !cancelando) return
              const turno = cancelando
              void conTurno(
                () => cancelarTurno(turno.turno_id, motivo.trim()),
                `Turno ${turno.codigo_turno} cancelado.`,
              )
              setCancelando(null)
            }}
            className="space-y-4"
          >
            <p className="text-sm text-gris-700">
              Se cancela el turno <strong>{cancelando.codigo_turno}</strong> (
              {cancelando.denominacion_tramite}). El ciudadano verá:{' '}
              <em>«Su turno fue cancelado»</em>.
            </p>
            <p className="text-xs text-gris-500">
              Para un turno emitido con el trámite equivocado, esta es la forma
              correcta: no llega a llamarse y no ocupa lugar en la cola.
            </p>
            <Campo etiqueta="Motivo">
              <textarea
                id="motivo-turno"
                required
                rows={3}
                className="campo"
                placeholder="Por ejemplo: se emitió con el trámite equivocado"
              />
            </Campo>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelando(null)} className="boton-secundario">
                Volver
              </button>
              <button type="submit" className="boton-peligro">
                Cancelar el turno
              </button>
            </div>
          </form>
        </Modal>
      )}

      {modalMotivo && (
        <Modal
          titulo={modalMotivo.accion === 'omitir' ? 'Omitir turno' : 'Cancelar turno'}
          onCerrar={() => setModalMotivo(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const motivo = (
                document.getElementById('motivo-turno') as HTMLTextAreaElement | null
              )?.value
              if (!motivo?.trim()) return
              const t = modalMotivo.turno
              void conTurno(
                () =>
                  modalMotivo.accion === 'omitir'
                    ? omitirTurno(t.turno_id, motivo.trim())
                    : cancelarTurno(t.turno_id, motivo.trim()),
                modalMotivo.accion === 'omitir' ? 'Turno omitido.' : 'Turno cancelado.',
              )
              setModalMotivo(null)
            }}
            className="space-y-4"
          >
            <p className="text-sm text-gris-700">
              {modalMotivo.accion === 'omitir'
                ? 'El ciudadano NO se presentó. Su turno queda como omitido y el ve: ' +
                  'Su turno no fue atendido. Si desea otro turno, acuda a ventanilla. ' +
                  'No se repone: el lugar perdido no se recupera.'
                : 'Se CANCELA la solicitud. El ciudadano ve: ' +
                  'Su turno fue cancelado. Esta accion no se puede reponer.'}
            </p>
            <p className="text-xs text-gris-500">
              El motivo queda registrado en el historial del turno (RF-012, RF-016).
              <strong className="block text-ambar-600">
                No escriba aquí el nombre ni el teléfono del ciudadano: el motivo
                queda guardado y no se puede modificar después.
              </strong>
            </p>
            <Campo etiqueta="Motivo">
              <textarea
                id="motivo-turno"
                required
                rows={3}
                className="campo"
                placeholder={
                  modalMotivo.accion === 'omitir'
                    ? 'Por ejemplo: el ciudadano no se presentó'
                    : 'Por ejemplo: el ciudadano desistió del trámite'
                }
              />
            </Campo>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setModalMotivo(null)} className="boton-secundario">
                Cancelar
              </button>
              <button
                type="submit"
                className={modalMotivo.accion === 'omitir' ? 'boton-secundario' : 'boton-peligro'}
              >
                {modalMotivo.accion === 'omitir' ? 'Omitir' : 'Cancelar turno'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/*
        El lote emitido se confirma con una notificación flotante, no con una
        tarjeta. Antes ocupaba un `<section className="tarjeta">` entero con su
        título, el total y una fila de folios, y quedaba ahí el resto de la
        jornada. Era demasiado peso para un dato que se consulta una vez.
      */}
{loteEmitido && (
        <NotificacionLote
          total={loteEmitido.total}
          codigos={loteEmitido.turnos.map((t) => t.codigo)}
          onCerrar={() => setLoteEmitido(null)}
        />
      )}

      {avisando && (
  <Modal
    titulo="Preparar al siguiente turno"
    onCerrar={() => setAvisando(null)}
  >
    <div className="aviso-modal">
      <div className="aviso-campana" aria-hidden="true" />

      <p className="text-sm text-gris-700">
        <strong className="font-semibold text-navy-800">{avisando.codigo_turno}</strong>{' '}
        está en atención. Elige con cuánta anticipación quieres avisar a los
        próximos de la cola para que se preparen: recibirán un push que dice
        que su turno está por llegar.
      </p>

      <div className="aviso-modal-opciones mt-1 flex flex-wrap justify-center gap-2">
        {minutosAviso.map((m) => (
          <button
            key={m}
            type="button"
            onClick={async () => {
              const { ok, resultado } = await ejecutar(
                () => programarAvisoSiguiente(m, null),
                `Aviso enviado: los turnos que siguen en la cola ya saben que su turno llega en unos ${m} minutos.`,
              )
              /*
                El aviso no espera al cron. La base lo dispara cada minuto,
                y el operador acaba de decidir que estos turnos deben saber
                YA que su turno llega en unos minutos. Así que se pide el
                envío uno por uno, en el acto.

                El mensaje lo pone la base, que es quien sabe la posición
                de cada turno en la cola y cuántos minutos le faltan.
              */
              if (ok && resultado) {
                const turnos = resultado as RespuestaProgramarAviso
                for (const t of turnos.turnos ?? []) {
                  await avisarTurnoAhora(t.turno_id)
                }
              }
              setAvisando(null)
            }}
            disabled={ocupado}
            className="boton-secundario boton-aviso-minutos px-4 py-2 text-sm"
          >
            {m} min
          </button>
        ))}
      </div>

      <p className="mt-2 text-[11px] leading-snug text-gris-500">
        Se avisará a tantos turnos como lugares de atención ocupados haya
        ahora, con un mínimo de uno. El aviso no reserva la ventanilla: solo
        dice «su turno está por llegar», que es cierto para todos.
        {/*
          Si algún turno de la cola ya tiene aviso, elegir otra cantidad de
          minutos lo REPROGRAMA: no se pisa el aviso de otra ventanilla, pero
          el propio sí se cambia. Antes esto daba error y el operador se
          quedaba atrapado, sin forma de quitar el aviso.
        */}
        {cola.some((x) => x.tiene_aviso_programado) && (
          <span className="mt-1 block">
            Los turnos que ya tienen aviso se reprograman con los minutos
            que elijas. Para quitarlo del todo, usa «Quitar aviso» en su
            fila de la cola.
          </span>
        )}
      </p>
    </div>
  </Modal>
)}
    </>
  )
}

/**
 * Una tarjeta de cifra (la de la fila de arriba de la consola).
 *
 * La primera va en azul: es la que el operador mira de un vistazo, la que
 * cambia con cada llamada. Las demas se quedan en blanco para que la
 * jerarquia se lea sin ayuda.
 */
function TarjetaCifra({
  rotulo,
  valor,
  pie,
  icono,
  destacado = false,
}: {
  rotulo: string
  valor: string
  pie: string
  icono: 'persona' | 'lista' | 'grafico'
  destacado?: boolean
}) {
  const trazos: Record<typeof icono, ReactNode> = {
    persona: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </>
    ),
    lista: <path d="M4 7h16M4 12h10M4 17h7" />,
    grafico: (
      <>
        <path d="M3 20h18" />
        <rect x="5" y="10" width="3.4" height="7" rx="1" />
        <rect x="10.3" y="6" width="3.4" height="11" rx="1" />
        <rect x="15.6" y="13" width="3.4" height="4" rx="1" />
      </>
    ),
  }
  return (
    /*
      Tarjeta de cifra con el estilo de tarjeta «de cristal mate».

      `--cifra-fondo` y `--cifra-grano` son las dos variables que el overlay
      necesita; se declaran aquí y no en el CSS para que la tarjeta destacada
      (azul) tenga su propio grano en vez del gris.
    */
    <div
      className="cifra"
      style={
        destacado
          ? ({ '--cifra-fondo': '#0f66d4', '--cifra-grano': '#0a4a9e' } as React.CSSProperties)
          : ({ '--cifra-fondo': '#eef3f9', '--cifra-grano': '#a8b7c9' } as React.CSSProperties)
      }
    >
      <div className="cifra-velo" />
      <div
        className={`cifra-cuerpo ${
          destacado ? 'bg-azul-600 text-white' : 'bg-white text-navy-900'
        }`}
      >
        <p
          className={`flex items-center gap-2 text-xs font-semibold uppercase tracking-wide ${
            destacado ? 'text-azul-100' : 'text-gris-700'
          }`}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {trazos[icono]}
          </svg>
          {rotulo}
        </p>
        <p className="mt-1.5 text-3xl font-black leading-none tracking-tight">{valor}</p>
        <p className={`mt-1.5 text-xs ${destacado ? 'text-azul-100' : 'text-gris-700'}`}>
          {pie}
        </p>
      </div>
    </div>
  )
}

/**
 * Emisión masiva de turnos (migración 009).
 *
 * Dos formas de llenar el lote, que es lo que se pidió:
 *   - Repartir un total entre varios trámites (100 = 25 + 25 + 50).
 *   - Poner cuántos de cada trámite por separado.
 *
 * En ambos casos lo que viaja a la base es la misma lista de lotes, y la base
 * emite todo en una sola transacción: o salen todos, o no sale ninguno.
 */
function EmisionMasiva({
  tramites,
  lotes,
  onCambiar,
  onEmitir,
  ocupado,
}: {
  tramites: Tramite[]
  lotes: LoteTurnos[]
  onCambiar: (l: LoteTurnos[]) => void
  onEmitir: () => void
  ocupado: boolean
}) {
  /** Cómo se reparte: por cantidades sueltas o repartiendo un total. */
  const [total, setTotal] = useState('100')

  /*
   * Contador que se incrementa en cada reparto.
   *
   * Un `<input type="number">` no puede animar su contenido: el texto lo
   * dibuja el navegador, no el DOM, así que no hay nodo al que aplicarle una
   * animación. La solución es cambiar la `key` del input cuando se reparte:
   * React lo desmonta y lo monta de nuevo, y el navegador vuelve a pintar el
   * campo desde cero con la clase de animación puesta.
   *
   * Es más barato que construir un contador de cifras con spans, y para un
   * campo de formulario el remontaje no pierde nada: el valor llega por
   * `value`.
   */
  const [repartos, setRepartos] = useState(0)

  const filas = lotes.length > 0 ? lotes : tramites.slice(0, 2).map((t) => ({ tramite: t.clave, cantidad: 0 }))
  const suma = filas.reduce((n, l) => n + (Number(l.cantidad) || 0), 0)

  function cambiarCantidad(clave: string, cantidad: number) {
    const base = filas.map((l) => (l.tramite === clave ? { ...l, cantidad } : l))
    onCambiar(base)
  }

  /** Reparte el total a partes iguales y deja el sobrante en el primero. */
  function repartir(totalTexto: string) {
    const n = Math.max(0, Math.floor(Number(totalTexto) || 0))
    if (filas.length === 0) return
    const porCabeza = Math.floor(n / filas.length)
    const sobrante = n - porCabeza * filas.length
    onCambiar(
      filas.map((l, i) => ({ ...l, cantidad: porCabeza + (i === 0 ? sobrante : 0) })),
    )
    // Dispara la animación de las cifras al llegar al campo.
    setRepartos((n) => n + 1)
  }

  return (
    <div className="space-y-3">
      {/* Se elimina la segunda fila de pestañas. Antes había dos controles
          casi idénticos apilados («Un turno/Varios turnos» y «Por trámite/
          Repartir total») y no se distinguía cuál cambiaba qué. Ahora el
          reparto del total es un campo opcional DENTRO del mismo formulario,
          con su propia etiqueta, así que no compiten dos filas iguales. */}
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Campo etiqueta="Repartir un total (opcional)">
            <div className="flex gap-1.5">
              <input
                type="number"
                min={1}
                className="campo flex-1"
                placeholder="ej. 100"
                value={total}
                onChange={(e) => setTotal(e.target.value)}
              />
              <BotonRepartir
                onClick={() => repartir(total)}
                disabled={!total || Number(total) <= 0}
                className="shrink-0"
              >
                Repartir
              </BotonRepartir>
            </div>
          </Campo>
        </div>
      </div>
      <p className="text-[11px] leading-snug text-gris-700">
        Escriba cuántos quiere de cada trámite, o un total y pulse «Repartir»
        para dividirlo en partes iguales.
      </p>

      <div className="space-y-1.5">
        {filas.map((l) => {
          const t = tramites.find((x) => x.clave === l.tramite)
          return (
            <div
              key={l.tramite}
              className="fila-reparto group flex items-center gap-2 rounded-lg px-2 py-1.5"
            >
              <label className="min-w-0 flex-1 truncate text-xs text-gris-700">
                <span className="font-semibold">{l.tramite}</span>
                {t ? ` — ${t.denominacion}` : ''}
              </label>

              {/*
                Contador − / + con el número en medio.

                Antes era un `<input type="number">` suelto, con las flechas
                nativas del navegador: en Chrome son dos triángulos de 6 px
                pegados al borde y en Firefox una columna gris distinta. No
                quedaban igual en ningún navegador y en pantalla táctil eran
                casi imposibles de acertar.

                Ahora son botones de 26 px (el mínimo cómodo para un dedo),
                con el valor como input de ancho fijo en medio.
              */}
              <div className="contador-turnos shrink-0">
                <button
                  type="button"
                  onClick={() => cambiarCantidad(l.tramite, Math.max(0, l.cantidad - 1))}
                  disabled={l.cantidad <= 0}
                  aria-label={`Restar uno a ${l.tramite}`}
                  className="contador-turnos-boton"
                >
                  <span className="contador-turnos-signo" aria-hidden="true" />
                </button>
                <input
                  /*
                   * La `key` incluye el número de repartos: al pulsar
                   * «Repartir» cambia, React vuelve a montar el campo y la
                   * clase `cifra-sube` arranca la animación de entrada.
                   *
                   * Sin `repartos` en la clave, el input solo se actualizaría
                   * de valor y no habría animación: el número aparecería de
                   * golpe.
                   */
                  key={`${l.tramite}-${repartos}`}
                  type="number"
                  min={0}
                  aria-label={`Cantidad para ${l.tramite}`}
                  className={`contador-turnos-valor ${
                    repartos > 0 && l.cantidad > 0 ? 'cifra-sube' : ''
                  }`}
                  value={l.cantidad}
                  onChange={(e) => cambiarCantidad(l.tramite, Number(e.target.value) || 0)}
                />
                <button
                  type="button"
                  onClick={() => cambiarCantidad(l.tramite, l.cantidad + 1)}
                  aria-label={`Sumar uno a ${l.tramite}`}
                  className="contador-turnos-boton"
                >
                  <span className="contador-turnos-signo contador-turnos-signo--mas" aria-hidden="true" />
                </button>
              </div>

              {/*
                Quitar del reparto. No borra el trámite del catálogo: solo lo
                saca de este lote. Por eso el icono es una papelera y no una
                «X», que sugeriría cerrar algo.
              */}
              <button
                type="button"
                onClick={() => onCambiar(filas.filter((x) => x.tramite !== l.tramite))}
                aria-label={`Sacar ${l.tramite} del reparto`}
                className="boton-quitar-reparto shrink-0"
              >
                <span className="icono-papelera" aria-hidden="true" />
              </button>
            </div>
          )
        })}
      </div>

      {/*
        Añadir trámites al lote: uno a uno, o todos de golpe.

        El botón alterna entre «Añadir todos» y «Quitar todos» según si el lote
        ya está completo:

          faltan trámites → «Añadir todos»  (mete los que faltan)
          están todos     → «Quitar todos»  (vacía el lote)

        Antes, al añadir todos el botón desaparecía y no había forma de
        deshacerlo sin sacar los trámites uno por uno con la papelera. Alternar
        deja el regreso a un clic.

        El selector de trámite suelto solo se muestra mientras falte alguno: si
        ya están todos dentro, su lista estaría vacía.
      */}
      <div className="flex flex-col items-center gap-1.5">
        {tramites.length > filas.length && (
          <Selector
            etiqueta="Añadir otro trámite al reparto"
            className="w-full"
            /*
             * El valor siempre es `''`: este control es una ACCIÓN, no una
             * selección. Al elegir un trámite se añade a la lista y el campo
             * vuelve a su texto inicial, para poder añadir otro seguido.
             *
             * Por eso `onCambiar` añade y no guarda nada.
             */
            valor=""
            onCambiar={(clave) => {
              if (clave) onCambiar([...filas, { tramite: clave, cantidad: 0 }])
            }}
            opciones={[
              { valor: '', etiqueta: 'Añadir otro trámite…' },
              ...tramites
                .filter((t) => !filas.some((l) => l.tramite === t.clave))
                .map((t) => ({ valor: t.clave, etiqueta: `${t.clave} — ${t.denominacion}` })),
            ]}
          />
        )}
        {tramites.length > 0 && (
          <button
            type="button"
            onClick={() =>
              tramites.length > filas.length
                ? /* Añadir: se conservan las cantidades ya escritas y los
                     trámites nuevos entran en cero. */
                  onCambiar(
                    tramites.map((t) => {
                      const ya = filas.find((l) => l.tramite === t.clave)
                      return { tramite: t.clave, cantidad: ya ? ya.cantidad : 0 }
                    }),
                  )
                : /* Quitar: se vacía el lote entero. */
                  onCambiar([])
            }
            /*
             * `self-center` lo centra en la columna: el botón es más estrecho
             * que el selector de arriba y, alineado a la izquierda, quedaba
             * colgando de una esquina.
             */
            className={`boton-secundario self-center text-xs ${
              tramites.length > filas.length ? '' : 'boton-quitar-todos'
            }`}
          >
            {tramites.length > filas.length ? 'Añadir todos' : 'Quitar todos'}
          </button>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-gris-200 pt-2.5">
        <span className="text-xs text-gris-700">Total a emitir</span>
        <span className="text-lg font-black text-navy-800">{suma}</span>
      </div>

      {/*
        Mismo componente que el botón de un turno: el efecto del boleto (el
        icono se estira y el texto se desvanece al pasar el cursor) es ya la
        señal visual de «esto emite turnos», así que también aplica al lote.
        Antes era un `boton-primario` plano y los dos botones de emisión se
        veían distintos sin motivo.
      */}
      <BotonEmitir
        onClick={onEmitir}
        disabled={ocupado || suma <= 0}
        className="w-full"
      >
        {suma > 0 ? `Emitir ${suma} turnos` : 'Emitir lote'}
      </BotonEmitir>
      <p className="text-[11px] leading-snug text-gris-500">
        Si un trámite del lote falla, no se emite ninguno: el lote es completo o no
        existe.
      </p>
    </div>
  )
}
