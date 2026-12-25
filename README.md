# BecaMax · API

API de [BecaMax](https://becamax.vercel.app): becas, cuentas, alertas, boletín, difusión en redes y sincronización con la BDNS. Express 5 en Vercel, con los datos en Supabase. La web está en el repositorio `BecaMax-Frontend`.

## Arrancar en local

```bash
npm ci
npm run dev        # http://localhost:3000
npm test           # node --test, sin red ni base de datos: usa servidores falsos
```

Necesita un `.env` en la raíz (no se sube). Con la web en `npx serve -l 5500`, pon `FRONTEND_URL=http://localhost:5500`.

## Variables de entorno

| Variable | Para qué |
|---|---|
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Proyecto de Supabase y clave pública. |
| `SUPABASE_SERVICE_KEY` | Clave de servicio. **Secreta:** se salta la RLS. |
| `FRONTEND_URL` | Dirección de la web (CORS y enlaces de los correos). Por defecto, la de producción. |
| `BACKEND_URL` | Dirección de esta API (vuelta de Google y enlaces del boletín). Opcional. |
| `CRON_SECRET` | Lo manda Vercel en cada cron. Sin él, los crons no hacen nada. **Secreto.** |
| `DISCORD_WEBHOOK_URL` | Canal donde se avisan los fallos. **Secreto.** Sin él, solo quedan en los logs. |
| `RESEND_API_KEY` | Envío de correos. **Secreta.** |
| `ALERTAS_FROM` | Remitente de las alertas. Tiene que ser de un dominio verificado en Resend. |
| `BOLETIN_FROM` | Remitente del boletín. Sin ella, el boletín está apagado. |
| `HCAPTCHA_SECRET` | Captcha del alta en el boletín. Opcional. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Límite de peticiones compartido entre instancias. Sin ellas, en memoria. |

Las de la difusión en Telegram y Bluesky están en [DIFUSION.md](DIFUSION.md).

## Tareas programadas (`vercel.json`, hora UTC)

| Cuándo | Ruta | Qué hace |
|---|---|---|
| Todos los días, 6:00 | `/api/bdns/process_cron` | Trae las becas de la BDNS de los últimos 14 días. |
| Todos los días, 7:00 | `/api/alerts/process_cron` | Manda a cada persona las becas nuevas de sus alertas. |
| Todos los días, 8:00 | `/api/difusion/process_cron` | Publica las becas nuevas en redes (apagado por defecto). |
| Lunes, 9:00 | `/api/boletin/process_cron` | Boletín semanal (apagado sin `BOLETIN_FROM`). |

## Base de datos

Todavía no hay migraciones: son archivos SQL sueltos en `supabase/`, que se pegan en el SQL Editor. Para una base **nueva**, este es el orden:

1. `master_repair`, `setup`, `admin_setup`
2. `seed_becas`, `becas_bdns_migration`, `filtros_recomendacion_setup`
3. `favoritos_setup`, `notificaciones_setup`, `noticias_setup`, `eventos_embudo_setup`, `consentimientos_cookies_setup`
4. `perfiles_privilege_guard`, `admin_repair`, `grant_permissions`, `incidencias_limits`, `perfiles_sin_escalada_y_rendimiento`
5. `difusion_setup`, `boletin_setup`, `storage_avatars_setup`, `delete_account_setup`, `alertas_avisos_setup`

`fix_rls` y `avatars_setup` ya están dentro de `master_repair`. **En producción no vuelvas a ejecutar `seed_becas`:** vacía la tabla de becas.

El siguiente paso es sacar el esquema real con `supabase db dump` y dejarlo como única migración inicial.
