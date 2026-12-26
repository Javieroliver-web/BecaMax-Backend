'use strict';
// Tests de la sincronización con la BDNS (node --test, sin red).
//
// Los textos de plazo y las regiones son ejemplos reales copiados de la API
// de la BDNS (muestra de 148 convocatorias con "beca", septiembre de 2026).
const test = require('node:test');
const assert = require('node:assert');
const { regionDe, extraerFechaFin, mapearABeca } = require('../src/services/bdnsSync.service');

const detalleBase = (extra = {}) => ({
  codigoBDNS: '931783',
  descripcion: 'CONVOCATORIA BECAS MADRES ESTUDIANTES 2026',
  organo: { nivel1: 'LOCAL', nivel2: 'GRANADA', nivel3: 'AYUNTAMIENTO DE GRANADA' },
  regiones: [{ descripcion: 'ES614 - Granada' }],
  urlBasesReguladoras: 'https://example.org/bases.pdf',
  fechaFinSolicitud: null,
  textFin: null,
  sectores: [],
  ...extra,
});

test('extraerFechaFin: fechas explícitas en los formatos que usa la BDNS', () => {
  assert.strictEqual(extraerFechaFin('30/10/2026'), '2026-10-30');
  assert.strictEqual(extraerFechaFin('7 de octubre de 2026'), '2026-10-07');
  assert.strictEqual(extraerFechaFin('16 OCTUBRE 2026'), '2026-10-16');
  assert.strictEqual(extraerFechaFin('Hasta las 14:00 el día 9 de octubre de 2026'), '2026-10-09');
  assert.strictEqual(extraerFechaFin('Hasta el 13 de octubre de 2026'), '2026-10-13');
});

test('extraerFechaFin: plazos relativos o ambiguos no se convierten en fecha', () => {
  assert.strictEqual(extraerFechaFin('15 días hábiles desde el inicio del plazo de solicitudes'), null);
  assert.strictEqual(extraerFechaFin('Un mes'), null);
  assert.strictEqual(extraerFechaFin('Periodo de de entrega de solicitudes cerrado el dia .'), null);
  assert.strictEqual(extraerFechaFin('Sin plazo de solicitud'), null);
  assert.strictEqual(extraerFechaFin('Del 1/10/2026 al 30/10/2026'), null, 'dos fechas distintas');
  assert.strictEqual(extraerFechaFin('31/02/2026'), null, 'fecha imposible');
  assert.strictEqual(extraerFechaFin(null), null);
});

test('extraerFechaFin: la fecha en la que EMPIEZA a contar un plazo no es la de cierre', () => {
  for (const texto of [
    '15 días hábiles a partir del 1 de octubre de 2027',
    '20 días naturales desde el 10/01/2027',
    'Un mes desde el 1 de octubre de 2027',
    'Dos meses contados desde el día siguiente al 01/10/2027',
    '10 dias habiles contados desde la publicación el 5 de marzo de 2027',
    'Tres semanas desde el 1 de octubre de 2027',
    'Al día siguiente del 1 de octubre de 2027',
    'Desde el 1 de octubre de 2027',
    'Inicio: 1 de octubre de 2027',
    'A partir del 1/10/2027',
    'Hasta 15 días después del 1 de octubre de 2027',
  ]) assert.strictEqual(extraerFechaFin(texto), null, texto);
});

test('extraerFechaFin: con «hasta», una fecha de antes tampoco es la de cierre', () => {
  for (const texto of [
    'Desde el 1 de octubre de 2027 hasta agotar el crédito',
    'A partir del 1/10/2027 y hasta fin de fondos',
    'Desde el 1/10/2027 hasta el 30 de noviembre',
    'Desde el 01/10/2027 hasta el 31/10',
    'Del 1 de octubre de 2027 hasta agotar el crédito',
    '1/10/2027 hasta agotar el crédito',
    'Hasta el 30/10/2027 o hasta el 15/11/2027',
  ]) assert.strictEqual(extraerFechaFin(texto), null, texto);
});

test('extraerFechaFin: «desde … hasta el FECHA» sí dice cuándo cierra', () => {
  assert.strictEqual(extraerFechaFin('Desde el día siguiente a la publicación hasta el 30 de octubre de 2027'), '2027-10-30');
  assert.strictEqual(extraerFechaFin('Desde la publicación hasta las 14:00 horas del día 30/10/2027'), '2027-10-30');
  assert.strictEqual(extraerFechaFin('Hasta el día 30 de octubre de 2027 inclusive'), '2027-10-30');
  assert.strictEqual(extraerFechaFin('Desde el 1/10/2027 hasta el 30 de noviembre de 2027'), '2027-11-30');
  // Dos de verdad de la BDNS (931148 y 930992): la fecha va en el primer «hasta», o delante de la hora.
  assert.strictEqual(extraerFechaFin('HASTA EL 31/12/2026 O HASTA AGOTAR EL PRESUPUESTO'), '2026-12-31');
  assert.strictEqual(extraerFechaFin('EL 30 DE NOVIEMBRE DE 2026 HASTA LAS 23:59'), '2026-11-30');
  assert.strictEqual(extraerFechaFin('Hasta agotar el crédito y, como máximo, hasta el 30/10/2027'), '2027-10-30');
});

