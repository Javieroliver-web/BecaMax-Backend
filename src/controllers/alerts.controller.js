const { createClient } = require('@supabase/supabase-js');
const { notifyDiscord } = require('../utils/discordAlert');
const { crearCorreo } = require('../services/boletin/correo');
const { hoyEnEspana, diasRestantes, normalizarFiltros, aplicarFiltros } = require('../utils/filtrosBecas');

const TABLA_AVISOS = 'alertas_avisos';   // supabase/alertas_avisos_setup.sql
const MAX_BECAS_POR_CORREO = 8;          // las que no quepan salen al día siguiente
const PAUSA_MS = 600;                    // Resend admite unas 2 peticiones por segundo

// Tiene que ser de un dominio VERIFICADO en Resend. Mientras no haya uno,
// Resend rechaza cada envío y el cron lo avisa a Discord.
const REMITENTE_POR_DEFECTO = 'BecaMax Alertas <alertas@becamax.es>';

const initSupabaseAdmin = () => {
    return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false }
    });
};

// Los datos de becas pueden venir del scraping de BDNS (fuente semi-externa);
// se interpolan en el HTML de un email real, así que se escapan igual que ya
// se hace en el frontend para los mismos campos.
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeUrl(url) {
    if (!url || typeof url !== 'string') return '#';
    try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return escapeHtml(url);
    } catch (e) { /* URL inválida */ }
    return '#';
}

