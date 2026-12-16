import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useAuth, leerNivelAal } from '../lib/auth'
import { nombreCompleto } from '../lib/operador'
import { listarFactores } from '../lib/mfa'
import { actualizarPerfilPropio } from '../lib/rpc'
import { nombreVentanilla } from '../lib/ventanilla'
import { Modal } from '../components/ui'
import { Avatar } from '../components/ui/avatar'
import GestionMfa from './GestionMfa'

/**
 * SITUR — Perfil del operador.
 *
 * La ficha de la cuenta con la que se ha entrado: quién es, qué rango tiene
 * y en qué módulo opera. El titular puede corregir su nombre y apellidos;
 * las atribuciones y los datos de acceso permanecen de solo lectura.
 *
 * POR QUÉ NO HAY FOTO
 *
 * El sistema no guarda imágenes de las personas. El mismo motivo por el que
 * el ciudadano no deja ningún dato: lo que se guarda es lo que hace falta
 * para operar un turno, nada más. En su lugar se dibuja un **avatar
 * generado** a partir del nombre (ver `components/ui/avatar.tsx`): la misma
 * cuenta muestra siempre el mismo rostro y no hay nada que subir, almacenar
 * ni pedir permission.
 *
 * DATOS EDITABLES
 *
 * Nombre y apellidos son datos de identidad y se guardan mediante una RPC que
 * deduce al titular de auth.uid(). El correo, número de empleado, rol y módulo
 * los administra la Dirección de Catastro; nunca se aceptan desde este formulario.
 */

/** Qué puede hacer cada rango. Es la traducción de la clave del rol. */
const ALCANCE_ROL: Record<string, string[]> = {
  ADMINISTRADOR: [
    'Emitir y llamar turnos',
    'Cerrar y abrir el periodo operativo',
    'Administrar usuarios y catálogos',
    'Ver el historial completo y la auditoría',
  ],
  SUPERVISOR: [
    'Emitir y llamar turnos',
    'Consultar el historial y las estadísticas',
    'Supervisar el trabajo de los agentes',
  ],
  AGENTE: [
    'Emitir y llamar turnos',
    'Atender y cerrar su propio turno',
    'Consultar el historial y las estadísticas',
  ],
}

/** El rango que se muestra cuando el rol no está en la lista. */
const ALCANCE_POR_DEFECTO = ['Emitir y llamar turnos']

