// Acceso (versión final): contraseña con hash bcrypt y sesión en una cookie firmada.
// La cookie solo guarda el Id del usuario y su vencimiento, firmados con HMAC-SHA256;
// en cada petición se vuelve a leer el usuario de la base, así que si el supervisor
// lo desactiva o le cambia el rol, el cambio aplica de inmediato.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('./db');
const { ErrorNegocio } = require('./turnos');

const COOKIE = 'pt_sesion';
const DURACION_H = 12; // una sesión dura un turno largo

// En Render conviene definir SESSION_SECRET; si no existe, se deriva de DATABASE_URL
// (sigue siendo secreta porque contiene la contraseña de la base).
const SECRETO = process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('prodtrack:' + process.env.DATABASE_URL).digest('hex');

const firmar = (texto) => crypto.createHmac('sha256', SECRETO).update(texto).digest('base64url');

function crearToken(idUsuario) {
  const datos = Buffer.from(JSON.stringify({ id: idUsuario, exp: Date.now() + DURACION_H * 3600e3 })).toString('base64url');
  return `${datos}.${firmar(datos)}`;
}

function leerToken(token) {
  const [datos, firma] = String(token || '').split('.');
  if (!datos || !firma) return null;
  const esperada = firmar(datos);
  if (firma.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperada))) return null;
  try {
    const s = JSON.parse(Buffer.from(datos, 'base64url').toString());
    return s.exp > Date.now() ? s : null;
  } catch { return null; }
}

function leerCookie(req, nombre) {
  for (const parte of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nombre) return decodeURIComponent(v.join('='));
  }
  return null;
}

function ponerCookie(req, res, valor, maxAgeSeg) {
  const segura = req.secure || req.headers['x-forwarded-proto'] === 'https'; // Render sirve por https
  res.setHeader('Set-Cookie',
    `${COOKIE}=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeg}${segura ? '; Secure' : ''}`);
}

const hashear = (password) => bcrypt.hash(password, 10);

function validarPassword(p) {
  if (typeof p !== 'string' || p.length < 6 || p.length > 72) {
    throw new ErrorNegocio('La contraseña debe tener entre 6 y 72 caracteres');
  }
  return p;
}

const COLUMNAS = `Id_Usuario, NumeroEmpleado, Nombre, Rol`;

// ---------- Middleware ----------
// Carga req.usuario si hay una sesión válida (no rechaza)
async function cargarSesion(req, res, next) {
  try {
    const s = leerToken(leerCookie(req, COOKIE));
    if (s) {
      const r = await pool.query(`SELECT ${COLUMNAS} FROM Usuario WHERE Id_Usuario = $1 AND Activo`, [s.id]);
      req.usuario = r.rows[0] || null;
    }
    next();
  } catch (e) { next(e); }
}

// Exige sesión y, si se indican, uno de los roles
const exigir = (...roles) => (req, res, next) => {
  if (!req.usuario) return res.status(401).json({ error: 'Inicia sesión para continuar' });
  if (roles.length && !roles.includes(req.usuario.rol)) {
    return res.status(403).json({ error: 'Tu rol no tiene permiso para esta acción' });
  }
  next();
};

// ---------- Acciones ----------
async function login(req, res) {
  const num = String(req.body.NumeroEmpleado || '').trim().toUpperCase();
  const password = String(req.body.Password || '');
  if (!num || !password) throw new ErrorNegocio('Escribe tu número de empleado y tu contraseña');
  const r = await pool.query(`SELECT ${COLUMNAS}, PasswordHash, Activo FROM Usuario WHERE NumeroEmpleado = $1`, [num]);
  const u = r.rows[0];
  // Mismo mensaje si no existe o si la contraseña no coincide (no se revela cuál falló)
  const ok = u && u.passwordhash.startsWith('$2') && await bcrypt.compare(password, u.passwordhash);
  if (!ok) throw new ErrorNegocio('Número de empleado o contraseña incorrectos', 401);
  if (!u.activo) throw new ErrorNegocio('Tu usuario está desactivado; consulta al supervisor', 403);
  ponerCookie(req, res, crearToken(u.id_usuario), DURACION_H * 3600);
  const { passwordhash, activo, ...publico } = u;
  res.json(publico);
}

function logout(req, res) {
  ponerCookie(req, res, '', 0);
  res.json({ ok: true });
}

async function cambiarPropia(req, res) {
  const { Actual, Nueva } = req.body;
  validarPassword(Nueva);
  const r = await pool.query(`SELECT PasswordHash FROM Usuario WHERE Id_Usuario = $1`, [req.usuario.id_usuario]);
  if (!(await bcrypt.compare(String(Actual || ''), r.rows[0].passwordhash))) {
    throw new ErrorNegocio('La contraseña actual no es correcta');
  }
  await pool.query(`UPDATE Usuario SET PasswordHash = $2 WHERE Id_Usuario = $1`, [req.usuario.id_usuario, await hashear(Nueva)]);
  res.json({ ok: true });
}

module.exports = { cargarSesion, exigir, login, logout, cambiarPropia, hashear, validarPassword };
