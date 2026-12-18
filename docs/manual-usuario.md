# SITUR — Manual de usuario y despliegue

**Sistema Web de Gestión y Seguimiento de Turnos**
Dirección de Catastro · Durango
Versión documental: 18 de diciembre de 2026

Esta guía describe las pantallas y recorridos de SITUR, y documenta una instalación nueva en Supabase y Vercel. Las capturas enlazadas se regeneran desde la aplicación actual y usan exclusivamente cuentas y turnos ficticios.

> **Protección de credenciales:** nunca compartas el token QR de una persona, la clave `service_role`, la clave privada VAPID, `CRON_SECRET`, contraseñas de base de datos ni tokens de acceso. No pegues secretos en incidencias, capturas, repositorios, imágenes Docker o comandos que queden en el historial del shell.

## 1. SITUR en pocas palabras

SITUR administra la fila de atención de Catastro. La base de datos asigna folios, conserva el estado y registra las transiciones; el navegador presenta la operación y solicita cambios mediante funciones controladas.

Un recorrido habitual es:

1. Administración o recepción abre el periodo operativo del día.
2. Recepción emite un turno, seleccionando el trámite, y entrega el boleto con QR.
3. La persona consulta su turno desde el teléfono, sin crear una cuenta.
4. El agente de la ventanilla toma los turnos asignados en orden cronológico, llama a la persona y comienza la atención cuando llega.
5. El agente finaliza, omite o cancela según corresponda. Cada cambio queda en el historial.
6. La pantalla de sala muestra las llamadas recientes sin datos personales; es opcional.

### Estados del turno

| Estado visible | Qué significa |
|---|---|
| En espera | Turno emitido y todavía pendiente de asignación/llamada. |
| Asignado | Turno reservado a una ventanilla. La ventanilla debe respetar el orden cronológico. |
| Llamado | La ventanilla lo llamó; se muestra la ventanilla asignada. |
| En atención | El agente inició la atención presencial. |
| Atendido | La atención concluyó correctamente. |
| Omitido | La persona no acudió o venció la llamada; el turno sale de la fila y no se repone. |
| Cancelado | Se anuló por error de emisión o por una solicitud de oposición del titular. |

## 2. Acceso, roles y seguridad

### Iniciar sesión

1. Abre `https://<dominio>/admin`.
2. Escribe el correo institucional y la contraseña asignada.
3. Si la cuenta tiene TOTP inscrito, introduce el código vigente de seis dígitos.
4. En el primer acceso de administración, configura MFA cuando la aplicación lo solicite: escanea el QR con una aplicación autenticadora, introduce el código y confirma.
5. Si no se encuentra una cuenta activa enlazada en SITUR, solicita al administrador que revise el alta y el rol; tener una cuenta de autenticación por sí sola no concede acceso.

La sesión y el rol se comprueban en Supabase. Los controles de la interfaz ayudan a orientar al usuario, pero la autorización real también la aplican las políticas RLS y las funciones de la base.

### Qué ve cada rol

| Perfil | Uso previsto y alcance |
|---|---|
| Administrador | Gestiona periodos, turnos y ventanillas; puede consultar usuarios, catálogos, historial, estadísticas y su perfil. Las operaciones sensibles de alta y eliminación de ventanillas solicitan verificación MFA reciente. |
| Recepción | Abre/cierra el periodo, emite turnos y supervisa la atención. Consulta el historial completo y el perfil; la aplicación redirige aquí al intentar entrar en secciones que no forman parte de su menú. |
| Agente de ventanilla | Trabaja en la cola global desde su ventanilla asignada; llama y atiende según el orden FIFO, transfiere solicitudes y consulta los turnos en los que participó. No administra usuarios ni catálogos. |
| Supervisor | El catálogo define un perfil de supervisión para consultar la operación, estadísticas e historial, sin gestión de usuarios. Las funciones disponibles dependen del rol habilitado en Supabase; solicita al administrador el ajuste de permisos si la pantalla no coincide con esta descripción. |
| Ciudadanía | No inicia sesión. Accede únicamente al turno asociado al token secreto de su QR. Puede elegir avisos push y, opcionalmente, registrar una oposición. |

