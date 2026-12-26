-- ============================================================
-- BECAMAX - GESTIÓN DE SEGURIDAD (ELIMINACIÓN DE CUENTAS)
-- Permite que un usuario elimine legalmente todos sus datos y su cuenta.
--
-- ⚠ Volver a ejecutar en el SQL Editor de Supabase ANTES de publicar el
-- backend con POST /api/auth/borrar-cuenta (25/12/2026). Si no se ejecuta, la
-- cuenta se borra igual, pero el texto de las incidencias se queda y se avisa
-- a Discord. Se puede ejecutar más de una vez.
-- ============================================================

-- 1. Las incidencias se borran con la cuenta. Antes solo perdían el dueño
--    (ON DELETE SET NULL) y el texto se quedaba para siempre.
ALTER TABLE public.incidencias DROP CONSTRAINT IF EXISTS incidencias_user_id_fkey;
ALTER TABLE public.incidencias ADD CONSTRAINT incidencias_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- 2. El backend borra con la clave de servicio, que en este proyecto no tiene
--    permisos si no se le dan a mano.
GRANT SELECT, DELETE ON TABLE public.incidencias TO service_role;

-- 3. La función de siempre. La web usa ya /api/auth/borrar-cuenta, que además
--    borra las fotos (Storage no se puede borrar desde SQL); esto queda para
--    las páginas antiguas que sigan abiertas.
CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- Verificar que la petición viene de un usuario autenticado explícitamente y válido
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Solo si el boletín está montado (boletin_setup.sql): sin esta comprobación,
  -- la función entera fallaba y nadie podía eliminar su cuenta.
  IF to_regclass('public.suscriptores_boletin') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.suscriptores_boletin
             WHERE email = (SELECT lower(u.email) FROM auth.users u WHERE u.id = $1)' USING auth.uid();
  END IF;

  -- Borrar físicamente al usuario de auth.users
  -- Debido al ON DELETE CASCADE, esto purgará automáticamente:
  -- 1. Sus alertas en filtros_guardados, sus favoritos y sus notificaciones
  -- 2. Su perfil en perfiles
  -- 3. Sus incidencias.
  DELETE FROM auth.users WHERE id = auth.uid();
END;
$$;

-- Permisos
REVOKE EXECUTE ON FUNCTION public.delete_my_account() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;

-- Comprobación: 'a' es ON DELETE NO ACTION, 'n' SET NULL y 'c' CASCADE. Tiene
-- que salir 'c', y true en la segunda columna.
SELECT confdeltype, has_table_privilege('service_role', 'public.incidencias', 'DELETE') AS puede_borrar
FROM pg_constraint WHERE conname = 'incidencias_user_id_fkey';
