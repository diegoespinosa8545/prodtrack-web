-- Pro(D)Track · Lógica dentro de la base de datos (versión final)
-- Vistas, funciones y disparadores que usa la aplicación. Se ejecuta después de schema.sql
-- y se puede volver a correr sin perder datos (CREATE OR REPLACE / DROP ... IF EXISTS).
--
--   Funciones:     fn_alerta_hora, fn_oee_periodo
--   Vistas:        v_cumplimiento_hora, v_paro_detalle, v_turno_resumen
--   Disparadores:  trg_registro_turno_cerrado, trg_paro_turno_cerrado, trg_turno_roles

DROP VIEW IF EXISTS v_turno_resumen, v_paro_detalle, v_cumplimiento_hora CASCADE;

-- ==========================================================
--  FUNCIÓN 1 · Color de una hora del tablero
--  Misma regla que la interfaz: verde ≥ 100 % de la meta, amarilla 85–99 %, roja < 85 %
-- ==========================================================
CREATE OR REPLACE FUNCTION fn_alerta_hora(p_real INTEGER, p_meta INTEGER)
RETURNS VARCHAR(10) LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
           WHEN p_real IS NULL THEN 'pendiente'
           WHEN p_meta = 0 OR p_real >= p_meta THEN 'verde'
           WHEN p_real >= p_meta * 0.85 THEN 'amarilla'
           ELSE 'roja'
         END
$$;

-- ==========================================================
--  VISTA 1 · Cumplimiento de cada hora capturada contra su meta
-- ==========================================================
CREATE VIEW v_cumplimiento_hora AS
SELECT r.Id_Registro, r.Id_Turno, t.Id_Maquina, m.Codigo AS maquina, t.Fecha, tt.Clave AS tipoturno,
       r.NumeroHora, r.HoraInicio, mo.NumeroParte AS modelo,
       r.UphPlaneado AS meta, r.UphReal AS piezas, r.BuenasPrimera AS buenas,
       ROUND(r.UphReal::numeric / NULLIF(r.UphPlaneado, 0), 4) AS cumplimiento,
       fn_alerta_hora(r.UphReal, r.UphPlaneado) AS alerta,
       r.Motivo, r.Contramedida
FROM Registro r
JOIN Turno t      ON t.Id_Turno = r.Id_Turno
JOIN Maquina m    ON m.Id_Maquina = t.Id_Maquina
JOIN TipoTurno tt ON tt.Id_TipoTurno = t.Id_TipoTurno
JOIN Modelo mo    ON mo.Id_Modelo = r.Id_Modelo;

-- ==========================================================
--  VISTA 2 · Paros con su categoría, máquina y duración en minutos
--  Un paro en curso cuenta hasta este momento (hora local de la planta)
-- ==========================================================
CREATE VIEW v_paro_detalle AS
SELECT p.Id_Paro, p.Id_Turno, t.Id_Maquina, m.Codigo AS maquina, t.Fecha, tt.Clave AS tipoturno,
       cp.Nombre AS categoria, cp.Planeado AS planeado, p.HoraInicio, p.HoraFin,
       ROUND(EXTRACT(EPOCH FROM (COALESCE(p.HoraFin, NOW() AT TIME ZONE 'America/Mexico_City') - p.HoraInicio)) / 60)::int AS minutos,
       p.Descripcion, u.Nombre AS registradopor
FROM Paro p
JOIN Turno t          ON t.Id_Turno = p.Id_Turno
JOIN Maquina m        ON m.Id_Maquina = t.Id_Maquina
JOIN TipoTurno tt     ON tt.Id_TipoTurno = t.Id_TipoTurno
JOIN CategoriaParo cp ON cp.Id_CategoriaParo = p.Id_CategoriaParo
JOIN Usuario u        ON u.Id_Usuario = p.Id_RegistradoPor;

-- ==========================================================
--  VISTA 3 · Resumen de cada turno: producción, meta, horas en rojo, paros e indicadores
--  (se apoya en las dos vistas anteriores)
-- ==========================================================
CREATE VIEW v_turno_resumen AS
SELECT t.Id_Turno, t.Id_Maquina, m.Codigo AS maquina, m.Nombre AS maquinanombre,
       t.Fecha, tt.Clave AS tipoturno, t.Estado,
       tec.Nombre AS tecnico, op.Nombre AS operador,
       h.horas, h.capturadas, h.piezas, h.buenas, h.meta,
       ROUND(h.piezas::numeric / NULLIF(h.meta, 0), 4) AS cumplimiento,
       h.horas_rojas,
       COALESCE(pa.min_no_planeado, 0) AS min_paro_no_planeado,
       COALESCE(pa.min_planeado, 0)    AS min_paro_planeado,
       t.Disponibilidad, t.Rendimiento, t.Calidad, t.OEE
FROM Turno t
JOIN Maquina m    ON m.Id_Maquina = t.Id_Maquina
JOIN TipoTurno tt ON tt.Id_TipoTurno = t.Id_TipoTurno
JOIN Usuario tec  ON tec.Id_Usuario = t.Id_Tecnico
LEFT JOIN Usuario op ON op.Id_Usuario = t.Id_Operador
JOIN LATERAL (
  SELECT COUNT(*)::int AS horas,
         COUNT(c.piezas)::int AS capturadas,
         COALESCE(SUM(c.piezas), 0)::int AS piezas,
         COALESCE(SUM(c.buenas), 0)::int AS buenas,
         COALESCE(SUM(c.meta), 0)::int AS meta,
         COUNT(*) FILTER (WHERE c.alerta = 'roja')::int AS horas_rojas
  FROM v_cumplimiento_hora c WHERE c.Id_Turno = t.Id_Turno
) h ON TRUE
LEFT JOIN LATERAL (
  SELECT SUM(d.minutos) FILTER (WHERE NOT d.planeado)::int AS min_no_planeado,
         SUM(d.minutos) FILTER (WHERE d.planeado)::int     AS min_planeado
  FROM v_paro_detalle d WHERE d.Id_Turno = t.Id_Turno
) pa ON TRUE;

