// API REST de Pro(D)Track
const express = require('express');
const { pool } = require('./db');
const T = require('./turnos');
const C = require('./catalogos');
const A = require('./auth');
const R = require('./reportes');

// Mensaje específico para las restricciones con nombre conocido (PostgreSQL las nombra tabla_columna_key/check)
const MENSAJE_RESTRICCION = {
  maquina_codigo_key: 'Ya existe una máquina con ese código',
  modelo_numeroparte_key: 'Ya existe un modelo con ese número de parte',
  categoriaparo_nombre_key: 'Ya existe una categoría de paro con ese nombre',
  usuario_numeroempleado_key: 'Ya existe un usuario con ese número de empleado',
  modelo_uphestandar_check: 'El UPH estándar debe ser mayor que 0',
  usuario_rol_check: 'El rol debe ser operador, técnico o supervisor',
  turno_id_maquina_fecha_id_tipoturno_key: 'Esa máquina ya tiene ese turno abierto en esa fecha',
};

const router = express.Router();
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// ---------- Sesión (versión final) ----------
// Todas las rutas leen la cookie de sesión; las que la necesitan usan A.exigir(rol...)
router.use(A.cargarSesion);
router.post('/login', h(A.login));
router.post('/logout', h(A.logout));
router.get('/sesion', A.exigir(), (req, res) => res.json(req.usuario));
router.post('/sesion/password', A.exigir(), h(A.cambiarPropia));

// De aquí en adelante todo requiere sesión
router.use(A.exigir());
const TEC = A.exigir('tecnico');
const CAPTURA = A.exigir('operador', 'tecnico');
const CONSULTA = A.exigir('tecnico', 'supervisor');
const SUP = A.exigir('supervisor');

// ---------- Catálogos ----------
router.get('/usuarios', h(async (req, res) => {
  const r = await pool.query(
    `SELECT Id_Usuario, NumeroEmpleado, Nombre, Rol FROM Usuario WHERE Activo ORDER BY Rol, Nombre`);
  res.json(r.rows);
}));

router.get('/catalogos', h(async (req, res) => {
  const [maquinas, modelos, tiposTurno, categorias] = await Promise.all([
    pool.query(`SELECT Id_Maquina, Codigo, Nombre, Area FROM Maquina WHERE Activa ORDER BY Codigo`),
    pool.query(`SELECT Id_Modelo, NumeroParte, Nombre, UphEstandar FROM Modelo WHERE Activo ORDER BY NumeroParte`),
    pool.query(`SELECT Id_TipoTurno, Clave, to_char(HoraInicio, 'HH24:MI') AS horainicio,
                       to_char(HoraFin, 'HH24:MI') AS horafin, MinutosProgramados FROM TipoTurno ORDER BY Clave`),
    pool.query(`SELECT Id_CategoriaParo, Nombre, Planeado FROM CategoriaParo WHERE Activo ORDER BY Planeado, Nombre`),
  ]);
  res.json({ maquinas: maquinas.rows, modelos: modelos.rows, tiposTurno: tiposTurno.rows, categorias: categorias.rows });
}));

// ---------- Turnos ----------
router.get('/turnos', h(async (req, res) => {
  // El operador solo ve los turnos activos (no tiene acceso al historial)
  const estado = req.usuario.rol === 'operador' ? 'activo' : req.query.estado;
  res.json(await T.listarTurnos(estado));
}));
router.get('/turnos/:id', h(async (req, res) => res.json(await T.obtenerTurno(req.params.id))));
router.post('/turnos', TEC, h(async (req, res) => {
  // El técnico que abre el turno es el de la sesión, no uno que mande el navegador
  const id = await T.abrirTurno({ ...req.body, AbiertoEn: undefined, Id_Tecnico: req.usuario.id_usuario });
  res.status(201).json({ Id_Turno: id });
}));
router.post('/turnos/:id/modelo', TEC, h(async (req, res) => {
  const n = await T.cambiarModelo(req.params.id, req.body);
  res.json({ horasActualizadas: n });
}));
router.post('/turnos/:id/paros', TEC, h(async (req, res) => {
  const id = await T.registrarParo(req.params.id, { ...req.body, Id_Usuario: req.usuario.id_usuario });
  res.status(201).json({ Id_Paro: id });
}));
// AbiertoEn/CerradoEn solo los fija el script de datos de ejemplo; desde la API siempre es la hora actual
router.post('/turnos/:id/cerrar', TEC, h(async (req, res) =>
  res.json(await T.cerrarTurno(req.params.id, { Observaciones: req.body.Observaciones }))));

// ---------- Horas y paros ----------
router.patch('/registros/:id', CAPTURA, h(async (req, res) => {
  const idTurno = await T.capturarHora(req.params.id, { ...req.body, Id_Usuario: req.usuario.id_usuario });
  res.json({ Id_Turno: idTurno });
}));
router.patch('/paros/:id/terminar', TEC, h(async (req, res) => {
  const idTurno = await T.terminarParo(req.params.id);
  res.json({ Id_Turno: idTurno });
}));

router.get('/resumen', CONSULTA, h(async (req, res) => res.json(await T.resumen())));

// ---------- Reportes (versión final): se apoyan en las vistas y funciones de db/objetos.sql ----------
router.get('/reportes', CONSULTA, h(async (req, res) => res.json(await R.reporte(req.query))));
router.get('/reportes/csv/:tipo', CONSULTA, h(async (req, res) => {
  const { nombre, csv } = await R.csv(req.params.tipo, req.query);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
  res.send('\uFEFF' + csv); // BOM: Excel abre los acentos correctamente
}));

// ---------- Administración de catálogos (segundo avance) ----------
// :cat = maquinas | modelos | categorias | usuarios
router.use('/admin', SUP);
router.get('/admin/:cat', h(async (req, res) => res.json(await C.listar(req.params.cat))));
router.post('/admin/:cat', h(async (req, res) => {
  res.status(201).json({ id: await C.crear(req.params.cat, req.body) });
}));
router.put('/admin/:cat/:id', h(async (req, res) => {
  await C.actualizar(req.params.cat, req.params.id, req.body);
  res.json({ ok: true });
}));
router.patch('/admin/:cat/:id/activo', h(async (req, res) => {
  await C.cambiarActivo(req.params.cat, req.params.id, req.body.activo);
  res.json({ ok: true });
}));

// ---------- Errores ----------
// Las restricciones de la base (CHECK, UNIQUE, FK) también se traducen a mensajes legibles
router.use((err, req, res, next) => {
  if (err instanceof T.ErrorNegocio) return res.status(err.status).json({ error: err.message });
  // Disparadores de la base (RAISE EXCEPTION en db/objetos.sql): su mensaje ya es legible
  if (err.code === 'P0001') return res.status(400).json({ error: err.message });
  if (MENSAJE_RESTRICCION[err.constraint]) {
    return res.status(400).json({ error: MENSAJE_RESTRICCION[err.constraint], detalle: err.constraint });
  }
  const porCodigo = {
    23505: 'Ya existe un registro con esos datos (por ejemplo, ese turno ya se abrió en esa fecha)',
    23503: 'Uno de los datos hace referencia a un registro que no existe',
    23514: 'Los datos no cumplen una regla de la base de datos',
    '22P02': 'Formato de dato inválido',
    '22007': 'Fecha u hora inválida',
    '22008': 'Fecha u hora fuera de rango',
  };
  if (porCodigo[err.code]) return res.status(400).json({ error: porCodigo[err.code], detalle: err.detail || err.constraint });
  console.error(err);
  res.status(500).json({ error: 'Error interno del servidor' });
});

module.exports = router;
