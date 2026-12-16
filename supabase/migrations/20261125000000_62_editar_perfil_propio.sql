-- Permite que cada operador corrija su nombre y apellidos, sin exponer
-- escrituras directas a `usuarios` ni permitir cambiar permisos o asignaciones.
CREATE OR REPLACE FUNCTION actualizar_perfil_propio(
    p_nombres TEXT,
    p_apellido_paterno TEXT,
    p_apellido_materno TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_operador_id UUID;
    v_nombres TEXT := NULLIF(BTRIM(p_nombres), '');
    v_apellido_paterno TEXT := NULLIF(BTRIM(p_apellido_paterno), '');
    v_apellido_materno TEXT := NULLIF(BTRIM(p_apellido_materno), '');
    v_nombres_actual TEXT;
    v_apellido_paterno_actual UUID;
    v_apellido_materno_actual UUID;
    v_apellido_paterno_id UUID;
    v_apellido_materno_id UUID;
    v_campos TEXT[] := ARRAY[]::TEXT[];
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sesion invalida.' USING ERRCODE = '42501';
    END IF;

    IF v_nombres IS NULL OR LENGTH(v_nombres) > 120 THEN
        RAISE EXCEPTION 'El nombre es obligatorio y no debe exceder 120 caracteres.'
            USING ERRCODE = '22023';
    END IF;

    IF v_apellido_paterno IS NULL OR LENGTH(v_apellido_paterno) > 120 THEN
        RAISE EXCEPTION 'El apellido paterno es obligatorio y no debe exceder 120 caracteres.'
            USING ERRCODE = '22023';
    END IF;

    IF v_apellido_materno IS NOT NULL AND LENGTH(v_apellido_materno) > 120 THEN
        RAISE EXCEPTION 'El apellido materno no debe exceder 120 caracteres.'
            USING ERRCODE = '22023';
    END IF;

    SELECT id, nombres, apellido_paterno_id, apellido_materno_id
      INTO v_operador_id, v_nombres_actual, v_apellido_paterno_actual, v_apellido_materno_actual
      FROM usuarios
     WHERE auth_uid = auth.uid()
       AND activo
     FOR UPDATE;

    IF v_operador_id IS NULL THEN
        RAISE EXCEPTION 'Sesion invalida.' USING ERRCODE = '42501';
    END IF;

    INSERT INTO apellidos (apellido)
    VALUES (v_apellido_paterno)
    ON CONFLICT (apellido) DO UPDATE SET apellido = EXCLUDED.apellido
    RETURNING id INTO v_apellido_paterno_id;

    IF v_apellido_materno IS NOT NULL THEN
        INSERT INTO apellidos (apellido)
        VALUES (v_apellido_materno)
        ON CONFLICT (apellido) DO UPDATE SET apellido = EXCLUDED.apellido
        RETURNING id INTO v_apellido_materno_id;
    END IF;

    IF v_nombres_actual IS DISTINCT FROM v_nombres THEN
        v_campos := array_append(v_campos, 'nombres');
    END IF;
    IF v_apellido_paterno_actual IS DISTINCT FROM v_apellido_paterno_id THEN
        v_campos := array_append(v_campos, 'apellido_paterno');
    END IF;
    IF v_apellido_materno_actual IS DISTINCT FROM v_apellido_materno_id THEN
        v_campos := array_append(v_campos, 'apellido_materno');
    END IF;

    IF CARDINALITY(v_campos) > 0 THEN
        UPDATE usuarios
           SET nombres = v_nombres,
               apellido_paterno_id = v_apellido_paterno_id,
               apellido_materno_id = v_apellido_materno_id,
               actualizado_en = NOW()
         WHERE id = v_operador_id;

        PERFORM registrar_auditoria(
            v_operador_id,
            'ACTUALIZAR_PERFIL',
            'usuarios',
            v_operador_id::TEXT,
            'EXITO',
            jsonb_build_object('campos', to_jsonb(v_campos))
        );
    END IF;
EXCEPTION
    WHEN unique_violation THEN
        RAISE EXCEPTION 'Ya existe otra cuenta con esos nombres y apellidos.'
            USING ERRCODE = '23505';
END;
$$;

REVOKE ALL ON FUNCTION actualizar_perfil_propio(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION actualizar_perfil_propio(TEXT, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';