-- ==========================================================
--  FUNCIÓN 2 · OEE de un periodo por máquina (solo turnos cerrados)
--  Uso: SELECT * FROM fn_oee_periodo('2026-11-01', '2026-11-30');        -- todas las máquinas
--       SELECT * FROM fn_oee_periodo('2026-11-01', '2026-11-30', 2);     -- una máquina
-- ==========================================================
CREATE OR REPLACE FUNCTION fn_oee_periodo(p_desde DATE, p_hasta DATE, p_maquina INTEGER DEFAULT NULL)
RETURNS TABLE (id_maquina INTEGER, maquina VARCHAR, nombre VARCHAR, turnos INTEGER,
               piezas INTEGER, meta INTEGER, cumplimiento NUMERIC,
               disponibilidad NUMERIC, rendimiento NUMERIC, calidad NUMERIC, oee NUMERIC)
LANGUAGE sql STABLE AS $$
  SELECT m.Id_Maquina, m.Codigo, m.Nombre,
         COUNT(v.Id_Turno)::int,
         COALESCE(SUM(v.piezas), 0)::int,
         COALESCE(SUM(v.meta), 0)::int,
         ROUND(SUM(v.piezas)::numeric / NULLIF(SUM(v.meta), 0), 4),
         ROUND(AVG(v.Disponibilidad), 4), ROUND(AVG(v.Rendimiento), 4),
         ROUND(AVG(v.Calidad), 4), ROUND(AVG(v.OEE), 4)
  FROM Maquina m
  LEFT JOIN v_turno_resumen v
         ON v.Id_Maquina = m.Id_Maquina AND v.Estado = 'cerrado'
        AND v.Fecha BETWEEN p_desde AND p_hasta
  WHERE (p_maquina IS NULL OR m.Id_Maquina = p_maquina)
    AND (m.Activa OR v.Id_Turno IS NOT NULL)
  GROUP BY m.Id_Maquina, m.Codigo, m.Nombre
  ORDER BY m.Codigo
$$;

-- ==========================================================
--  DISPARADORES 1 y 2 · Un turno cerrado ya no se modifica
--  Sus indicadores quedaron congelados al cerrar; si se pudieran cambiar sus horas
--  o sus paros, el OEE guardado dejaría de coincidir con los datos.
-- ==========================================================
CREATE OR REPLACE FUNCTION fn_trg_turno_cerrado() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_turno INTEGER := CASE WHEN TG_OP = 'DELETE' THEN OLD.Id_Turno ELSE NEW.Id_Turno END;
BEGIN
  IF EXISTS (SELECT 1 FROM Turno WHERE Id_Turno = v_turno AND Estado = 'cerrado') THEN
    RAISE EXCEPTION 'El turno % ya está cerrado: sus % no se pueden modificar', v_turno,
      CASE TG_TABLE_NAME WHEN 'registro' THEN 'horas' ELSE 'paros' END;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

DROP TRIGGER IF EXISTS trg_registro_turno_cerrado ON Registro;
CREATE TRIGGER trg_registro_turno_cerrado
  BEFORE INSERT OR UPDATE OR DELETE ON Registro
  FOR EACH ROW EXECUTE FUNCTION fn_trg_turno_cerrado();

DROP TRIGGER IF EXISTS trg_paro_turno_cerrado ON Paro;
CREATE TRIGGER trg_paro_turno_cerrado
  BEFORE INSERT OR UPDATE OR DELETE ON Paro
  FOR EACH ROW EXECUTE FUNCTION fn_trg_turno_cerrado();

-- ==========================================================
--  DISPARADOR 3 · Roles correctos en el turno
--  La llave foránea solo garantiza que el usuario exista; esta regla garantiza que
--  Id_Tecnico sea un técnico activo e Id_Operador (si se indica) un operador activo.
--  Solo se revisa cuando esas columnas cambian, para que un cambio de rol posterior
--  no impida cerrar un turno que ya estaba abierto.
-- ==========================================================
CREATE OR REPLACE FUNCTION fn_trg_turno_roles() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.Id_Tecnico IS DISTINCT FROM OLD.Id_Tecnico THEN
    IF NOT EXISTS (SELECT 1 FROM Usuario WHERE Id_Usuario = NEW.Id_Tecnico AND Rol = 'tecnico' AND Activo) THEN
      RAISE EXCEPTION 'El responsable del turno debe ser un técnico activo';
    END IF;
  END IF;
  IF NEW.Id_Operador IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.Id_Operador IS DISTINCT FROM OLD.Id_Operador) THEN
    IF NOT EXISTS (SELECT 1 FROM Usuario WHERE Id_Usuario = NEW.Id_Operador AND Rol = 'operador' AND Activo) THEN
      RAISE EXCEPTION 'El operador asignado debe ser un operador activo';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_turno_roles ON Turno;
CREATE TRIGGER trg_turno_roles
  BEFORE INSERT OR UPDATE ON Turno
  FOR EACH ROW EXECUTE FUNCTION fn_trg_turno_roles();
