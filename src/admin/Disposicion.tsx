import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useAuth } from '../lib/auth'
import { useTransferencias } from '../lib/transferencias'
import { estadoVentanillas, responderTransferencia } from '../lib/rpc'
import { nombreCompleto } from '../lib/operador'
import { nombreVentanilla } from '../lib/ventanilla'
import { Modal } from '../components/ui'
import { Avatar } from '../components/ui/avatar'
import EsqueletoPantalla from './Esqueletos'

/**
 * Marco del panel administrativo.
 *
 * La consola se opera en ventanilla, a veces de pie y con poca luz: por eso
 * el menú es grande, el texto tiene cuerpo y el contenido no se esconde en
 * submenús.
 */
/*
 * `soloAdmin` marca las secciones que un agente NO debe ver.
 *
 * El menú se filtra con esto y no con una lista aparte: si una sección nueva
 * es de administración, basta añadir la marca aquí y desaparece sola para los
 * agentes. Ocultar es solo la mitad: la RLS y las funciones de la base son las
 * que de verdad impiden que un agente lea o cambie lo que no le toca. El menú
 * existe para no ofrecer puertas que no se abren.
 */
const SECCIONES = [
  { a: '/admin/turnos', txt: 'Turnos', icono: IconoTurnos, soloAdmin: false, soloRecepcion: false },
  { a: '/admin/usuarios', txt: 'Usuarios', icono: IconoUsuarios, soloAdmin: true, soloRecepcion: false },
  { a: '/admin/catalogos', txt: 'Catálogos', icono: IconoCatalogos, soloAdmin: true, soloRecepcion: false },
  { a: '/admin/historial', txt: 'Historial', icono: IconoHistorial, soloAdmin: false, soloRecepcion: false },
  { a: '/admin/estadisticas', txt: 'Estadísticas', icono: IconoEstadisticas, soloAdmin: false, soloRecepcion: false },
  /*
   * «Mi perfil» va el último y NO lleva `soloAdmin`: la ficha de la cuenta
   * es de todo operador, y hasta de uno que no pueda operar. Es la pantalla
   * que dice quién eres y qué rango tienes.
   */
  { a: '/admin/perfil', txt: 'Mi perfil', icono: IconoPerfil, soloAdmin: false, soloRecepcion: false },
]

/**
 * Menú reducido para RECEPCIÓN.
 *
 * La pantalla de recepción (/admin/recepcion) contiene apertura de periodo,
 * emisión y consulta de atención en un solo lugar. El menú lateral ofrece
 * acceso rápido al historial y al perfil.
 */
const SECCIONES_RECEPCION = [
  { a: '/admin/recepcion', txt: 'Turnos', icono: IconoTurnos, soloAdmin: false, soloRecepcion: false },
  { a: '/admin/historial', txt: 'Historial', icono: IconoHistorial, soloAdmin: false, soloRecepcion: false },
  { a: '/admin/perfil', txt: 'Mi perfil', icono: IconoPerfil, soloAdmin: false, soloRecepcion: false },
]

/**
 * Menú con deslizador de cristal.
 *
 * Adaptación del patrón «glass radio group» a navegación por rutas. El
 * original usa radios con `:checked ~ .glass-glider` para mover el brillo; aquí
 * no hay radios que marcar, así que el deslizador se posiciona con un índice
 * calculado y `transform: translateY(índice * 100%)`.
 *
 * Por qué no usar los radios igual:
 *
 *   - Un radio marca una opción de un formulario; aquí se navega. Un lector de
 *     pantalla anunciaría «Turnos, botón de opción, marcado», que describe mal
 *     lo que pasa. `aria-current="page"` es lo correcto para una navegación.
 *   - Con radios, el foco de teclado se movería con las flechas dentro del
 *     grupo; en un menú se espera Tab entre enlaces.
 *
 * La animación se conserva entera: mismo easing con rebote, mismo degradado,
 * mismo halo.
 */
