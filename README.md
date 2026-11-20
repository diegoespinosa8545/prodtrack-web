# Pro(D)Track · Prototipo web

Monitor de producción hora por hora: tablero por turno con alertas, registro de paros y cálculo de OEE.

**Stack:** PostgreSQL · Node.js + Express (API REST) · HTML + JavaScript + Bootstrap 5 + Material Symbols (frontend servido por Express).

## Estructura

```
db/schema.sql        8 tablas del ERD v2 (restricciones CHECK, UNIQUE, FK e índices)
db/seed.sql          usuarios, máquinas, modelos, tipos de turno y categorías de paro
scripts/init-db.js   crea las tablas, carga el seed y genera 7 turnos de ejemplo
src/db.js            conexión (pool) y transacciones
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
4. `npm start` y abre http://localhost:3000

## Endpoints

| Método | Ruta | Qué hace |
|---|---|---|
| GET | /api/usuarios | Usuarios activos (selector de acceso) |
| GET | /api/catalogos | Máquinas, modelos, tipos de turno, categorías de paro |
| GET | /api/turnos?estado=activo\|cerrado | Lista de turnos |
| GET | /api/turnos/:id | Turno con sus horas, paros e indicadores |
| POST | /api/turnos | Abre turno y genera sus horas (10 en T1, 12 en T2) |
| PATCH | /api/registros/:id | Captura o edita una hora (Motivo obligatorio bajo la meta) |
| POST | /api/turnos/:id/modelo | Cambia el modelo desde una hora pendiente |
| POST | /api/turnos/:id/paros | Registra un paro |
| PATCH | /api/paros/:id/terminar | Termina un paro en curso |
| POST | /api/turnos/:id/cerrar | Cierra el turno y congela los indicadores |
| GET | /api/resumen | OEE promedio por máquina y Pareto de paros |
| GET | /api/admin/:cat | Catálogo completo, activos e inactivos (`maquinas`, `modelos`, `categorias`, `usuarios`) |
| POST | /api/admin/:cat | Alta de un registro |
| PUT | /api/admin/:cat/:id | Edición |
| PATCH | /api/admin/:cat/:id/activo | Baja lógica o reactivación (`{"activo": false}`) |

## Reglas implementadas

- Una máquina solo puede tener un turno activo, y (Máquina, Fecha, Tipo de turno) es único.
- Meta de cada hora = UPH estándar × minutos / 60 (la última hora de T1 dura 30 min, así que su meta es la mitad). El UPH estándar ya incluye el factor de 0.85 de las máquinas semiautomatizadas.
- Permisos por rol (aplicados en la interfaz): el operador solo ve el tablero y captura horas; el técnico además abre, opera y cierra turnos y ve el historial; el supervisor consulta tablero e historial y administra los catálogos.
- Alerta por hora: verde ≥ 100 % de la meta, amarilla 85–99 %, roja < 85 %.
- Motivo obligatorio cuando la hora no cumple la meta (validado en la API y con un CHECK en la base).
- Auditoría: quién capturó y quién editó cada hora.
- Paros planeados (comida, juntas) no penalizan la Disponibilidad y descuentan su tiempo de la meta de la hora en que ocurrieron (repartido si cruzan dos horas); la hora se marca con un reloj.
- Un paro debe caer dentro del horario del turno, no puede traslaparse con otro, y solo puede quedar en curso mientras el turno transcurre.
- Al cerrar el turno, los paros que sigan en curso se terminan a la hora del cierre (cada turno responde solo por su tiempo).
- OEE = Disponibilidad × Rendimiento × Calidad; Rendimiento usa minutos ideales (piezas × 60 / UPH estándar).

- Catálogos (segundo avance): nada se borra con DELETE, desactivar pone `Activo = FALSE` para que el historial conserve sus referencias. No se puede desactivar una máquina con turno activo, un usuario asignado a un turno activo, ni el último supervisor activo. Los códigos se guardan en mayúsculas y los duplicados se rechazan con un mensaje claro (UNIQUE de la base).

## Avances

| Avance | Qué se agregó |
|---|---|
| 1º | Ciclo completo del turno: abrir, capturar horas con alertas, paros, cierre con OEE, historial y Pareto. Despliegue en Render + Neon. |
| 2º | Módulo **Catálogos** del supervisor: formularios con validación (navegador, API y base de datos) y baja lógica. |

## Fuera de alcance del prototipo

Contraseñas (el acceso es por selector de usuario), exportar reportes y la app móvil.