### Seguridad de MFA y QR

- Un token QR es la credencial de consulta del turno: no lo publiques ni lo envíes a otras personas.
- Si pierdes el acceso a la aplicación autenticadora, contacta con el administrador de la instalación; no compartas códigos TOTP por chat.
- Administración debe completar MFA. Agentes y recepción pueden inscribirlo desde `Mi perfil`; una cuenta con un factor verificado deberá confirmar el código al acceder.
- Crear o eliminar ventanillas exige que el administrador demuestre MFA reciente. Si la verificación falla, no se realiza la operación.
- Los turnos históricos se conservan para auditoría; al caducar, el token público se revoca y deja de permitir consultas.

## 3. Pantallas y funciones

Las capturas de esta sección se guardan en `docs/capturas/manual/`. Cada imagen tendrá datos demostrativos ficticios.

### 3.1 Acceso — `/admin`

![Formulario de acceso de SITUR: correo institucional y contraseña, sin credenciales reales.](capturas/manual/01-acceso.png)

Es la entrada de administración y personal autorizado. Usa el correo institucional y la contraseña; si existe un factor TOTP, la aplicación presenta la verificación adicional. No se debe mostrar una contraseña ni un código real en una captura.

![Inscripción del segundo factor TOTP durante el acceso inicial, con el secreto QR oculto.](capturas/manual/02-mfa.png)

### 3.2 Consola de administración — `/admin/turnos`

![Consola administrativa con periodo, emisión y estado operativo usando registros ficticios.](capturas/manual/03-consola.png)

La consola presenta el periodo operativo, el resumen de la jornada, la emisión de turnos y la operación de ventanillas. La disponibilidad de acciones depende del rol y del estado del periodo.

- **Abrir periodo:** habilita la jornada. Sin periodo abierto, la base rechaza nuevas emisiones.
- **Emitir turno:** elige un trámite activo y emite el turno. El folio se genera en la base para evitar duplicados concurrentes; comparte o imprime el boleto/QR resultante.
- **Atención actual:** permite reconocer qué turnos están llamados o en proceso por ventanilla.
- **Ventanillas:** la administración puede añadir o eliminar una ventanilla, con confirmación y MFA reciente. El catálogo del panel permite definir su operación y los trámites asociados donde corresponda.
- **Cerrar periodo:** confirma el cierre. Los turnos que sigan pendientes se omiten; revisa el aviso antes de confirmar.

![Periodo operativo abierto para la jornada con turnos ficticios.](capturas/manual/04-periodo.png)

![Panel de configuración de ventanillas con datos demostrativos.](capturas/manual/05-configuracion-ventanillas.png)

![Verificación MFA para el alta, sin introducir el código ni guardar la ventanilla.](capturas/manual/06-mfa-alta-ventanilla.png)

![Formulario de emisión con un trámite seleccionado y un turno de prueba.](capturas/manual/07-emitir.png)

![Boleto de demostración con el contenido del QR oculto para proteger el token.](capturas/manual/08-boleto.png)

![Cola de espera con turnos ficticios emitidos individualmente.](capturas/manual/09-turnos-demo.png)

![Marca visual de papel entregado sin cambiar el estado del turno.](capturas/manual/10-papel-entregado.png)

### 3.3 Recepción — `/admin/recepcion`

![Pantalla de recepción con periodo operativo, formulario de emisión y atención actual.](capturas/manual/36-recepcion.png)

Reúne las tareas de mostrador: consultar si el periodo está abierto, abrirlo o cerrarlo según el procedimiento de la oficina, seleccionar un trámite y emitir un turno individual. La sección de atención actual muestra el trabajo de las ventanillas; el acceso **Ver turnos en vivo** abre el tablero de seguimiento. Recepción puede consultar el historial de todos los periodos.

