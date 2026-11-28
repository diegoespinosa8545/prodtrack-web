// Actualiza una base que ya tiene datos (por ejemplo la de Neon) a la versión final, SIN borrar nada:
//   1. crea o reemplaza las vistas, funciones y disparadores de db/objetos.sql
//   2. a los usuarios que aún tienen la contraseña de relleno del prototipo les asigna
//      la contraseña de demostración "Prodtrack1" (guardada como hash bcrypt)
// Uso:  npm run db:actualizar
require('../src/env');
const fs = require('fs');
const path = require('path');
const { pool } = require('../src/db');
const { hashear } = require('../src/auth');

(async () => {
  await pool.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'objetos.sql'), 'utf8'));
  console.log('Vistas, funciones y disparadores listos');
  const r = await pool.query(
    `UPDATE Usuario SET PasswordHash = $1 WHERE PasswordHash NOT LIKE '$2%' RETURNING NumeroEmpleado`,
    [await hashear('Prodtrack1')]);
  console.log(`Contraseña de demostración asignada a ${r.rowCount} usuario(s):`, r.rows.map((x) => x.numeroempleado).join(', ') || '—');
  await pool.end();
})().catch(async (e) => {
  console.error('Error al actualizar la base:', e.message);
  await pool.end();
  process.exit(1);
});
