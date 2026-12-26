const { serverError } = require('../utils/serverError');
const { createClient } = require('@supabase/supabase-js');
const { syncBdns } = require('../services/bdnsSync.service');
const { notifyDiscord } = require('../utils/discordAlert');
const { withTimeout } = require('../utils/withTimeout');

const initSupabaseAdmin = () =>
    createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false }
    });

// Sync incremental diaria: no hace falta repetir cada vez el barrido completo
// del año (eso es lo que hace el script manual `npm run bdns:sync`). Se miran
// dos semanas para recuperar lo de una caída (con 3 días, las becas de una
// pausa más larga se perdían); el guardado no duplica y son unos 20 segundos.
const DIAS_HACIA_ATRAS_CRON = 14;

const syncBdnsCron = async (req, res) => {
    try {
        const authHeader = req.headers.authorization;
        const cronSecret = process.env.CRON_SECRET;

        // Mismo criterio que el cron de alertas: sin distinción fiable entre
        // una petición de Vercel Cron y un curl anónimo por método HTTP, así
        // que el secreto se exige siempre, sin excepción.
        if (!cronSecret) {
            await notifyDiscord('Cron BDNS: CRON_SECRET no está configurado, la sincronización no se ejecuta');
            return res.status(500).json({ status: 'error', message: 'CRON_SECRET no está configurado.' });
        }
        if (!authHeader || authHeader !== `Bearer ${cronSecret}`) {
            return res.status(401).json({ status: 'error', message: 'Cron Secret inválido o ausente' });
        }

        const supabase = initSupabaseAdmin();
        // Supabase pausa la base si pasa una semana casi sin uso, y los días sin
        // becas nuevas syncBdns no la toca. Estas consultas ayudan a que no se
        // duerma y, si está parada, lo dicen hoy y no cuando alguien no pueda entrar.
        for (const tabla of ['becas', 'noticias', 'filtros_guardados', 'incidencias']) {
            const { error } = await withTimeout(supabase.from(tabla).select('id').limit(1), 10000, 'Supabase');
            if (error) throw new Error(`la base de datos no contesta (${tabla}): ${error.message}`);
        }

        const resultado = await syncBdns(DIAS_HACIA_ATRAS_CRON, supabase);

        // syncBdns no lanza si la base de datos rechaza una fila: lo cuenta.
        const { fallos, ok, errores, candidatas, sinDetalle } = resultado;
        if (fallos > 0 || (candidatas > 0 && sinDetalle > candidatas / 2)) {
            await notifyDiscord(`Cron BDNS: ${fallos} becas sin guardar y ${sinDetalle} de ${candidatas} convocatorias sin leer`, {
                error: errores[0]?.error,
                fields: { 'Guardadas': String(ok) },
            });
        }
        if (fallos > 0 && ok === 0) {
            return res.status(500).json({ status: 'error', message: 'No se ha podido guardar ninguna beca', ...resultado });
        }

        res.status(200).json({ status: 'success', message: 'Sincronización BDNS completada', ...resultado });
    } catch (error) {
        console.error('[Cron BDNS] Error:', error);
        await notifyDiscord('Cron BDNS: la sincronización diaria de becas ha fallado', { error });
        return serverError(res, error, 'bdns.syncBdnsCron');
    }
};

module.exports = { syncBdnsCron };
