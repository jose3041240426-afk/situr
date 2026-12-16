-- Prueba de la RPC de edición del perfil. Ejecutar contra una base local
-- después de aplicar las migraciones; toda la operación se revierte.
BEGIN;

DO $$
DECLARE
    v_rol_id SMALLINT;
    v_apellido_a UUID;
    v_apellido_b UUID;
    v_materno_a UUID;
BEGIN
    INSERT INTO roles (clave, nombre, descripcion)
    VALUES ('TEST_PERFIL_PROPIO', 'Prueba perfil propio', 'Rol temporal de pruebas')
    RETURNING id INTO v_rol_id;

    INSERT INTO apellidos (apellido)
    VALUES ('__PERFIL_PROPIO_PATERNO_A__')
    RETURNING id INTO v_apellido_a;

    INSERT INTO apellidos (apellido)
    VALUES ('__PERFIL_PROPIO_PATERNO_B__')
    RETURNING id INTO v_apellido_b;

    INSERT INTO apellidos (apellido)
    VALUES ('__PERFIL_PROPIO_MATERNO_A__')
    RETURNING id INTO v_materno_a;

    INSERT INTO usuarios (
        id, auth_uid, nombres, apellido_paterno_id, apellido_materno_id,
        email, numero_empleado, rol_id
    )
    VALUES
        (
            'f0f0f0f0-0000-4000-8000-0000000000a0',
            'e0e0e0e0-0000-4000-8000-0000000000a0',
            'Nombre inicial A', v_apellido_a, v_materno_a,
            'perfil.a@example.invalid', '__TEST_PERFIL_A__', v_rol_id
        ),
        (
            'f0f0f0f0-0000-4000-8000-0000000000b0',
            'e0e0e0e0-0000-4000-8000-0000000000b0',
            'Nombre inicial B', v_apellido_b, NULL,
            'perfil.b@example.invalid', '__TEST_PERFIL_B__', v_rol_id
        );
END;
$$;

SET LOCAL app.uid = 'e0e0e0e0-0000-4000-8000-0000000000a0';
SET LOCAL ROLE authenticated;
SELECT actualizar_perfil_propio(
    'Nombre corregido A',
    'Apellido corregido A',
    NULL
);
RESET ROLE;

DO $$
DECLARE
    v_nombres TEXT;
    v_apellido TEXT;
    v_materno UUID;
    v_metadata JSONB;
BEGIN
    SELECT u.nombres, a.apellido, u.apellido_materno_id
      INTO v_nombres, v_apellido, v_materno
      FROM usuarios u
      JOIN apellidos a ON a.id = u.apellido_paterno_id
     WHERE u.id = 'f0f0f0f0-0000-4000-8000-0000000000a0';

    IF v_nombres <> 'Nombre corregido A'
       OR v_apellido <> 'Apellido corregido A'
       OR v_materno IS NOT NULL THEN
        RAISE EXCEPTION 'La RPC no guardó los datos del titular o no limpió el apellido opcional.';
    END IF;

    SELECT metadata INTO v_metadata
      FROM auditoria
     WHERE usuario_id = 'f0f0f0f0-0000-4000-8000-0000000000a0'
       AND accion = 'ACTUALIZAR_PERFIL'
     ORDER BY fecha DESC
     LIMIT 1;

    IF v_metadata IS NULL
       OR v_metadata::TEXT LIKE '%Nombre corregido A%'
       OR v_metadata::TEXT LIKE '%Apellido corregido A%' THEN
        RAISE EXCEPTION 'La auditoría falta o expone los valores personales.';
    END IF;
END;
$$;

SET LOCAL app.uid = 'e0e0e0e0-0000-4000-8000-0000000000b0';
SET LOCAL ROLE authenticated;
SELECT actualizar_perfil_propio(
    'Nombre corregido B',
    'Apellido corregido B',
    'Materno corregido B'
);
RESET ROLE;

DO $$
DECLARE
    v_nombres_a TEXT;
    v_nombres_b TEXT;
BEGIN
    SELECT nombres INTO v_nombres_a
      FROM usuarios
     WHERE id = 'f0f0f0f0-0000-4000-8000-0000000000a0';
    SELECT nombres INTO v_nombres_b
      FROM usuarios
     WHERE id = 'f0f0f0f0-0000-4000-8000-0000000000b0';

    IF v_nombres_a <> 'Nombre corregido A'
       OR v_nombres_b <> 'Nombre corregido B' THEN
        RAISE EXCEPTION 'Una sesión pudo alterar datos ajenos o no actualizó su perfil.';
    END IF;
END;
$$;

SET LOCAL app.uid = 'e0e0e0e0-0000-4000-8000-0000000000a0';
DO $$
BEGIN
    BEGIN
        PERFORM actualizar_perfil_propio('   ', 'Apellido valido', NULL);
        RAISE EXCEPTION 'La RPC aceptó un nombre vacío.';
    EXCEPTION
        WHEN SQLSTATE '22023' THEN NULL;
    END;

    BEGIN
        PERFORM actualizar_perfil_propio(
            'Nombre corregido B',
            'Apellido corregido B',
            'Materno corregido B'
        );
        RAISE EXCEPTION 'La RPC aceptó un nombre completo duplicado.';
    EXCEPTION
        WHEN unique_violation THEN NULL;
    END;
END;
$$;

ROLLBACK;