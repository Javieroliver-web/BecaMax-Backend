'use strict';
// GET /api/becas y los avisos a Discord que puede provocar cualquiera, por HTTP
// contra un Supabase y un Discord falsos.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { supabaseHttp, discordFalso, arrancarApp } = require('./helpers/servidoresFalsos');
const { diasRestantes, normalizarFiltros, aplicarFiltros } = require('../src/utils/filtrosBecas');
const { avisarCadaTanto } = require('../src/utils/discordAlert');

const enDias = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const beca = (id, dias) => ({ id, nombre: `Beca ${id}`, entidad: 'X', tipo: 'fp', region: 'Andalucía', area: 'Cualquier área', importe: null, etiquetas: null, deadline: enDias(dias) });

let sb; let discord; let app;
test.before(async () => {
  sb = await supabaseHttp();
  discord = await discordFalso();
  app = await arrancarApp({ SUPABASE_URL: sb.url, DISCORD_WEBHOOK_URL: discord.url });
});
test.after(() => [app, sb, discord].forEach((s) => s?.cerrar()));
test.beforeEach(() => { sb.tablas = { becas: [beca(1, -40), beca(2, 5), beca(3, -2), beca(4, 90)] }; sb.fallos = {}; discord.avisos.length = 0; });

const pedir = async (ruta) => { const r = await fetch(app.base + ruta); return { ...(await r.json()), status: r.status }; };

test('con la base de datos caída sale la lista de reserva y Discord avisa UNA vez, no una por visita', async () => {
  sb.fallos['GET /rest/v1/becas'] = [400, { message: 'base de datos en pausa' }];
  for (let i = 0; i < 4; i++) {
    const r = await pedir('/api/becas');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.meta.fuente, 'estatico');
  }
  assert.strictEqual(discord.avisos.length, 1);
  assert.match(JSON.stringify(discord.avisos[0]), /lista de reserva/);

  // En la reserva, lo cerrado no cuenta como abierto.
  const abiertas = await pedir('/api/becas?plazo=abiertas');
  const hoy = new Date().toISOString().slice(0, 10);
  assert.ok(abiertas.data.every((b) => b.deadline >= hoy));

  // Una ficha que no está en la reserva no «no existe»: ahora mismo no se sabe.
  assert.strictEqual((await pedir('/api/becas/987654')).status, 503);
});

test('sin becas en la base de datos también se dice que es la lista de reserva', async () => {
  sb.tablas.becas = [];
  assert.strictEqual((await pedir('/api/becas')).meta.fuente, 'estatico');
});

test('primero las abiertas por plazo y después las cerradas, la más reciente antes', async () => {
  const ids = (r) => r.data.map((b) => b.id);
  assert.deepStrictEqual(ids(await pedir('/api/becas')), [2, 4, 3, 1]);
  assert.deepStrictEqual(ids(await pedir('/api/becas?limit=2')), [2, 4], 'el límite no deja fuera a las abiertas');
  assert.deepStrictEqual(ids(await pedir('/api/becas?plazo=abiertas')), [2, 4]);
});

test('un parámetro repetido o raro no provoca un error 500', async () => {
  for (const q of ['busqueda=beca&busqueda=b', 'busqueda[a]=1', 'tipo=fp&tipo=x', 'edad=abc', 'plazo=x&plazo=y', 'orden=a&orden=b', 'limit=a&limit=b']) {
    assert.strictEqual((await pedir(`/api/becas?${q}`)).status, 200, q);
  }
  assert.strictEqual(discord.avisos.length, 0);
});

test('peticiones sin cuerpo o sin sesión: error del cliente, sin llenar Discord', async () => {
  const post = (ruta, body) => fetch(app.base + ruta, { method: 'POST', headers: { 'x-becamax-client': '1', ...(body && { 'content-type': 'application/json' }) }, body });
  assert.strictEqual((await post('/api/admin/news')).status, 401, 'la sesión se mira antes que el contenido');
  for (const ruta of ['login', 'register', 'resend', 'forgot-password']) {
    assert.strictEqual((await post(`/api/auth/${ruta}`)).status, 400, ruta);
    assert.strictEqual((await post(`/api/auth/${ruta}`, '{"email":{"a":1},"password":[1]}')).status, 400, ruta);
  }
  assert.strictEqual(discord.avisos.length, 0);
});

