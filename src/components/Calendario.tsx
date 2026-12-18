import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { motion, useReducedMotion } from 'framer-motion'

interface CalendarioProps {
  etiqueta: string
  valor: string
  onChange: (valor: string) => void
  fechaMaxima: string
}

function desdeISO(valor: string): Date {
  const [anio, mes, dia] = valor.split('-').map(Number)
  return new Date(anio, mes - 1, dia)
}

function aISO(fecha: Date): string {
  return `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}-${String(
    fecha.getDate(),
  ).padStart(2, '0')}`
}

function inicioDeMes(fecha: Date): Date {
  return new Date(fecha.getFullYear(), fecha.getMonth(), 1)
}

function mismoMes(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
}

function compararMeses(a: Date, b: Date): number {
  return a.getFullYear() - b.getFullYear() || a.getMonth() - b.getMonth()
}

function diasEnMes(fecha: Date): number {
  return new Date(fecha.getFullYear(), fecha.getMonth() + 1, 0).getDate()
}

function formatearFecha(fecha: Date): string {
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'long' }).format(fecha)
}

function formatearMes(fecha: Date): string {
  return new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric' }).format(fecha)
}

function crearDiasDelMes(mes: Date): (Date | null)[] {
  const primero = inicioDeMes(mes)
  const espaciosAntes = (primero.getDay() + 6) % 7
  const cantidad = diasEnMes(mes)
  const casillas = Math.ceil((espaciosAntes + cantidad) / 7) * 7

  return Array.from({ length: casillas }, (_, indice) => {
    const dia = indice - espaciosAntes + 1
    return dia < 1 || dia > cantidad ? null : new Date(mes.getFullYear(), mes.getMonth(), dia)
  })
}

