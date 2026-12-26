const crypto = require('node:crypto');
const rateLimit = require('express-rate-limit');

// ============================================================
//  RATE LIMITING
// ============================================================
// express-rate-limit por sí solo usa un almacén en memoria (MemoryStore)
// que NO persiste entre invocaciones de funciones serverless de Vercel:
// cada invocación puede recaer en una instancia distinta o en un cold
// start con su propio contador, así que en producción real no limita casi
// nada frente a tráfico concurrente/distribuido.
//
// Si están configuradas las credenciales de Upstash Redis (gratis en
// upstash.com), se usa como almacén compartido real entre invocaciones
// (recomendado oficialmente por Vercel para este caso). Si no lo están,
// se cae automáticamente al limiter en memoria de siempre, para que la
// app siga funcionando sin esa pieza de infraestructura.

// Dos cuentas por petición, cada 15 minutos:
//   - `max` por visitante: su IP y quién dice ser (su navegador o, al entrar,
//     el correo que escribe).
//   - `maxPorIp` para la IP entera, cambie lo que cambie.
//
// Con una sola cuenta por IP, un instituto o una operadora móvil gastaban el
// límite entre todos. Y desde que la web llama a la API por su propio dominio,
// puede que Vercel nos dé su IP en vez de la del visitante (su documentación no
// lo aclara de un proyecto a otro): entonces serían todos los usuarios a la vez.

const resumen = (v) => crypto.createHash('sha256').update(String(v || '')).digest('base64url').slice(0, 22);
const porNavegador = (req) => resumen(req.headers['user-agent']);
// Contra una misma cuenta no vale cambiar de navegador ni de mayúsculas.
const porCorreo = (req) => (typeof req.body?.email === 'string' && req.body.email.trim()
    ? resumen(req.body.email.trim().toLowerCase()) : porNavegador(req));

/**
 * Crea un limitador. `prefix` separa los contadores en Redis: cada limitador
 * lleva los suyos.
 */
function buildLimiter({ max, maxPorIp, quien = porNavegador, prefix, message }) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    const ip = (req) => req.ip || 'anon';
    const visitante = (req) => `${ip(req)}|${quien(req)}`;

    if (!url || !token) {
        console.warn(`[RateLimit:${prefix}] UPSTASH_REDIS_REST_URL/TOKEN no configuradas: usando limiter en memoria (no persiste entre invocaciones serverless).`);
        const enMemoria = (tope, keyGenerator) => rateLimit({
            windowMs: 15 * 60 * 1000, max: tope, keyGenerator, message: { status: 'error', message }
        });
        return [
            (req, res, next) => { res.setHeader('X-RateLimit-Backend', 'memory'); next(); },
            enMemoria(maxPorIp, ip),
            enMemoria(max, visitante)
        ];
    }

    const { Ratelimit } = require('@upstash/ratelimit');
    const { Redis } = require('@upstash/redis');

    const redis = new Redis({ url, token });
    const enRedis = (tope, prefijo) => new Ratelimit({
        redis, limiter: Ratelimit.slidingWindow(tope, '15 m'), analytics: false, prefix: prefijo
    });
    const limiteVisitante = enRedis(max, prefix);
    const limiteIp = enRedis(maxPorIp, `${prefix}-ip`);

    return async (req, res, next) => {
        try {
            const [{ success, limit, remaining }, deLaIp] = await Promise.all([
                limiteVisitante.limit(visitante(req)), limiteIp.limit(ip(req))
            ]);
            res.setHeader('X-RateLimit-Backend', 'upstash');
            res.setHeader('X-RateLimit-Limit', limit);
            res.setHeader('X-RateLimit-Remaining', remaining);
            if (!success || !deLaIp.success) {
                return res.status(429).json({ status: 'error', message });
            }
            next();
        } catch (err) {
            // Si Upstash falla (caída puntual, red, etc.), no tumbamos la API
            // entera por un problema del limiter: dejamos pasar la petición.
            console.error(`[RateLimit:${prefix}] Error consultando Upstash, dejando pasar la petición:`, err.message);
            next();
        }
    };
}

// Límite general de toda la API.
const globalLimiter = buildLimiter({
    max: 300,
    maxPorIp: 3000,
    prefix: 'becamax-ratelimit',
    message: 'Demasiadas peticiones desde esta IP. Inténtalo más tarde.'
});

// Límite estricto para login, registro, reenvío de confirmación y
// recuperación de contraseña. Con solo el general (300 cada 15 min) cabían
// cientos de intentos de contraseña o de correos de reseteo contra una misma
// cuenta. hCaptcha y los límites propios de Supabase Auth ayudan, pero esta
// capa corta el abuso antes de gastar cuota de Supabase y de Resend.
const authLimiter = buildLimiter({
    max: 20,
    maxPorIp: 200,
    quien: porCorreo,
    prefix: 'becamax-ratelimit-auth',
    message: 'Demasiados intentos. Espera unos minutos antes de volver a probar.'
});

// Boletín: el alta manda un correo a la dirección que se escriba. 5 cada
// 15 min bastan para una persona real y frenan usarlo para mandar
// correos a direcciones ajenas.
const boletinLimiter = buildLimiter({
    max: 5,
    maxPorIp: 30,
    prefix: 'becamax-ratelimit-boletin',
    message: 'Demasiadas peticiones. Espera unos minutos antes de volver a probar.'
});

module.exports = { globalLimiter, authLimiter, boletinLimiter };
