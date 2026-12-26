// ============================================================
//  SERVICIO COMPARTIDO: sincronización de becas contra la BDNS
//  Usado tanto por el script manual (src/scripts/bdns_sync.js,
//  `npm run bdns:sync`) como por el cron automático
//  (src/controllers/bdns.controller.js).
// ============================================================

const BDNS_BASE = 'https://www.infosubvenciones.es/bdnstrans/api';
const KEYWORD = 'beca';
const PAGE_SIZE = 100;
const MAX_PAGINAS_BUSQUEDA = 30; // salvaguarda: no pedir páginas indefinidamente
const RETRASO_MS = 300;          // pausa entre peticiones para no abusar del API público
const ESPERA_MAX_MS = 15000;     // si la BDNS no contesta, no quedarse colgado

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function quitarAcentos(s) {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
}

function formatFecha(d) {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getFullYear()}`;
}

// La BDNS publica los titulos como el encabezado legal de la resolucion
// (BOE): todo en mayusculas, a veces con saltos de linea y espacios dobles
// incrustados. Usarlo tal cual como "nombre" de la beca queda roto en las
// tarjetas y desentona con el resto del catalogo (ej. "Beca 6000"). Se
// colapsa el espaciado y se pasa a capitalizacion normal cuando el texto es
// predominantemente en mayusculas.
const ENLACES = /(?<=\s)(A|Al|Con|De|Del|E|El|En|Entre|La|Las|Los|O|Para|Por|Sin|Sobre|Un|Una|Y)(?=\s)/g;

// …menos el artículo que es parte del nombre de un municipio andaluz.
const PUEBLOS = /\b(?:el|la|los|las)(?= (?:Algaba|Barrios|Cabezas|Campana|Carlota|Carolina|Carpio|Coronil|Cuervo|Ejido|Gabias|Guardia|Línea|Luisiana|Palacios|Palma del|Pedroso|Puebla de|Puerto de Santa|Rambla|Rinconada|Roda|Rubio|Saucejo|Villares|Viso del|Zubia)\b)/g;

function limpiarTexto(texto, esNombre = false) {
  let limpio = (texto || '').replace(/\s+/g, ' ').trim();
  if (!limpio) return limpio;

  // Los titulos de resolucion de la BDNS suelen seguir el patron
  // "Resolución de/del X por la que se convoca(n)/aprueba(n)/concede(n) Y"
  // -- Y suele ser un nombre bastante mas corto y legible que el titulo
  // legal completo (ej. "las becas del Instituto de Turismo de España" en
  // vez de la resolucion entera). Solo se aplica al campo `nombre` (no a
  // `entidad`, que ya es corto de por si), y solo cuando el patron aparece
  // con claridad -- si no encaja, se deja el texto tal cual, nunca se
  // arriesga a mutilarlo mal para un formato que no se ha visto en pruebas.
  if (esNombre) {
    // El «que aprueba…» suelto, solo si de verdad es una resolución: «Becas que
    // concede la Fundación X» ya dice lo que es.
    const enlace = /^(?:extracto\b.*?\b)?(?:resoluci|acuerdo|decreto|orden\b)/i.test(limpio) ? 'por\\s+la\\s+que\\s+se|que' : 'por\\s+la\\s+que\\s+se';
    const m = limpio.match(new RegExp(String.raw`\b(?:${enlace})\s+(?:convocan?|aprueban?|conceden?|efect[uú]an?\s+la\s+convocatoria(?:\s+p[uú]blica)?\s+de)\s+(?:(?:la|las|el|los)\s+)?(.+)`, 'i'));
    if (m && m[1] && m[1].trim().length >= 8) {
      limpio = m[1].trim();
      limpio = limpio[0].toUpperCase() + limpio.slice(1);
    }
  }

  const letras = limpio.replace(/[^a-zA-ZÀ-ÿ]/g, '');
  const mayusculas = letras.replace(/[^A-ZÀ-Ý]/g, '');
  if (letras.length > 0 && mayusculas.length / letras.length > 0.8) {
    limpio = limpio.toLowerCase().replace(/(^|[\s\-–—/])([a-zà-ÿ])/g, (m, sep, c) => sep + c.toUpperCase())
      .replace(ENLACES, (palabra) => palabra.toLowerCase())
      .replace(PUEBLOS, (articulo) => articulo[0].toUpperCase() + articulo.slice(1));
  }
  return limpio;
}

// Lo que cabe en el título de una tarjeta, cortando en palabra completa.
const MAX_NOMBRE = 140;
function recortar(texto) {
  if (texto.length <= MAX_NOMBRE) return texto;
  const corte = texto.slice(0, MAX_NOMBRE);
  const ultimoEspacio = corte.lastIndexOf(' ');
  return (ultimoEspacio > 80 ? corte.slice(0, ultimoEspacio) : corte) + '…';
}

// Los convenios y las subvenciones nominativas entre administraciones también
// salen al buscar «beca», pero nadie puede pedirlos. La BDNS los marca como
// «instrumental»; las «canónicas» sí invitan a presentar solicitudes.
const sePuedePedir = ({ tipoConvocatoria }) => !/INSTRUMENTAL/.test(quitarAcentos(tipoConvocatoria));

// La ficha de la convocatoria: plazos, documentos y la sede donde se pide.
const FICHA_BDNS = 'https://www.infosubvenciones.es/bdnstrans/GE/es/convocatorias/';

const enLetra = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// =========================================================
// 1. BÚSQUEDA: listar convocatorias candidatas (se filtran por región con el detalle)
// =========================================================
async function buscarCandidatas(diasHaciaAtras) {
  const hoy = new Date();
  const desde = new Date(hoy.getTime() - diasHaciaAtras * 86400000);

  const candidatas = [];
  let page = 0;
  let totalPages = 1;

  while (page < totalPages && page < MAX_PAGINAS_BUSQUEDA) {
    const url = `${BDNS_BASE}/convocatorias/busqueda?descripcion=${encodeURIComponent(KEYWORD)}` +
      `&fechaDesde=${formatFecha(desde)}&fechaHasta=${formatFecha(hoy)}` +
      `&pageSize=${PAGE_SIZE}&page=${page}`;

    const res = await fetch(url, { signal: AbortSignal.timeout(ESPERA_MAX_MS) });
    if (!res.ok) throw new Error(`Búsqueda BDNS falló (página ${page}): HTTP ${res.status}`);
    const data = await res.json();

    totalPages = data.totalPages || 1;
    for (const item of data.content || []) {
      // En la búsqueda solo se puede descartar con seguridad lo AUTONÓMICO de
      // otra comunidad (su nivel2 es el nombre de la comunidad). Ayuntamientos,
      // diputaciones y universidades (nivel1 LOCAL/OTROS) traen en nivel2 su
      // propio nombre ("GRANADA", "UNIVERSIDAD DE GRANADA"): hasta el 27/09/2026
      // se descartaban todas, y con ellas las de Andalucía. La región real se
      // decide con el detalle (campo `regiones`), en regionDe().
      if (item.nivel1 === 'AUTONOMICA' && !quitarAcentos(item.nivel2).includes('ANDALUC')) continue;
      candidatas.push(item);
    }

    page++;
    await sleep(RETRASO_MS);
  }

  return candidatas;
}

// =========================================================
// 2. DETALLE: ampliar cada candidata con importe/fechas/url reales
// =========================================================
async function obtenerDetalle(numeroConvocatoria) {
  const url = `${BDNS_BASE}/convocatorias?numConv=${encodeURIComponent(numeroConvocatoria)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(ESPERA_MAX_MS) });
  if (!res.ok) return null;
  return res.json();
}