test('el plazo se cuenta en días de España: el último día es 0 y al siguiente está cerrada', () => {
  const madrid = (iso) => new Date(iso);
  assert.strictEqual(diasRestantes('2026-12-24', madrid('2026-12-24T10:00:00Z')), 0);
  assert.strictEqual(diasRestantes('2026-12-24', madrid('2026-12-24T23:30:00Z')), -1, 'las 00:30 del 25 en Madrid');
  assert.strictEqual(diasRestantes('2026-07-01', madrid('2026-06-30T22:30:00Z')), 0, 'verano: las 00:30 del 1 de julio');
  assert.strictEqual(diasRestantes('2026-10-26', madrid('2026-10-24T10:00:00Z')), 2, 'con el cambio de hora por medio');
  assert.ok(diasRestantes(null) < 0 && diasRestantes('mañana') < 0, 'sin plazo claro no se enseña como abierta');
});

test('filtros con tipos raros se quedan en algo que se entiende', () => {
  const f = normalizarFiltros({ busqueda: 5, tipo: { a: 1 }, importeMin: '100', importeMax: '', edad: 'x' });
  assert.deepStrictEqual(f, { busqueda: '5', tipo: '', region: '', area: '', plazo: '', importeMin: 100, importeMax: null, edad: null, renta: null });
  assert.deepStrictEqual(aplicarFiltros([{ nombre: null, entidad: null, etiquetas: 'x', deadline: null }], f), []);
});

test('con Redis, el aviso se comparte entre instancias; si Redis falla, avisa igual', async () => {
  let ocupada = false; let roto = false;
  const redis = http.createServer((req, res) => {
    if (roto) { res.writeHead(500); return res.end('{}'); }
    const result = ocupada ? null : 'OK';
    res.writeHead(200, { 'content-type': 'application/json' });
    const una = { result: result && Buffer.from(result).toString('base64') };
    return res.end(JSON.stringify(req.url.includes('pipeline') ? [una] : una));
  });
  await new Promise((ok) => redis.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, { UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${redis.address().port}`, UPSTASH_REDIS_REST_TOKEN: 'x' });
  try {
    ocupada = true;
    await avisarCadaTanto('prueba-otra-instancia', 60, 'ya avisado por otra instancia');
    assert.strictEqual(discord.avisos.length, 0);
    ocupada = false;
    await avisarCadaTanto('prueba-libre', 60, 'primero');
    await avisarCadaTanto('prueba-libre', 60, 'primero');
    assert.strictEqual(discord.avisos.length, 1);
    roto = true;
    await avisarCadaTanto('prueba-redis-roto', 60, 'segundo');
    assert.strictEqual(discord.avisos.length, 2);
  } finally {
    Object.assign(process.env, { UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '' });
    redis.closeAllConnections(); redis.close();
  }
});

test('sin Discord, los registros tampoco se llenan con el mismo aviso en cada visita', async () => {
  const webhook = process.env.DISCORD_WEBHOOK_URL; const deVerdad = console.error; const lineas = [];
  process.env.DISCORD_WEBHOOK_URL = ''; console.error = (...a) => lineas.push(a.map(String).join(' '));
  try {
    for (let i = 0; i < 5; i++) await avisarCadaTanto('prueba-sin-discord', 60, 'la base no contesta');
  } finally { process.env.DISCORD_WEBHOOK_URL = webhook; console.error = deVerdad; }
  assert.strictEqual(lineas.filter((l) => l.includes('la base no contesta')).length, 1);
});

test('la ficha dice si sale de la base de datos o de la lista de reserva', async () => {
  assert.strictEqual((await pedir('/api/becas/2')).meta.fuente, 'supabase');
  assert.strictEqual((await pedir('/api/becas/987654')).status, 404);
  sb.fallos['GET /rest/v1/becas'] = [400, { message: 'base de datos en pausa' }];
  assert.strictEqual((await pedir('/api/becas/1')).meta.fuente, 'estatico');
});