function MenuCristal({
  secciones,
  onNavegar,
  colapsado,
}: {
  secciones: typeof SECCIONES
  onNavegar: () => void
  colapsado: boolean
}) {
  const { pathname } = useLocation()
  const indice = Math.max(0, secciones.findIndex((s) => pathname.startsWith(s.a)))

  /*
   * DE DÓNDE VIENE EL DESLIZADOR, no dónde está.
   *
   * Aquí es donde se rompía la animación. Al cambiar de ruta, `Disposicion`
   * vuelve a renderizar y crea un array de secciones nuevo; ese cambio de
   * identidad hacía que este menú se remontara. Un nodo recién montado ya
   * nace en su `translateY` final, y una transición no se dispara si el valor
   * no cambia después del montaje: por eso saltaba de golpe.
   *
   * Se guarda el índice anterior y se pinta primero en él; un frame después se
   * pasa al nuevo y la transición sí corre. Si el índice no cambió, no hay
   * nada que animar.
   */
  const anterior = useRef(indice)
  const [posicion, setPosicion] = useState(anterior.current)

  useEffect(() => {
    if (posicion === indice) return
    const t = requestAnimationFrame(() => setPosicion(indice))
    anterior.current = indice
    return () => cancelAnimationFrame(t)
  }, [indice, posicion])

  return (
    <div className="glass-menu">
      {/*
        El deslizador va primero y debajo en z-index: los enlaces quedan
        encima, así el texto nunca lo tapa ni recibe el clic. `aria-hidden`
        porque es decoración pura.
      */}
      <div
        className="glass-menu-glider"
        style={{ transform: `translateY(${posicion * 100}%)` }}
        aria-hidden="true"
      />
      {secciones.map(({ a, txt, icono: Icono }) => {
        const activo = pathname.startsWith(a)
        return (
          <NavLink
            key={a}
            to={a}
            onClick={onNavegar}
            aria-current={activo ? 'page' : undefined}
            aria-label={colapsado ? txt : undefined}
            title={colapsado ? txt : undefined}
            className={`glass-menu-item ${activo ? 'is-activo' : ''} ${
              colapsado ? 'lg:justify-center lg:gap-0 lg:px-0' : ''
            }`}
          >
            <span
              className={`transition-transform duration-300 ${
                colapsado ? 'lg:scale-110' : ''
              }`}
            >
              <Icono />
            </span>
            <span
              className={`overflow-hidden whitespace-nowrap transition-all duration-300 ${
                colapsado
                  ? 'lg:max-w-0 lg:opacity-0'
                  : 'lg:max-w-xs lg:opacity-100'
              }`}
            >
              {txt}
            </span>
          </NavLink>
        )
      })}
    </div>
  )
}

/**
 * Campana de solicitudes de transferencia en la cabecera global.
 *
 * Muestra el conteo de solicitudes pendientes dirigidas a la ventanilla del
 * operador. Solo aparece si hay alguna; al pulsarla pide abrir el modal de
 * respuesta (que vive en la pantalla de turnos, quien publica los pendientes).
 */
function CampanaTransferencias() {
  const { pendientes, panelAbierto, abrirPanel, cerrarPanel } = useTransferencias()
  const hay = pendientes.length > 0
  return (
    <button
      type="button"
      onClick={() => (panelAbierto ? cerrarPanel() : abrirPanel())}
      className={`relative rounded-full p-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azul-300 text-gris-300 hover:bg-white/10 hover:text-gris-100`}
      aria-label="Solicitudes de transferencia"
      title="Solicitudes de transferencia"
    >
      <span className={`icono-campana ${hay ? 'campana-sonando' : ''}`} />
      {hay && (
        <span className="absolute -top-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-red-500 text-[10px] font-bold text-white">
          {pendientes.length}
        </span>
      )}
    </button>
  )
}

/**
 * Panel desplegable de solicitudes de transferencia (anclado a la campana,
 * debajo de la cabecera), estilo panel de notificaciones.
 */