const { syncBdns } = require('../src/services/bdnsSync.service');

// La BDNS de mentira: una convocatoria buena y otra cuyo detalle no responde.
async function conBdnsFalsa(accion, { roto = [], vacia = false } = {}) {
  const real = globalThis.fetch;
  const pedidas = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (!u.includes('infosubvenciones')) return real(url, init);
    pedidas.push({ url: u, senal: init?.signal });
    if (u.includes('/busqueda')) return Response.json({ totalPages: 1, content: (vacia ? [] : ['1', '2']).map((numeroConvocatoria) => ({ numeroConvocatoria, nivel1: 'ESTADO' })) });
    const num = new URL(u).searchParams.get('numConv');
    if (roto.includes(num)) throw new Error('sin conexión');
    return Response.json(detalleBase({ codigoBDNS: num, textFin: '31/12/2099' }));
  };
  try { return await accion(pedidas); } finally { globalThis.fetch = real; }
}

test('syncBdns: que falle el detalle de una convocatoria no tira las demás, y toda llamada tiene tope de tiempo', async () => {
  const guardadas = [];
  const sb = { from: () => ({ upsert: async (b) => { guardadas.push(b.codigo_bdns); return { error: null }; } }) };
  await conBdnsFalsa(async (pedidas) => {
    const r = await syncBdns(14, sb);
    assert.deepStrictEqual(guardadas, ['2']);
    assert.strictEqual(r.sinDetalle, 1);
    assert.strictEqual(pedidas.length, 3);
    assert.ok(pedidas.every((p) => p.senal instanceof AbortSignal));
  }, { roto: ['1'] });
});

test('cron BDNS: si la base de datos no guarda, se avisa a Discord y no se responde «completada»', async () => {
  const { supabaseHttp, discordFalso, arrancarApp } = require('./helpers/servidoresFalsos');
  const sb = await supabaseHttp({ tablas: { becas: [], noticias: [], filtros_guardados: [], incidencias: [] } });
  const discord = await discordFalso();
  const app = await arrancarApp({ SUPABASE_URL: sb.url, DISCORD_WEBHOOK_URL: discord.url, CRON_SECRET: 'secreto' });
  const cron = async () => { const r = await fetch(`${app.base}/api/bdns/process_cron`, { headers: { authorization: 'Bearer secreto' } }); return { ...(await r.json()), http: r.status }; };
  try {
    await conBdnsFalsa(async (pedidas) => {
      sb.fallos['POST /rest/v1/becas'] = [500, { message: 'proyecto en pausa' }];
      const mal = await cron();
      assert.strictEqual(mal.http, 500);
      assert.strictEqual(mal.fallos, 2);
      assert.strictEqual(discord.avisos.length, 1);
      assert.match(JSON.stringify(discord.avisos[0]), /proyecto en pausa/);

      // Tras una caída de hasta dos semanas se recupera lo que faltó.
      const [, dia, mes, anio] = /fechaDesde=(\d\d)\/(\d\d)\/(\d{4})/.exec(pedidas[0].url);
      const dias = Math.round((Date.now() - new Date(`${anio}-${mes}-${dia}T00:00:00`)) / 86400000);
      assert.ok(dias >= 14 && dias <= 15, `mira ${dias} días atrás`);

      sb.fallos = {};
      const bien = await cron();
      assert.strictEqual(bien.http, 200);
      assert.strictEqual(bien.ok, 2);
      assert.strictEqual(discord.avisos.length, 1);
    });
  } finally { [app, sb, discord].forEach((s) => s.cerrar()); }
});