function buildEmailHTML(alerta, becasMatch) {
    const frontendUrl = process.env.FRONTEND_URL || 'https://becamax.vercel.app';

    const urgencyBadge = (dias) => {
        if (dias <= 7)  return `<span style="background:#ef4444;color:#fff;padding:3px 8px;border-radius:4px;font-size:11px;font-weight:700;">${dias === 0 ? 'Último día' : `${dias}d restantes`}</span>`;
        if (dias <= 30) return `<span style="background:#f59e0b;color:#fff;padding:3px 8px;border-radius:4px;font-size:11px;font-weight:700;">${dias}d restantes</span>`;
        return `<span style="background:#10b981;color:#fff;padding:3px 8px;border-radius:4px;font-size:11px;font-weight:700;">${dias}d restantes</span>`;
    };

    const becaCards = becasMatch.map(b => {
        const dias = diasRestantes(b.deadline);
        const importeStr = b.importe
            ? (b.importe.min === b.importe.max
                ? `${b.importe.max.toLocaleString('es-ES')} \u20ac`
                : `${b.importe.min.toLocaleString('es-ES')} \u2013 ${b.importe.max.toLocaleString('es-ES')} \u20ac`)
            : 'Consultar';
        const fechaStr = new Date(b.deadline).toLocaleDateString('es-ES', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });

        return `
        <div style="background:#1a1a2e;border:1px solid #2d2d4e;border-radius:12px;padding:20px;margin-bottom:16px;">
          <table width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:top;">
              <div style="font-size:13px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px;">${escapeHtml(b.tipo || 'Beca')}</div>
              <div style="font-size:17px;font-weight:700;color:#f9fafb;line-height:1.3;">${escapeHtml(b.nombre)}</div>
              <div style="font-size:13px;color:#9ca3af;margin-top:3px;">${escapeHtml(b.entidad)}</div>
            </td>
            <td style="vertical-align:top;text-align:right;white-space:nowrap;padding-left:12px;">${urgencyBadge(dias)}</td>
          </tr></table>
          <p style="font-size:13px;color:#9ca3af;line-height:1.6;margin:12px 0 14px;">${b.descripcion ? escapeHtml(b.descripcion.substring(0, 180)) + '\u2026' : ''}</p>
          <table cellpadding="0" cellspacing="0" style="margin-bottom:16px;"><tr>
            <td style="padding-right:24px;">
              <div style="font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:0.5px;">Importe</div>
              <div style="font-size:16px;font-weight:700;color:#10b981;">${importeStr}</div>
            </td>
            <td>
              <div style="font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:0.5px;">Plazo</div>
              <div style="font-size:14px;font-weight:600;color:#f9fafb;">${fechaStr}</div>
            </td>
          </tr></table>
          <a href="${safeUrl(b.url)}" style="display:inline-block;background:linear-gradient(135deg,#10b981,#059669);color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:700;">Ver beca oficial \u2197</a>
        </div>`;
    }).join('');

    return `<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>BecaMax \u2013 Nuevas oportunidades para ti</title></head>
<body style="margin:0;padding:0;background:#0f0f1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#0f0f1a;padding:40px 20px;">
<tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

  <!-- HEADER -->
  <tr><td style="background:linear-gradient(135deg,#1a1a2e 0%,#16213e 100%);border-radius:16px 16px 0 0;padding:28px 32px;border-bottom:2px solid #10b981;">
    <table cellpadding="0" cellspacing="0"><tr>
      <td style="background:linear-gradient(135deg,#10b981,#059669);width:44px;height:44px;border-radius:10px;text-align:center;vertical-align:middle;">
        <span style="font-size:20px;font-weight:800;color:#fff;line-height:44px;">B</span>
      </td>
      <td style="padding-left:12px;vertical-align:middle;">
        <div style="font-size:22px;font-weight:800;color:#f9fafb;letter-spacing:-0.5px;">Beca<span style="color:#10b981;">Max</span></div>
        <div style="font-size:12px;color:#6b7280;margin-top:1px;">Tu gestor de becas</div>
      </td>
    </tr></table>
  </td></tr>

  <!-- HERO -->
  <tr><td style="background:#12122a;padding:32px;text-align:center;border-left:1px solid #1e1e3a;border-right:1px solid #1e1e3a;">
    <div style="font-size:40px;margin-bottom:12px;">\uD83C\uDFAF</div>
    <h1 style="margin:0 0 8px;font-size:24px;font-weight:800;color:#f9fafb;">Tienes ${becasMatch.length} beca${becasMatch.length !== 1 ? 's' : ''} nueva${becasMatch.length !== 1 ? 's' : ''}</h1>
    <p style="margin:0;font-size:15px;color:#9ca3af;line-height:1.6;">Coincidencias para tu alerta <strong style="color:#10b981;">"${escapeHtml(alerta.nombre)}"</strong></p>
  </td></tr>

  <!-- BECAS -->
  <tr><td style="background:#0f0f1a;padding:24px 32px;border-left:1px solid #1e1e3a;border-right:1px solid #1e1e3a;">
    ${becaCards}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px;"><tr><td align="center">
      <a href="${frontendUrl}/" style="display:inline-block;background:#10b981;color:#fff;text-decoration:none;padding:14px 32px;border-radius:10px;font-size:15px;font-weight:700;">Ir a BecaMax \u2192</a>
    </td></tr></table>
  </td></tr>

  <!-- FOOTER -->
  <tr><td style="background:#0a0a1a;border-radius:0 0 16px 16px;padding:24px 32px;text-align:center;border:1px solid #1e1e3a;border-top:1px solid #10b981;">
    <p style="margin:0 0 8px;font-size:12px;color:#4b5563;">Recibes este email porque tienes alertas activas en BecaMax.</p>
    <p style="margin:0;font-size:12px;color:#4b5563;">Para dejar de recibirlos, <a href="${frontendUrl}/" style="color:#10b981;text-decoration:underline;">entra en BecaMax y desact\u00edvala desde tu panel</a>.</p>
    <div style="margin-top:16px;padding-top:16px;border-top:1px solid #1e1e3a;font-size:11px;color:#374151;">&copy; 2026 BecaMax &middot; Informaci\u00f3n orientativa, verifica siempre en la fuente oficial.</div>
  </td></tr>

</table>
</td></tr>
</table>
</body></html>`;
}

// ------------------------------------------------------------ envío

const plural = (n, uno, varios) => (n === 1 ? uno : varios);

function comprobar({ data, error }, que) {
    if (error) throw new Error(`${que}: ${error.message}`);
    return data;
}

// Nueva para esta persona: publicada en BecaMax después de crear la alerta
// (las que ya estaban las vio en el buscador al guardarla).
function esNueva(beca, alerta) {
    if (!beca.created_at || !alerta.created_at) return true;
    return new Date(beca.created_at) > new Date(alerta.created_at);
}

