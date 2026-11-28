// Catálogos (segundo avance): alta, edición y baja lógica de Máquinas, Modelos,
// Categorías de paro y Usuarios. Solo los usa el supervisor.
// Nada se borra con DELETE: desactivar pone Activo/Activa = FALSE, así los turnos,
// horas y paros del historial siguen apuntando a un registro que existe.
const { pool } = require('./db');
const { ErrorNegocio } = require('./turnos');
const { hashear, validarPassword } = require('./auth');

// Definición de cada catálogo: tabla, llave, columna de baja lógica y campos editables.
// Los nombres de tabla y columna salen de aquí (nunca del usuario), así que no hay inyección SQL.
const CATALOGOS = {
  maquinas: {
    tabla: 'Maquina', id: 'Id_Maquina', activo: 'Activa', orden: 'Codigo',
    campos: {
      Codigo: { tipo: 'texto', max: 20, obligatorio: true, mayus: true },
      Nombre: { tipo: 'texto', max: 100, obligatorio: true },
      Area:   { tipo: 'texto', max: 60 },
    },
  },
  modelos: {
    tabla: 'Modelo', id: 'Id_Modelo', activo: 'Activo', orden: 'NumeroParte',
    campos: {
      NumeroParte: { tipo: 'texto', max: 40, obligatorio: true, mayus: true },
      Nombre:      { tipo: 'texto', max: 100, obligatorio: true },
      UphEstandar: { tipo: 'entero', min: 1, max: 5000, obligatorio: true },
    },
  },
  categorias: {
    tabla: 'CategoriaParo', id: 'Id_CategoriaParo', activo: 'Activo', orden: 'Planeado, Nombre',
    campos: {
      Nombre:   { tipo: 'texto', max: 60, obligatorio: true },
      Planeado: { tipo: 'bool' },
    },
  },
  usuarios: {
    tabla: 'Usuario', id: 'Id_Usuario', activo: 'Activo', orden: 'Rol, Nombre',
    campos: {
      NumeroEmpleado: { tipo: 'texto', max: 20, obligatorio: true, mayus: true },
      Nombre:         { tipo: 'texto', max: 100, obligatorio: true },
      Rol:            { tipo: 'opcion', opciones: ['operador', 'tecnico', 'supervisor'], obligatorio: true },
    },
    // La contraseña no es un campo editable normal: se recibe como Password y se guarda solo su hash
    conPassword: true,
  },
};

function catalogo(nombre) {
  const c = CATALOGOS[nombre];
  if (!c) throw new ErrorNegocio('Catálogo no válido', 404);
  return c;
}

// Revisa y limpia los datos del formulario antes de mandarlos a la base.
// La base vuelve a validar (NOT NULL, UNIQUE, CHECK); esto solo da mensajes más claros.
function validar(c, datos) {
  const limpio = {};
  for (const [campo, regla] of Object.entries(c.campos)) {
    let v = datos[campo];
    if (regla.tipo === 'bool') { limpio[campo] = v === true || v === 'true' || v === 'on' || v === 1; continue; }
    if (typeof v === 'string') v = v.trim();
    if (v === undefined || v === null || v === '') {
      if (regla.obligatorio) throw new ErrorNegocio(`El campo ${campo} es obligatorio`);
      limpio[campo] = null; continue;
    }
    if (regla.tipo === 'texto') {
      v = String(v);
      if (regla.mayus) v = v.toUpperCase();
      if (v.length > regla.max) throw new ErrorNegocio(`${campo} admite máximo ${regla.max} caracteres`);
    }
    if (regla.tipo === 'entero') {
      v = Number(v);
      if (!Number.isInteger(v) || v < regla.min || v > regla.max) {
        throw new ErrorNegocio(`${campo} debe ser un entero entre ${regla.min} y ${regla.max}`);
      }
    }
    if (regla.tipo === 'opcion' && !regla.opciones.includes(v)) {
      throw new ErrorNegocio(`${campo} debe ser uno de: ${regla.opciones.join(', ')}`);
    }
    limpio[campo] = v;
  }
  return limpio;
}

// Lista completa, activos e inactivos (el supervisor puede reactivar)
async function listar(nombre) {
  const c = catalogo(nombre);
  const columnas = [c.id, ...Object.keys(c.campos), `${c.activo} AS activo`];
  if (nombre === 'usuarios') columnas.push(`to_char(CreadoEn, 'YYYY-MM-DD') AS creadoen`);
  const r = await pool.query(`SELECT ${columnas.join(', ')} FROM ${c.tabla} ORDER BY ${c.activo} DESC, ${c.orden}`);
  return r.rows;
}

async function crear(nombre, datos) {
  const c = catalogo(nombre);
  const fila = validar(c, datos);
  if (c.conPassword) fila.PasswordHash = await hashear(validarPassword(datos.Password));
  const cols = Object.keys(fila);
  const r = await pool.query(
    `INSERT INTO ${c.tabla} (${cols.join(', ')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')})
     RETURNING ${c.id} AS id`, Object.values(fila));
  return r.rows[0].id;
}

async function actualizar(nombre, id, datos) {
  const c = catalogo(nombre);
  const fila = validar(c, datos);
  if (nombre === 'usuarios' && fila.Rol !== 'supervisor') await exigirOtroSupervisor(id);
  // Al editar, la contraseña es opcional: si viene, el supervisor la restablece
  if (c.conPassword && datos.Password) fila.PasswordHash = await hashear(validarPassword(datos.Password));
  const cols = Object.keys(fila);
  const r = await pool.query(
    `UPDATE ${c.tabla} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE ${c.id} = $1`,
    [id, ...Object.values(fila)]);
  if (!r.rowCount) throw new ErrorNegocio('Registro no encontrado', 404);
}

// Baja lógica / reactivación
async function cambiarActivo(nombre, id, activo) {
  const c = catalogo(nombre);
  if (!activo) {
    // Reglas para no dejar la operación en un estado imposible
    if (nombre === 'maquinas') {
      const t = await pool.query(`SELECT 1 FROM Turno WHERE Id_Maquina = $1 AND Estado = 'activo'`, [id]);
      if (t.rowCount) throw new ErrorNegocio('La máquina tiene un turno activo; ciérralo antes de desactivarla');
    }
    if (nombre === 'usuarios') {
      await exigirOtroSupervisor(id);
      const t = await pool.query(
        `SELECT 1 FROM Turno WHERE Estado = 'activo' AND (Id_Tecnico = $1 OR Id_Operador = $1)`, [id]);
      if (t.rowCount) throw new ErrorNegocio('El usuario está asignado a un turno activo');
    }
  }
  const r = await pool.query(`UPDATE ${c.tabla} SET ${c.activo} = $2 WHERE ${c.id} = $1`, [id, !!activo]);
  if (!r.rowCount) throw new ErrorNegocio('Registro no encontrado', 404);
}

// Siempre debe quedar al menos un supervisor activo (si no, nadie podría administrar los catálogos)
async function exigirOtroSupervisor(idUsuario) {
  const r = await pool.query(
    `SELECT COUNT(*)::int AS n FROM Usuario WHERE Rol = 'supervisor' AND Activo AND Id_Usuario <> $1`, [idUsuario]);
  const esSup = await pool.query(`SELECT Rol FROM Usuario WHERE Id_Usuario = $1`, [idUsuario]);
  if (esSup.rows[0]?.rol === 'supervisor' && r.rows[0].n === 0) {
    throw new ErrorNegocio('Debe quedar al menos un supervisor activo');
  }
}

module.exports = { listar, crear, actualizar, cambiarActivo };