test('cron BDNS: aunque no haya becas nuevas consulta la base, y si está parada lo dice el mismo día', async () => {
  const { supabaseHttp, arrancarApp } = require('./helpers/servidoresFalsos');
  const sb = await supabaseHttp({ tablas: { becas: [], noticias: [], filtros_guardados: [], incidencias: [] } });
  const app = await arrancarApp({ SUPABASE_URL: sb.url, CRON_SECRET: 'secreto', DISCORD_WEBHOOK_URL: '' });
  const cron = () => fetch(`${app.base}/api/bdns/process_cron`, { headers: { authorization: 'Bearer secreto' } });
  const errores = [];
  const deVerdad = console.error;
  try {
    await conBdnsFalsa(async (pedidas) => {
      const normal = await cron();
      assert.strictEqual(normal.status, 200);
      const tablas = new Set(sb.recibidas.filter((x) => x.method === 'GET').map((x) => /\/rest\/v1\/(\w+)/.exec(x.url)?.[1]));
      assert.ok(tablas.has('becas') && tablas.size >= 4, `un día sin becas también la usa, y varias veces: ${[...tablas]}`);
      assert.ok(sb.recibidas.every((x) => !x.url.includes('select=*')), 'solo mira si contesta: no lee datos de nadie');

      pedidas.length = 0;
      sb.fallos['GET /rest/v1/becas'] = [500, { message: 'proyecto en pausa' }];
      console.error = (...a) => errores.push(a.map(String).join(' '));
      const parada = await cron();
      assert.strictEqual(parada.status, 500);
      assert.strictEqual(pedidas.length, 0, 'no se molesta a la BDNS si no hay dónde guardar');
    }, { vacia: true });
    // Sin Discord, la causa tiene que quedar al menos en los registros de Vercel.
    assert.ok(errores.some((l) => l.startsWith('[Aviso sin Discord]') && l.includes('proyecto en pausa')), errores.join('\n'));
  } finally { console.error = deVerdad; [app, sb].forEach((s) => s.cerrar()); }
});

test('regionDe: Estado es Nacional; ES61x es Andalucía; el resto se descarta', () => {
  assert.strictEqual(regionDe({ organo: { nivel1: 'ESTADO' }, regiones: [{ descripcion: 'ES - ESPAÑA ' }] }), 'Nacional');
  assert.strictEqual(regionDe({ organo: { nivel1: 'LOCAL', nivel2: 'GRANADA' }, regiones: [{ descripcion: 'ES614 - Granada' }] }), 'Andalucía');
  assert.strictEqual(regionDe({ organo: { nivel1: 'OTROS', nivel2: 'UNIVERSIDAD DE GRANADA' }, regiones: [{ descripcion: 'ES614 - Granada' }] }), 'Andalucía');
  assert.strictEqual(regionDe({ organo: { nivel1: 'AUTONOMICA', nivel2: 'ANDALUCÍA' }, regiones: [] }), 'Andalucía');
  assert.strictEqual(regionDe({ organo: { nivel1: 'OTROS', nivel2: 'UNIVERSIDAD DE VIGO' }, regiones: [{ descripcion: 'ES11 - GALICIA' }] }), null);
  assert.strictEqual(regionDe({ organo: { nivel1: 'LOCAL', nivel2: 'MURCIA' }, regiones: [{ descripcion: 'ES62 - REGION DE MURCIA' }] }), null, 'ES62 no es ES61');
  assert.strictEqual(regionDe(null), null);
});

test('mapearABeca: usa textFin cuando falta fechaFinSolicitud', () => {
  const beca = mapearABeca(detalleBase({ textFin: '31 de diciembre de 2099' }), 'Andalucía');
  assert.strictEqual(beca.deadline, '2099-12-31');
  assert.strictEqual(beca.region, 'Andalucía');
  assert.strictEqual(beca.importe, null);
});

test('mapearABeca: sin plazo claro, cerrada o sin bases oficiales no se guarda', () => {
  assert.strictEqual(mapearABeca(detalleBase({ textFin: '15 días hábiles' }), 'Andalucía'), null);
  assert.strictEqual(mapearABeca(detalleBase({ fechaFinSolicitud: '2020-01-01' }), 'Andalucía'), null);
  assert.strictEqual(mapearABeca(detalleBase({ textFin: '31/12/2099', urlBasesReguladoras: null }), 'Andalucía'), null);
});

// Casos reales de la BDNS (diciembre de 2026).
const PERSONAS = [{ descripcion: 'PERSONAS FÍSICAS QUE NO DESARROLLAN ACTIVIDAD ECONÓMICA' }];
const ENTIDADES = [{ descripcion: 'PERSONAS JURÍDICAS QUE NO DESARROLLAN ACTIVIDAD ECONÓMICA' }];
const abierta = (extra) => mapearABeca(detalleBase({ textFin: '31/12/2099', ...extra }), 'Andalucía');

