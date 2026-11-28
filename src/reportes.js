// Reportes (versión final): consultas sobre las vistas y funciones de db/objetos.sql.
// La lógica de "qué es un turno, una hora en rojo o el OEE de un periodo" vive en la base;
// aquí solo se filtra por fechas y máquina, y se arma el CSV.
const { pool, HOY } = require('./db');
const { ErrorNegocio } = require('./turnos');

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

// Filtros: desde/hasta (YYYY-MM-DD, por omisión los últimos 7 días) y máquina opcional
async function filtros({ desde, hasta, maquina } = {}) {
  if ((desde && !FECHA.test(desde)) || (hasta && !FECHA.test(hasta))) throw new ErrorNegocio('Fecha inválida');
  const hoy = (await pool.query(`SELECT to_char(${HOY}, 'YYYY-MM-DD') AS h,
                                        to_char(${HOY} - 6, 'YYYY-MM-DD') AS d`)).rows[0];
  const f = { desde: desde || hoy.d, hasta: hasta || hoy.h, maquina: maquina ? Number(maquina) : null };
  if (f.desde > f.hasta) throw new ErrorNegocio('La fecha inicial no puede ser posterior a la final');
  if (f.maquina !== null && !Number.isInteger(f.maquina)) throw new ErrorNegocio('Máquina inválida');
  return f;
}

// Condición común para las vistas (todas tienen Fecha e Id_Maquina)
const DONDE = `Fecha BETWEEN $1 AND $2 AND ($3::int IS NULL OR Id_Maquina = $3)`;

async function reporte(query) {
  const f = await filtros(query);
  const p = [f.desde, f.hasta, f.maquina];
  const [porMaquina, turnos, paros, horas, motivos] = await Promise.all([
    pool.query(`SELECT * FROM fn_oee_periodo($1, $2, $3)`, p),
    pool.query(`SELECT * FROM v_turno_resumen WHERE ${DONDE} ORDER BY Fecha DESC, tipoturno DESC, maquina`, p),
    pool.query(`SELECT categoria, planeado, COUNT(*)::int AS paros, SUM(minutos)::int AS minutos
                FROM v_paro_detalle WHERE ${DONDE} GROUP BY categoria, planeado ORDER BY minutos DESC`, p),
    pool.query(`SELECT alerta, COUNT(*)::int AS n FROM v_cumplimiento_hora
                WHERE ${DONDE} AND alerta <> 'pendiente' GROUP BY alerta`, p),
    pool.query(`SELECT Motivo AS motivo, COUNT(*)::int AS veces, SUM(meta - piezas)::int AS piezasperdidas
                FROM v_cumplimiento_hora WHERE ${DONDE} AND alerta IN ('roja', 'amarilla') AND Motivo IS NOT NULL
                GROUP BY Motivo ORDER BY veces DESC, piezasperdidas DESC LIMIT 5`, p),
  ]);
  const cerrados = turnos.rows.filter((t) => t.estado === 'cerrado');
  const prom = (k) => (cerrados.length ? cerrados.reduce((s, t) => s + t[k], 0) / cerrados.length : null);
  const conteo = Object.fromEntries(horas.rows.map((x) => [x.alerta, x.n]));
  const capturadas = horas.rows.reduce((s, x) => s + x.n, 0);
  return {
    filtros: f,
    totales: {
      turnos: turnos.rowCount, cerrados: cerrados.length,
      piezas: turnos.rows.reduce((s, t) => s + t.piezas, 0),
      meta: turnos.rows.reduce((s, t) => s + t.meta, 0),
      oee: prom('oee'),
      horasCapturadas: capturadas,
      horasVerde: conteo.verde || 0, horasAmarilla: conteo.amarilla || 0, horasRoja: conteo.roja || 0,
    },
    porMaquina: porMaquina.rows, turnos: turnos.rows, paros: paros.rows, motivos: motivos.rows,
  };
}

// ---------- Exportar a CSV ----------
const EXPORTES = {
  turnos: {
    sql: `SELECT Fecha, tipoturno, maquina, tecnico, operador, Estado, piezas, meta, cumplimiento, horas_rojas,
                 min_paro_no_planeado, min_paro_planeado, Disponibilidad, Rendimiento, Calidad, OEE
          FROM v_turno_resumen WHERE ${DONDE} ORDER BY Fecha, tipoturno, maquina`,
  },
  paros: {
    sql: `SELECT Fecha, tipoturno, maquina, categoria, planeado, to_char(HoraInicio, 'YYYY-MM-DD HH24:MI') AS inicio,
                 to_char(HoraFin, 'YYYY-MM-DD HH24:MI') AS fin, minutos, Descripcion, registradopor
          FROM v_paro_detalle WHERE ${DONDE} ORDER BY HoraInicio`,
  },
  horas: {
    sql: `SELECT Fecha, tipoturno, maquina, NumeroHora, to_char(HoraInicio, 'HH24:MI') AS hora, modelo,
                 meta, piezas, buenas, cumplimiento, alerta, Motivo, Contramedida
          FROM v_cumplimiento_hora WHERE ${DONDE} ORDER BY Fecha, tipoturno, maquina, NumeroHora`,
  },
};

const celdaCSV = (v) => {
  if (v === null || v === undefined) return '';
  const t = String(v);
  return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

async function csv(tipo, query) {
  const e = EXPORTES[tipo];
  if (!e) throw new ErrorNegocio('Tipo de exportación no válido', 404);
  const f = await filtros(query);
  const r = await pool.query(e.sql, [f.desde, f.hasta, f.maquina]);
  const columnas = r.fields.map((c) => c.name);
  const lineas = [columnas.join(','), ...r.rows.map((x) => columnas.map((c) => celdaCSV(x[c])).join(','))];
  return { nombre: `prodtrack_${tipo}_${f.desde}_a_${f.hasta}.csv`, csv: lineas.join('\r\n') };
}

module.exports = { reporte, csv };
