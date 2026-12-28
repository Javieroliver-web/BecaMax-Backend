const { serverError } = require('../utils/serverError');
const supabase = require('../config/supabase');
const BECAS_ESTATICAS = require('../data/becas');
const { avisarCadaTanto } = require('../utils/discordAlert');
const { diasRestantes, normalizarFiltros, aplicarFiltros } = require('../utils/filtrosBecas');

const HORAS_ENTRE_AVISOS = 12;

// Todas las becas, o la lista de reserva (20 de ejemplo, con plazos de 2026) si
// la base de datos no responde o está vacía. La web sigue en pie, pero el
// equipo tiene que enterarse: hasta diciembre de 2026 solo se veía en los logs.
async function cargarBecas() {
    const { data, error } = await supabase.from('becas').select('*');
    if (!error && data && data.length > 0) return { becas: data, fuente: 'supabase' };

    console.warn('Supabase sin datos de becas, usando fallback estático:', error?.message);
    await avisarCadaTanto('becas-lista-de-reserva', HORAS_ENTRE_AVISOS * 60,
        'La web está enseñando la lista de reserva: la base de datos no da becas', {
            error: error?.message || 'La tabla becas está vacía.',
            fields: { 'Qué mirar': 'En el panel de Supabase, si el proyecto está en pausa. Tampoco funcionan el inicio de sesión, los favoritos ni las alertas.' },
        });
    return { becas: BECAS_ESTATICAS, fuente: 'estatico' };
}

// ============================================================
//  GET /api/becas
//  Query params:
//    - tipo, region, area, plazo  → strings (filtros exactos)
//    - busqueda                   → string (búsqueda libre)
//    - importeMin, importeMax     → números
//    - orden                      → 'deadline' | 'importe_desc' | 'importe_asc' | 'nombre'
//    - page, limit                → paginación (default: 1, 50)
// ============================================================

function aplicarOrden(becas, orden) {
    // Las abiertas siempre delante: si no, al pasar del límite de la página las
    // cerradas más viejas dejaban fuera a las que se pueden pedir.
    const dias = new Map(becas.map(b => [b, diasRestantes(b.deadline)]));
    return [...becas].sort((a, b) => {
        const cerradaA = dias.get(a) < 0;
        const cerradaB = dias.get(b) < 0;
        if (cerradaA !== cerradaB) return cerradaA ? 1 : -1;
        switch (orden) {
            case 'importe_desc': return (b.importe?.max ?? 0) - (a.importe?.max ?? 0);
            case 'importe_asc':  return (a.importe?.min ?? 0) - (b.importe?.min ?? 0);
            case 'nombre':       return a.nombre.localeCompare(b.nombre, 'es');
            case 'deadline':
            // Entre las cerradas, primero la que cerró hace menos.
            default:             return (new Date(a.deadline) - new Date(b.deadline)) * (cerradaA ? -1 : 1);
        }
    });
}

const getBecas = async (req, res) => {
    try {
        // 1. Parsear parámetros de query
        const filtros = normalizarFiltros(req.query);
        const { orden = 'deadline', page = 1, limit = 50 } = req.query;
        // `|| 1` / `|| 50`: con ?page=abc parseInt da NaN, y Math.max(1, NaN)
        // también es NaN -- la respuesta salía vacía en vez de usar el defecto.
        const pageNum    = Math.max(1, parseInt(page) || 1);
        const limitNum   = Math.min(100, Math.max(1, parseInt(limit) || 50));

        // 2. Intentar cargar desde Supabase; fallback a datos estáticos
        const { becas: todasLasBecas, fuente } = await cargarBecas();

        // 3. Aplicar filtros
        const filtradas = aplicarFiltros(todasLasBecas, filtros);

        // 4. Aplicar ordenación
        const ordenadas = aplicarOrden(filtradas, orden);

        // 5. Paginación
        const total  = ordenadas.length;
        const offset = (pageNum - 1) * limitNum;
        const pagina = ordenadas.slice(offset, offset + limitNum);

        // 6. Respuesta
        res.json({
            status: 'success',
            data: pagina,
            meta: {
                total,
                page:  pageNum,
                limit: limitNum,
                pages: Math.ceil(total / limitNum),
                fuente
            }
        });

    } catch (error) {
        console.error('Error en getBecas:', error);
        // Sin `details`: el texto interno del error se queda en el log.
        res.status(500).json({
            status: 'error',
            message: 'Error interno del servidor'
        });
    }
};

// GET /api/becas/:id — Obtener una beca por ID
const getBecaById = async (req, res) => {
    try {
        const { id } = req.params;

        const { becas, fuente } = await cargarBecas();

        // Buscar por id numérico o UUID
        const beca = becas.find(b => String(b.id) === String(id));

        if (!beca && fuente === 'estatico') {
            // Puede existir en la base de datos que ahora no responde.
            return res.status(503).json({ status: 'error', message: 'Ahora mismo no podemos consultar esta beca. Prueba dentro de un rato.' });
        }
        if (!beca) {
            return res.status(404).json({ status: 'error', message: 'Beca no encontrada' });
        }

        res.json({ status: 'success', data: beca, meta: { fuente } });

    } catch (error) {
        console.error('Error en getBecaById:', error);
        return serverError(res, error, 'becas.getBecaById');
    }
};

module.exports = { getBecas, getBecaById };