function fechaCorta(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

/** Una tarjeta compacta con la etiqueta sobre el valor. */
function Dato({
  etiqueta,
  valor,
  mono,
  onEditar,
}: {
  etiqueta: string
  valor: React.ReactNode
  mono?: boolean
  onEditar?: () => void
}) {
  return (
    <div className="min-w-0 rounded-2xl border border-azul-100 bg-azul-50 p-3.5 shadow-[0_10px_20px_-4px_rgba(9,38,72,0.28),0_3px_8px_rgba(30,64,175,0.18)]">
      <div className="flex items-start justify-between gap-2">
        <dt className="text-[11px] font-bold uppercase tracking-[0.12em] text-azul-700">
          {etiqueta}
        </dt>
        {onEditar && (
          <button
            type="button"
            aria-label={`Editar ${etiqueta.toLocaleLowerCase()}`}
            title={`Editar ${etiqueta.toLocaleLowerCase()}`}
            onClick={onEditar}
            className="-mr-1 -mt-1 inline-flex size-9 shrink-0 items-center justify-center rounded-xl text-azul-700 transition-[color,background-color,transform] duration-200 hover:bg-azul-100 hover:text-azul-900 motion-safe:hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azul-600 focus-visible:ring-offset-2 motion-reduce:transition-none"
          >
            <span aria-hidden="true" className="boxicons--edit-alt-filled text-xl" />
          </button>
        )}
      </div>
      <dd
        className={
          mono
            ? 'mt-1.5 min-w-0 break-all font-mono text-xs font-medium text-navy-900'
            : 'mt-1.5 min-w-0 break-words text-sm font-semibold text-navy-900'
        }
      >
        {valor}
      </dd>
    </div>
  )
}

function IconoPerfil({ tipo }: { tipo: 'cuenta' | 'rango' | 'seguridad' | 'sesion' }) {
  if (tipo === 'seguridad') {
    return <span aria-hidden="true" className="garden--security-26 text-3xl" />
  }

  const trazos = {
    cuenta: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M8 9h8M8 13h5M7 4V2m10 2V2" /></>,
    rango: <><path d="m12 3 2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7L12 3Z" /><path d="M8 18.5V22l4-2 4 2v-3.5" /></>,
    sesion: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  }

  return (
    <svg
      aria-hidden="true"
      className="size-5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {trazos[tipo]}
    </svg>
  )
}

function IconoRango({ rol }: { rol: string }) {
  const iconoPorRol: Record<string, string> = {
    RECEPCION: 'game-icons--rank-2',
    AGENTE: 'game-icons--rank-1',
    ADMINISTRADOR: 'game-icons--rank-3',
  }
  const icono = iconoPorRol[rol]

  return icono
    ? <span aria-hidden="true" className={`${icono} text-xl`} />
    : <IconoPerfil tipo="rango" />
}

export default function Perfil() {
  const { operador, sesion, esAdministrador, recargar } = useAuth()
  /*
   * El estado real del segundo factor.
   *
   * `usuarios.mfa_habilitado` dice lo que la base tiene apuntado, pero la
   * verdad de los factores está en Supabase Auth: puede que alguien haya
   * borrado el factor desde fuera y la ficha siga diciendo que lo hay. Para
   * decidir si el botón es «configurar» o «cambiar», se pregunta a la fuente.
   */
  const [hayFactor, setHayFactor] = useState(false)
  const [apartadoEdicion, setApartadoEdicion] = useState<'nombre' | 'apellidos' | null>(null)
  const [guardandoDatos, setGuardandoDatos] = useState(false)
  const [nombres, setNombres] = useState('')
  const [apellidoPaterno, setApellidoPaterno] = useState('')
  const [apellidoMaterno, setApellidoMaterno] = useState('')
  const [campoInvalido, setCampoInvalido] = useState<
    'nombres' | 'apellidoPaterno' | 'identidad' | null
  >(null)
  const [avisoDatos, setAvisoDatos] = useState<{
    tono: 'ok' | 'peligro'
    texto: string
  } | null>(null)
  const refNombre = useRef<HTMLInputElement>(null)
  const refApellidoPaterno = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!operador) return
    setNombres(operador.nombres)
    setApellidoPaterno(operador.apellidoPaterno ?? '')
    setApellidoMaterno(operador.apellidoMaterno ?? '')
  }, [operador])

  useEffect(() => {
    let vivo = true
    void listarFactores()
      .then((factores) => {
        if (vivo) setHayFactor(factores.some((f) => f.verificado))
      })
      .catch(() => {
        /* si no se puede leer, se deja el valor de la ficha */
      })
    return () => {
      vivo = false
    }
  }, [])

  function comenzarEdicion(apartado: 'nombre' | 'apellidos') {
    if (!operador) return
    setNombres(operador.nombres)
    setApellidoPaterno(operador.apellidoPaterno ?? '')
    setApellidoMaterno(operador.apellidoMaterno ?? '')
    setCampoInvalido(null)
    setAvisoDatos(null)
    setApartadoEdicion(apartado)
  }

  function cancelarEdicion() {
    if (operador) {
      setNombres(operador.nombres)
      setApellidoPaterno(operador.apellidoPaterno ?? '')
      setApellidoMaterno(operador.apellidoMaterno ?? '')
    }
    setCampoInvalido(null)
    setAvisoDatos(null)
    setApartadoEdicion(null)
  }

  async function guardarDatos(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setAvisoDatos(null)

    if (apartadoEdicion === 'nombre' && !nombres.trim()) {
      setCampoInvalido('nombres')
      setAvisoDatos({ tono: 'peligro', texto: 'Escribe tu nombre para continuar.' })
      refNombre.current?.focus()
      return
    }
    if (apartadoEdicion === 'apellidos' && !apellidoPaterno.trim()) {
      setCampoInvalido('apellidoPaterno')
      setAvisoDatos({ tono: 'peligro', texto: 'Escribe tu apellido paterno para continuar.' })
      refApellidoPaterno.current?.focus()
      return
    }

    setGuardandoDatos(true)
    try {
      await actualizarPerfilPropio({
        nombres: nombres.trim(),
        apellidoPaterno: apellidoPaterno.trim(),
        apellidoMaterno: apellidoMaterno.trim() || null,
      })
      await recargar()
      setCampoInvalido(null)
      setApartadoEdicion(null)
      setAvisoDatos({ tono: 'ok', texto: 'Tus datos personales se actualizaron correctamente.' })
    } catch (error) {
      const texto = error instanceof Error ? error.message : 'No se pudieron guardar tus datos.'
      if (texto.includes('Ya existe otra cuenta')) {
        setCampoInvalido('identidad')
        if (apartadoEdicion === 'nombre') refNombre.current?.focus()
        else refApellidoPaterno.current?.focus()
      }
      setAvisoDatos({
        tono: 'peligro',
        texto,
      })
    } finally {
      setGuardandoDatos(false)
    }
  }

  if (!operador) {
    return (
      <div role="alert" className="rounded-lg border border-azul-200 bg-azul-50 px-4 py-3 text-sm font-medium text-navy-900">
        No se pudo leer la cuenta del operador. Vuelva a entrar.
      </div>
    )
  }

  const completo = nombreCompleto(operador)
  const alcance = ALCANCE_ROL[operador.rol] ?? ALCANCE_POR_DEFECTO
  const aal = leerNivelAal(sesion?.access_token)
  const sesionFuerte = aal === 'aal2'

  return (
    <>
      {/* El avatar se genera en el navegador a partir del nombre; no hay una foto que cargar. */}
      <div className="rounded-[30px] border border-azul-100 bg-gradient-to-br from-slate-300 via-slate-100 to-slate-400 p-3 shadow-[0_24px_48px_-10px_rgba(9,38,72,0.48),0_10px_24px_-6px_rgba(30,64,175,0.32)] sm:p-4 lg:p-5">
        <div className="grid gap-3 sm:gap-4 lg:grid-cols-12">
          <section
            aria-labelledby="perfil-identidad"
            className="relative isolate overflow-hidden rounded-[26px] bg-gradient-to-br from-azul-500 to-navy-800 p-6 text-white shadow-[0_14px_28px_-8px_rgba(4,20,42,0.56),0_6px_14px_-5px_rgba(18,115,234,0.48)] sm:p-8 lg:col-span-6"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-14 -top-20 size-64 rounded-full border border-white/15"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-4 -top-10 size-44 rounded-full border border-white/10"
            />
            <div className="relative z-10 flex flex-col items-center gap-5 text-center sm:flex-row sm:text-left">
              <Avatar
                nombre={completo}
                tamano="2xl"
                etiqueta={`Avatar de ${completo}`}
                className="bg-white ring-4 ring-white/25 shadow-2xl"
              />
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-white">Perfil del operador</p>
                <h2
                  id="perfil-identidad"
                  className="mt-2 break-words text-2xl font-black tracking-tight sm:text-3xl"
                >
                  {completo}
                </h2>
                <p className="mt-1 text-base font-semibold text-white">{operador.rolNombre}</p>
                <p className="mt-3 text-sm text-white">Dirección de Catastro · Municipio de Durango</p>
                {operador.modulo && (
                  <p className="mt-1 text-sm font-medium text-white">
                    {nombreVentanilla(operador.modulo)}
                    {operador.moduloNombre ? ` · ${operador.moduloNombre}` : ''}
                  </p>
                )}
              </div>
            </div>
            <p className="relative z-10 mt-6 border-t border-white/25 pt-4 text-xs leading-relaxed text-white">
              Avatar ilustrado, generado localmente a partir de su nombre; no es
              una fotografía ni se guarda en el sistema.
            </p>
          </section>

          <section
            aria-labelledby="perfil-estado"
            className="perfil-borde-metalico flex flex-col justify-between gap-6 rounded-[26px] border bg-white p-5 text-navy-900 shadow-[0_14px_28px_-8px_rgba(9,38,72,0.38),0_4px_12px_-4px_rgba(30,64,175,0.28)] sm:p-6 lg:col-span-3"
          >
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-[0.18em]">Cuenta</p>
              <h3 id="perfil-estado" className="mt-2 text-2xl font-black tracking-tight">
                {operador.activo ? 'Activa' : 'Desactivada'}
              </h3>
            </div>
            <div className="border-t border-azul-200 pt-4">
              <p className="text-xs font-semibold">Segundo factor</p>
              <p className="mt-1 text-base font-extrabold">
                {hayFactor ? 'Verificado' : 'Pendiente'}
              </p>
            </div>
          </section>

          <section
            aria-label="Antigüedad de la cuenta"
            className="relative isolate flex min-h-40 flex-col justify-between overflow-hidden rounded-[26px] bg-gradient-to-br from-azul-500 to-navy-800 p-5 text-white shadow-[0_14px_28px_-8px_rgba(4,20,42,0.56),0_6px_14px_-5px_rgba(18,115,234,0.48)] sm:p-6 lg:col-span-3"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-8 -top-10 size-36 rounded-full border border-white/10"
            />
            <p className="relative z-10 text-[11px] font-bold uppercase tracking-[0.16em] text-white">
              Operador desde
            </p>
            <p className="relative z-10 mt-8 text-2xl font-black tracking-tight sm:text-3xl">
              {fechaCorta(operador.creadoEn)}
            </p>
            <p className="relative z-10 mt-2 text-xs text-white">Alta registrada en SITUR</p>
          </section>

          <section
            aria-labelledby="perfil-cuenta"
            className="perfil-borde-metalico overflow-hidden rounded-[26px] border bg-white text-navy-900 shadow-[0_14px_28px_-8px_rgba(9,38,72,0.38),0_4px_12px_-4px_rgba(30,64,175,0.28)] lg:col-span-7"
          >
            <div className="px-5 pb-1 pt-5 sm:px-6 sm:pt-6">
              <h3 id="perfil-cuenta" className="text-base font-bold tracking-tight text-navy-900">
                Datos de la cuenta
              </h3>
            </div>
            {avisoDatos?.tono === 'ok' && (
              <p
                role="status"
                className="mx-4 mt-4 rounded-xl border border-azul-200 bg-azul-50 px-3.5 py-3 text-sm font-medium text-azul-800 sm:mx-5"
              >
                {avisoDatos.texto}
              </p>
            )}
            <dl className="grid gap-2.5 p-4 sm:grid-cols-2 sm:p-5">
              <Dato etiqueta="Nombre" valor={operador.nombres} onEditar={() => comenzarEdicion('nombre')} />
              <Dato
                etiqueta="Apellidos"
                valor={[operador.apellidoPaterno, operador.apellidoMaterno].filter(Boolean).join(' ') || '—'}
                onEditar={() => comenzarEdicion('apellidos')}
              />
              <Dato etiqueta="Correo" valor={operador.email} mono />
              <Dato etiqueta="Número de empleado" valor={operador.numero_empleado} mono />
              {operador.modulo && (
                <Dato
                  etiqueta="Módulo"
                  valor={`${nombreVentanilla(operador.modulo)}${
                    operador.moduloNombre ? ` — ${operador.moduloNombre}` : ''
                  }`}
                />
              )}
              <Dato etiqueta="Última modificación" valor={fechaCorta(operador.actualizadoEn)} />
            </dl>
          </section>

          {apartadoEdicion && (
            <Modal
              titulo={apartadoEdicion === 'nombre' ? 'Editar nombre' : 'Editar apellidos'}
              onCerrar={cancelarEdicion}
              ancho="max-w-md"
            >
              <form onSubmit={guardarDatos} className="space-y-4">
                <p className="text-sm text-azul-700">
                  {apartadoEdicion === 'nombre'
                    ? 'Actualiza el nombre que aparece en tu perfil.'
                    : 'Actualiza tus apellidos. El apellido paterno es obligatorio.'}
                </p>
                {avisoDatos?.tono === 'peligro' && (
                  <p
                    id="perfil-datos-error"
                    role="alert"
                    className="rounded-xl border border-azul-300 bg-azul-50 px-3.5 py-3 text-sm font-medium text-navy-900"
                  >
                    {avisoDatos.texto}
                  </p>
                )}
                <fieldset disabled={guardandoDatos} className="grid min-w-0 gap-3">
                  {apartadoEdicion === 'nombre' ? (
                    <div>
                      <label htmlFor="perfil-nombres" className="mb-1.5 block text-sm font-semibold text-navy-900">
                        Nombre(s) <span aria-hidden="true">*</span>
                      </label>
                      <input
                        ref={refNombre}
                        id="perfil-nombres"
                        name="nombres"
                        type="text"
                        autoFocus
                        autoComplete="given-name"
                        required
                        maxLength={120}
                        value={nombres}
                        aria-invalid={campoInvalido === 'nombres' || campoInvalido === 'identidad'}
                        aria-describedby={`perfil-nombres-ayuda${avisoDatos?.tono === 'peligro' ? ' perfil-datos-error' : ''}`}
                        onChange={(evento) => {
                          setNombres(evento.target.value)
                          if (campoInvalido) {
                            setCampoInvalido(null)
                            setAvisoDatos(null)
                          }
                        }}
                        className="w-full rounded-xl border border-azul-200 bg-white px-3.5 py-2.5 text-sm text-navy-900 outline-none transition focus:border-azul-500 focus:ring-2 focus:ring-azul-500/25"
                      />
                      <p id="perfil-nombres-ayuda" className="mt-1 text-xs text-azul-700">
                        Hasta 120 caracteres.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div>
                        <label htmlFor="perfil-apellido-paterno" className="mb-1.5 block text-sm font-semibold text-navy-900">
                          Apellido paterno <span aria-hidden="true">*</span>
                        </label>
                        <input
                          ref={refApellidoPaterno}
                          id="perfil-apellido-paterno"
                          name="apellidoPaterno"
                          type="text"
                          autoFocus
                          autoComplete="family-name"
                          required
                          maxLength={120}
                          value={apellidoPaterno}
                          aria-invalid={campoInvalido === 'apellidoPaterno' || campoInvalido === 'identidad'}
                          aria-describedby={`perfil-apellido-paterno-ayuda${avisoDatos?.tono === 'peligro' ? ' perfil-datos-error' : ''}`}
                          onChange={(evento) => {
                            setApellidoPaterno(evento.target.value)
                            if (campoInvalido) {
                              setCampoInvalido(null)
                              setAvisoDatos(null)
                            }
                          }}
                          className="w-full rounded-xl border border-azul-200 bg-white px-3.5 py-2.5 text-sm text-navy-900 outline-none transition focus:border-azul-500 focus:ring-2 focus:ring-azul-500/25"
                        />
                        <p id="perfil-apellido-paterno-ayuda" className="mt-1 text-xs text-azul-700">
                          Hasta 120 caracteres.
                        </p>
                      </div>
                      <div>
                        <label htmlFor="perfil-apellido-materno" className="mb-1.5 block text-sm font-semibold text-navy-900">
                          Apellido materno (opcional)
                        </label>
                        <input
                          id="perfil-apellido-materno"
                          name="apellidoMaterno"
                          type="text"
                          maxLength={120}
                          value={apellidoMaterno}
                          aria-invalid={campoInvalido === 'identidad'}
                          aria-describedby={`perfil-apellido-materno-ayuda${avisoDatos?.tono === 'peligro' ? ' perfil-datos-error' : ''}`}
                          onChange={(evento) => {
                            setApellidoMaterno(evento.target.value)
                            if (campoInvalido) {
                              setCampoInvalido(null)
                              setAvisoDatos(null)
                            }
                          }}
                          className="w-full rounded-xl border border-azul-200 bg-white px-3.5 py-2.5 text-sm text-navy-900 outline-none transition focus:border-azul-500 focus:ring-2 focus:ring-azul-500/25"
                        />
                        <p id="perfil-apellido-materno-ayuda" className="mt-1 text-xs text-azul-700">
                          Déjalo vacío si no tienes uno registrado.
                        </p>
                      </div>
                    </>
                  )}
                </fieldset>
                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={cancelarEdicion}
                    disabled={guardandoDatos}
                    className="rounded-xl border border-azul-200 bg-white px-4 py-2.5 text-sm font-bold text-navy-900 transition-colors hover:bg-azul-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azul-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={guardandoDatos}
                    className="rounded-xl bg-azul-700 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-azul-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azul-600 focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
                  >
                    {guardandoDatos ? 'Guardando…' : 'Guardar cambios'}
                  </button>
                </div>
              </form>
            </Modal>
          )}

          <section
            aria-labelledby="perfil-rango"
            className="perfil-borde-metalico relative overflow-hidden rounded-[26px] border bg-white text-navy-900 shadow-[0_18px_38px_-16px_rgba(9,38,72,0.34),0_8px_18px_-10px_rgba(18,115,234,0.28)] lg:col-span-5"
          >
            <div aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-azul-700 via-azul-500 to-azul-300" />
            <div className="flex items-start gap-3 px-5 pb-1 pt-6 sm:px-6 sm:pt-7">
              <div className="mt-0.5 shrink-0 text-azul-700">
                <IconoRango rol={operador.rol} />
              </div>
              <div>
                <h3 id="perfil-rango" className="text-base font-extrabold tracking-tight text-navy-900">
                  Rango y permisos
                </h3>
              </div>
            </div>
            <div className="px-5 pb-5 pt-4 sm:px-6 sm:pb-6">
              <div className="rounded-2xl bg-gradient-to-br from-navy-900 to-azul-700 p-4 text-white shadow-[0_12px_24px_-12px_rgba(9,38,72,0.75)] sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-azul-100">
                      Rol asignado
                    </p>
                    <p className="mt-1 text-xl font-black tracking-tight text-white">
                      {operador.rolNombre}
                    </p>
                  </div>
                  <span className="rounded-full border border-white/25 bg-white/10 px-3 py-1.5 font-mono text-[10px] font-bold tracking-[0.12em] text-white">
                    {operador.rol}
                  </span>
                </div>
                {operador.rolDescripcion && (
                  <p className="mt-3 border-t border-white/20 pt-3 text-sm leading-6 text-white">
                    {operador.rolDescripcion}
                  </p>
                )}
              </div>
              <div className="mb-3 mt-5 flex items-center justify-between gap-3">
                <h4 className="text-sm font-bold text-navy-900">Permisos habilitados</h4>
                <span className="rounded-full bg-azul-50 px-2.5 py-1 text-xs font-semibold text-azul-700">
                  {alcance.length} {alcance.length === 1 ? 'acción' : 'acciones'}
                </span>
              </div>
              <ul className="space-y-2">
                {alcance.map((a) => {
                  const destacarPermiso = a === 'Emitir y llamar turnos'

                  return (
                    <li
                      key={a}
                      className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 text-sm leading-5 ${destacarPermiso
                        ? 'border-azul-400/40 bg-gradient-to-br from-azul-500 to-navy-800 font-semibold text-white shadow-[0_12px_24px_-12px_rgba(4,20,42,0.56)]'
                        : 'border-azul-100 bg-azul-50/70 text-navy-900'}`}
                    >
                      <span
                        className={`mt-0.5 flex size-6 shrink-0 items-center justify-center ${destacarPermiso ? 'text-white' : 'text-azul-700'}`}
                        aria-hidden="true"
                      >
                        <svg
                          viewBox="0 0 16 16"
                          fill="none"
                          className="size-3.5"
                          stroke="currentColor"
                          strokeWidth="2.25"
                        >
                          <path d="m4 8 2.5 2.5L12 5" />
                        </svg>
                      </span>
                      {a}
                    </li>
                  )
                })}
              </ul>
              {!esAdministrador && (
                <div className="mt-4 flex items-start gap-3 rounded-xl border border-white/20 bg-gradient-to-br from-azul-500 to-navy-800 px-3.5 py-3 text-white shadow-[0_12px_24px_-12px_rgba(4,20,42,0.56)]">
                  <span className="flex size-7 shrink-0 items-center justify-center text-white" aria-hidden="true">
                    <svg viewBox="0 0 20 20" fill="none" className="size-4" stroke="currentColor" strokeWidth="1.8">
                      <circle cx="10" cy="10" r="7.25" />
                      <path d="M10 9v4m0-6h.01" strokeLinecap="round" />
                    </svg>
                  </span>
                  <p className="pt-0.5 text-xs leading-5 text-white">
                    <span className="mb-0.5 block font-bold">Acceso restringido</span>
                    Este rango no da acceso a la gestión de usuarios ni a los catálogos.
                  </p>
                </div>
              )}
            </div>
          </section>

          <section
            aria-labelledby="perfil-seguridad"
            className="rounded-[26px] bg-navy-800 p-5 text-white shadow-[0_14px_28px_-8px_rgba(4,20,42,0.56),0_6px_14px_-5px_rgba(18,115,234,0.48)] sm:p-6 lg:col-span-8"
          >
            <div className="flex items-center gap-3">
              <div className="shrink-0 text-white">
                <IconoPerfil tipo="seguridad" />
              </div>
              <div className="-translate-y-0.5">
                <h3 id="perfil-seguridad" className="text-base font-bold tracking-tight text-white">
                  Seguridad de la cuenta
                </h3>
              </div>
            </div>
            <div className="perfil-borde-metalico mt-5 rounded-2xl border bg-white p-4 text-navy-900 shadow-[0_10px_22px_-5px_rgba(9,38,72,0.3),0_3px_8px_rgba(30,64,175,0.2)] sm:p-5">
              <div className="flex items-center gap-2">
                <p className="text-sm font-bold text-navy-900">
                  Segundo factor (MFA) {hayFactor && '(Verificado)'}
                </p>
              </div>
              {!hayFactor && (
                <p className="mt-1 text-sm text-navy-900">
                  Sin inscribir. La cuenta se puede entrar solo con la contraseña.
                </p>
              )}
              <div className="mt-4">
                <GestionMfa hayFactor={hayFactor} onCambio={() => setHayFactor(true)} />
              </div>
            </div>
          </section>

          <section
            aria-labelledby="perfil-sesion"
            className="perfil-borde-metalico flex flex-col justify-between gap-6 rounded-[26px] border bg-white p-5 text-navy-900 shadow-[0_14px_28px_-8px_rgba(9,38,72,0.38),0_4px_12px_-4px_rgba(30,64,175,0.28)] sm:p-6 lg:col-span-4"
          >
            <div>
              <h3 id="perfil-sesion" className="text-lg font-black tracking-tight">Sesión actual</h3>
              <p className="mt-2 text-sm leading-relaxed">
                {sesionFuerte
                  ? 'De dos factores: contraseña más el código de verificación.'
                  : 'De un solo factor: solo la contraseña. Se cierra al salir.'}
              </p>
            </div>
            <p className="inline-flex w-fit items-center gap-2 rounded-full bg-azul-700 px-3 py-1.5 text-xs font-bold text-white">
              <span className="size-2 rounded-full bg-white" aria-hidden="true" />
              {sesionFuerte ? 'Protección reforzada' : 'Protección básica'}
            </p>
          </section>
        </div>
      </div>

      {!hayFactor && (
        <div className="mt-4">
          <div role="status" className="rounded-lg border border-azul-200 bg-azul-50 px-4 py-3 text-sm font-medium text-navy-900">
            <p className="font-bold">Esta cuenta todavía no tiene segundo factor</p>
            <p className="mt-1 font-normal">
              El acceso se valida solo con la contraseña. Puede inscribirlo
              ahora con el botón «Configurar el segundo factor», de arriba: es
              el mismo proceso que el del primer acceso.
            </p>
          </div>
        </div>
      )}
    </>
  )
}
