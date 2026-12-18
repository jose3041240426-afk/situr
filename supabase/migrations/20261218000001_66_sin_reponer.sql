-- 66 · Sin reposición de turnos
--
-- Decisión de producto: un turno omitido o cancelado NO se repone. Reemitirlo
-- lo devolvía por delante de quien sí llegó a tiempo, y eso es más injusto que
-- la espera. Para ser atendido hay que pedir un turno nuevo.
--
-- 1. Se elimina `reponer_turno(uuid)`. Solo la llamaba la acción «Reponer» de
--    Historial, ya retirada del panel.
-- 2. El mensaje público del turno omitido ya no promete una reposición.

DROP FUNCTION IF EXISTS public.reponer_turno(uuid);

CREATE OR REPLACE FUNCTION public.get_turno_publico(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_turno   turnos%ROWTYPE;
    v_tramite tramites%ROWTYPE;
    v_modulo  modulos%ROWTYPE;
    v_pos     INTEGER;
    v_mensaje TEXT;
BEGIN
    IF p_token IS NULL OR length(btrim(p_token)) < 32 THEN
        RAISE EXCEPTION 'Token invalido.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_turno FROM turnos WHERE token_publico = btrim(p_token);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Token invalido o inexistente.' USING ERRCODE = 'P0002';
    END IF;

    IF v_turno.token_expira_en IS NOT NULL AND v_turno.token_expira_en < now() THEN
        RAISE EXCEPTION 'Token expirado.' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_tramite FROM tramites WHERE id = v_turno.tramite_id;
    SELECT * INTO v_modulo  FROM modulos  WHERE id = v_turno.modulo_id;

    IF v_turno.estado = 'WAITING' THEN
        SELECT posicion INTO v_pos
        FROM vista_cola_espera
        WHERE turno_id = v_turno.id;
    END IF;

    v_mensaje := CASE v_turno.estado
        WHEN 'WAITING'   THEN 'Su turno esta en espera.'
        WHEN 'CALLED'    THEN '¡Su turno fue llamado! Acudase a ' || COALESCE(v_modulo.codigo, 'su modulo') || '.'
        WHEN 'SERVING'   THEN 'Su turno esta siendo atendido.'
        WHEN 'COMPLETED' THEN 'Su turno fue atendido. Gracias.'
        WHEN 'CANCELLED' THEN 'Su turno fue cancelado.'
        WHEN 'SKIPPED'   THEN 'Su turno no fue atendido. Si desea otro turno, acuda a ventanilla.'
        ELSE 'Consulte en ventanilla.'
    END;

    -- Primera vez que el ciudadano abre el portal con este token.
    -- v_turno.token_primer_acceso conserva el valor VIEJO a propósito:
    -- el JSON se construye desde v_turno, así que si era NULL lo devuelve
    -- NULL (el frontend muestra "es la primera vez"). El UPDATE solo
    -- persiste el valor; el ciudadano lo verá como "consultado" en la
    -- siguiente carga.
    UPDATE turnos
       SET token_primer_acceso = COALESCE(token_primer_acceso, now()),
           token_ultimo_acceso = now()
     WHERE id = v_turno.id;

    RETURN jsonb_build_object(
        'ok',                        true,
        'codigo_turno',              v_turno.codigo,
        'folio',                     v_turno.folio,
        'estado',                    v_turno.estado,
        'prioridad',                 v_turno.prioridad,
        'denominacion_tramite',      v_tramite.denominacion,
        'posicion',                  COALESCE(v_pos, 0),
        'personas_delante',          GREATEST(COALESCE(v_pos, 1) - 1, 0),
        'modulo',                    v_modulo.codigo,
        'mensaje',                   v_mensaje,
        'creado_en',                 v_turno.creado_en,
        'llamado_en',                v_turno.llamado_en,
        'tiempo_estimado_minutos',   v_turno.tiempo_estimado_mostrado_minutos,
        'token_expira_en',           v_turno.token_expira_en,
        'preferencia_aviso_minutos', v_turno.preferencia_aviso_minutos,
        'token_primer_acceso',       v_turno.token_primer_acceso
    );
END;
$function$;