// Devuelve true si ha salido un correo. Lanza si algo falla.
async function procesarAlerta(alerta, { supabase, correo, becas, emailDe, envios, ahora }) {
    let candidatas = aplicarFiltros(becas, normalizarFiltros(alerta.filtros), ahora)
        .filter(b => diasRestantes(b.deadline, ahora) >= 0 && esNueva(b, alerta));
    if (candidatas.length === 0) return false;

    const yaAvisadas = new Set(comprobar(await supabase.from(TABLA_AVISOS).select('beca_id')
        .eq('user_id', alerta.user_id).in('beca_id', candidatas.map(b => b.id)), 'leer avisos anteriores')
        .map(f => String(f.beca_id)));
    candidatas = candidatas.filter(b => !yaAvisadas.has(String(b.id)))
        .sort((a, b) => diasRestantes(a.deadline, ahora) - diasRestantes(b.deadline, ahora))
        .slice(0, MAX_BECAS_POR_CORREO);
    if (candidatas.length === 0) return false;

    const destEmail = await emailDe(alerta.user_id);

    // Se reserva ANTES de enviar: si el cron se dispara dos veces a la vez, la
    // segunda no consigue la fila y no repite el correo.
    const reservadas = new Set(comprobar(await supabase.from(TABLA_AVISOS)
        .upsert(candidatas.map(b => ({ user_id: alerta.user_id, beca_id: b.id })), { onConflict: 'user_id,beca_id', ignoreDuplicates: true })
        .select('beca_id'), 'reservar avisos').map(f => String(f.beca_id)));
    const nuevas = candidatas.filter(b => reservadas.has(String(b.id)));
    if (nuevas.length === 0) return false;

    // Entre un correo y el siguiente. No hace falta antes del primero.
    if (envios.hechos++ > 0) await new Promise(r => setTimeout(r, PAUSA_MS));

    const n = nuevas.length;
    const nombre = String(alerta.nombre || 'Mi alerta').replace(/\s+/g, ' ').slice(0, 100);
    try {
        await correo.enviar({
            to: destEmail,
            subject: `\uD83C\uDFAF ${n} ${plural(n, 'beca nueva', 'becas nuevas')} para tu alerta "${nombre}"`,
            html: buildEmailHTML({ ...alerta, nombre }, nuevas)
        });
    } catch (err) {
        // No ha salido: se suelta la reserva para reintentarlo mañana.
        const { error } = await supabase.from(TABLA_AVISOS).delete()
            .eq('user_id', alerta.user_id).in('beca_id', nuevas.map(b => b.id));
        if (error) console.error('[Cron] No se pudo soltar la reserva de la alerta', alerta.id, error.message);
        throw err;
    }

    // La notificación de la web, solo si el correo ha salido. Si falla no se
    // reintenta: repetiría el correo.
    const { error } = await supabase.from('notificaciones').insert({
        user_id: alerta.user_id,
        titulo: `Nuevas becas: ${nombre}`,
        texto: `${plural(n, 'Se ha encontrado 1 beca nueva', `Se han encontrado ${n} becas nuevas`)} para ti.`,
        url_destino: 'dashboard.html'
    });
    if (error) console.error('[Cron] Correo enviado pero sin notificación en la web, alerta', alerta.id, error.message);
    return true;
}