function PanelTransferencias() {
  const { pendientes, codigoVentanilla, panelAbierto, cerrarPanel, publicar, refrescar } = useTransferencias()
  const reducirMovimiento = useReducedMotion()
  const [accionando, setAccionando] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)

  async function responder(solicitudId: number, aceptar: boolean) {
    setAccionando(true)
    setAviso(null)
    try {
      const r = await responderTransferencia(solicitudId, aceptar)
      if (r.ok) {
        setAviso(aceptar ? 'Transferencia aceptada.' : 'Transferencia rechazada.')
        /*
         * El aviso «transferido a V2» lo encola la base al mover el turno
         * (mig 61). Antes lo mandaba el navegador y solo si la lista local
         * de pendientes estaba publicada en esta pantalla.
         */
      } else {
        setAviso(r.motivo || 'No se pudo responder.')
      }
      // Refresca los datos de la cabecera y de la pantalla de turnos
      try {
        const d = await estadoVentanillas()
        const mia = d?.ventanillas?.find((v: { es_mia: boolean }) => v.es_mia)
        publicar(mia?.transferencias_pendientes ?? [], mia?.codigo ?? codigoVentanilla)
      } catch {
        // ignora; el polling regular actualizará
      }
      refrescar()
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'Error al responder.')
    } finally {
      setAccionando(false)
    }
  }

  return (
    <>
      <AnimatePresence>
        {panelAbierto && (
          <motion.div
            key="transferencias-velo"
            className="fixed inset-0 z-40"
            onClick={cerrarPanel}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reducirMovimiento ? 0 : 0.16 }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {panelAbierto && (
          <motion.div
            key="panel-transferencias"
            className="absolute right-0 top-full z-50 mt-2 w-80 overflow-hidden rounded-xl border border-white/10 bg-white shadow-xl"
            initial={reducirMovimiento ? false : { opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.98 }}
            transition={reducirMovimiento
              ? { duration: 0 }
              : { type: 'spring', stiffness: 420, damping: 34 }}
          >
            <div className="flex items-center justify-between border-b border-gris-200 bg-azul-500 px-4 py-3">
              <div>
                <h3 className="text-sm font-bold text-white">Solicitudes de transferencia</h3>
                <p className="text-xs text-white">
                  {codigoVentanilla ? `${nombreVentanilla(codigoVentanilla)} — ` : ''}
                  {pendientes.length} pendiente(s)
                </p>
              </div>
              <button
                onClick={cerrarPanel}
                className="rounded-lg p-1 text-white hover:bg-azul-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="1.2em" height="1.2em" viewBox="0 0 24 24">
                  <path fill="currentColor" d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7A1 1 0 0 0 5.7 7.11L10.59 12 5.7 16.89a1 1 0 1 0 1.41 1.41L12 13.41l4.89 4.89a1 1 0 0 0 1.41-1.41L13.41 12l4.89-4.89a1 1 0 0 0 0-1.4z" />
                </svg>
              </button>
            </div>
            <div className="h-80 overflow-y-auto px-3 py-3">
              <div className="flex flex-col gap-2">
                <AnimatePresence>
                  {pendientes.length === 0 ? (
                    <motion.p
                      key="sin-solicitudes"
                      initial={reducirMovimiento ? false : { opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -4 }}
                      transition={reducirMovimiento ? { duration: 0 } : { duration: 0.2 }}
                      className="py-4 text-center text-sm text-gris-500"
                    >
                      No hay solicitudes pendientes.
                    </motion.p>
                  ) : pendientes.map((st, indice) => (
                    <motion.div
                      key={st.solicitud_id}
                      layout={!reducirMovimiento}
                      initial={reducirMovimiento ? false : { opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={reducirMovimiento ? { opacity: 0 } : { opacity: 0, y: -8 }}
                      transition={reducirMovimiento
                        ? { duration: 0 }
                        : {
                            type: 'spring',
                            stiffness: 420,
                            damping: 34,
                            delay: Math.min(indice * 0.045, 0.36),
                            layout: { type: 'spring', stiffness: 420, damping: 34 },
                          }}
                      className="rounded-xl border border-gris-200 bg-white p-3"
                    >
                      <p className="text-sm text-gris-800">
                        <strong>{nombreVentanilla(st.origen_codigo)}</strong> quiere transferir el turno{' '}
                        <strong>{st.turno_codigo}</strong> hacia ti. ¿Aceptas?
                      </p>
                      {aviso && (
                        <p className="mt-2 text-xs text-azul-700">{aviso}</p>
                      )}
                      <div className="mt-3 flex gap-2">
                        <button
                          type="button"
                          disabled={accionando}
                          onClick={() => responder(st.solicitud_id, true)}
                          className="boton-ok text-xs flex-1"
                        >
                          Aceptar
                        </button>
                        <button
                          type="button"
                          disabled={accionando}
                          onClick={() => responder(st.solicitud_id, false)}
                          className="boton-peligro text-xs flex-1"
                        >
                          Rechazar
                        </button>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

export default function Disposicion({
  titulo,
  children,
}: {
  /** Si se omite, se toma de la sección activa (uso como contenedor de ruta). */
  titulo?: string
  children?: ReactNode
}) {
  const { operador, salir, esAdministrador, esRecepcion } = useAuth()

  /*
   * Las secciones que este usuario puede ver, memorizadas.
   *
   * Sin `useMemo`, `.filter()` devuelve un array nuevo en cada render y el
   * menú se remonta: se perdería la posición del deslizador (y con ella la
   * animación) cada vez que cambia cualquier cosa en la pantalla.
   */
  const visibles = useMemo(
    () => esRecepcion ? SECCIONES_RECEPCION : SECCIONES.filter((s) => !s.soloAdmin || esAdministrador),
    [esAdministrador, esRecepcion],
  )
  const navegar = useNavigate()
  const [abierto, setAbierto] = useState(false)
  /**
   * El diálogo de confirmación de salida.
   *
   * «Cerrar sesión» estaba al pie de la barra, pegado a la navegación: un
   * clic de más al ir a pulsar «Historial» y el operador se quedaba fuera,
   * teniendo que volver a entrar con MFA. No se pierde nada —los turnos
   * están en la base— pero cortar el trabajo en ventanilla por un roce sí
   * tiene coste, y es de las pocas acciones que no se pueden deshacer con
   * otro clic.
   */
  const [confirmandoSalida, setConfirmandoSalida] = useState(false)
  /** Menú colapsado a solo-iconos (persistente, solo aplica en lg+). */
  const [colapsado, setColapsado] = useState(() => {
    if (typeof window === 'undefined') return false
    return localStorage.getItem('situr-menu-colapsado') === '1'
  })

  useEffect(() => {
    localStorage.setItem('situr-menu-colapsado', colapsado ? '1' : '0')
  }, [colapsado])
  /**
   * La ruta actual, como `key` del contenido.
   *
   * Sin esto, React reutiliza los nodos entre pantallas y la animación de
   * entrada solo se vería la primera vez: los elementos ya existen, así que
   * el navegador no vuelve a ejecutar la animación. Con la ruta como clave,
   * cada pantalla es un árbol nuevo y la animación corre en cada cambio.
   */
  const { pathname } = useLocation()

  /*
   * El título sale de la ruta cuando el layout se usa como contenedor.
   *
   * Así el <aside> y el <header> NO se desmontan al cambiar de pantalla: solo
   * cambia lo de dentro del <main>. Antes cada página montaba su propio
   * `Disposicion`, de modo que navegar destruía y recreaba la barra entera —
   * y con ella el menú, que por eso nunca alcanzaba a animar su deslizador.
   */
  const tituloActual =
    titulo ?? visibles.find((s) => pathname.startsWith(s.a))?.txt ?? 'Panel'

  async function cerrarSesion() {
    await salir()
    navegar('/admin')
  }

  /*
   * El contenido de la ruta, memorizado.
   *
   * `colapsado` vive en este componente, así que plegar el menú lo volvía a
   * renderizar TODO, incluida la página de dentro: la consola con su tabla de
   * turnos, las cifras y los modales. Eso era el tirón que se notaba al
   * plegar y desplegar.
   *
   * Memorizado por `pathname`, React reutiliza el mismo elemento y no vuelve a
   * renderizar la pantalla: el cambio de ancho queda en un layout, no en un
   * render de React más un layout. Al cambiar de ruta el elemento es nuevo y
   * la pantalla se pinta como siempre.
   */
  const contenido = useMemo(() => children ?? <Outlet />, [children, pathname])

  /*
   * El acomodo de la barra al plegarla o desplegarla.
   *
   * En escritorio, el ancho de la barra se interpola y el contenido principal
   * se desplaza junto con ella. El contenido de ruta memorizado evita volver a
   * renderizar toda la página durante este cambio.
   *
   * `yaCambiado` evita la animación de la primera pintura: si el usuario entra
   * con el menú plegado, no debe verlo entrar deslizándose.
   */
  const [yaCambiado, setYaCambiado] = useState(false)
  const primerRender = useRef(true)
  useEffect(() => {
    if (primerRender.current) {
      primerRender.current = false
      return
    }
    setYaCambiado(true)
  }, [colapsado])

  return (
    <div className="min-h-screen lg:flex">
      {/*
        Barra lateral.

        El ancho de la barra se anima en CSS; el layout flex desplaza de forma
        continua el contenido principal. `contenido` está memorizado para que
        el cambio no vuelva a renderizar la página completa. CSS desactiva la
        transición cuando se solicita movimiento reducido.
      */}
      <aside
        id="menu-lateral-admin"
        data-animar={yaCambiado ? 'si' : 'no'}
        data-plegado={colapsado ? 'si' : 'no'}
        data-menu-abierto={abierto ? 'si' : 'no'}
        className={`${
          abierto ? 'block' : 'hidden'
        } barra-menu w-full shrink-0 bg-navy-800 text-gris-100 lg:sticky lg:top-0 lg:block lg:h-screen ${
          colapsado ? 'lg:w-20' : 'lg:w-72'
        }`}
      >
        <div className="barra-animada flex h-full flex-col">
          <div
            className={`border-b border-white/10 px-5 py-4 ${
              colapsado ? 'lg:px-2 lg:py-3' : ''
            }`}
          >
            <div
              className={`flex items-center gap-2 ${
                colapsado ? 'lg:justify-center' : 'justify-between'
              }`}
            >
              <div className={`min-w-0 flex-1 ${colapsado ? 'lg:hidden' : ''}`}>
                <p className="text-sm font-bold leading-snug text-white">
                  Sistema de toma de turnos
                </p>
                <p className="mt-0.5 truncate text-[11px] text-gris-200">
                  Dirección de Catastro
                </p>
              </div>
              <button
                type="button"
                onClick={() => setColapsado((v) => !v)}
                className="hidden rounded-lg p-1.5 text-gris-200 transition-colors hover:bg-white/10 hover:text-white lg:block"
                aria-label={colapsado ? 'Expandir menú' : 'Colapsar menú'}
                title={colapsado ? 'Expandir menú' : 'Colapsar menú'}
              >
                {/*
                  Un solo icono para los dos estados: la barra lateral con su
                  panel. Antes eran dos flechas (‹ y ›) dibujadas a mano, y al
                  cambiar de estado el botón parecía otro botón.
                */}
                <span
                  className={`text-lg ${
                    colapsado
                      ? 'andrsrxn--panel-right-open-filled'
                      : 'cuida--sidebar-collapse-outline'
                  }`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          <nav
            className={`flex-1 overflow-y-auto p-3 ${
              colapsado ? 'lg:p-2' : ''
            }`}
          >
            <MenuCristal
              secciones={visibles}
              onNavegar={() => setAbierto(false)}
              colapsado={colapsado}
            />
          </nav>

          <div
            className={`border-t border-white/10 p-3 ${
              colapsado ? 'lg:p-2' : ''
            }`}
          >
            {/*
              Quién ha iniciado sesión.

              Antes eran tres líneas: el nombre, «EMP-0001 · Módulo M01» y el
              rol en mayúsculas. El número de empleado no le dice nada al
              operador (es un dato de nómina, no de la ventanilla) y el rol
              repetía el nombre cuando la cuenta se llama justamente
              «Administrador».

              Ahora el icono del rol va ENCIMA del nombre y centrado, como la
              cabecera de una ficha: escudo para administración, persona para
              el operador. Debajo, el nombre y el módulo, que sí importa porque
              decide qué trámites se atienden.

              El rol no se pierde para lectores de pantalla: va en el `title`
              del icono y en un `sr-only` junto al nombre.
            */}
            <div
              className={`mb-3 flex flex-col items-center gap-1 rounded-xl bg-white/[0.07] px-3 py-3 text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_8px_18px_-10px_rgba(0,0,0,0.9)] ${
                colapsado ? 'lg:hidden' : ''
              }`}
            >
              {/*
                El rol va en el NOMBRE ACCESIBLE del icono, no en un `sr-only`
                al lado del nombre.

                Antes era un `sr-only` dentro del párrafo blanco: el texto no
                se ve, pero hereda el `color` del párrafo y el escáner de
                contraste lo mide igual (1.33:1 sobre la barra). Un falso
                positivo que aparecía en las seis pantallas del panel.

                Con `role="img"` y `aria-label` el lector de pantalla anuncia
                «Administrador, imagen» antes del nombre, y no hay texto que
                medir.
              */}
              <span
                role="img"
                aria-label={esAdministrador ? 'Administrador' : (operador?.rol ?? 'Operador')}
                className={`text-xl text-gris-200 ${
                  esAdministrador ? 'eos-icons--admin' : 'at-icons--person'
                }`}
                title={esAdministrador ? 'Administrador' : (operador?.rol ?? 'Operador')}
              />
              <div className="min-w-0 max-w-full">
                <p className="truncate text-sm font-semibold text-white">
                  {operador?.nombres ?? 'Operador'}
                </p>
                {operador?.modulo && (
                  <p className="truncate text-[11px] text-gris-200">
                    {nombreVentanilla(operador.modulo)}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setConfirmandoSalida(true)}
              aria-label={colapsado ? 'Cerrar sesión' : undefined}
              title={colapsado ? 'Cerrar sesión' : undefined}
              className={`boton-salir ${colapsado ? 'boton-salir--compacto' : ''}`}
            >
              {/*
                Icono con máscara y texto aparte: el hover del botón (el mismo
                que «Emitir turno») mueve el icono al centro y desvanece el
                texto, y eso necesita que el icono sea su propia capa.
              */}
              <span
                className="boton-salir-icono basil--logout-solid"
                aria-hidden="true"
              />
              <span className={`boton-salir-texto ${colapsado ? 'lg:hidden' : ''}`}>
                Cerrar sesión
              </span>
            </button>
          </div>
        </div>
      </aside>

      {/* Contenido */}
      <div className="min-w-0 flex-1">
        {/*
          Cabecera en navy OPACO, no translúcida.

          Con el fondo plateado claro, un `bg-navy-900/70` dejaba pasar la
          plata y el título blanco caía a 1.82:1. El velo translúcido funciona
          sobre un fondo oscuro, pero aquí el fondo es claro: la transparencia
          lo aclara y se come el contraste. Opaco, el navy se mantiene y el
          blanco vuelve a leerse.

          El `backdrop-blur` se queda: sirve para el contenido que pasa por
          debajo al hacer scroll, aunque el relleno ya no sea translúcido.
        */}
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-white/10 bg-navy-900 px-4 py-3 backdrop-blur-md lg:px-8">
          <button
            type="button"
            onClick={() => setAbierto((v) => !v)}
            className="rounded-lg p-2 text-gris-200 hover:bg-white/10 hover:text-white lg:hidden"
            aria-label={abierto ? 'Cerrar menú' : 'Abrir menú'}
            aria-controls="menu-lateral-admin"
            aria-expanded={abierto}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M3 6h18M3 12h18M3 18h18" />
            </svg>
          </button>

          <h1 className="truncate text-lg font-bold text-white">{tituloActual}</h1>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {operador?.rol === 'AGENTE' && (
              <div className="relative">
                <CampanaTransferencias />
                <PanelTransferencias />
              </div>
            )}
            {operador && (
              <NavLink
                to="/admin/perfil"
                aria-label={`Mi perfil de ${operador.nombres}`}
                title="Mi perfil"
                className="flex items-center gap-2 rounded-full py-1 pl-1 pr-2 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azul-300"
              >
                <Avatar
                  nombre={nombreCompleto(operador)}
                  tamano="sm"
                  etiqueta={`Avatar de ${nombreCompleto(operador)}`}
                />
                <span className="hidden max-w-40 truncate text-sm font-semibold text-white lg:block">
                  {operador.nombres}
                </span>
              </NavLink>
            )}
          </div>
        </header>
        {/*
          El `Suspense` va AQUÍ DENTRO y no envolviendo todo el layout.
          Las pantallas se cargan con `lazy`, así que al cambiar de sección el
          chunk de la nueva aún no está. Con el `Suspense` por fuera, React
          suspendía el árbol entero y dejaba a la vista la pantalla ANTERIOR
          durante un instante: se veía «Turnos» con el menú ya marcando
          «Estadísticas». Acotándolo al `main`, lo de arriba (barra lateral y
          cabecera) nunca se suspende y el contenido muestra su esqueleto.
        */}
        <main key={pathname} className="entrada-escalonada p-4 lg:p-8">
          <Suspense fallback={<EsqueletoPantalla ruta={pathname} />}>
            {contenido}
          </Suspense>
        </main>
      </div>

      {/*
        CONFIRMACIÓN DE SALIDA.

        Misma tarjeta que el resto de los avisos de la consola (icono en
        círculo, una frase, dos botones), adaptada al azul del sistema en vez
        del morado del ejemplo original: aquí el color no decora, dice qué
        botón es el principal.

        El botón de cancelar va primero en el DOM para que el foco inicial del
        diálogo caiga en la opción que no hace nada.
      */}
      {confirmandoSalida && (
        <Modal
          titulo="Cerrar sesión"
          ancho="max-w-sm"
          onCerrar={() => setConfirmandoSalida(false)}
        >
          <div className="text-center">
            <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-azul-50 text-azul-600">
              <span className="basil--logout-solid text-2xl" aria-hidden="true" />
            </span>
            <p className="text-2xl font-black tracking-tight text-navy-800">
              ¿Seguro que quiere salir?
            </p>
            <p className="mx-auto mt-2 max-w-xs text-sm text-gris-700">
              Se cierra la sesión en este equipo. No se pierde nada: los turnos
              siguen guardados y al volver a entrar la consola los encuentra
              igual.
            </p>

            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-center">
              <button
                type="button"
                className="boton-secundario"
                onClick={() => setConfirmandoSalida(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="boton-primario"
                onClick={() => {
                  setConfirmandoSalida(false)
                  void cerrarSesion()
                }}
              >
                Cerrar sesión
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

const svg = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
}

function IconoTurnos() {
  return (
    <span className="coolicons--ticket-fill-sharp" aria-hidden="true" />
  )
}
function IconoUsuarios() {
  return (
    <svg {...svg}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    </svg>
  )
}
function IconoCatalogos() {
  return (
    <svg {...svg}>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </svg>
  )
}
function IconoHistorial() {
  return (
    <span className="fa--history" aria-hidden="true" />
  )
}
function IconoEstadisticas() {
  return (
    <svg {...svg}>
      <path d="M3 3v18h18" />
      <path d="M7 16v-4M12 16V8M17 16v-6" />
    </svg>
  )
}
/*
 * La ficha de la cuenta: una persona rellena.
 *
 * Va con relleno y no con trazo como los demás, que son de línea: se ve la
 * diferencia a simple vista y el icono se lee mejor en el tamaño pequeño del
 * menú.
 */
function IconoPerfil() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="18"
      height="18"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <path d="M0 0h16v16H0z" fill="none" />
      <path
        fill="currentColor"
        d="M10 10a4 4 0 0 1 4 4v1H2v-1a4 4 0 0 1 4-4zM9 1a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3z"
      />
    </svg>
  )
}