### 3.4 Cola global del agente — `/admin/turnos` con rol AGENTE

![Acceso del agente de ventanilla con credenciales exclusivamente ficticias.](capturas/manual/15-acceso-agente.png)

![Cola global del agente con turnos ficticios, controles de navegación y ventanillas.](capturas/manual/16-cola-agente.png)

El mismo enlace `/admin/turnos` carga la cola de ventanillas para el rol AGENTE. La fila presenta turnos y posiciones; los botones de flecha permiten recorrer la cola horizontal. Cada tarjeta de ventanilla muestra su disponibilidad y el turno que está llamado o en atención.

1. Revisa la cola y la ventanilla que tienes asignada.
2. Selecciona solo el turno que corresponde atender primero en esa ventanilla.
3. Si intentas llamar un turno posterior, SITUR avisa que debe respetarse el orden cronológico; la base vuelve a validar el orden.
4. Llama al ciudadano. Cuando se presente, inicia la atención y al concluir pulsa **Finalizar**.
5. Si no se presenta, usa **Omitir** y proporciona el motivo solicitado. Si se emitió por error, usa **Cancelar**. Un turno omitido o cancelado no vuelve al frente de la fila.

![Turno asignado y detalles para llamar desde la ventanilla.](capturas/manual/17-turno-asignado.png)

![El ciudadano ve la llamada actualizada en el portal.](capturas/manual/19-llamado.png)

![Inicio de atención en la ventanilla con un turno ficticio.](capturas/manual/21-atencion.png)

![Portal ciudadano cuando su turno está en atención.](capturas/manual/22-en-atencion.png)

![Cierre de la atención y estado final atendido.](capturas/manual/23-finalizar.png)

### 3.5 Solicitudes de transferencia — panel del agente

![Solicitud de transferencia de turno entre ventanillas, sin identificadores personales.](capturas/manual/18-transferencia-turno.png)

Una solicitud entrante indica la ventanilla de origen y el turno que propone transferir. Revisa la información y pulsa **Aceptar** o **Rechazar**. La decisión actualiza la operación y queda sujeta a las reglas de la base; una notificación en el panel informa el resultado. No aceptes solicitudes que no correspondan a tu trabajo.

### 3.6 Turnos en vivo — `/admin/turnos-vivos`

![Tablero de turnos en vivo con código QR ficticio oculto.](capturas/manual/37-turnos-vivos.png)

Es un tablero auxiliar autenticado para seguir la cola y las llamadas activas. Usa la selección disponible para revisar un turno y consulta el estado y la ventanilla. Para una pantalla sin acceso al panel, usa la ruta pública `/pantalla` en lugar de compartir una sesión de operador.

### 3.7 Historial — `/admin/historial`

![Historial en mosaico con filtros de fecha y código, eventos ficticios y estado.](capturas/manual/27-historial.png)

El historial registra los turnos atendidos, omitidos, cancelados y todavía en curso, con la información disponible de creación, periodo, trámite, ventanilla, operador y horas de transición.

- Administración y recepción pueden consultar todos los periodos y turnos.
- El agente ve los turnos en los que participó, como los atendidos, omitidos o cancelados.
- Usa el calendario para filtrar por fecha, el campo de código para buscar un turno y **Buscar** para aplicar filtros.
- La lista se pagina en el servidor: muestra diez turnos por página. Revisa el resumen de resultados y navega con el paginador.
- La tarjeta organiza los datos y eventos en un mosaico; el distintivo superior indica el estado actual. No existe una acción para reponer un turno omitido/cancelado.

![Calendario visual para el filtro de fecha del Historial.](capturas/manual/28-calendario-historial.png)

![Navegación animada al mes anterior, sin aplicar todavía la fecha.](capturas/manual/29-calendario-mes-anterior.png)

