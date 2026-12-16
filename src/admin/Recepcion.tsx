import { useCallback, useEffect, useState } from 'react'
import BotonChispa from '../components/BotonChispa'
import BotonEmitir from '../components/BotonEmitir'
import { AlertBanner } from '../components/ui/alert-banner'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { createPortal } from 'react-dom'
import {
  abrirPeriodo,
  cerrarPeriodo,
  formatearFecha,
  generarTurno,
  listarTramites,
  listarTurnosActuales,
  obtenerPeriodoAbierto,
} from '../lib/rpc'
import type { FilaActual, PeriodoOperativo, Tramite } from '../lib/tipos'
import { useAuth } from '../lib/auth'

/**
 * SITUR — Pantalla de RECEPCIÓN.
 *
 * Diseño basado en la referencia visual v3:
 * - Header navy con "Turnos", botón "Ver turnos en vivo", avatar
 * - Tarjeta superior: Periodo operativo con badges (estado, fecha, inicio)
 * - Tarjeta izquierda grande: Emitir turno individual, selector y resumen
 * - Tarjeta derecha: Atención ahora con lista de turnos en ventanilla
 * - Fondo: gradiente azul claro
 */

const C = {
  navy: '#0B2A5B',
  blue700: '#1D4ED8',
  blue600: '#2563EB',
  blue500: '#3B82F6',
  blue200: '#BFDBFE',
  blue100: '#DBEAFE',
  blue50: '#EFF6FF',
  text: '#0F2547',
  muted: '#5B7399',
  line: '#D5E2F5',
  bg: '#F0F5FF',
  panel: '#FFFFFF',
}

const font = 'Inter, "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif'

/**
 * Badge pequeño estilo referencia
 */
function BadgePequeno({ texto, tono = 'azul' }: { texto: string; tono?: 'azul' | 'azulOperador' | 'gris' }) {
  const colores = {
    azul: { bg: C.blue50, text: C.blue700, dot: C.blue500 },
    azulOperador: { bg: 'linear-gradient(135deg, #1273ea 0%, #0d3a6b 100%)', text: '#FFFFFF', dot: '#FFFFFF' },
    gris: { bg: '#F3F4F6', text: '#6B7280', dot: '#9CA3AF' },
  }
  const c = colores[tono]
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '4px 12px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 600,
        background: c.bg,
        color: c.text,
      }}
    >
      <span style={{ width: 6, height: 6, borderRadius: 99, background: c.dot }} />
      {texto}
    </span>
  )
}

/**
 * Badge de información (fecha, inicio)
 */
function BadgeInfo({ icono, etiqueta, valor }: { icono: string; etiqueta: string; valor: string }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '10px 18px',
        borderRadius: 16,
        background: C.blue50,
        border: `1px solid ${C.blue100}`,
      }}
    >
      <span style={{ fontSize: 16, color: C.blue500 }}>{icono}</span>
      <div>
        <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: 1, color: C.blue700, textTransform: 'uppercase' }}>
          {etiqueta}
        </div>
        <div style={{ fontSize: 18, fontWeight: 700, color: C.blue700 }}>{valor}</div>
      </div>
    </div>
  )
}

/**
 * Tarjeta blanca con sombra
 */
function Tarjeta({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div
      style={{
        background: C.panel,
        borderRadius: 20,
        boxShadow: '0 4px 20px rgba(18,60,124,0.24), 0 28px 60px -6px rgba(18,60,124,0.45), 0 0 0 1px rgba(18,60,124,0.08)',
        padding: 24,
        ...style,
      }}
    >
      {children}
    </div>
  )
}

/**
 * Icono de calendario
 */
function IconoCalendario() {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke={C.blue600}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  )
}

/**
 * Icono de emitir turno
 */
function IconoEmitir() {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke={C.blue600}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      <path d="M15 5v2M15 11v2M15 17v2M5 5h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4V7a2 2 0 0 1 2-2z" />
    </svg>
  )
}

/**
 * Icono de atención
 */
function IconoAtencion() {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke={C.blue600}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  )
}

/**
 * Tarjeta de turno en atención (estilo referencia)
 */