export default function Calendario({ etiqueta, valor, onChange, fechaMaxima }: CalendarioProps) {
  const reducirMovimiento = useReducedMotion()
  const id = useId()
  const etiquetaId = `calendario-etiqueta-${id}`
  const valorId = `calendario-valor-${id}`
  const panelId = `calendario-panel-${id}`
  const tituloMesId = `calendario-mes-${id}`
  const instruccionesId = `calendario-instrucciones-${id}`
  const botonRef = useRef<HTMLButtonElement>(null)
  const diaEnFocoRef = useRef<HTMLButtonElement>(null)
  const contenedorRef = useRef<HTMLDivElement>(null)
  const hoy = useMemo(() => desdeISO(fechaMaxima), [fechaMaxima])
  const [abierto, setAbierto] = useState(false)
  const [mesVisible, setMesVisible] = useState(() => inicioDeMes(desdeISO(valor || fechaMaxima)))
  const [fechaEnFoco, setFechaEnFoco] = useState(() => valor || fechaMaxima)
  const [direccionCambioMes, setDireccionCambioMes] = useState<1 | -1>(1)
  const dias = useMemo(() => crearDiasDelMes(mesVisible), [mesVisible])
  const semanas = useMemo(
    () => Array.from({ length: dias.length / 7 }, (_, indice) => dias.slice(indice * 7, indice * 7 + 7)),
    [dias],
  )
  const diasDeLaSemana = useMemo(
    () =>
      Array.from({ length: 7 }, (_, indice) => {
        const fecha = new Date(2024, 0, indice + 1)
        return new Intl.DateTimeFormat('es-MX', { weekday: 'long' }).format(fecha)
      }),
    [],
  )
  const fechaSeleccionada = valor ? desdeISO(valor) : null
  const textoFecha = fechaSeleccionada ? formatearFecha(fechaSeleccionada) : 'Seleccionar fecha'

  useEffect(() => {
    if (!abierto) return

    diaEnFocoRef.current?.focus()

    function cerrarFuera(evento: PointerEvent | FocusEvent) {
      if (!contenedorRef.current?.contains(evento.target as Node)) setAbierto(false)
    }

    document.addEventListener('pointerdown', cerrarFuera, true)
    document.addEventListener('focusin', cerrarFuera, true)
    return () => {
      document.removeEventListener('pointerdown', cerrarFuera, true)
      document.removeEventListener('focusin', cerrarFuera, true)
    }
  }, [abierto, fechaEnFoco])

  function mostrarCalendario() {
    const fechaInicial = valor && valor <= fechaMaxima ? desdeISO(valor) : hoy
    setMesVisible(inicioDeMes(fechaInicial))
    setFechaEnFoco(aISO(fechaInicial))
    setAbierto((actual) => !actual)
  }

  function enfocarFecha(fecha: Date) {
    const permitida = aISO(fecha) > fechaMaxima ? hoy : fecha
    const nuevoMes = inicioDeMes(permitida)
    const diferenciaMes = compararMeses(nuevoMes, mesVisible)
    if (diferenciaMes !== 0) setDireccionCambioMes(diferenciaMes > 0 ? 1 : -1)
    setMesVisible(nuevoMes)
    setFechaEnFoco(aISO(permitida))
  }

  function cambiarMes(cantidad: number) {
    const nuevoMes = new Date(mesVisible.getFullYear(), mesVisible.getMonth() + cantidad, 1)
    if (compararMeses(nuevoMes, hoy) > 0) return

    const fechaActual = desdeISO(fechaEnFoco)
    const dia = Math.min(fechaActual.getDate(), diasEnMes(nuevoMes))
    enfocarFecha(new Date(nuevoMes.getFullYear(), nuevoMes.getMonth(), dia))
  }

  function seleccionarFecha(fecha: Date) {
    if (aISO(fecha) > fechaMaxima) return
    onChange(aISO(fecha))
    setAbierto(false)
    botonRef.current?.focus()
  }

  function manejarEscape(evento: ReactKeyboardEvent<HTMLDivElement>) {
    if (evento.key === 'Escape') {
      evento.preventDefault()
      setAbierto(false)
      botonRef.current?.focus()
    }
  }

  function manejarTecladoCuadricula(evento: ReactKeyboardEvent<HTMLDivElement>) {
    const fechaActual = desdeISO(fechaEnFoco)
    let nuevaFecha: Date | null = null

    if (evento.key === 'ArrowRight') nuevaFecha = new Date(fechaActual.getFullYear(), fechaActual.getMonth(), fechaActual.getDate() + 1)
    if (evento.key === 'ArrowLeft') nuevaFecha = new Date(fechaActual.getFullYear(), fechaActual.getMonth(), fechaActual.getDate() - 1)
    if (evento.key === 'ArrowDown') nuevaFecha = new Date(fechaActual.getFullYear(), fechaActual.getMonth(), fechaActual.getDate() + 7)
    if (evento.key === 'ArrowUp') nuevaFecha = new Date(fechaActual.getFullYear(), fechaActual.getMonth(), fechaActual.getDate() - 7)

    if (evento.key === 'Home' || evento.key === 'End') {
      const inicioSemana = fechaActual.getDate() - ((fechaActual.getDay() + 6) % 7)
      nuevaFecha = new Date(
        fechaActual.getFullYear(),
        fechaActual.getMonth(),
        inicioSemana + (evento.key === 'End' ? 6 : 0),
      )
    }

    if (evento.key === 'PageUp' || evento.key === 'PageDown') {
      const cantidadMeses = (evento.key === 'PageUp' ? -1 : 1) * (evento.shiftKey ? 12 : 1)
      const nuevoMes = new Date(fechaActual.getFullYear(), fechaActual.getMonth() + cantidadMeses, 1)
      nuevaFecha = new Date(
        nuevoMes.getFullYear(),
        nuevoMes.getMonth(),
        Math.min(fechaActual.getDate(), diasEnMes(nuevoMes)),
      )
    }

    if (nuevaFecha) {
      evento.preventDefault()
      enfocarFecha(nuevaFecha)
    }
  }

  return (
    <div ref={contenedorRef} className="relative flex w-full min-w-0 flex-col gap-1 sm:w-52">
      <label
        id={etiquetaId}
        htmlFor={`calendario-boton-${id}`}
        className="text-xs font-semibold uppercase tracking-wide text-gris-700"
      >
        {etiqueta}
      </label>

      <div className="flex items-center gap-1.5">
        <button
          ref={botonRef}
          id={`calendario-boton-${id}`}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={abierto}
          aria-controls={panelId}
          aria-labelledby={`${etiquetaId} ${valorId}`}
          onClick={mostrarCalendario}
          className="campo flex h-[42px] min-w-0 flex-1 items-center justify-start gap-2 px-3 py-2.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-azul-700"
        >
          <CalendarDays aria-hidden="true" className="size-4 shrink-0 text-azul-600" />
          <span id={valorId} className="truncate">{textoFecha}</span>
        </button>
        {valor && (
          <button
            type="button"
            aria-label={`Quitar fecha seleccionada: ${textoFecha}`}
            onClick={() => onChange('')}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-gris-600 hover:bg-gris-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-azul-700"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        )}
      </div>

      <div
        id={panelId}
        role="dialog"
        aria-labelledby={tituloMesId}
        aria-describedby={instruccionesId}
        hidden={!abierto}
        onKeyDown={manejarEscape}
        className="absolute left-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)]"
      >
        <div className="perfil-borde-metalico rounded-2xl border bg-white p-3 shadow-xl">
          <p id={instruccionesId} className="sr-only">
            Usa las flechas para moverte por los días, Inicio y Fin para cambiar de semana,
            RePág y AvPág para cambiar de mes, Mayús más RePág o AvPág para cambiar de año,
            Enter o Espacio para elegir una fecha, y Escape para cerrar.
          </p>

        <div className="mb-2 flex items-center justify-between gap-2">
          <button
            type="button"
            aria-label="Mes anterior"
            onClick={() => cambiarMes(-1)}
            className="inline-flex size-9 items-center justify-center rounded-full text-gris-700 hover:bg-azul-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-azul-700"
          >
            <ChevronLeft aria-hidden="true" className="size-5" />
          </button>
          <h2 id={tituloMesId} aria-live="polite" className="text-sm font-bold capitalize text-navy-900">
            {formatearMes(mesVisible)}
          </h2>
          <button
            type="button"
            aria-label="Mes siguiente"
            disabled={mismoMes(mesVisible, hoy)}
            onClick={() => cambiarMes(1)}
            className="inline-flex size-9 items-center justify-center rounded-full text-gris-700 hover:bg-azul-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-azul-700 disabled:cursor-not-allowed disabled:text-gris-400 disabled:hover:bg-transparent"
          >
            <ChevronRight aria-hidden="true" className="size-5" />
          </button>
        </div>

        <motion.div
          key={`${mesVisible.getFullYear()}-${mesVisible.getMonth()}`}
          initial={reducirMovimiento ? false : { opacity: 0, x: direccionCambioMes * 18 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: reducirMovimiento ? 0 : 0.18, ease: 'easeOut' }}
          role="grid"
          aria-labelledby={tituloMesId}
          onKeyDown={manejarTecladoCuadricula}
          className="grid grid-cols-7 gap-y-1"
        >
          <div role="row" className="col-span-7 grid grid-cols-7 gap-x-0.5">
            {diasDeLaSemana.map((dia) => (
              <div
                key={dia}
                role="columnheader"
                aria-label={dia}
                className="py-1 text-center text-[11px] font-semibold uppercase text-gris-600"
              >
                {dia.slice(0, 3)}
              </div>
            ))}
          </div>

          {semanas.map((semana, indiceSemana) => (
            <div key={indiceSemana} role="row" className="col-span-7 grid grid-cols-7 gap-x-0.5">
              {semana.map((fecha, indiceDia) => {
                if (!fecha) {
                  return <div key={`vacio-${indiceSemana}-${indiceDia}`} role="gridcell" aria-hidden="true" />
                }

                const iso = aISO(fecha)
                const seleccionada = valor === iso
                const esHoy = aISO(hoy) === iso
                const futura = iso > fechaMaxima

                return (
                  <div key={iso} role="gridcell" aria-selected={seleccionada}>
                    <button
                      ref={iso === fechaEnFoco ? diaEnFocoRef : undefined}
                      type="button"
                      disabled={futura}
                      tabIndex={iso === fechaEnFoco ? 0 : -1}
                      aria-label={formatearFecha(fecha)}
                      aria-current={esHoy ? 'date' : undefined}
                      onFocus={() => setFechaEnFoco(iso)}
                      onClick={() => seleccionarFecha(fecha)}
                      className={`inline-flex size-7 items-center justify-self-center justify-center rounded-full border text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-azul-900 sm:size-9 ${
                        seleccionada
                          ? 'border-azul-500 bg-azul-500 font-bold text-white hover:bg-azul-600'
                          : futura
                            ? 'cursor-not-allowed border-transparent text-gris-400 line-through'
                            : esHoy
                              ? 'border-azul-500 font-bold text-navy-900 hover:bg-azul-50'
                              : 'border-transparent text-gris-800 hover:bg-azul-50 hover:text-azul-900'
                      }`}
                    >
                      {fecha.getDate()}
                    </button>
                  </div>
                )
              })}
            </div>
          ))}
        </motion.div>
        </div>
      </div>
    </div>
  )
}