![Segunda página de resultados del historial.](capturas/manual/30-historial-pagina-2.png)

![Historial filtrado por el código ficticio de un turno.](capturas/manual/31-historial-filtro.png)

### 3.8 Estadísticas — `/admin/estadisticas`

![Resumen de estadísticas por trámite con conteos ficticios.](capturas/manual/32-estadisticas.png)

Presenta los totales de turnos generados, atendidos, cancelados y omitidos, junto con el tiempo promedio de atención por trámite. Si todavía no hay actividad cerrada, la pantalla informa que aún no existen datos. La consulta puede estar limitada por el rol y las reglas de acceso.

### 3.9 Catálogos — `/admin/catalogos`

![Catálogos de trámites y módulos con estados, sin datos reales.](capturas/manual/33-catalogos.png)

Muestra los trámites (nombre, clave, prefijo único, tiempo estimado y estado) y los módulos/ventanillas (nombre, estado operativo y habilitación). Esta pantalla es de consulta; la configuración operativa de ventanillas se realiza desde la consola administrativa y las modificaciones de catálogos se gestionan con el procedimiento autorizado de la instalación.

### 3.10 Usuarios — `/admin/usuarios`

![Lista ficticia de usuarios por rol, ventanilla, MFA y estado.](capturas/manual/34-usuarios.png)

Solo administración puede consultar el directorio completo. La tabla presenta número de empleado, nombre/correo institucional, rol, módulo asignado, estado de MFA y cuenta activa. **Asignar módulo** permite asociar una ventanilla a una cuenta existente. El usuario de autenticación debe crearse en Supabase Auth y enlazarse a su registro SITUR; no compartas credenciales iniciales.

### 3.11 Mi perfil — `/admin/perfil`

![Perfil demostrativo con rol, permisos, MFA y protección de sesión.](capturas/manual/35-perfil.png)

Permite revisar los datos de la cuenta, el rol y el alcance de permisos, así como el estado de seguridad de la sesión. En **Seguridad de la cuenta** se administra el segundo factor TOTP. Si el perfil muestra protección básica, la sesión actual no ha completado el segundo factor.

![Confirmación antes de cerrar la sesión de demostración.](capturas/manual/38-salir.png)

### 3.12 Portal de la ciudadanía — `/turno/{token}`

![Portal ciudadano con folio y estado ficticios, sin token real.](capturas/manual/11-ciudadano.png)

El ciudadano escanea el QR entregado en el boleto. El portal muestra su código, trámite, estado, módulo si ya fue asignado y, mientras espera, la posición y las personas delante. No necesita cuenta, registro, correo ni teléfono. Mantén el enlace privado: quien tenga el token puede consultar ese turno.

**Avisos opcionales:** después de mostrar el turno, el ciudadano puede autorizar las notificaciones del navegador y escoger el aviso rápido (5 minutos) o con tiempo (15 minutos). La entrega push depende de la configuración VAPID y de que el navegador permita notificaciones; se puede retirar el permiso desde el portal.

![Solicitud opcional de autorización push después de mostrar el turno.](capturas/manual/12-aviso-autorizacion.png)

![Portal después de posponer los avisos; no se guarda una suscripción.](capturas/manual/13-avisos-pospuestos.png)

**Privacidad y oposición:** el aviso de privacidad explica el tratamiento aplicable. La persona puede abrir **No quiero que se atienda mi turno**, escribir su consideración y registrar la oposición con su token. El turno se cancela y queda registrado como acción del titular, no como decisión del agente.

![Aviso de privacidad y controles opcionales, con un turno ficticio.](capturas/manual/14-privacidad.png)

![Formulario de oposición abierto desde el portal del ciudadano.](capturas/manual/24-oposicion.png)

![Constancia ficticia de oposición registrada por el titular.](capturas/manual/25-oposicion-hecha.png)

![Aviso operativo de que el titular canceló el turno por oposición.](capturas/manual/26-retirados.png)

### 3.13 Pantalla pública — `/pantalla`

