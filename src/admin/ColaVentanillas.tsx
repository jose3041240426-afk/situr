import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import BotonLlamar from '../components/BotonLlamar'
import { estadoVentanillas, solicitarTurnoVentanilla, llamarTurnoAsignado, repetirLlamada, iniciarAtencion, finalizarTurno, cancelarTurno, omitirTurno, solicitarTransferencia, programarAvisoSiguiente, opcionesAviso, proponerSiguienteTurno } from '../lib/rpc'
import type { RespuestaEstadoVentanillas, Ventanilla, FilaColaVentanilla, TurnoAsignado, RespuestaProgramarAviso, PropuestaSiguiente } from '../lib/tipos'
import { supabase } from '../lib/supabase'
import { useTransferencias } from '../lib/transferencias'
import { AlertBanner } from '../components/ui/alert-banner'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'

const ESTADO_COLOR: Record<string, string> = {
  DISPONIBLE: 'bg-azul-100 text-azul-700 border-azul-500',
  ATENDIENDO: 'bg-azul-500 text-white border-azul-500',
}

const ESTADO_TEXTO: Record<string, string> = {
  DISPONIBLE: 'Disponible',
  ATENDIENDO: 'Atendiendo',
}

export default function ColaVentanillas() {
  const reducirMovimiento = useReducedMotion()
  const colaScrollRef = useRef<HTMLDivElement>(null)
  const [datos, setDatos] = useState<RespuestaEstadoVentanillas | null>(null)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null) // modulo_id en acción
  const [aviso, setAviso] = useState<string | null>(null)
  const [modalTurno, setModalTurno] = useState<TurnoAsignado | null>(null)
  const [modalVentanilla, setModalVentanilla] = useState<Ventanilla | null>(null)
  const [avisando, setAvisando] = useState<TurnoAsignado | null>(null)
  const [propuesta, setPropuesta] = useState<PropuestaSiguiente | null>(null)
  const [minutosAviso, setMinutosAviso] = useState<number[]>([])
  const [modalEliminar, setModalEliminar] = useState(false)
  const [accionando, setAccionando] = useState(false)
  const [errorModalAviso, setErrorModalAviso] = useState<string | null>(null)
  const [timerSegundos, setTimerSegundos] = useState(0)
  const [timerActivo, setTimerActivo] = useState(false)
  const [modalTransferir, setModalTransferir] = useState(false)
  const { publicar, registrarRefrescar } = useTransferencias()

  function nombreVentanilla(codigo: string): string {
    const m = codigo.match(/^V(\d+)$/i)
    return m ? `Ventanilla ${m[1]}` : codigo
  }

  const cargar = useCallback(async () => {
    try {
      const d = await estadoVentanillas()
      setDatos(d)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la cola.')
    } finally {
      setCargando(false)
    }
  }, [])

  useEffect(() => {
    cargar()
    const id = window.setInterval(cargar, 4000)
    return () => window.clearInterval(id)
  }, [cargar])

  useEffect(() => {
    if (!aviso) return
    const t = window.setTimeout(() => setAviso(null), 4000)
    return () => window.clearTimeout(t)
  }, [aviso])

  // Publica los pendientes de MI ventanilla al contexto de la cabecera global
  useEffect(() => {
    const mia = datos?.ventanillas?.find(v => v.es_mia)
    publicar(mia?.transferencias_pendientes ?? [], mia?.codigo ?? null)
  }, [datos, publicar])

  // Registra la función de recarga para que el panel de la cabecera pueda refrescar
  useEffect(() => {
    registrarRefrescar(cargar)
  }, [cargar, registrarRefrescar])

  async function solicitar(moduloId: string) {
    setOcupado(moduloId)
    setAviso(null)
    try {
      const r = await solicitarTurnoVentanilla(moduloId)
      if (r.servido) {
        /*
         * El aviso «asignado a ventanilla N» lo encola la base al cambiar el
         * turno (mig 61): así también sale cuando el reparto es automático,
         * que es justo cuando antes se retrasaba hasta un minuto.
         */
        setAviso('Turno asignado a la ventanilla.')
      } else {
        setAviso('No fue posible asignar un turno ahora. La ventanilla permanece en la cola de espera.')
      }
      await cargar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'No se pudo solicitar el turno.')
    } finally {
      setOcupado(null)
    }
  }

  // Timer del modal
  useEffect(() => {
    if (!timerActivo) return
    const id = window.setInterval(() => {
      setTimerSegundos(s => {
        if (s <= 1) {
          setTimerActivo(false)
          return 0
        }
        return s - 1
      })
    }, 1000)
    return () => window.clearInterval(id)
  }, [timerActivo])

  function cerrarModal() {
    setModalTurno(null)
    setModalVentanilla(null)
    setTimerActivo(false)
    setTimerSegundos(0)
    setModalTransferir(false)
  }

  async function manejarLlamar() {
    if (!modalTurno) return
    setAccionando(true)
    try {
      await llamarTurnoAsignado(modalTurno.turno_id)
      /*
       * El aviso al ciudadano lo encola la BASE, en el mismo momento en que
       * el turno pasa a CALLED (mig 61). Aquí no se manda: si lo mandara
       * también el navegador, el ciudadano recibiría dos alertas, porque el
       * Service Worker usa `renotify: true`.
       */
      setAviso('Turno llamado.')
      // Iniciar timer de 15 minutos para el aviso
      setTimerSegundos(15 * 60)
      setTimerActivo(true)
      cerrarModal()
      await cargar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'No se pudo llamar el turno.')
    } finally {
      setAccionando(false)
    }
  }

  /**
   * «Repetir llamado»: el turno YA está en CALLED, así que hay que usar
   * `repetir_llamada` y no `llamar_turno_asignado`, que exige ASIGNED y
   * rechazaría la operación con «El turno no está asignado».
   *
   * El aviso al ciudadano lo encola la BASE al cambiar `llamado_en`
   * (mig 61): el navegador no lo manda, para que no suene dos veces.
   *
   * El modal se queda abierto: repetir suele hacerse más de una vez y
   * cerrarlo obligaría a volver a abrir el turno.
   */
  async function manejarRepetir() {
    if (!modalTurno) return
    setAccionando(true)
    try {
      await repetirLlamada(modalTurno.turno_id)
      setAviso('Llamada repetida.')
      /*
       * El timer «Aviso al siguiente en» es del aviso programado a la cola,
       * no del repetir: no se reactiva aquí, para no confundir.
       */
      await cargar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'No se pudo repetir la llamada.')
    } finally {
      setAccionando(false)
    }
  }

  async function manejarIniciarAtencion() {
    if (!modalTurno) return
    setAccionando(true)
    try {
      await iniciarAtencion(modalTurno.turno_id)
      setAviso('Atención iniciada.')
      cerrarModal()
      await cargar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'No se pudo iniciar la atención.')
    } finally {
      setAccionando(false)
    }
  }

  async function manejarFinalizar() {
    if (!modalTurno) return
    setAccionando(true)
    try {
      await finalizarTurno(modalTurno.turno_id)
      setAviso('Turno finalizado.')
      setTimerActivo(false)
      cerrarModal()
      await cargar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'No se pudo finalizar el turno.')
    } finally {
      setAccionando(false)
    }
  }

  async function manejarAvisar() {
    if (!modalTurno) return
    setAvisando(modalTurno)
    setPropuesta(null)
    setErrorModalAviso(null)
    try {
      setMinutosAviso(await opcionesAviso())
    } catch {
      setMinutosAviso([5, 10, 15])
    }
    try {
      setPropuesta(await proponerSiguienteTurno(null, null))
    } catch {
      setPropuesta(null)
    }
  }

  async function manejarEliminar() {
    if (!modalTurno) return
    setModalEliminar(true)
  }

  async function manejarOmitir() {
    if (!modalTurno) return
    setAccionando(true)
    try {
      await omitirTurno(modalTurno.turno_id, 'Omitido por el operador')
      setAviso('Turno omitido.')
      setTimerActivo(false)
      cerrarModal()
      await cargar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'No se pudo omitir el turno.')
    } finally {
      setAccionando(false)
    }
  }

  async function confirmarEliminar() {
    if (!modalTurno) return
    setAccionando(true)
    try {
      await cancelarTurno(modalTurno.turno_id, 'Eliminado por operador')
      setAviso('Turno eliminado.')
      setTimerActivo(false)
      setModalEliminar(false)
      cerrarModal()
      await cargar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'No se pudo eliminar el turno.')
      setModalEliminar(false)
    } finally {
      setAccionando(false)
    }
  }

  async function manejarTransferir(destinoModuloId: string) {
    if (!modalTurno) return
    setAccionando(true)
    try {
      const r = await solicitarTransferencia(modalTurno.turno_id, destinoModuloId)
      if (r.ok) {
        setAviso(`Solicitud de transferencia enviada. La ventanilla destino debe aceptarla.`)
        cerrarModal()
      } else {
        setAviso('No fue posible solicitar la transferencia. Revisa el estado del turno e inténtalo de nuevo.')
      }
      await cargar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'No se pudo solicitar la transferencia.')
    } finally {
      setAccionando(false)
    }
  }

  function formatoTiempo(segundos: number): string {
    const m = Math.floor(segundos / 60)
    const s = segundos % 60
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
  }




  if (cargando) {
    return <div className="p-6 text-gris-500">Cargando cola…</div>
  }

  const cola = datos?.cola ?? []
  const ventanillas = datos?.ventanillas ?? []

  return (
    <div className="entrada-escalonada flex flex-col gap-6 p-4 md:p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gris-900">Turnos — Cola global</h1>
      </header>
      {createPortal(
        <AnimatePresence>
          {aviso && (
            <div className="fixed left-1/2 top-4 z-[9999] w-full max-w-2xl -translate-x-1/2 px-4">
              <AlertBanner
                variant={aviso.toLowerCase().includes('no se pudo') || aviso.toLowerCase().includes('debes atender los turnos en orden cronológico') ? 'destructive' : 'success'}
                title={aviso}
                onDismiss={() => setAviso(null)}
              />
            </div>
          )}
        </AnimatePresence>,
        document.body,
      )}

      {/* Carrusel horizontal de turnos pendientes */}
      <section className="tarjeta p-4">
        <h2 className="mb-3 text-lg font-semibold text-gris-900">Cola de espera ({cola.length})</h2>
        {error && <p className="text-sm text-rojo-600">{error}</p>}
        {cola.length === 0 ? (
          <p className="text-sm text-gris-500">No hay turnos pendientes.</p>
        ) : (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => colaScrollRef.current?.scrollBy({
                left: -300,
                behavior: reducirMovimiento ? 'auto' : 'smooth',
              })}
              className="flex-shrink-0 rounded-full bg-azul-500 p-2 text-white hover:bg-azul-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azul-700"
              title="Ver turnos anteriores"
              aria-label="Ver turnos anteriores"
              aria-controls="cola-espera-operador"
            >
              <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
            </button>
            <div
              ref={colaScrollRef}
              id="cola-espera-operador"
              className="flex flex-1 gap-3 overflow-x-auto pb-2 scrollbar-hide"
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
              role="region"
              aria-label="Cola de espera de turnos"
              tabIndex={0}
            >
              <AnimatePresence initial={false}>
                {cola.map((t: FilaColaVentanilla) => (
                  <motion.div
                    key={t.turno_id}
                    layout={!reducirMovimiento}
                    initial={reducirMovimiento ? false : { opacity: 0, x: 18, scale: 0.98 }}
                    animate={{ opacity: 1, x: 0, scale: 1 }}
                    exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, x: -12, scale: 0.98 }}
                    transition={reducirMovimiento
                      ? { duration: 0 }
                      : { type: 'spring', stiffness: 420, damping: 34 }}
                    className="min-w-[150px] shrink-0 rounded-2xl border border-gris-200 bg-white p-3 shadow-sm"
                  >
                    <div className="text-xs text-gris-500">Turno {t.posicion}</div>
                    <div className="text-xs text-gris-600">{t.denominacion_tramite}</div>
                    <div className="text-lg font-bold text-gris-900">{t.codigo_turno}</div>
                    <div className="text-xs text-gris-500">
                      {t.modulo_codigo ? nombreVentanilla(t.modulo_codigo) : 'Ventanilla por asignar'}
                    </div>
                    <span className="mt-1 inline-block rounded-full bg-gris-100 px-2 py-0.5 text-xs">
                      {t.clave_tramite}
                    </span>
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
            <button
              type="button"
              onClick={() => colaScrollRef.current?.scrollBy({
                left: 300,
                behavior: reducirMovimiento ? 'auto' : 'smooth',
              })}
              className="flex-shrink-0 rounded-full bg-azul-500 p-2 text-white hover:bg-azul-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azul-700"
              title="Ver siguientes turnos"
              aria-label="Ver siguientes turnos"
              aria-controls="cola-espera-operador"
            >
              <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6"/></svg>
            </button>
          </div>
        )}
      </section>

      {/* Contenedores de ventanillas */}
      <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {ventanillas.map((v: Ventanilla) => (
          <div key={v.modulo_id} className="tarjeta flex flex-col gap-3 p-4 overflow-hidden" style={{ height: 420 }}>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-lg font-bold text-gris-900">{nombreVentanilla(v.codigo)}</div>
                <div className="text-xs text-gris-500">{v.denominacion}</div>
                {v.es_mia && (
                  <span className="mt-1 inline-block rounded-full bg-azul-100 px-2 py-0.5 text-xs font-medium text-azul-700">
                    Tu ventanilla
                  </span>
                )}
              </div>
              <span
                className={`inline-flex shrink-0 items-center rounded-full border px-3 py-1 text-xs font-medium ${ESTADO_COLOR[v.estado_con_turno]}`}
              >
                {ESTADO_TEXTO[v.estado_con_turno]}
              </span>
            </div>

            {v.turnos_asignados && v.turnos_asignados.length > 0 ? (
              <div className="flex flex-1 flex-col gap-2">
                {v.turnos_asignados.map((t: TurnoAsignado, indice: number) => {
                  const esPrimero = indice === 0
                  const puedeAbrir = esPrimero || t.turno_estado === 'CALLED' || t.turno_estado === 'SERVING'
                  const primero = v.turnos_asignados?.[0]

                  return v.es_mia ? (
                    <button
                      key={t.turno_id}
                      type="button"
                      onClick={() => {
                        if (!puedeAbrir) {
                          setAviso('Debes atender los turnos en orden cronológico. Completa el primero antes de elegir otro.')
                          return
                        }
                        setModalTurno(t)
                        setModalVentanilla(v)
                        setTimerSegundos(0)
                        setTimerActivo(false)
                      }}
                      aria-label={puedeAbrir
                        ? `Abrir turno ${t.turno_codigo}${esPrimero ? ', primero en orden' : ', atención activa'}`
                        : `Aviso para el turno ${t.turno_codigo}: primero debe completar ${primero?.turno_codigo}`}
                      title={!puedeAbrir ? 'Atiende primero el turno que encabeza la cola' : undefined}
                      className="turno-entrada w-full cursor-pointer rounded-xl bg-gris-50 p-3 text-left transition-colors duration-300 hover:bg-gris-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azul-500 motion-reduce:transition-none"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xl font-bold text-gris-900">{t.turno_codigo}</div>
                          {t.turno_denominacion_tramite && (
                            <div className="text-xs text-gris-600">{t.turno_denominacion_tramite}</div>
                          )}
                          {!esPrimero && t.turno_estado === 'ASIGNED' && (
                            <div className="mt-1 text-xs text-gris-500">
                              Después de {primero?.turno_codigo}
                            </div>
                          )}
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ${
                          esPrimero ? 'bg-azul-100 text-azul-700' : 'bg-gris-200 text-gris-600'
                        }`}>
                          {esPrimero ? 'PRIMERO' : `ORDEN ${indice + 1}`}
                        </span>
                      </div>
                    </button>
                  ) : (
                    <div key={t.turno_id} className="w-full rounded-xl bg-gris-50 p-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-xl font-bold text-gris-900">{t.turno_codigo}</div>
                          {t.turno_denominacion_tramite && (
                            <div className="text-xs text-gris-600">{t.turno_denominacion_tramite}</div>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="flex-1 text-sm text-gris-500">Sin turno asignado.</p>
            )}

            <button
              className="boton-primario w-full transition-transform duration-300 motion-reduce:transition-none hover:scale-105"
              disabled={v.turno_count >= 3 || !v.es_mia || ocupado === v.modulo_id}
              onClick={() => solicitar(v.modulo_id)}
              title={v.turno_count >= 3 ? 'Límite de 3 turnos alcanzado' : undefined}
            >
              {ocupado === v.modulo_id ? 'Solicitando…' : v.turno_count >= 3 ? 'Límite alcanzado (3/3)' : 'Solicitar siguiente turno'}
            </button>
          </div>
        ))}
      </section>

      {/* Modal de opciones del turno — información completa */}
      {modalTurno && modalVentanilla && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 modal-bg-entrada">
          <div className="tarjeta w-full max-w-lg p-0 modal-entrada overflow-hidden">

            {/* Header del modal */}
            <div className="flex items-center justify-between border-b border-gris-200 px-5 py-4 bg-gris-50">
              <div>
                <h3 className="text-lg font-bold text-gris-900">
                  {modalTurno.turno_codigo}
                </h3>
                <p className="text-xs text-gris-500">
                  {nombreVentanilla(modalVentanilla.codigo)}
                </p>
              </div>
              <button
                onClick={cerrarModal}
                className="rounded-lg p-1 text-gris-400 hover:bg-gris-200 hover:text-gris-600 transition-colors duration-300 motion-reduce:transition-none"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="1.2em" height="1.2em" viewBox="0 0 24 24">
                  <path d="M0 0h24v24H0z" fill="none" />
                  <path fill="currentColor" d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7A1 1 0 0 0 5.7 7.11L10.59 12 5.7 16.89a1 1 0 1 0 1.41 1.41L12 13.41l4.89 4.89a1 1 0 0 0 1.41-1.41L13.41 12l4.89-4.89a1 1 0 0 0 0-1.4z" />
                </svg>
              </button>
            </div>

            {/* Cuerpo con datos del turno */}
            <div className="px-5 py-4 space-y-4">

              {/* Trámite y prioridad */}
              <div className="flex items-start gap-3">
                <div className="mt-0.5 text-gris-400">
                  <svg xmlns="http://www.w3.org/2000/svg" width="1.1em" height="1.1em" viewBox="0 0 24 24">
                    <path d="M0 0h24v24H0z" fill="none"/>
                    <path fill="currentColor" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm-1 2l5 5h-5V9zM6 20V7h5v6h6v7z"/>
                  </svg>
                </div>
                <div className="flex-1">
                  <div className="text-sm font-semibold text-gris-900">
                    {modalTurno.turno_denominacion_tramite || 'Sin trámite'}
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    {modalTurno.turno_clave_tramite && (
                      <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {modalTurno.turno_clave_tramite}
                      </span>
                    )}
                    {modalTurno.turno_folio != null && (
                      <span className="text-xs text-gris-500">Folio {modalTurno.turno_folio}</span>
                    )}
                    {modalTurno.turno_prioridad && modalTurno.turno_prioridad !== 'NORMAL' && (
                      <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${
                        modalTurno.turno_prioridad === 'URGENTE'
                          ? 'bg-rojo-100 text-rojo-700'
                          : 'bg-amber-100 text-amber-700'
                      }`}>
                        {modalTurno.turno_prioridad === 'URGENTE' ? 'Urgente' : 'Preferente'}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Estado */}
              <div className="flex items-start gap-3">
                <div className="mt-0.5 text-gris-400">
                  <svg xmlns="http://www.w3.org/2000/svg" width="1.1em" height="1.1em" viewBox="0 0 24 24">
                    <path d="M0 0h24v24H0z" fill="none"/>
                    <path fill="currentColor" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm1-4.5v-5a1 1 0 0 0-2 0v5a1 1 0 0 0 1 1h.5a1 1 0 0 0 0-2z"/>
                  </svg>
                </div>
                <div>
                  <div className="text-sm font-semibold text-gris-900">Estado</div>
                  <div className="text-sm text-gris-600">
                    {modalTurno.turno_estado === 'ASIGNED' && 'Asignado — esperando llamada'}
                    {modalTurno.turno_estado === 'CALLED' && 'Llamado — esperando atención'}
                    {modalTurno.turno_estado === 'SERVING' && 'En atención'}
                    {modalTurno.turno_estado === 'WAITING' && 'En espera'}
                    {modalTurno.turno_estado === 'COMPLETED' && 'Completado'}
                    {modalTurno.turno_estado === 'CANCELLED' && 'Cancelado'}
                    {modalTurno.turno_estado === 'SKIPPED' && 'Saltado'}
                  </div>
                </div>
              </div>

              {/* Línea de tiempo */}
              <div className="flex items-start gap-3">
                <div className="mt-0.5 text-gris-400">
                  <svg xmlns="http://www.w3.org/2000/svg" width="1.1em" height="1.1em" viewBox="0 0 24 24">
                    <path d="M0 0h24v24H0z" fill="none"/>
                    <path fill="currentColor" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm.5-13h-1v6l4.7 3.2.7-.9-4-2.8z"/>
                  </svg>
                </div>
                <div className="flex-1 space-y-2">
                  {modalTurno.turno_creado_en && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gris-500">Creado</span>
                      <span className="font-medium text-gris-700">
                        {new Date(modalTurno.turno_creado_en).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })}
                        {' '}
                        {new Date(modalTurno.turno_creado_en).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </span>
                    </div>
                  )}
                  {modalTurno.turno_llamado_en && (modalTurno.turno_estado === 'CALLED' || modalTurno.turno_estado === 'SERVING') && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gris-500">Llamado</span>
                      <span className="font-medium text-gris-700">
                        {new Date(modalTurno.turno_llamado_en).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </span>
                    </div>
                  )}
                  {modalTurno.turno_inicio_atencion && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gris-500">Inicio atención</span>
                      <span className="font-medium text-gris-700">
                        {new Date(modalTurno.turno_inicio_atencion).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </span>
                    </div>
                  )}
                  {!modalTurno.turno_llamado_en && !modalTurno.turno_inicio_atencion && (
                    <div className="text-sm text-gris-400 italic">Sin registros de tiempo aún</div>
                  )}
                </div>
              </div>

              {/* Operador */}
              {modalTurno.operador_nombres && (
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 text-gris-400">
                    <svg xmlns="http://www.w3.org/2000/svg" width="1.1em" height="1.1em" viewBox="0 0 24 24">
                      <path d="M0 0h24v24H0z" fill="none"/>
                      <path fill="currentColor" d="M12 12c2.7 0 5-2.3 5-5s-2.3-5-5-5s-5 2.3-5 5s2.3 5 5 5zm0 2c-2.7 0-7 1.3-7 4v1h14v-1c0-2.7-4.3-4-7-4z"/>
                    </svg>
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-gris-900">Operador</div>
                    <div className="text-sm text-gris-600">{modalTurno.operador_nombres}</div>
                  </div>
                </div>
              )}

              {/* Timer de aviso */}
              {timerActivo && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-center">
                  <div className="text-xs text-amber-600">Aviso programado al siguiente en</div>
                  <div className="text-2xl font-bold text-amber-700 font-mono">
                    {formatoTiempo(timerSegundos)}
                  </div>
                </div>
              )}
            </div>

            {/* Acciones: una sola fila, ancho dividido en partes iguales */}
            <div className="border-t border-gris-200 bg-gris-50 px-5 py-4">
              <div className="flex gap-2">
                {modalTurno.turno_estado !== 'SERVING' && modalTurno.turno_estado !== 'CALLED' && (
                  <button
                    onClick={manejarEliminar}
                    disabled={accionando}
                    className="inline-flex items-center justify-center rounded-lg px-2 py-2.5 text-rojo-500 hover:text-rojo-600 transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                    title="Eliminar turno"
                    aria-label={`Eliminar el turno ${modalTurno.turno_codigo}`}
                  >
                    {accionando ? 'Procesando…' : <span className="icono-papelera" />}
                  </button>
                )}
                {modalTurno.turno_estado === 'CALLED' && (
                  <button
                    onClick={manejarOmitir}
                    disabled={accionando}
                    className="inline-flex items-center justify-center rounded-lg px-2 py-2.5 text-ambar-500 hover:text-ambar-600 transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                    title="Omitir turno"
                    aria-label={`Omitir el turno ${modalTurno.turno_codigo}`}
                  >
                    {accionando ? 'Procesando…' : 'Omitir'}
                  </button>
                )}
                {modalTurno.turno_estado === 'CALLED' && (
                  <button
                    onClick={manejarRepetir}
                    disabled={accionando}
                    className="inline-flex items-center justify-center rounded-lg px-2 py-2.5 text-azul-500 hover:text-azul-600 transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                    title="Repetir llamado"
                    aria-label={`Repetir la llamada al turno ${modalTurno.turno_codigo}`}
                  >
                    <span className="icono-repetir" />
                  </button>
                )}
                {modalTurno.turno_estado === 'ASIGNED' && (
                  <button
                    onClick={() => setModalTransferir(true)}
                    disabled={accionando}
                    className="inline-flex items-center justify-center rounded-lg px-2 py-2.5 text-azul-500 hover:text-azul-600 transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                  >
                    <span className="icono-transferir" />
                  </button>
                )}
                {modalTurno.turno_estado === 'SERVING' && (
                  <button
                    onClick={manejarAvisar}
                    disabled={accionando}
                    className="inline-flex items-center justify-center rounded-lg px-2 py-2.5 text-azul-500 hover:text-azul-600 transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                    title="Avisar al siguiente turno de la cola"
                  >
                    <span className="andrsrxn--clock text-lg" aria-hidden="true" />
                  </button>
                )}
                {modalTurno.turno_estado === 'SERVING' && (
                  <button
                    onClick={manejarFinalizar}
                    disabled={accionando}
                    className="boton-primario ml-auto w-1/2"
                  >
                    {accionando ? 'Procesando…' : 'Finalizar'}
                  </button>
                )}
                {modalTurno.turno_estado === 'CALLED' && (
                  <button
                    onClick={manejarIniciarAtencion}
                    disabled={accionando}
                    className="boton-primario ml-auto w-1/2"
                  >
                    {accionando ? 'Procesando…' : 'Iniciar atención'}
                  </button>
                )}
                {modalTurno.turno_estado === 'ASIGNED' && (
                  <BotonLlamar
                    onClick={manejarLlamar}
                    disabled={accionando}
                    className="ml-auto px-4 py-2.5"
                  >
                    {accionando ? 'Procesando…' : 'Llamar turno'}
                  </BotonLlamar>
                )}
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Sub-modal de transferencia */}
      {modalTransferir && modalTurno && modalVentanilla && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 modal-bg-entrada">
          <div className="tarjeta w-full max-w-md p-0 modal-entrada overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-gris-200 px-5 py-4 bg-violet-50">
              <div>
                <h3 className="text-lg font-bold text-gris-900">Transferir turno</h3>
                <p className="text-xs text-gris-500">
                  {modalTurno.turno_codigo} — desde {nombreVentanilla(modalVentanilla.codigo)}
                </p>
              </div>
              <button
                onClick={() => setModalTransferir(false)}
                className="rounded-lg p-1 text-gris-400 hover:bg-gris-200 hover:text-gris-600 transition-colors duration-300 motion-reduce:transition-none"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="1.2em" height="1.2em" viewBox="0 0 24 24">
                  <path d="M0 0h24v24H0z" fill="none" />
                  <path fill="currentColor" d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7A1 1 0 0 0 5.7 7.11L10.59 12 5.7 16.89a1 1 0 1 0 1.41 1.41L12 13.41l4.89 4.89a1 1 0 0 0 1.41-1.41L13.41 12l4.89-4.89a1 1 0 0 0 0-1.4z" />
                </svg>
              </button>
            </div>

            {/* Cuerpo: lista de ventanillas disponibles */}
            <div className="px-5 py-4">
              <p className="text-sm text-gris-600 mb-3">
                Selecciona la ventanilla destino. Solo se muestran las que tienen menos de 3 turnos.
              </p>
              <div className="flex flex-col gap-2">
                {ventanillas
                  .filter(v => v.modulo_id !== modalVentanilla.modulo_id && v.turno_count < 3)
                  .map(v => (
                    <button
                      key={v.modulo_id}
                      type="button"
                      onClick={() => manejarTransferir(v.modulo_id)}
                      disabled={accionando || v.estado_ventanilla !== 'ACTIVO' || v.turno_count >= 3}
                      className="flex items-center justify-between rounded-xl border border-gris-200 bg-white p-3 text-left hover:bg-violet-50 hover:border-violet-200 transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                    >
                      <div>
                        <div className="font-semibold text-gris-900">{nombreVentanilla(v.codigo)}{v.estado_ventanilla !== 'ACTIVO' ? ' (pausada)' : ''}</div>
                        <div className="text-xs text-gris-500">{v.denominacion}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-gris-500">{v.turno_count}/3 turnos</span>
                        <svg xmlns="http://www.w3.org/2000/svg" width="1.2em" height="1.2em" viewBox="0 0 24 24">
                          <path d="M0 0h24v24H0z" fill="none" />
                          <path fill="currentColor" d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z" />
                        </svg>
                      </div>
                    </button>
                  ))}
                {ventanillas.filter(v => v.modulo_id !== modalVentanilla.modulo_id && v.turno_count < 3).length === 0 && (
                  <div className="rounded-xl border border-gris-200 bg-gris-50 p-4 text-center">
                    <p className="text-sm text-gris-500">No hay ventanillas disponibles para recibir turnos.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {avisando && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 modal-bg-entrada">
          <div className="tarjeta w-full max-w-md p-0 modal-entrada overflow-hidden">
            <div className="flex items-center justify-between border-b border-gris-200 px-5 py-4 bg-amber-50">
              <div>
                <h3 className="text-lg font-bold text-gris-900">Preparar al siguiente turno</h3>
                <p className="text-xs text-gris-500">
                  {avisando.turno_codigo} está en atención.
                </p>
              </div>
              <button
                onClick={() => setAvisando(null)}
                className="rounded-lg p-1 text-gris-400 hover:bg-gris-200 hover:text-gris-600 transition-colors"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="1.2em" height="1.2em" viewBox="0 0 24 24">
                  <path d="M0 0h24v24H0z" fill="none" />
                  <path fill="currentColor" d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7A1 1 0 0 0 5.7 7.11L10.59 12 5.7 16.89a1 1 0 1 0 1.41 1.41L12 13.41l4.89 4.89a1 1 0 0 0 1.41-1.41L13.41 12l4.89-4.89a1 1 0 0 0 0-1.4z" />
                </svg>
              </button>
            </div>
            <div className="px-5 py-4 space-y-3">
              <p className="text-sm text-gris-700">
                Elige con cuánta anticipación quieres avisar a los próximos de la cola para que se preparen.
              </p>
              {propuesta?.hay_turnos && (
                <div className="rounded-xl border border-gris-200 bg-gris-50 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-gris-500">
                    El siguiente
                  </p>
                  <p className="mt-0.5 text-sm font-bold text-gris-900">
                    {propuesta.codigo_turno}
                    {propuesta.denominacion_tramite ? ` · ${propuesta.denominacion_tramite}` : ''}
                  </p>
                  {propuesta.razon && (
                    <p className="mt-0.5 text-[11px] leading-snug text-gris-700">
                      {propuesta.razon}
                    </p>
                  )}
                </div>
              )}
              <div className="flex flex-wrap justify-center gap-2">
                {minutosAviso.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={accionando}
                    onClick={async () => {
                      setAccionando(true)
                      try {
                        const r: RespuestaProgramarAviso = await programarAvisoSiguiente(m, null)
                        try {
                          const { data: { session: sesionFresca } } = await supabase.auth.getSession()
                          const tokenOperador = sesionFresca?.access_token
                          if (tokenOperador) {
                            for (const t of r.turnos ?? []) {
                              await fetch(`/api/push?turno_id=${encodeURIComponent(t.turno_id)}`, {
                                method: 'POST',
                                headers: { Authorization: `Bearer ${tokenOperador}` },
                              }).catch(() => {})
                            }
                          }
                        } catch {
                          // El cron es el respaldo.
                        }
                        setAviso(`Aviso enviado: los turnos que siguen en la cola ya saben que su turno llega en unos ${m} minutos.`)
                        setAvisando(null)
                      } catch (e) {
                        setAviso('Ya se ha avisado al ciudadano.')
                        setAvisando(null)
                      } finally {
                        setAccionando(false)
                      }
                    }}
                    className="rounded-lg border border-gris-200 bg-white px-4 py-2 text-sm font-medium text-gris-700 hover:bg-amber-50 hover:border-amber-200 transition-colors duration-300 motion-reduce:transition-none disabled:opacity-50"
                  >
                    {m} min
                  </button>
                ))}
              </div>
              {errorModalAviso && (
                <p className="text-xs text-rojo-600 text-center">{errorModalAviso}</p>
              )}
              <p className="mt-2 text-[11px] leading-snug text-gris-500">
                Se avisará a tantos turnos como lugares de atención ocupados haya
                ahora, con un mínimo de uno. Si algún turno de la cola ya tiene
                aviso, elegir otra cantidad de minutos lo reprograma.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* (El panel de solicitudes vive ahora en la cabecera global, como desplegable de la campana.) */}

      {/* Modal de confirmación de eliminación */}
      {modalEliminar && modalTurno && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 modal-bg-entrada">
          <div className="tarjeta w-full max-w-sm p-0 modal-entrada overflow-hidden">
            <div className="flex items-center justify-between border-b border-gris-200 px-5 py-4 bg-rojo-50">
              <div>
                <h3 className="text-lg font-bold text-gris-900">Eliminar turno</h3>
                <p className="text-xs text-gris-500">
                  {modalTurno.turno_codigo}
                </p>
              </div>
              <button
                onClick={() => setModalEliminar(false)}
                className="rounded-lg p-1 text-gris-400 hover:bg-gris-200 hover:text-gris-600 transition-colors duration-300 motion-reduce:transition-none"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="1.2em" height="1.2em" viewBox="0 0 24 24">
                  <path d="M0 0h24v24H0z" fill="none" />
                  <path fill="currentColor" d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7A1 1 0 0 0 5.7 7.11L10.59 12 5.7 16.89a1 1 0 1 0 1.41 1.41L12 13.41l4.89 4.89a1 1 0 0 0 1.41-1.41L13.41 12l4.89-4.89a1 1 0 0 0 0-1.4z" />
                </svg>
              </button>
            </div>
            <div className="px-5 py-5">
              <p className="text-sm text-gris-700">
                ¿Seguro que desea eliminar el turno <strong>{modalTurno.turno_codigo}</strong>?
                Esta acción no se puede deshacer.
              </p>
              <div className="mt-5 flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setModalEliminar(false)}
                  className="boton-secundario px-4 py-2"
                  disabled={accionando}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={confirmarEliminar}
                  className="boton-peligro px-4 py-2"
                  disabled={accionando}
                >
                  {accionando ? 'Eliminando…' : 'Eliminar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  )
}
