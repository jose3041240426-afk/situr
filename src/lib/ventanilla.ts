/**
 * SITUR — Nombre humano de una ventanilla.
 *
 * El código del módulo (`V1`, `V2`…) es un identificador pensado para la
 * base: así está en la tabla `modulos` y así lo comparan las RPC. Para la
 * gente que lo lee en pantalla eso no significa nada, así que en todo el
 * panel se muestra «Ventanilla 1».
 *
 * Es el mismo criterio en Consola, en la cola del agente, en turnos en vivo,
 * en Usuarios, en Catálogos y en el perfil: una ventanilla se lee igual en
 * todas partes. Si el código no sigue el patrón `V<n>`, se devuelve tal
 * cual con el prefijo, para no perder información.
 */
export function nombreVentanilla(codigo: string | null | undefined): string {
  if (!codigo) return ''
  const coincidencia = codigo.match(/^V(\d+)$/i)
  return coincidencia ? `Ventanilla ${coincidencia[1]}` : `Ventanilla ${codigo}`
}