![Pantalla pública de sala con turnos de demostración y sin información personal.](capturas/manual/20-pantalla.png)

Se puede mostrar en una TV o monitor de sala. Lista las llamadas recientes con código, ventanilla y trámite; no presenta nombres ni otros datos personales. Se actualiza automáticamente y es opcional: si no se utiliza, la atención y el portal del ciudadano siguen funcionando.

## 4. Recorrido de trabajo recomendado

### Preparar y abrir la jornada

1. Administración revisa que trámites, periodos y ventanillas estén configurados.
2. Recepción o administración abre el periodo correspondiente al día de operación.
3. Confirma que las ventanillas necesarias estén activas y que los agentes tengan la asignación correcta.

### Emitir, llamar y atender

1. Recepción selecciona el trámite y emite el turno; entrega el boleto con el QR correspondiente.
2. El agente revisa la cola global y toma el primer turno asignado a su ventanilla.
3. Pulsa **Llamar** y verifica que el turno figure en la ventanilla correcta.
4. Cuando la persona llega, inicia la atención. Al terminar, pulsa **Finalizar**.
5. Si no se presenta, omite el turno con el motivo requerido. Si hay una emisión errónea, cancela indicando el motivo. No se reutiliza el folio ni se repone el turno en la fila.
6. Si una ventanilla solicita transferencia, la ventanilla de destino acepta o rechaza la solicitud.

### Cerrar y auditar

1. Antes de cerrar, revisa los turnos pendientes: al cerrar el periodo, se omiten.
2. Confirma el cierre operativo.
3. Consulta el historial y estadísticas para verificar resultados; utiliza fecha/código para localizar casos.
4. Si necesitas cambiar una cuenta, rol o ventanilla, solicita la intervención de administración.

## 5. Instalación nueva en Supabase y Vercel

Esta sección sirve como guía de despliegue. Los comandos que aplican migraciones o publican producción son operaciones sobre cuentas externas; revisa proyecto y entorno antes de ejecutarlos. Este manual no autoriza a usar los secretos de otra instalación.

### 5.1 Requisitos

- Una cuenta propia de Supabase y un proyecto dedicado a SITUR.
- Una cuenta de Vercel con acceso al proyecto web.
- Node.js `20.19+` o `22.12+`, npm y Git.
- CLI de Supabase (`npm install -g supabase`) y CLI de Vercel (`npm install -g vercel`).
- Para aplicar la semilla/verificar conexión con el script, `psql` (cliente PostgreSQL).

### 5.2 Crear el proyecto Supabase

1. En <https://supabase.com/dashboard>, crea un proyecto nuevo de la organización de la institución. Define una contraseña robusta de base de datos y guárdala en un gestor de secretos institucional.
2. En **Project Settings → General**, copia el `Project Reference`.
3. En **Project Settings → API**, copia el `Project URL`, la clave pública `anon`/publishable y la clave secreta `service_role`.
4. Configura los proveedores de acceso y los redirect URLs que correspondan al dominio final. Mantén desactivado el registro público si la política de la institución no permite altas abiertas; crea las cuentas de personal de forma controlada.
5. Comprueba las extensiones requeridas por las migraciones. `pg_cron` y Realtime dependen de la configuración/plan de Supabase; sigue el resultado del script si una extensión no está disponible. La aplicación puede trabajar con actualización periódica aunque Realtime no esté habilitado.

La clave `anon` se usa desde el navegador y **no** reemplaza la autorización: las políticas RLS y RPC limitan lo que puede leer o hacer cada rol. La `service_role` elude RLS; nunca la configures en una variable `VITE_*`, ni la copies a un archivo servido al navegador.

### 5.3 Obtener el código y preparar secretos

```bash
git clone https://github.com/jose3041240426-afk/situr.git
cd situr
npm ci
supabase login
vercel login
```

Genera el archivo de secretos de la instalación:

```bash
node scripts/generar-secretos.mjs
```

El generador crea `secretos.env` con permisos restringidos, claves VAPID, `CRON_SECRET` y contraseña inicial. Rellena únicamente los marcadores de Supabase y Upstash según las cuentas de la institución. **No regeneres VAPID en una instalación activa**: invalida las suscripciones push existentes.

La salida del generador muestra la contraseña inicial completa y parte de `CRON_SECRET`. Trátala como confidencial: no la ejecutes en un CI con logs públicos ni pegues la salida en tickets, capturas o chats. El archivo `secretos.env` es la fuente de verdad para el despliegue.

Guarda además la contraseña de la base en `secretos-bd.env`, fuera del repositorio (por ejemplo, en el directorio padre del clon), con permisos `600` y estas variables:

```dotenv
SUPABASE_PROJECT_REF=<referencia-del-proyecto>
SUPABASE_DB_PASSWORD=<contraseña-de-la-base>
```

No pongas la contraseña en el argumento `--db-url`, en capturas o en el historial del shell. El script de conexión puede leer ese archivo externo y usar `PGPASSWORD` al llamar a `psql`.

### 5.4 Aplicar migraciones y semilla

Desde la raíz del repositorio, después de revisar que `SUPABASE_PROJECT_REF` apunta al proyecto correcto:

```bash
scripts/conectar-supabase.sh --proyecto=<referencia-del-proyecto>
```

El script enlaza el proyecto y aplica en orden **todas** las migraciones versionadas de `supabase/migrations/`. La semilla `supabase/seed.sql` es idempotente; el script la aplica si tiene conexión PostgreSQL disponible mediante `secretos-bd.env`/`--db-url`. Si la CLI no tiene conexión para la semilla, aplica `supabase/seed.sql` de forma controlada desde el SQL Editor o con `psql`.

> Este comando modifica la base Supabase seleccionada. No lo ejecutes contra producción hasta tener respaldo, autorización y ventana de mantenimiento. `--dry-run` muestra las migraciones sin aplicarlas; `--solo-comprobar` valida sin modificar el esquema; `--sin-semilla` evita cargar catálogos en una base que ya contiene datos reales.

La semilla crea catálogos iniciales y un registro administrativo sin vínculo de Auth. Para crear/enlazar la cuenta inicial y completar los pasos de instalación, usa `node scripts/arrancar.mjs` solo después de comprobar el proyecto y los secretos. Sigue la salida del script; la cuenta debe cambiar la contraseña inicial y completar MFA antes de operar.

### 5.5 Configurar variables y desplegar en Vercel

Enlaza el directorio al proyecto correcto de Vercel (`vercel link`) y revisa el entorno elegido. `scripts/desplegar.sh` aplica Supabase y despliega producción de forma predeterminada; `--staging` genera una vista previa, `--saltar-base` evita tocar Supabase, `--saltar-vercel` evita publicar y `--dry-run` muestra las acciones planeadas.

Para el despliegue completo, tras la revisión y aprobación del proyecto destino:

```bash
scripts/desplegar.sh --proyecto=<referencia-del-proyecto> --staging
```

Para producción, omite `--staging` únicamente con autorización. El script `subir-vercel.sh` exige sesión en Vercel, carga variables desde `secretos.env` y marca las sensibles con `--sensitive`.