// =========================================================
// 3. CLASIFICACIÓN HEURÍSTICA (la BDNS no tiene un campo "tipo" equivalente)
// =========================================================
function clasificarTipo(texto) {
  const t = quitarAcentos(texto);
  if (/ERASMUS|MOVILIDAD|INTERCAMBIO/.test(t)) return 'movilidad';
  if (/DOCTOR|INVESTIGA|FPI|PREDOCTORAL/.test(t)) return 'investigacion';
  if (/MASTER|POSGRADO|POSTGRADO/.test(t)) return 'master';
  if (/UNIVERSITAR|GRADO UNIVERSITARIO|UNIVERSIDAD/.test(t)) return 'universitaria';
  if (/BACHILLERATO/.test(t)) return 'bachillerato';
  if (/\bFP\b|FORMACION PROFESIONAL|CICLO FORMATIVO/.test(t)) return 'fp';
  if (/PRIMARIA|COMEDOR|LIBROS ESCOLARES|INFANTIL/.test(t)) return 'primaria';
  if (/ARTISTIC|CONSERVATORIO|MUSICA|DISEÑO|DISENO/.test(t)) return 'artistica';
  if (/IDIOMA|INGLES|B1|B2|C1/.test(t)) return 'idiomas';
  return 'formacion';
}