async function enviarAlertas(supabase, correo, { ahora = new Date() } = {}) {
    const resumen = { emailsEnviados: 0, fallidos: 0, errores: [] };

    // Si la base de datos no responde, se para aquí: la lista de reserva no
    // tiene becas nuevas que anunciar.
    const becas = comprobar(await supabase.from('becas').select('*').gte('deadline', hoyEnEspana(ahora)), 'leer becas');
    if (becas.length === 0) return resumen;
    const alertas = comprobar(await supabase.from('filtros_guardados').select('*').eq('activo', true), 'leer alertas');
    if (alertas.length === 0) return resumen;

    const { error: sinTabla } = await supabase.from(TABLA_AVISOS).select('beca_id').limit(1);
    if (sinTabla) throw new Error(`leer ${TABLA_AVISOS} (¿falta ejecutar supabase/alertas_avisos_setup.sql?): ${sinTabla.message}`);

    const envios = { hechos: 0 };
    const emails = new Map();
    const emailDe = async (id) => {
        if (!emails.has(id)) {
            const { data, error } = await supabase.auth.admin.getUserById(id);
            if (error || !data?.user?.email) throw new Error(`usuario sin correo: ${error?.message || 'no tiene'}`);
            emails.set(id, data.user.email);
        }
        return emails.get(id);
    };

    for (const alerta of alertas) {
        // Todo dentro del try: una alerta estropeada no para las de los demás.
        try {
            if (await procesarAlerta(alerta, { supabase, correo, becas, emailDe, envios, ahora })) resumen.emailsEnviados++;
        } catch (err) {
            // Sin el correo de la persona: ni en los registros ni en Discord.
            console.error('[Cron] Fallo en la alerta', alerta.id, err.message);
            resumen.fallidos++;
            resumen.errores.push({ alerta: alerta.id, error: err.message });
        }
    }
    return resumen;
}

const sendAlertsCron = async (req, res) => {
    try {
        const authHeader = req.headers.authorization;
        const cronSecret = process.env.CRON_SECRET;

        // IMPORTANTE: no existe forma de distinguir criptográficamente una
        // petición de Vercel Cron de un curl anónimo por el método HTTP; un
        // bypass basado en "si es GET, no pido secreto" deja el endpoint
        // abierto a cualquiera (dispara emails reales y filtra el email de
        // cada usuario con alertas activas en la respuesta). Vercel adjunta
        // automáticamente `Authorization: Bearer $CRON_SECRET` a sus propias
        // invocaciones de Cron Jobs cuando esa variable de entorno existe en
        // el proyecto, así que exigimos el secreto siempre, sin excepción
        // por método. Sin CRON_SECRET configurado, fallamos cerrado.
        if (!cronSecret) {
            await notifyDiscord('Cron de alertas: CRON_SECRET no está configurado, no se envían alertas');
            return res.status(500).json({ status: 'error', message: 'CRON_SECRET no está configurado.' });
        }
        if (!authHeader || authHeader !== `Bearer ${cronSecret}`) {
            return res.status(401).json({ status: 'error', message: 'Cron Secret inválido o ausente' });
        }

        const correo = crearCorreo(process.env, process.env.ALERTAS_FROM || REMITENTE_POR_DEFECTO);
        if (!correo) {
            // Apagadas a propósito hasta tener un dominio verificado, como el boletín: no es un fallo.
            return res.status(200).json({ status: 'success', message: 'Alertas apagadas (falta RESEND_API_KEY).' });
        }
        const supabase = initSupabaseAdmin();
        const resumen = await enviarAlertas(supabase, correo);

        // Lo que no ha salido se avisa y se apunta en el registro del panel,
        // con el recuento y los errores (sin las direcciones de los usuarios).
        if (resumen.fallidos > 0) {
            const distintos = [...new Set(resumen.errores.map(e => e.error))];
            const titulo = `Cron de alertas: ${resumen.fallidos} de ${resumen.fallidos + resumen.emailsEnviados} no se han podido enviar`;
            await notifyDiscord(titulo, { error: distintos[0], fields: { 'Errores distintos': distintos.join('\n') } });
            const { error } = await supabase.from('system_logs')
                .insert([{ action: 'ALERTAS_FALLIDAS', details: `${titulo}. ${distintos.join(' | ')}`.slice(0, 1000) }]);
            if (error) console.error('[Cron] No se pudo apuntar el fallo en system_logs:', error.message);
        }

        res.status(200).json({ status: resumen.fallidos ? 'con_errores' : 'success', message: 'Cron finalizado', ...resumen });

    } catch (error) {
        console.error('[Cron] Error total:', error);
        await notifyDiscord('Cron de alertas: ha fallado entero, no se ha enviado ninguna alerta', { error });
        res.status(500).json({ status: 'error', message: 'Error interno del servidor' });
    }
};

module.exports = { sendAlertsCron };
