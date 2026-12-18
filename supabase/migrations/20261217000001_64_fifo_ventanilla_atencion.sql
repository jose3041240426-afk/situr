BEGIN;

CREATE OR REPLACE FUNCTION public.llamar_turno_asignado(p_turno_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_operador        uuid;
    v_turno           public.turnos%ROWTYPE;
    v_modulo          public.modulos%ROWTYPE;
    v_activos         integer;
    v_primero_id      uuid;
BEGIN
    v_operador := public.fn_usuario_actual();
    IF v_operador IS NULL THEN
        RAISE EXCEPTION 'Sesion invalida.' USING ERRCODE = '28000';
    END IF;

    IF NOT public.fn_puede_operar_turnos() THEN
        RAISE EXCEPTION 'El rol actual no puede llamar turnos.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_turno FROM public.turnos WHERE id = p_turno_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'El turno no existe.' USING ERRCODE = 'P0002';
    END IF;

    IF v_turno.estado <> 'ASIGNED' THEN
        RAISE EXCEPTION 'El turno % no está asignado (estado: %).', v_turno.codigo, v_turno.estado
            USING ERRCODE = 'P0001';
    END IF;

    IF v_turno.modulo_id IS DISTINCT FROM (SELECT modulo_id FROM public.usuarios WHERE id = v_operador) THEN
        RAISE EXCEPTION 'No puede llamar un turno de otra ventanilla.' USING ERRCODE = '42501';
    END IF;

    -- Serializar llamadas de una misma ventanilla para que no puedan saltarse el FIFO.
    PERFORM 1
      FROM public.modulos
     WHERE id = v_turno.modulo_id
     FOR UPDATE;

    SELECT count(*) INTO v_activos
      FROM public.turnos
     WHERE modulo_id = v_turno.modulo_id
       AND estado IN ('CALLED', 'SERVING');
    IF v_activos > 0 THEN
        RAISE EXCEPTION 'La ventanilla ya tiene un turno llamado o en atención. Finalícelo antes de llamar otro.'
            USING ERRCODE = 'P0001';
    END IF;

    SELECT t.id
      INTO v_primero_id
      FROM public.turnos t
     WHERE t.modulo_id = v_turno.modulo_id
       AND t.estado = 'ASIGNED'
     ORDER BY t.creado_en, t.id
     LIMIT 1;

    IF v_primero_id IS DISTINCT FROM v_turno.id THEN
        RAISE EXCEPTION 'Debe atender los turnos en orden cronológico. Termine primero el turno que encabeza la cola.'
            USING ERRCODE = 'P0001';
    END IF;

    IF NOT public.fn_transicion_valida(v_turno.estado, 'CALLED') THEN
        RAISE EXCEPTION 'Transicion % -> CALLED no permitida.', v_turno.estado
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.turnos
       SET estado = 'CALLED',
           llamado_en = now(),
           atendido_por = v_operador,
           token_expira_en = calcular_expiracion_token('CALLED')
     WHERE id = v_turno.id;

    SELECT * INTO v_modulo FROM public.modulos WHERE id = v_turno.modulo_id;

    INSERT INTO public.historial_turnos
        (turno_id, estado_anterior, estado_nuevo, usuario_id, modulo_id, motivo, metadata)
    VALUES (
        v_turno.id, 'ASIGNED', 'CALLED', v_operador, v_turno.modulo_id,
        'Turno llamado en orden FIFO',
        jsonb_build_object('codigo', v_turno.codigo, 'modulo', v_modulo.codigo)
    );

    PERFORM public.registrar_auditoria(
        v_operador, 'LLAMAR_TURNO', 'turnos', v_turno.id::text, 'EXITO',
        jsonb_build_object('codigo', v_turno.codigo, 'modulo', v_modulo.codigo)
    );

    PERFORM pg_notify(
        'turnos_cambios',
        jsonb_build_object(
            'tipo', 'LLAMADO',
            'turno_id', v_turno.id::text,
            'codigo', v_turno.codigo,
            'modulo_id', v_turno.modulo_id::text,
            'modulo_codigo', v_modulo.codigo
        )::text
    );

    RETURN jsonb_build_object(
        'ok', true,
        'turno_id', v_turno.id,
        'codigo', v_turno.codigo,
        'modulo_codigo', v_modulo.codigo
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.llamar_turno_asignado(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.estado_ventanillas()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_operador uuid;
    v_periodo  uuid;
    v_cola     jsonb;
    v_vent     jsonb;
BEGIN
    v_operador := public.fn_usuario_actual();

    SELECT id INTO v_periodo FROM public.periodos_operativos
     WHERE estado = 'ABIERTO' ORDER BY clave DESC LIMIT 1;

    IF v_periodo IS NULL THEN
        RETURN jsonb_build_object('ok', true, 'periodo_id', NULL, 'cola', '[]'::jsonb, 'ventanillas', '[]'::jsonb);
    END IF;

    SELECT COALESCE(jsonb_agg(row_to_json(t))::jsonb, '[]'::jsonb) INTO v_cola
    FROM (
        SELECT t.id AS turno_id, t.codigo AS codigo_turno,
               tr.prefijo AS clave_tramite, tr.denominacion AS denominacion_tramite,
               t.estado AS estado,
               row_number() OVER (ORDER BY t.creado_en, t.id) AS posicion,
               row_number() OVER (ORDER BY t.creado_en, t.id) AS posicion_llegada,
               t.creado_en,
               m.codigo AS modulo_codigo
        FROM public.turnos t
        JOIN public.tramites tr ON tr.id = t.tramite_id
        LEFT JOIN public.modulos m ON m.id = t.modulo_id
        WHERE t.periodo_operativo_id = v_periodo
          AND t.estado = 'WAITING'
    ) t;

    SELECT COALESCE(jsonb_agg(row_to_json(v))::jsonb, '[]'::jsonb) INTO v_vent
    FROM (
        SELECT
            m.id AS modulo_id,
            m.codigo,
            m.denominacion,
            m.estado AS estado_ventanilla,
            CASE
                WHEN EXISTS (
                    SELECT 1 FROM public.turnos t2
                    WHERE t2.modulo_id = m.id AND t2.estado IN ('ASIGNED', 'CALLED', 'SERVING')
                ) THEN 'ATENDIENDO'
                ELSE 'DISPONIBLE'
            END AS estado_con_turno,
            COALESCE((
                SELECT jsonb_agg(row_to_json(tt) ORDER BY tt.turno_creado_en, tt.turno_id)
                FROM (
                    SELECT
                        t.id AS turno_id,
                        t.codigo AS turno_codigo,
                        t.estado AS turno_estado,
                        tr.denominacion AS turno_denominacion_tramite,
                        t.creado_en AS turno_creado_en,
                        EXTRACT(EPOCH FROM (now() - t.llamado_en)) / 60 AS minutos_en_ventanilla,
                        u.nombres || ' ' || COALESCE(a_pat.apellido, '') || ' ' || COALESCE(a_mat.apellido, '') AS operador_nombres
                    FROM public.turnos t
                    JOIN public.tramites tr ON tr.id = t.tramite_id
                    LEFT JOIN public.usuarios u ON u.id = t.atendido_por
                    LEFT JOIN public.apellidos a_pat ON a_pat.id = u.apellido_paterno_id
                    LEFT JOIN public.apellidos a_mat ON a_mat.id = u.apellido_materno_id
                    WHERE t.modulo_id = m.id
                      AND t.estado IN ('ASIGNED', 'CALLED', 'SERVING')
                    ORDER BY t.creado_en, t.id
                    LIMIT 3
                ) tt
            ), '[]'::jsonb) AS turnos_asignados,
            (
                SELECT COUNT(*)
                FROM public.turnos t2
                WHERE t2.modulo_id = m.id
                  AND t2.estado IN ('ASIGNED', 'CALLED', 'SERVING')
            ) AS turno_count,
            (m.id IS NOT DISTINCT FROM (SELECT modulo_id FROM public.usuarios WHERE id = v_operador)) AS es_mia,
            CASE
                WHEN NOT EXISTS (
                    SELECT 1 FROM public.turnos t2
                    WHERE t2.modulo_id = m.id AND t2.estado IN ('ASIGNED', 'CALLED', 'SERVING')
                ) AND m.estado = 'ACTIVO' THEN true
                ELSE false
            END AS disponible,
            COALESCE((
                SELECT jsonb_agg(row_to_json(st))
                FROM (
                    SELECT st.id AS solicitud_id,
                           tu.id AS turno_id,
                           tu.codigo AS turno_codigo,
                           mo.codigo AS origen_codigo,
                           st.creado_en
                    FROM public.solicitudes_transferencia st
                    JOIN public.turnos tu ON tu.id = st.turno_id
                    JOIN public.modulos mo ON mo.id = st.origen_modulo_id
                    WHERE st.destino_modulo_id = m.id
                      AND st.estado = 'PENDIENTE'
                    ORDER BY st.creado_en
                ) st
            ), '[]'::jsonb) AS transferencias_pendientes
        FROM public.modulos m
        WHERE m.activo
        ORDER BY m.codigo
    ) v;

    RETURN jsonb_build_object(
        'ok', true,
        'periodo_id', v_periodo,
        'cola', v_cola,
        'ventanillas', v_vent
    );
END;
$$;

COMMENT ON FUNCTION public.estado_ventanillas() IS
    'Mig 64: devuelve los turnos asignados en orden FIFO explícito e incluye su fecha de creación.';

GRANT EXECUTE ON FUNCTION public.estado_ventanillas() TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;