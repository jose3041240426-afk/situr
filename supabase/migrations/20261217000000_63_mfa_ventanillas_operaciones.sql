-- Exige una verificación TOTP reciente para crear, editar o eliminar
-- ventanillas. La política permisiva `p_admin` sigue comprobando el rol;
-- estas políticas restrictivas añaden el segundo factor en la capa de datos.
CREATE OR REPLACE FUNCTION public.fn_mfa_ventanilla_reciente()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SET search_path = ''
AS $$
    SELECT COALESCE(
        (auth.jwt() ->> 'aal') = 'aal2'
        AND EXISTS (
            SELECT 1
              FROM pg_catalog.jsonb_array_elements(
                  COALESCE(auth.jwt() -> 'amr', '[]'::jsonb)
              ) AS metodo(claim)
             WHERE metodo.claim ->> 'method' = 'totp'
               AND (metodo.claim ->> 'timestamp')::NUMERIC >=
                   EXTRACT(EPOCH FROM pg_catalog.now() - INTERVAL '5 minutes')
        ),
        FALSE
    );
$$;

COMMENT ON FUNCTION public.fn_mfa_ventanilla_reciente() IS
    'Comprueba que la sesión tenga AAL2 y una verificación TOTP de los últimos cinco minutos.';

REVOKE ALL ON FUNCTION public.fn_mfa_ventanilla_reciente() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_mfa_ventanilla_reciente() TO authenticated;

CREATE POLICY p_modulos_mfa_reciente_insert ON public.modulos
    AS RESTRICTIVE
    FOR INSERT TO authenticated
    WITH CHECK (public.fn_mfa_ventanilla_reciente());

CREATE POLICY p_modulos_mfa_reciente_update ON public.modulos
    AS RESTRICTIVE
    FOR UPDATE TO authenticated
    USING (public.fn_mfa_ventanilla_reciente())
    WITH CHECK (public.fn_mfa_ventanilla_reciente());

CREATE POLICY p_modulos_mfa_reciente_delete ON public.modulos
    AS RESTRICTIVE
    FOR DELETE TO authenticated
    USING (public.fn_mfa_ventanilla_reciente());

NOTIFY pgrst, 'reload schema';