-- ===========================================================================
-- 065 — Conservar el historial y consultarlo por rol
-- ===========================================================================

BEGIN;

-- Retira credenciales expiradas, pero conserva el turno y su historial.
-- Borrar la fila de turnos activaba ON DELETE CASCADE en historial_turnos.
CREATE OR REPLACE FUNCTION purgar_tokens_caducados()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_purgados INTEGER := 0;
BEGIN
    DELETE FROM suscripciones_push s
     USING turnos t
     WHERE t.token_publico = s.token_publico
       AND t.token_expira_en IS NOT NULL
       AND t.token_expira_en < now() - INTERVAL '1 day';

    UPDATE turnos t
       SET token_publico = 'revoked:' || encode(gen_random_bytes(32), 'hex')
     WHERE t.token_expira_en IS NOT NULL
       AND t.token_expira_en < now() - INTERVAL '1 day'
       AND t.token_publico NOT LIKE 'revoked:%';

    GET DIAGNOSTICS v_purgados = ROW_COUNT;
    RETURN v_purgados;
END;
$$;

COMMENT ON FUNCTION purgar_tokens_caducados() IS
    'RF-027: invalida tokens expirados y conserva el turno y su historial (RF-021).';

CREATE OR REPLACE FUNCTION listar_historial_paginado(
    p_fecha     DATE DEFAULT NULL,
    p_filtro    TEXT DEFAULT NULL,
    p_limite    INTEGER DEFAULT 10,
    p_offset    INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_limite INTEGER := LEAST(GREATEST(COALESCE(p_limite, 10), 1), 100);
    v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
    v_filtro TEXT := NULLIF(btrim(COALESCE(p_filtro, '')), '');
    v_usuario UUID := fn_usuario_actual();
    v_todos   BOOLEAN := fn_es_administrador() OR fn_es_recepcion();
    v_total   INTEGER;
    v_turnos  JSONB;
BEGIN
    IF v_usuario IS NULL THEN
        RAISE EXCEPTION 'Sesion invalida.' USING ERRCODE = '28000';
    END IF;

    IF NOT (v_todos OR fn_puede_operar_turnos()) THEN
        RAISE EXCEPTION 'No tiene permiso para consultar el historial.'
            USING ERRCODE = '42501';
    END IF;

    SELECT COUNT(*) INTO v_total
      FROM turnos t
      INNER JOIN periodos_operativos p ON p.id = t.periodo_operativo_id
     WHERE (p_fecha IS NULL OR p.clave = p_fecha)
       AND (v_filtro IS NULL OR upper(t.codigo) LIKE '%' || upper(v_filtro) || '%')
       AND (
           v_todos
           OR t.atendido_por = v_usuario
           OR t.saltado_por = v_usuario
           OR t.cancelado_por = v_usuario
           OR EXISTS (
               SELECT 1
                 FROM historial_turnos h
                WHERE h.turno_id = t.id
                  AND h.usuario_id = v_usuario
                  AND h.estado_nuevo IN ('CALLED', 'SERVING', 'COMPLETED', 'SKIPPED', 'CANCELLED')
           )
       );

    SELECT COALESCE(jsonb_agg(turno_completo ORDER BY orden DESC, orden_id DESC), '[]'::jsonb)
      INTO v_turnos
      FROM (
          SELECT
              t.id AS orden_id,
              t.creado_en AS orden,
              jsonb_build_object(
                  'turno_id', t.id,
                  'codigo_turno', t.codigo,
                  'estado_actual', t.estado,
                  'prioridad', t.prioridad,
                  'denominacion_tramite', tr.denominacion,
                  'clave_tramite', tr.clave,
                  'fecha_periodo', p.clave,
                  'creado_en', t.creado_en,
                  'creado_por_nombre', (
                      SELECT btrim(concat(u.nombres, ' ', ap.apellido, ' ', coalesce(am.apellido, '')))
                        FROM historial_turnos hc
                        LEFT JOIN usuarios u ON u.id = hc.usuario_id
                        LEFT JOIN apellidos ap ON ap.id = u.apellido_paterno_id
                        LEFT JOIN apellidos am ON am.id = u.apellido_materno_id
                       WHERE hc.turno_id = t.id
                         AND hc.estado_anterior IS NULL
                         AND hc.estado_nuevo = 'WAITING'
                       ORDER BY hc.fecha, hc.id
                       LIMIT 1
                  ),
                  'llamado_en', t.llamado_en,
                  'inicio_atencion', t.inicio_atencion,
                  'atendido_por_nombre', (
                      SELECT btrim(concat(u.nombres, ' ', ap.apellido, ' ', coalesce(am.apellido, '')))
                        FROM usuarios u
                        LEFT JOIN apellidos ap ON ap.id = u.apellido_paterno_id
                        LEFT JOIN apellidos am ON am.id = u.apellido_materno_id
                       WHERE u.id = t.atendido_por
                  ),
                  'finalizado_en', t.finalizado_en,
                  'saltado_en', t.saltado_en,
                  'saltado_por_nombre', (
                      SELECT btrim(concat(u.nombres, ' ', ap.apellido, ' ', coalesce(am.apellido, '')))
                        FROM usuarios u
                        LEFT JOIN apellidos ap ON ap.id = u.apellido_paterno_id
                        LEFT JOIN apellidos am ON am.id = u.apellido_materno_id
                       WHERE u.id = t.saltado_por
                  ),
                  'cancelado_en', t.cancelado_en,
                  'cancelado_por_nombre', (
                      SELECT btrim(concat(u.nombres, ' ', ap.apellido, ' ', coalesce(am.apellido, '')))
                        FROM usuarios u
                        LEFT JOIN apellidos ap ON ap.id = u.apellido_paterno_id
                        LEFT JOIN apellidos am ON am.id = u.apellido_materno_id
                       WHERE u.id = t.cancelado_por
                  ),
                  'transiciones', COALESCE((
                      SELECT jsonb_agg(
                          jsonb_build_object(
                              'turno_id', h.turno_id,
                              'codigo_turno', t.codigo,
                              'estado_anterior', h.estado_anterior,
                              'estado_nuevo', h.estado_nuevo,
                              'estado_actual', t.estado,
                              'fecha', h.fecha,
                              'motivo', h.motivo,
                              'nombre_usuario', btrim(concat(u.nombres, ' ', ap.apellido, ' ', coalesce(am.apellido, ''))),
                              'codigo_modulo', m.codigo,
                              'denominacion_modulo', m.denominacion
                          ) ORDER BY h.fecha, h.id
                      )
                        FROM historial_turnos h
                        LEFT JOIN usuarios u ON u.id = h.usuario_id
                        LEFT JOIN apellidos ap ON ap.id = u.apellido_paterno_id
                        LEFT JOIN apellidos am ON am.id = u.apellido_materno_id
                        LEFT JOIN modulos m ON m.id = h.modulo_id
                       WHERE h.turno_id = t.id
                  ), '[]'::jsonb)
              ) AS turno_completo
            FROM turnos t
            INNER JOIN periodos_operativos p ON p.id = t.periodo_operativo_id
            INNER JOIN tramites tr ON tr.id = t.tramite_id
           WHERE (p_fecha IS NULL OR p.clave = p_fecha)
             AND (v_filtro IS NULL OR upper(t.codigo) LIKE '%' || upper(v_filtro) || '%')
             AND (
                 v_todos
                 OR t.atendido_por = v_usuario
                 OR t.saltado_por = v_usuario
                 OR t.cancelado_por = v_usuario
                 OR EXISTS (
                     SELECT 1
                       FROM historial_turnos h
                      WHERE h.turno_id = t.id
                        AND h.usuario_id = v_usuario
                        AND h.estado_nuevo IN ('CALLED', 'SERVING', 'COMPLETED', 'SKIPPED', 'CANCELLED')
                 )
             )
           ORDER BY t.creado_en DESC, t.id
           LIMIT v_limite OFFSET v_offset
      ) sub;

    RETURN jsonb_build_object(
        'ok', true,
        'total', v_total,
        'limite', v_limite,
        'offset', v_offset,
        'turnos', v_turnos
    );
END;
$$;

COMMENT ON FUNCTION listar_historial_paginado(DATE, TEXT, INTEGER, INTEGER) IS
    'Historial paginado: administración y recepción ven todos los turnos; agentes solo los que operaron. Fecha opcional.';

NOTIFY pgrst, 'reload schema';

COMMIT;