| Variable | Dónde se usa | Clasificación |
|---|---|---|
| `VITE_SUPABASE_URL` | Navegador | Pública: URL del proyecto. |
| `VITE_SUPABASE_ANON_KEY` | Navegador | Clave pública, sujeta a RLS. |
| `VITE_VAPID_PUBLIC_KEY` | Navegador | Pública: parte pública de Web Push. |
| `SUPABASE_URL` | Funciones servidor | Configuración de backend. |
| `SUPABASE_ANON_KEY` | Funciones servidor | Clave pública; no concede privilegios fuera de RLS. |
| `SUPABASE_SERVICE_ROLE_KEY` | Solo servidor | **Secreto crítico**: elude RLS. |
| `VAPID_PUBLIC_KEY` | Servidor | Pública; se utiliza para preparar notificaciones. |
| `VAPID_PRIVATE_KEY` | Solo servidor | **Secreto**: firma notificaciones push. |
| `VAPID_SUBJECT` | Servidor | Identidad de contacto VAPID, normalmente `mailto:`. |
| `CRON_SECRET` | Solo servidor | **Secreto** para autorizar el endpoint de envío programado. |
| `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN` | Middleware servidor | Token secreto; opcional. Sin Upstash, el middleware no aplica límite de tasa. |

`VITE_*` siempre acaba en los recursos descargados por el navegador. No guardes allí una clave privada. Mantén secretos de Vercel como variables del entorno apropiado (preview o production), no dentro del repositorio.

### 5.6 Comprobaciones posteriores

1. Revisa el resultado del despliegue y abre la URL indicada por Vercel.
2. Comprueba `/admin`: debe cargar el formulario, iniciar sesión con la cuenta institucional y permitir completar MFA.
3. Confirma que el rol abre la pantalla esperada y que una cuenta no autorizada no puede acceder a funciones restringidas.
4. Abre `/pantalla` y confirma que se muestran solo las últimas llamadas, sin datos personales.
5. Emite un turno de prueba aprobado por la institución, escanea el QR en un teléfono de prueba y verifica estados, posición y expiración; cancela/limpia los datos de prueba siguiendo el procedimiento local, sin borrar historial de producción.
6. Verifica desde los registros de Vercel y Supabase que no hay errores de conexión, MFA o RPC. Nunca copies tokens ni payloads sensibles en una incidencia.
7. Si se habilitó el proceso programado de push, comprueba su configuración y que `/api/push` rechaza solicitudes sin autorización. Verifica VAPID desde un navegador de prueba con consentimiento explícito.
8. Revisa los límites de tasa: en Vercel el middleware actual no está conectado; en el contenedor se usa una ventana local por proceso y Upstash permite compartirla entre réplicas.

## 6. Ejecutar SITUR en Docker

La imagen contiene la interfaz web y las nueve rutas API de SITUR. **No contiene PostgreSQL/Supabase, no ejecuta migraciones ni conserva turnos localmente**: cada institución debe conectar el contenedor a su propio proyecto Supabase y aplicar el esquema con los pasos 5.2–5.4.

### Preparar las variables

1. En el repositorio de la institución, ejecuta `node scripts/generar-secretos.mjs` una sola vez.
2. Edita `secretos.env` y sustituye los marcadores de Supabase (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) y de Upstash. Las claves de VAPID y `CRON_SECRET` ya son aleatorias; conserva el mismo par VAPID mientras existan suscripciones activas.
3. Las variables `SUPABASE_URL`, `SUPABASE_ANON_KEY` y `VAPID_PUBLIC_KEY` se inyectan en el navegador; `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY` y `CRON_SECRET` solo se leen desde el servidor. No copies credenciales al Dockerfile, argumentos de build, imágenes de captura o código fuente.
4. Aplica migraciones/semilla y prepara la cuenta inicial con el procedimiento del apartado 5.4 antes de abrir acceso al personal.

`secretos.env` está excluido de Git y del contexto de construcción. El runtime lo necesita como archivo de entorno; el archivo se guarda en variables del contenedor, que el administrador del host puede inspeccionar. En producción, prefiere el gestor de secretos del orquestador y limita el acceso al daemon.

### Construir y arrancar

Con Docker Engine y Compose instalados, desde la raíz de `app/`:

```bash
docker compose up --build -d
```

Compose construye la imagen `situr:1.5.0`, lee `secretos.env` al arrancar y publica el puerto local `8080`. Para cambiar el puerto del host, usa `SITUR_PORT=18080 docker compose up --build -d`; luego visita `http://localhost:18080/`.