function TurnoEnAtencion({ turno }: { turno: FilaActual }) {
  const prefijo = turno.codigo_turno.split('-')[0]
  const duracion = turno.llamado_en
    ? (() => {
        const diff = Math.floor((Date.now() - new Date(turno.llamado_en).getTime()) / 60000)
        const min = Math.floor(diff / 60)
        const seg = diff % 60
        return `${String(min).padStart(2, '0')}:${String(seg).padStart(2, '0')} min`
      })()
    : '—'

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '12px 16px',
        borderRadius: 14,
        background: C.blue50,
        border: `1px solid ${C.blue100}`,
      }}
    >
      <div
        style={{
          width: 36,
          height: 36,
          borderRadius: 10,
          background: C.blue600,
          color: '#fff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 16,
          fontWeight: 700,
          flexShrink: 0,
        }}
      >
        {prefijo}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 16, fontWeight: 700, color: C.text }}>{turno.codigo_turno}</div>
        <div style={{ fontSize: 12, color: C.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {turno.denominacion_tramite}
        </div>
      </div>
      <div style={{ textAlign: 'right', flexShrink: 0 }}>
        <div
          style={{
            display: 'inline-block',
            padding: '2px 10px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 600,
            background: '#fff',
            color: C.blue700,
            border: `1px solid ${C.blue200}`,
          }}
        >
          {turno.denominacion_modulo || 'Ventanilla'}
        </div>
        <div style={{ fontSize: 11, color: C.muted, marginTop: 4 }}>{duracion}</div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ Componente principal

export default function Recepcion() {
  useAuth()
  const reducirMovimiento = useReducedMotion()

  const [periodoAbierto, setPeriodoAbierto] = useState<PeriodoOperativo | null>(null)
  const [periodoListo, setPeriodoListo] = useState(false)
  const [tramites, setTramites] = useState<Tramite[]>([])
  const [tramiteId, setTramiteId] = useState('')
  const [actuales, setActuales] = useState<FilaActual[]>([])
  const [ocupado, setOcupado] = useState(false)
  const [mensaje, setMensaje] = useState<{ texto: string; tono: 'ok' | 'peligro' | 'alerta' } | null>(null)

  const cargar = useCallback(async () => {
    try {
      const [p, ts, a] = await Promise.all([
        obtenerPeriodoAbierto(),
        listarTramites(),
        listarTurnosActuales(),
      ])
      setPeriodoAbierto(p)
      setPeriodoListo(true)
      setTramites(ts)
      setActuales(a)
      // Auto-seleccionar el primer trámite activo para no tener que elegirlo.
      setTramiteId((prev) => prev || (ts.find((t) => t.activo)?.id ?? ''))
    } catch (err) {
      console.error('Recepción: error al cargar', err)
    }
  }, [])

  useEffect(() => {
    void cargar()
    const id = setInterval(cargar, 15_000)
    return () => clearInterval(id)
  }, [cargar])

  async function abrir() {
    const hoy = new Date().toISOString().slice(0, 10)
    setOcupado(true)
    try {
      await abrirPeriodo(hoy)
      setMensaje({ texto: `Periodo ${hoy} abierto correctamente.`, tono: 'ok' })
      await cargar()
    } catch (err) {
      setMensaje({ texto: (err as Error).message, tono: 'peligro' })
    } finally {
      setOcupado(false)
    }
  }

  async function cerrar() {
    if (!periodoAbierto) return
    if (!window.confirm(`¿Cerrar el periodo ${formatearFecha(periodoAbierto.clave)}? Los turnos en espera se omitirán.`)) return
    setOcupado(true)
    try {
      await cerrarPeriodo(periodoAbierto.id)
      setMensaje({ texto: `Periodo ${formatearFecha(periodoAbierto.clave)} cerrado correctamente.`, tono: 'ok' })
      await cargar()
    } catch (err) {
      setMensaje({ texto: (err as Error).message, tono: 'peligro' })
    } finally {
      setOcupado(false)
    }
  }

  async function emitir() {
    if (!tramiteId) {
      setMensaje({ texto: 'Seleccione un trámite para emitir el turno.', tono: 'alerta' })
      return
    }
    setOcupado(true)
    try {
      const resultado = await generarTurno(tramiteId)
      setMensaje({ texto: `Turno ${resultado.codigo_turno} creado. Revisa la pantalla de espera en vivo.`, tono: 'ok' })
      await cargar()
    } catch (err) {
      setMensaje({ texto: (err as Error).message, tono: 'peligro' })
    } finally {
      setOcupado(false)
    }
  }

  useEffect(() => {
    if (!mensaje) return
    const t = window.setTimeout(() => setMensaje(null), 4000)
    return () => window.clearTimeout(t)
  }, [mensaje])
  const tramitesActivos = tramites.filter((t) => t.activo)
  const tramiteSeleccionado = tramitesActivos.find((t) => t.id === tramiteId)

  return (
    <div
      style={{
        fontFamily: font,
        color: C.text,
        minHeight: '100%',
      }}
    >
      {/* Mensajes */}
      {createPortal(
        <AnimatePresence>
          {mensaje && (
            <div className="fixed left-1/2 top-4 z-[9999] w-full max-w-2xl -translate-x-1/2 px-4">
              <AlertBanner
                variant={mensaje.tono === 'ok' ? 'success' : mensaje.tono === 'peligro' ? 'destructive' : 'warning'}
                title={mensaje.texto}
                onDismiss={() => setMensaje(null)}
              />
            </div>
          )}
        </AnimatePresence>,
        document.body,
      )}

      {/* ======================================== */}
      {/* TARJETA SUPERIOR: Periodo operativo      */}
      {/* ======================================== */}
      <Tarjeta style={{ marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <IconoCalendario />
            <div style={{ flexShrink: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: C.text }}>Periodo operativo</div>
              <div style={{ marginTop: 4 }}>
                {periodoAbierto ? <BadgePequeno texto="Abierto" tono="azulOperador" /> : <BadgePequeno texto="Cerrado" tono="gris" />}
              </div>
            </div>

            {/* Separador vertical */}
            <div style={{ width: 1, height: 40, background: C.line, margin: '0 8px', flexShrink: 0 }} />

            {/* Badges de info */}
            {periodoAbierto && periodoListo && (
              <>
                <BadgeInfo
                  icono=""
                  etiqueta="Periodo"
                  valor={formatearFecha(periodoAbierto.clave)}
                />
                <BadgeInfo
                  icono=""
                  etiqueta="Inicio"
                  valor={periodoAbierto.hora_inicio ? new Date(periodoAbierto.hora_inicio).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }) : '—'}
                />
              </>
            )}
            {!periodoAbierto && periodoListo && (
              <div style={{ fontSize: 14, color: C.muted }}>No hay periodo abierto</div>
            )}

            {/* Botón de acción al final */}
            <div style={{ marginLeft: 'auto', flexShrink: 0, display: 'flex', gap: 8, alignItems: 'center' }}>
              <a
                href="/admin/turnos-vivos"
                target="_blank"
                rel="noopener noreferrer"
                style={{ display: 'inline-block', padding: '8px 14px', borderRadius: 10, background: C.blue50, color: C.blue600, fontSize: 13, fontWeight: 600, textDecoration: 'none', border: `1px solid ${C.blue200}` }}
              >
                Pantalla de turnos
              </a>
              {periodoAbierto ? (
                <BotonChispa tono="rojo" onClick={() => void cerrar()} disabled={ocupado}>
                  Cerrar periodo
                </BotonChispa>
              ) : periodoListo ? (
                <BotonChispa tono="verde" onClick={() => void abrir()} disabled={ocupado}>
                  Abrir periodo de hoy
                </BotonChispa>
              ) : null}
            </div>
          </div>
        </Tarjeta>

      {/* ======================================== */}
      {/* GRID: Emitir turno + Atención ahora     */}
      {/* ======================================== */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, paddingBottom: 40 }}>

          {/* TARJETA IZQUIERDA: Emitir turno (span 1 columna) */}
          <Tarjeta style={{ height: '500px', display: 'flex', flexDirection: 'column' }}>
            {/* Header de tarjeta */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <IconoEmitir />
                <div style={{ fontSize: 18, fontWeight: 700, color: C.text }}>Emitir turno</div>
              </div>

            </div>

            {!periodoAbierto && periodoListo && (
              <div className="mb-4">
                <AlertBanner
                  variant="warning"
                  title="Abra un periodo operativo antes de emitir turnos."
                  onDismiss={() => {}}
                />
              </div>
            )}

            {/* Contenedor scrollable — solo el contenido variable */}
            <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
              <div>
                {/* Selector de trámite: contenedores cuadrados por tipo */}
                <div style={{ marginBottom: 20 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                    <div style={{
                      width: 24, height: 24, borderRadius: 99, background: C.blue600, color: '#fff',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700,
                    }}>1</div>
                    <span style={{ fontSize: 14, fontWeight: 600, color: C.text }}>Elige el trámite</span>
                  </div>
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(5, 1fr)',
                    gap: 12,
                  }}>
                    {tramitesActivos.map((t) => {
                      const seleccionado = tramiteId === t.id
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className="recepcion-tramite-opcion relative"
                          onClick={() => setTramiteId(t.id)}
                          disabled={!periodoAbierto || ocupado}
                          aria-pressed={seleccionado}
                          style={{
                            aspectRatio: '1 / 1',
                            borderRadius: 16,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                            cursor: 'pointer',
                            fontFamily: font,
                            padding: 8,
                          }}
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
                          <div style={{
                            fontSize: 11, fontWeight: 600, color: C.text, textAlign: 'center',
                            lineHeight: 1.2,
                          }}>
                            {t.denominacion}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Resumen del turno */}
                {tramiteSeleccionado && (
                  <div
                    style={{
                      padding: '16px 20px',
                      borderRadius: 14,
                      background: C.blue50,
                      border: `1px solid ${C.blue100}`,
                      marginBottom: 20,
                    }}
                  >
                    <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.5, color: C.muted, textTransform: 'uppercase', marginBottom: 10 }}>
                      Resumen del turno
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                        <span style={{ color: C.muted }}>Tipo de emisión</span>
                        <span style={{ fontWeight: 600, color: C.text }}>Un turno</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                        <span style={{ color: C.muted }}>Trámite</span>
                        <span style={{ fontWeight: 600, color: C.text }}>{tramiteSeleccionado.prefijo} — {tramiteSeleccionado.denominacion}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                        <span style={{ color: C.muted }}>Periodo</span>
                        <span style={{ fontWeight: 600, color: C.text }}>{periodoAbierto ? formatearFecha(periodoAbierto.clave) : '—'}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Botón emitir — fuera del scroll, fijo al fondo por flex layout */}
            <div style={{
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingTop: 20,
              paddingBottom: 4,
              borderTop: `1px solid ${C.line}`,
            }}>
              <span style={{ fontSize: 13, color: C.muted }}>
                {tramiteSeleccionado
                  ? `Se emitirá un turno de ${tramiteSeleccionado.denominacion}`
                  : 'Seleccione un trámite para emitir'}
              </span>
              <div style={{ width: '100%', maxWidth: 200 }}>
                <BotonEmitir
                  onClick={() => void emitir()}
                  disabled={ocupado || !tramiteId || !periodoAbierto}
                >
                  Emitir turno
                </BotonEmitir>
              </div>
            </div>
          </Tarjeta>

          {/* TARJETA DERECHA: Atención ahora */}
          <Tarjeta style={{ height: '500px', display: 'flex', flexDirection: 'column' }}>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <IconoAtencion />
                <div style={{ fontSize: 18, fontWeight: 700, color: C.text }}>Atención ahora</div>
              </div>
              <BadgePequeno texto="Solo lectura" tono="azul" />
            </div>

            <div style={{ fontSize: 13, color: C.muted, marginBottom: 12 }}>
              Vista informativa — no se pueden realizar acciones desde aquí.
            </div>

            {/* Badge de conteo */}
            {actuales.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <BadgePequeno texto={`${actuales.length} en atención`} tono="azul" />
              </div>
            )}

            {actuales.length === 0 ? (
              <div
                style={{
                  border: `2px dashed ${C.blue200}`,
                  borderRadius: 16,
                  background: C.blue50,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  minHeight: 200,
                }}
              >
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke={C.blue500} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M12 6v6l4 2" />
                </svg>
                <div style={{ fontSize: 15, fontWeight: 600, color: C.muted }}>
                  No hay turnos en atención en este momento.
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 500, overflowY: 'auto' }}>
                {actuales.map((t) => (
                  <TurnoEnAtencion key={t.turno_id} turno={t} />
                ))}
              </div>
            )}
          </Tarjeta>

        </div>
    </div>
  )
}