function clasificarArea(sectores) {
  const desc = quitarAcentos((sectores || []).map((s) => s.descripcion).join(' '));
  if (/CIENCIA|TECNOLOGIA|INVESTIGACION/.test(desc)) return 'Ciencia y Tecnología';
  if (/ARTE|CULTURA/.test(desc)) return 'Arte y Diseño';
  if (/EMPLEO|FORMACION PROFESIONAL/.test(desc)) return 'Formación Profesional';
  if (/IDIOMA/.test(desc)) return 'Idiomas';
  return 'Cualquier área';
}

// =========================================================
// 4. MAPEO A LA FILA DE public.becas (esquema real de producción:
//    id SERIAL, importe JSONB {min,max}, deadline DATE, etc.)
// =========================================================
// =========================================================
// 3b. REGIÓN: BecaMax solo muestra becas nacionales o de Andalucía.
//     `regiones` trae códigos NUTS ("ES614 - Granada"); Andalucía es ES61.
// =========================================================
function regionDe(detalle) {
  if (!detalle) return null;
  if (detalle.organo?.nivel1 === 'ESTADO') return 'Nacional';
  const codigos = (detalle.regiones || []).map((r) => String(r?.descripcion || '').trim().split(/\s/)[0]);
  if (codigos.some((c) => c.startsWith('ES61'))) return 'Andalucía';
  if (detalle.organo?.nivel1 === 'AUTONOMICA' && quitarAcentos(detalle.organo?.nivel2).includes('ANDALUC')) return 'Andalucía';
  return null;
}

// =========================================================
// 3c. PLAZO: desde septiembre de 2026 la BDNS deja `fechaFinSolicitud` vacía
//     en muchas convocatorias y pone el plazo en texto (`textFin`). Solo se
//     aprovecha cuando el texto trae UNA fecha completa y explícita
//     ("30/10/2026", "7 de octubre de 2026", "16 OCTUBRE 2026"). Los plazos
//     relativos ("15 días hábiles desde la publicación") se descartan: la
//     fecha de publicación en el boletín no viene en la API y calcularla
//     sería inventar un plazo.
// =========================================================
const MESES = { ENERO: 1, FEBRERO: 2, MARZO: 3, ABRIL: 4, MAYO: 5, JUNIO: 6, JULIO: 7,
  AGOSTO: 8, SEPTIEMBRE: 9, SETIEMBRE: 9, OCTUBRE: 10, NOVIEMBRE: 11, DICIEMBRE: 12 };

function fechaValida(a, m, d) {
  const f = new Date(Date.UTC(a, m - 1, d));
  if (f.getUTCFullYear() !== a || f.getUTCMonth() !== m - 1 || f.getUTCDate() !== d) return null;
  return f.toISOString().slice(0, 10);
}

// Palabras que hacen de la fecha el punto de PARTIDA y no el cierre: «15 días
// hábiles a partir del 1 de octubre», «Inicio: 1/10/2027».
const FECHA_DE_PARTIDA = /\b(DIAS|SEMANAS?|MES|MESES|CONTAR|CONTAD[OA]S?|SIGUIENTES?|DESPUES|DESDE|A PARTIR|INICIO|COMIENZO|APERTURA|ABRE|PUBLICACION)\b/;

function fechasDeCierre(t) {
  if (FECHA_DE_PARTIDA.test(t)) return [];
  const fechas = [];
  for (const m of t.matchAll(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})\b/g)) fechas.push(fechaValida(Number(m[3]), Number(m[2]), Number(m[1])));
  for (const m of t.matchAll(/\b(\d{1,2})\s+(?:DE\s+)?([A-Z]+)\s+(?:DE\s+|DEL\s+)?(\d{4})\b/g)) {
    if (MESES[m[2]]) fechas.push(fechaValida(Number(m[3]), MESES[m[2]], Number(m[1])));
  }
  return fechas.filter(Boolean);
}

function extraerFechaFin(texto) {
  const entero = quitarAcentos(texto);
  if (!entero) return null;
  // Con «hasta», lo de antes habla del inicio («desde el 1 de octubre hasta agotar
  // el crédito»), salvo que detrás venga la hora («el 30 de noviembre hasta las 23:59»).
  const [antes, ...hastas] = entero.split('HASTA');
  const valen = !hastas.length || /^\s*LAS?\s+\d/.test(hastas[0]) ? [antes, ...hastas] : hastas;
  const encontradas = new Set(valen.flatMap(fechasDeCierre));
  // Dos fechas distintas (p. ej. "del 1/10/2026 al 30/10/2026") ya no son
  // inequívocas: mejor no mostrar la beca que mostrar un plazo equivocado.
  return encontradas.size === 1 ? [...encontradas][0] : null;
}

