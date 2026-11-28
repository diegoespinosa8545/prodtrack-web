# Pro(D)Track · Aplicación web (versión 1.0)

Monitor de producción hora por hora: tablero por turno con alertas, registro de paros y cálculo de OEE.

**Stack:** PostgreSQL · Node.js + Express (API REST) · HTML + JavaScript + Bootstrap 5 + Material Symbols (frontend servido por Express).

## Estructura

```
db/schema.sql           8 tablas del ERD v2 (restricciones CHECK, UNIQUE, FK e índices)
db/objetos.sql          vistas, funciones y disparadores (lógica dentro de la base)
db/seed.sql             usuarios, máquinas, modelos, tipos de turno y categorías de paro
scripts/init-db.js      crea todo desde cero y genera 7 turnos de ejemplo
scripts/actualizar-db.js  actualiza una base existente a la versión final sin borrar datos
src/db.js               conexión (pool) y transacciones
src/auth.js             login, contraseñas (bcrypt), sesión por cookie y permisos por rol
src/reportes.js         reportes y exportación CSV sobre las vistas de la base
src/oee.js           alertas por hora y cálculo de Disponibilidad, Rendimiento, Calidad y OEE
src/turnos.js        reglas de negocio: abrir turno, capturar hora, paros, cambio de modelo, cierre
src/catalogos.js     alta, edición y baja lógica de máquinas, modelos, categorías de paro y usuarios
src/routes.js        endpoints /api
public/              index.html, app.js, styles.css (estilos organizados por secciones y variables)
server.js            arranque del servidor
```

## Correr en tu PC

1. Copia `.env.example` como `.env` y pega tu `DATABASE_URL` (Neon o tu PostgreSQL local).
2. `npm install`
3. `npm run db:init`  ← **borra y recrea** las tablas con datos de ejemplo
   (o `npm run db:actualizar` para actualizar una base que ya tiene datos, sin borrar nada)
4. `npm start` y abre http://localhost:3000

### Usuarios de demostración

Contraseña de todos: **Prodtrack1** (cada usuario puede cambiarla desde el menú lateral).
La pantalla de acceso tiene botones de **acceso rápido** (Operador, Técnico, Supervisor) que entran con OP-1001, TE-2002 y SU-3001; para quitarlos, deja vacío el arreglo `ACCESO_RAPIDO` al inicio de `public/app.js`.

| No. empleado | Nombre | Rol |
|---|---|---|
| OP-1001 | Laura Méndez | Operador |
| OP-1002 | Carlos Ruiz | Operador |
| TE-2001 | Jorge Ramírez | Técnico |
| TE-2002 | Ana Torres | Técnico |
| SU-3001 | Patricia Gómez | Supervisor |

Variable opcional en Render: `SESSION_SECRET` (texto largo al azar para firmar las sesiones; si no existe, se deriva de `DATABASE_URL`).

## Endpoints

Todas las rutas, salvo `/api/login`, piden sesión. La columna **Rol** indica quién puede usarla (vacío = cualquier usuario con sesión).

| Método | Ruta | Rol | Qué hace |
|---|---|---|---|
| POST | /api/login | — | Inicia sesión con número de empleado y contraseña |
| POST | /api/logout | | Cierra la sesión |
| GET | /api/sesion | | Usuario de la sesión actual |
| POST | /api/sesion/password | | Cambia la contraseña propia |
| GET | /api/usuarios | | Usuarios activos |
| GET | /api/catalogos | | Máquinas, modelos, tipos de turno, categorías de paro |
| GET | /api/turnos?estado=activo\|cerrado | | Lista de turnos (el operador solo recibe los activos) |
| GET | /api/turnos/:id | | Turno con sus horas, paros e indicadores |
| POST | /api/turnos | técnico | Abre turno y genera sus horas (10 en T1, 12 en T2) |
| PATCH | /api/registros/:id | operador, técnico | Captura o edita una hora (Motivo obligatorio bajo la meta) |
| POST | /api/turnos/:id/modelo | técnico | Cambia el modelo desde una hora pendiente |
| POST | /api/turnos/:id/paros | técnico | Registra un paro |
| PATCH | /api/paros/:id/terminar | técnico | Termina un paro en curso |
| POST | /api/turnos/:id/cerrar | técnico | Cierra el turno y congela los indicadores |
| GET | /api/resumen | técnico, supervisor | OEE promedio por máquina y Pareto de paros |
| GET | /api/reportes?desde&hasta&maquina | técnico, supervisor | Reporte del periodo (vistas y `fn_oee_periodo`) |
| GET | /api/reportes/csv/:tipo | técnico, supervisor | Exporta `turnos`, `horas` o `paros` a CSV |
| GET | /api/admin/:cat | supervisor | Catálogo completo, activos e inactivos (`maquinas`, `modelos`, `categorias`, `usuarios`) |
| POST | /api/admin/:cat | supervisor | Alta de un registro |
| PUT | /api/admin/:cat/:id | supervisor | Edición (en usuarios, `Password` opcional restablece la contraseña) |
| PATCH | /api/admin/:cat/:id/activo | supervisor | Baja lógica o reactivación (`{"activo": false}`) |