test('mapearABeca: un convenio o una subvención nominativa entre administraciones no es una beca que se pueda pedir', () => {
  assert.strictEqual(abierta({ descripcion: 'CONVENIO PROGRAMA BECAS FUNDACIÓN CAMPUS CÓRDOBA', tipoConvocatoria: 'Concesión directa - instrumental', tiposBeneficiarios: ENTIDADES }), null);
  // «Canónica» es la que invita a presentar solicitudes, marque lo que marque el organismo en los beneficiarios.
  assert.ok(abierta({ tipoConvocatoria: 'Concesión directa - canónica', tiposBeneficiarios: PERSONAS }));
  assert.ok(abierta({ descripcion: 'BECAS FULBRIGHT', tipoConvocatoria: 'Concesión directa - canónica', tiposBeneficiarios: ENTIDADES }), 'la 934290, del Ministerio de Economía');
  assert.ok(abierta({ tipoConvocatoria: 'Concurrencia competitiva - canónica', tiposBeneficiarios: ENTIDADES }), 'la 932777, unas becas de movilidad de la Universidad de Córdoba');
  assert.ok(abierta({}), 'sin esos datos no se descarta nada');
});

test('mapearABeca: el enlace es la ficha oficial de la convocatoria, y no un PDF de bases de hace años', () => {
  const beca = abierta({ codigoBDNS: '938686', urlBasesReguladoras: 'www.juntadeandalucia.es/boja' });
  assert.strictEqual(beca.url, 'https://www.infosubvenciones.es/bdnstrans/GE/es/convocatorias/938686');
});

test('mapearABeca: el nombre dice qué beca es', () => {
  const nombre = (descripcion) => abierta({ descripcion }).nombre;
  assert.strictEqual(nombre('Resolución de 16 de diciembre de 2026, de la Dirección General de Inclusión, Convivencia y Participación por la que se efectúa la convocatoria pública de la Beca Andalucía Segunda Oportunidad curso 2026-27'),
    'Beca Andalucía Segunda Oportunidad curso 2026-27');
  assert.strictEqual(nombre('Resolución de 26 de noviembre de 2026 de ICEX España Exportación e Inversiones, E.P.E., por la que se convocan las Becas de Internacionalización Empresarial 52ª Promoción'),
    'Becas de Internacionalización Empresarial 52ª Promoción');
  assert.strictEqual(nombre('Resolución Vicerrectora Internacionalización-Universidad de Córdoba, de 29/09/2026, que aprueba la Convocatoria para la concesión de becas de movilidad para la realización de cursos cortos'),
    'Convocatoria para la concesión de becas de movilidad para la realización de cursos cortos');
  assert.strictEqual(nombre('Resolución de 12 de diciembre de 2024 del Instituto de la Mujer, por la que se convocan las becas Leonor S'), 'Becas Leonor S');
  assert.strictEqual(nombre('Becas que concede la Fundación Carolina para estudios de posgrado'), 'Becas que concede la Fundación Carolina para estudios de posgrado');
  assert.strictEqual(nombre('BECAS DE LA BANDA DE MÚSICA DE LA ALGABA Y EL PUERTO DE SANTA MARÍA'), 'Becas de la Banda de Música de La Algaba y El Puerto de Santa María');
  assert.strictEqual(nombre('CONVOCATORIA BECAS MADRES ESTUDIANTES 2026'), 'Convocatoria Becas Madres Estudiantes 2026');
  assert.strictEqual(nombre('CONVOCATORIA PARA LA CONCESIÓN DE 10 BECAS DE LA BANDA MUNICIPAL DE MÚSICA'), 'Convocatoria para la Concesión de 10 Becas de la Banda Municipal de Música');
});

test('mapearABeca: si el nombre no cabe, la descripción lo lleva entero', () => {
  const comun = 'AYUDAS Y BECAS PROPIAS EN EL\nMARCO DEL PROGRAMA DE INTERVENCIÓN SOCIAL HACIA ESTUDIANTADO CON NECESIDADES ESPECÍFICAS DE APOYO EDUCATIVO (NEAE) 2026/2027 ';
  const [dos, uno] = ['Linea 2', 'Linea 1 y 3'].map((l) => abierta({ descripcion: comun + l }));
  assert.ok(dos.nombre.endsWith('…') && dos.nombre.length <= 141);
  assert.match(dos.descripcion, /2026\/2027 Linea 2\. /);
  assert.match(uno.descripcion, /2026\/2027 Linea 1 y 3\. /, 'son dos becas distintas con el mismo principio');
});

test('mapearABeca: si el plazo todavía no ha empezado, se dice cuándo', () => {
  assert.match(abierta({ fechaInicioSolicitud: '2099-03-02' }).descripcion, /Se puede pedir desde el 2 de marzo de 2099\./);
  assert.doesNotMatch(abierta({ fechaInicioSolicitud: '2026-09-01' }).descripcion, /Se puede pedir desde/);
  // Lo primero: la tarjeta y el correo solo enseñan el principio.
  assert.match(abierta({ descripcion: 'Becas de estudio '.repeat(12), fechaInicioSolicitud: '2099-03-02' }).descripcion, /^Se puede pedir desde/);
});