El artefacto también se puede importar desde el archivo Docker Archive comprimido `situr-1.5.0.tar.gz` distribuido con el paquete y ejecutar sin volver a compilar:

```bash
docker load --input situr-1.5.0.tar.gz
docker run --detach --name situr \
  --publish 8080:8080 \
  --env-file secretos.env \
  --restart unless-stopped \
  situr:1.5.0
```

La imagen se ejecuta con el usuario no privilegiado `node`, filesystem de solo lectura y sin capacidades Linux adicionales. No abre base de datos ni expone secretos; `/healthz` responde `ok` sin mostrar configuración.

### Dominio, proxy y límites

- El contenedor habla HTTP en el puerto `8080`. Publica el sitio por un proxy HTTPS institucional y configura en Supabase los dominios y redirect URLs de Auth del sitio final.
- Si está detrás de un proxy confiable que **sobrescribe** `X-Forwarded-For`, puedes iniciar Compose con `SITUR_TRUST_PROXY=1`. No lo actives si los usuarios pueden conectarse directamente o si el proxy conserva cabeceras enviadas por el cliente.
- Sin Upstash, login, suscripciones, consultas públicas y pantalla tienen límites en memoria **por proceso**. Si ejecutas varias réplicas, configura ambos valores de Upstash para compartir los contadores; si conservas `REEMPLAZAR`, el contenedor usa el límite local.
- El límite de 1 MiB por cuerpo y la verificación MFA siguen aplicándose. La imagen no incluye la base, no guarda adjuntos ni requiere un volumen persistente.

### Verificar y detener

```bash
curl --fail http://localhost:8080/healthz
docker compose ps
docker compose logs situr
docker compose stop
```

Debe responder `ok`, abrir `/admin` y `/pantalla`, y permitir autenticarse con la cuenta del Supabase propio. Los logs no contienen claves ni tokens; aun así, no compartas los registros sin revisarlos. Al detener el contenedor, los datos permanecen en la instancia Supabase externa.

## 7. Variables y archivos sensibles

`.env.example` describe la plantilla; no se usa como archivo real. En desarrollo local, `node scripts/enlace-local.mjs` escribe `.env.local` con **solo** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` y `VITE_VAPID_PUBLIC_KEY`. El servidor local lee por separado las claves privadas de `secretos.env`.

No incluyas en Git ni compartas:

- `.env.local`, `.env.*.local`, `secretos.env`, `secretos-bd.env` o copias `.bak`.
- Claves `service_role`, VAPID privada, `CRON_SECRET`, tokens Supabase/Vercel/Upstash y contraseñas.
- QR con tokens válidos, información personal, archivos de base o capturas de producción.

Antes de abrir una incidencia pública o publicar un artefacto, revisa manualmente los cambios y los metadatos de las imágenes.

## 8. Desarrollo local y ayuda

Para trabajar sin conectar una base remota, usa el arnés de pruebas descrito en `README.md` y limita su ejecución a una base local desechable. El tutorial automatizado recrea su base de datos; nunca le pases el nombre de una base de trabajo o producción.

Si una pantalla no carga, comprueba primero la conexión y configuración de Supabase, la sesión/rol, que el periodo esté abierto cuando se intenta emitir, y las políticas/migraciones aplicadas. Para una migración faltante, consulta la salida de `scripts/conectar-supabase.sh` y confirma el entorno antes de volver a intentarlo.

### Referencias del repositorio

- Rutas y controles: `src/App.tsx`, `src/admin/` y `src/ciudadano/`.
- Variables: `.env.example`.
- Instalación: `scripts/desplegar.sh`, `scripts/conectar-supabase.sh`, `scripts/subir-vercel.sh`, `scripts/generar-secretos.mjs`, `scripts/arrancar.mjs`.
- Base de datos: `supabase/migrations/`, `supabase/seed.sql` y `supabase/config.toml`.
- Reglas de hosting: `vercel.json`.