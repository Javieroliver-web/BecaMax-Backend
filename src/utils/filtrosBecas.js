// Plazos y filtros de becas, en un solo sitio para el buscador y las alertas.
//
// Los filtros llegan de fuera (la dirección de /api/becas o lo que un usuario
// guardó en su alerta): normalizarFiltros() los deja siempre en tipos que
// aplicarFiltros() entiende, y así un valor raro no puede tumbar la consulta
// ni el envío de las alertas de los demás.

const MAX_TEXTO = 200;
const CAMPOS_TEXTO = ['busqueda', 'tipo', 'region', 'area', 'plazo'];
const CAMPOS_NUMERO = ['importeMin', 'importeMax', 'edad', 'renta'];

// 'YYYY-MM-DD' de hoy en España. En Vercel el reloj va en UTC: entre las 00:00
// y las 02:00 de Madrid allí todavía es ayer.
function hoyEnEspana(ahora = new Date()) {
    // Por partes: no todos los sistemas escriben «en-CA» como AAAA-MM-DD.
    const partes = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ahora);
    const p = Object.fromEntries(partes.map(({ type, value }) => [type, value]));
    return `${p.year}-${p.month}-${p.day}`;
}

const diaUTC = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

// Días de calendario hasta el plazo: 0 es el último día, negativo es cerrada.
// Sin un plazo legible se trata como cerrada: nunca se enseña como abierta.
function diasRestantes(deadline, ahora = new Date()) {
    const fin = diaUTC(deadline);
    if (fin === null) return -Infinity;
    return Math.round((fin - diaUTC(hoyEnEspana(ahora))) / 86400000);
}

function urgencia(dias) {
    if (dias < 0) return 'cerrada';
    if (dias <= 7) return 'urgente';
    if (dias <= 30) return 'proximo';
    return 'disponible';
}

function normalizarFiltros(entrada) {
    const f = entrada && typeof entrada === 'object' && !Array.isArray(entrada) ? entrada : {};
    // ?busqueda=a&busqueda=b llega como lista: vale el primero.
    const uno = (v) => (Array.isArray(v) ? v[0] : v);
    const salida = {};
    for (const campo of CAMPOS_TEXTO) {
        const v = uno(f[campo]);
        salida[campo] = typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, MAX_TEXTO) : '';
    }
    for (const campo of CAMPOS_NUMERO) {
        const v = uno(f[campo]);
        const n = typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN;
        salida[campo] = Number.isFinite(n) ? n : null;
    }
    return salida;
}

// ¿Lo que se quiere guardar en una alerta es lo que manda la web? (dbProxy)
function filtrosGuardables(f) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return false;
    return Object.entries(f).every(([campo, v]) => {
        if (CAMPOS_TEXTO.includes(campo)) return typeof v === 'string' && v.length <= MAX_TEXTO;
        if (CAMPOS_NUMERO.includes(campo)) return v === null || (typeof v === 'number' && Number.isFinite(v));
        return false;
    });
}

// `filtros` tiene que venir de normalizarFiltros().
function aplicarFiltros(becas, filtros, ahora = new Date()) {
    const { busqueda, tipo, region, area, importeMin, importeMax, plazo, edad, renta } = filtros;
    const q = busqueda.toLowerCase();
    return becas.filter(b => {
        const u = urgencia(diasRestantes(b.deadline, ahora));

        if (tipo && b.tipo !== tipo) return false;
        if (region && b.region !== region && b.region !== 'Nacional') return false;
        if (area && b.area !== area && b.area !== 'Cualquier área') return false;
        if (importeMin !== null && b.importe && b.importe.max < importeMin) return false;
        if (importeMax !== null && b.importe && b.importe.min > importeMax) return false;
        // Solo excluye cuando la beca SI tiene un umbral conocido y el
        // usuario lo incumple -- si la beca no tiene edad_min/edad_max/
        // renta_max (la mayoria, son datos escasos), no se oculta por esto.
        if (edad !== null && b.edad_min != null && edad < Number(b.edad_min)) return false;
        if (edad !== null && b.edad_max != null && edad > Number(b.edad_max)) return false;
        if (renta !== null && b.renta_max != null && renta > Number(b.renta_max)) return false;

        if (plazo === 'urgente' && u !== 'urgente') return false;
        if (plazo === 'proximo' && u !== 'proximo') return false;
        if (plazo === 'disponible' && u !== 'disponible') return false;
        if (plazo === 'abiertas' && u === 'cerrada') return false;

        if (q) {
            const textos = [b.nombre, b.entidad, ...(Array.isArray(b.etiquetas) ? b.etiquetas : [])];
            return textos.some(t => String(t ?? '').toLowerCase().includes(q));
        }
        return true;
    });
}

module.exports = { hoyEnEspana, diasRestantes, urgencia, normalizarFiltros, filtrosGuardables, aplicarFiltros };