function mapearABeca(detalle, region) {
  if (!detalle || !sePuedePedir(detalle)) return null;
  // OJO: el flag "abierto" de la BDNS no es fiable como señal de vigencia
  // (en la práctica aparece en false incluso para convocatorias con una
  // fechaFinSolicitud real todavía futura); el único dato que importa es
  // si el plazo de solicitud sigue vigente.
  const deadline = detalle.fechaFinSolicitud
    ? detalle.fechaFinSolicitud.slice(0, 10)
    : extraerFechaFin(detalle.textFin);
  if (!deadline) return null; // sin fecha real, no la mostramos
  if (deadline < new Date().toISOString().slice(0, 10)) return null; // ya cerrada

  if (!detalle.urlBasesReguladoras) return null; // sin fuente oficial verificable, se omite

  const entidad = recortar(limpiarTexto(detalle.organo?.nivel3 || detalle.organo?.nivel2 || 'Administración Pública'));
  const nombreEntero = limpiarTexto(detalle.descripcion, true);
  const nombre = recortar(nombreEntero);
  const inicio = String(detalle.fechaInicioSolicitud || '').slice(0, 10);

  return {
    codigo_bdns: String(detalle.codigoBDNS),
    nombre,
    entidad,
    // La BDNS solo publica el presupuesto TOTAL de la convocatoria, no el
    // importe individual por beneficiario: mostrar ese total como si fuera
    // la cuantía de una beca induciría a error. Se deja en null (el
    // frontend ya muestra "Consultar" cuando importe es null) y se remite
    // a las bases oficiales.
    importe: null,
    deadline,
    url: FICHA_BDNS + encodeURIComponent(detalle.codigoBDNS),
    descripcion: [
      // Lo primero, porque la tarjeta y el correo solo enseñan el principio.
      inicio > new Date().toISOString().slice(0, 10) && `Se puede pedir desde el ${enLetra(inicio)}.`,
      nombre !== nombreEntero && `${nombreEntero.replace(/\.$/, '')}.`,
      detalle.descripcionFinalidad && `${detalle.descripcionFinalidad}.`,
      'Importe, requisitos y cómo pedirla, en la convocatoria oficial.',
    ].filter(Boolean).join(' '),
    tipo: clasificarTipo(detalle.descripcion),
    region,
    area: clasificarArea(detalle.sectores),
    etiquetas: ['bdns', region === 'Nacional' ? 'nacional' : 'andalucia'],
    requisitos: ['Consulta los requisitos completos en la convocatoria oficial (enlace de la beca).'],
    updated_at: new Date().toISOString()
  };
}

// =========================================================
// 5. SINCRONIZACIÓN CON SUPABASE (UPSERT por codigo_bdns)
// =========================================================
async function syncBdns(diasHaciaAtras, supabase) {
  const candidatas = await buscarCandidatas(diasHaciaAtras);

  const becas = [];
  let sinDetalle = 0;
  for (const c of candidatas) {
    // Un detalle que no llega no tira el resto: mañana se vuelve a mirar.
    const detalle = await obtenerDetalle(c.numeroConvocatoria).catch((err) => {
      console.error(`[BDNS] Sin detalle de ${c.numeroConvocatoria}:`, err.message);
      return null;
    });
    if (!detalle) sinDetalle++;
    const region = regionDe(detalle);
    const beca = region ? mapearABeca(detalle, region) : null;
    if (beca) becas.push(beca);
    await sleep(RETRASO_MS);
  }

  let ok = 0, fallos = 0;
  const errores = [];
  for (const beca of becas) {
    const { error } = await supabase
      .from('becas')
      .upsert(beca, { onConflict: 'codigo_bdns' });

    if (error) {
      fallos++;
      errores.push({ codigo_bdns: beca.codigo_bdns, error: error.message });
    } else {
      ok++;
    }
  }

  return { candidatas: candidatas.length, sinDetalle, becasEncontradas: becas.length, ok, fallos, errores };
}

module.exports = { syncBdns, regionDe, extraerFechaFin, mapearABeca };
