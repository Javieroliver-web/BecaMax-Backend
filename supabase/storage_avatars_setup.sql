-- ============================================================
--  SUPABASE SQL: Storage para Avatares
--
--  ⚠ Volver a ejecutar en el SQL Editor de Supabase (25/12/2026). Las reglas
--  anteriores se llamaban «their own avatars» pero solo miraban que hubiera
--  sesión: cualquier usuario podía cambiar o borrar la foto de otro. No
--  depende del backend: se puede ejecutar antes o después de publicarlo, y
--  más de una vez.
-- ============================================================

-- 1. Bucket público "avatars", solo fotos y de 2 MB como mucho (la web las
--    reduce a 512 px antes de subirlas). Las que ya están no se tocan.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('avatars', 'avatars', true, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
  SET file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. Permitir que cualquiera lea los avatares (SELECT)
DROP POLICY IF EXISTS "Avatar images are publicly accessible." ON storage.objects;
CREATE POLICY "Avatar images are publicly accessible."
ON storage.objects FOR SELECT
USING ( bucket_id = 'avatars' );

-- 3 a 5. Subir, cambiar y borrar: solo dentro de la carpeta propia. La web
--        guarda cada foto en «<id del usuario>/<archivo>» (js/perfil.js).
--        Las dos primeras solo existen en producción (vistas el 26/12/2026) y
--        dejaban subir y cambiar fotos en la carpeta de cualquiera.
DROP POLICY IF EXISTS "Permitir subir avatares" ON storage.objects;
DROP POLICY IF EXISTS "Permitir actualizar avatares" ON storage.objects;
DROP POLICY IF EXISTS "Users can upload their own avatars." ON storage.objects;
CREATE POLICY "Users can upload their own avatars."
ON storage.objects FOR INSERT TO authenticated
WITH CHECK ( bucket_id = 'avatars' AND (storage.foldername(name))[1] = (select auth.uid())::text );

DROP POLICY IF EXISTS "Users can update their own avatars." ON storage.objects;
CREATE POLICY "Users can update their own avatars."
ON storage.objects FOR UPDATE TO authenticated
USING ( bucket_id = 'avatars' AND (storage.foldername(name))[1] = (select auth.uid())::text )
WITH CHECK ( bucket_id = 'avatars' AND (storage.foldername(name))[1] = (select auth.uid())::text );

DROP POLICY IF EXISTS "Users can delete their own avatars." ON storage.objects;
CREATE POLICY "Users can delete their own avatars."
ON storage.objects FOR DELETE TO authenticated
USING ( bucket_id = 'avatars' AND (storage.foldername(name))[1] = (select auth.uid())::text );

-- Comprobación: solo tienen que salir las CUATRO políticas de arriba. Si hay
-- otra sobre "avatars" con otro nombre, sigue dejando pasar: bórrala con
-- DROP POLICY "su nombre" ON storage.objects;
SELECT policyname, cmd, qual, with_check FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects';
