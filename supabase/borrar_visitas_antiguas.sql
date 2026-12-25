-- ============================================================
--  Borrar las visitas antiguas de system_logs (25/12/2026)
--
--  Ejecutar UNA vez en el SQL Editor de Supabase, cuando convenga: no depende
--  del backend. Hasta el 19/10/2026 la web guardaba aquí cada visita con IP,
--  ciudad y dispositivo. Ya nadie las escribe. El resto del registro
--  (bloqueos, noticias, cuentas borradas) no se toca.
-- ============================================================

-- Primero mira cuántas son y de cuándo:
SELECT count(*) AS visitas, min(created_at) AS primera, max(created_at) AS ultima
FROM public.system_logs WHERE action = 'SITE_VISIT';

DELETE FROM public.system_logs WHERE action = 'SITE_VISIT';
