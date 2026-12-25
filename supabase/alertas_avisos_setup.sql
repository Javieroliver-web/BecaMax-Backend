-- ============================================================
--  ALERTAS: QUÉ BECAS SE HAN AVISADO YA A CADA PERSONA
--
--  ⚠ Ejecutar en el SQL Editor de Supabase ANTES de publicar el backend que
--  la usa. Si no está, el cron de alertas no envía nada y avisa a Discord
--  («¿falta ejecutar supabase/alertas_avisos_setup.sql?»). No se cae nada más.
--
--  Sin esta tabla, el cron mandaba cada día las mismas becas como «nuevas».
--  La fila se guarda justo ANTES de enviar el correo y se borra si el envío
--  falla: así dos ejecuciones a la vez no repiten, y lo que no salió se
--  reintenta al día siguiente. Se puede ejecutar más de una vez.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.alertas_avisos (
  user_id   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  beca_id   INTEGER NOT NULL REFERENCES public.becas(id) ON DELETE CASCADE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Por persona, no por alerta: si dos alertas suyas encajan con la misma
  -- beca, le llega una sola vez.
  PRIMARY KEY (user_id, beca_id)
);

CREATE INDEX IF NOT EXISTS idx_alertas_avisos_beca ON public.alertas_avisos (beca_id);

ALTER TABLE public.alertas_avisos ENABLE ROW LEVEL SECURITY;
-- Sin políticas: solo el backend (service_role) la toca.
REVOKE ALL ON public.alertas_avisos FROM anon, authenticated;

-- En este proyecto las tablas nuevas NO dan permisos al service_role.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.alertas_avisos TO service_role;

-- Comprobación: las dos deben devolver true.
SELECT has_table_privilege('service_role', 'public.alertas_avisos', 'INSERT') AS puede_insertar,
       has_table_privilege('service_role', 'public.alertas_avisos', 'DELETE') AS puede_borrar;