## Reglas implementadas

- Una máquina solo puede tener un turno activo, y (Máquina, Fecha, Tipo de turno) es único.
- Meta de cada hora = UPH estándar × minutos / 60 (la última hora de T1 dura 30 min, así que su meta es la mitad). El UPH estándar ya incluye el factor de 0.85 de las máquinas semiautomatizadas.
- Acceso con número de empleado y contraseña; en la base solo se guarda el hash bcrypt. La sesión dura 12 horas y se pierde de inmediato si el supervisor desactiva al usuario.
- Permisos por rol, validados **en el servidor** (la interfaz solo oculta lo que no aplica): el operador solo ve el tablero y captura horas; el técnico además abre, opera y cierra turnos y consulta historial y reportes; el supervisor consulta y administra los catálogos.
- Quién captura una hora, registra un paro o abre un turno sale de la sesión, no de lo que mande el navegador.
- Alerta por hora: verde ≥ 100 % de la meta, amarilla 85–99 %, roja < 85 %.
- Motivo obligatorio cuando la hora no cumple la meta (validado en la API y con un CHECK en la base).
- Auditoría: quién capturó y quién editó cada hora.
- Paros planeados (comida, juntas) no penalizan la Disponibilidad y descuentan su tiempo de la meta de la hora en que ocurrieron (repartido si cruzan dos horas); la hora se marca con un reloj.
- Un paro debe caer dentro del horario del turno, no puede traslaparse con otro, y solo puede quedar en curso mientras el turno transcurre.
- Al cerrar el turno, los paros que sigan en curso se terminan a la hora del cierre (cada turno responde solo por su tiempo).
- OEE = Disponibilidad × Rendimiento × Calidad; Rendimiento usa minutos ideales (piezas × 60 / UPH estándar).

- Catálogos (segundo avance): nada se borra con DELETE, desactivar pone `Activo = FALSE` para que el historial conserve sus referencias. No se puede desactivar una máquina con turno activo, un usuario asignado a un turno activo, ni el último supervisor activo. Los códigos se guardan en mayúsculas y los duplicados se rechazan con un mensaje claro (UNIQUE de la base).

## Lógica dentro de la base (db/objetos.sql)

| Objeto | Para qué sirve |
|---|---|
| `fn_alerta_hora(real, meta)` | Color de la hora (verde, amarilla, roja, pendiente), la misma regla del tablero |
| `fn_oee_periodo(desde, hasta, máquina)` | OEE, disponibilidad, rendimiento, calidad y cumplimiento por máquina en un periodo |
| `v_cumplimiento_hora` | Cada hora con su meta, piezas, % de cumplimiento y alerta |
| `v_paro_detalle` | Cada paro con categoría, máquina y duración en minutos |
| `v_turno_resumen` | Cada turno con producción, meta, horas en rojo, minutos de paro e indicadores |
| `trg_registro_turno_cerrado` / `trg_paro_turno_cerrado` | Impiden modificar horas o paros de un turno cerrado (su OEE ya quedó congelado) |
| `trg_turno_roles` | El responsable del turno debe ser un técnico activo y el operador, un operador activo |

## Avances

| Avance | Qué se agregó |
|---|---|
| 1º | Ciclo completo del turno: abrir, capturar horas con alertas, paros, cierre con OEE, historial y Pareto. Despliegue en Render + Neon. |
| 2º | Módulo **Catálogos** del supervisor: formularios con validación (navegador, API y base de datos) y baja lógica. |
| Final | Login con contraseña y permisos en el servidor; vistas, funciones y disparadores en la base; módulo **Reportes** con filtros y exportación CSV. |

## Fuera de alcance

App móvil nativa (la web se adapta a celular y tableta) y recuperación de contraseña por correo (la restablece el supervisor).
