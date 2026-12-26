'use strict';
// Cron de alertas: el único que escribe a los usuarios registrados. Se prueba
// la app entera por HTTP contra un Supabase, un Resend y un Discord falsos.
const test = require('node:test');
const assert = require('node:assert');
const { supabaseHttp, resendFalso, discordFalso, arrancarApp } = require('./helpers/servidoresFalsos');

const enDias = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const haceDias = (n) => new Date(Date.now() - n * 86400000).toISOString();

const beca = (id, extra = {}) => ({
  id, codigo_bdns: String(900000 + id), nombre: `Beca ${id}`, entidad: 'Universidad de Granada', tipo: 'universitaria',
  region: 'Andalucía', area: 'Cualquier área', importe: null, deadline: enDias(20), url: 'https://example.org/b.pdf',
  descripcion: 'Una beca', etiquetas: ['bdns'], created_at: haceDias(1), ...extra,
});
const alerta = (id, user_id, extra = {}) => ({
  id, user_id, nombre: `Alerta ${id}`, filtros: {}, activo: true, created_at: haceDias(30), ...extra,
});
const ANA = '11111111-1111-4111-8111-111111111111';
const LUIS = '22222222-2222-4222-8222-222222222222';
const NADIE = '99999999-9999-4999-8999-999999999999';
const usuario = (id, nombre) => ({ id, email: `${nombre}@example.com`, aud: 'authenticated', app_metadata: {}, user_metadata: {} });

let sb; let resend; let discord; let app;

test.before(async () => {
  sb = await supabaseHttp();
  resend = await resendFalso();
  discord = await discordFalso();
  app = await arrancarApp({
    SUPABASE_URL: sb.url, RESEND_BASE_URL: resend.url, RESEND_API_KEY: 'clave-de-prueba',
    DISCORD_WEBHOOK_URL: discord.url, CRON_SECRET: 'secreto-de-prueba',
  });
});
test.after(() => [app, sb, resend, discord].forEach((s) => s?.cerrar()));

test.beforeEach(() => {
  sb.tablas = {
    becas: [beca(1)], filtros_guardados: [alerta('a1', ANA)], notificaciones: [], system_logs: [], alertas_avisos: [],
  };
  sb.unicos = { alertas_avisos: ['user_id', 'beca_id'] };
  sb.usuarios = { [ANA]: usuario(ANA, 'ana'), [LUIS]: usuario(LUIS, 'luis') };
  sb.fallos = {}; sb.recibidas.length = 0;
  resend.enviados.length = 0; resend.intentos = 0; resend.rechazar = null;
  discord.avisos.length = 0;
});

const cron = (secreto = 'secreto-de-prueba') => fetch(`${app.base}/api/alerts/process_cron`, {
  headers: secreto ? { authorization: `Bearer ${secreto}` } : {},
});
test('sin clave para mandar correos, las alertas están apagadas: ni error ni un aviso cada mañana', async () => {
  const clave = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = '';
  try {
    const antes = discord.avisos.length;
    const r = await cron();
    assert.strictEqual(r.status, 200);
    assert.match((await r.json()).message, /apagad/i);
    assert.strictEqual(discord.avisos.length, antes);
  } finally { process.env.RESEND_API_KEY = clave; }
});

const DOMINIO_SIN_VERIFICAR = { statusCode: 403, name: 'validation_error', message: 'The becamax.es domain is not verified.' };

test('sin CRON_SECRET no se envía ni se lee nada', async () => {
  for (const secreto of [null, 'otro']) assert.strictEqual((await cron(secreto)).status, 401);
  assert.strictEqual(resend.intentos, 0);
  assert.strictEqual(sb.recibidas.length, 0);
});

test('si Resend rechaza el correo, no se da por enviado: sin notificación, apuntado y con aviso a Discord', async () => {
  resend.rechazar = DOMINIO_SIN_VERIFICAR;
  const r = await (await cron()).json();
  assert.strictEqual(r.emailsEnviados, 0);
  assert.strictEqual(r.fallidos, 1);
  assert.strictEqual(sb.tablas.notificaciones.length, 0, 'no se anuncia en la web un correo que no salió');
  assert.strictEqual(discord.avisos.length, 1);
  assert.match(JSON.stringify(discord.avisos[0]), /domain is not verified/);
  assert.doesNotMatch(JSON.stringify(discord.avisos[0]), /example\.com/, 'sin correos de usuarios en Discord');
  assert.strictEqual(sb.tablas.system_logs.length, 1, 'queda registrado en el panel de administración');
  assert.doesNotMatch(JSON.stringify(sb.tablas.system_logs[0]), /example\.com/);

  // Al arreglarse, la beca no se ha perdido: sale en la siguiente ejecución.
  resend.rechazar = null;
  assert.strictEqual((await (await cron()).json()).emailsEnviados, 1);
  assert.match(resend.enviados[0].html, /Beca 1/);
});

test('dos ejecuciones no repiten la misma beca; al día siguiente solo llega lo nuevo', async () => {
  await cron();
  await cron();
  assert.strictEqual(resend.enviados.length, 1);
  assert.strictEqual(sb.tablas.notificaciones.length, 1);

  sb.tablas.becas.push(beca(2, { created_at: new Date().toISOString() }));
  await cron();
  assert.strictEqual(resend.enviados.length, 2);
  assert.match(resend.enviados[1].html, /Beca 2/);
  assert.doesNotMatch(resend.enviados[1].html, /Beca 1</);
});

test('dos ejecuciones a la vez tampoco repiten', async () => {
  await Promise.all([cron(), cron()]);
  assert.strictEqual(resend.enviados.length, 1);
});

test('una beca que ya estaba cuando se creó la alerta no es nueva', async () => {
  sb.tablas.filtros_guardados = [alerta('a1', ANA, { created_at: haceDias(0) })];
  await cron();
  assert.strictEqual(resend.intentos, 0);
});

test('dos alertas de la misma persona no le mandan dos veces la misma beca', async () => {
  sb.tablas.filtros_guardados.push(alerta('a2', ANA, { filtros: { tipo: 'universitaria' } }));
  await cron();
  assert.strictEqual(resend.enviados.length, 1);
});

test('una alerta estropeada no deja sin correo a los demás', async () => {
  sb.tablas.filtros_guardados = [
    alerta('mala1', ANA, { filtros: { busqueda: 5 } }),
    alerta('mala2', ANA, { filtros: null }),
    alerta('mala3', NADIE),                      // el usuario ya no existe en Auth
    alerta('mala4', ANA, { filtros: [[]], nombre: null }),
    alerta('buena', LUIS),
  ];
  const r = await cron();
  assert.strictEqual(r.status, 200);
  assert.ok(resend.enviados.some((c) => [c.to].flat().includes('luis@example.com')), 'Luis recibe la suya');
});

test('el correo respeta la edad, la renta y el importe guardados en la alerta', async () => {
  sb.tablas.becas = [beca(1, { edad_max: 25 }), beca(2, { renta_max: '11939' }), beca(3)];
  sb.tablas.filtros_guardados = [alerta('a1', ANA, { filtros: { edad: 30, renta: 20000, importeMin: null } })];
  await cron();
  assert.match(resend.enviados[0].html, /Beca 3/);
  assert.doesNotMatch(resend.enviados[0].html, /Beca [12]</);
});

test('si falta la tabla de avisos no se envía nada y se dice qué SQL falta', async () => {
  delete sb.tablas.alertas_avisos;
  const r = await cron();
  assert.strictEqual(r.status, 500);
  assert.strictEqual(resend.intentos, 0, 'sin saber qué se avisó ya, mejor no escribir a nadie');
  assert.strictEqual(discord.avisos.length, 1);
  assert.match(JSON.stringify(discord.avisos[0]), /alertas_avisos_setup\.sql/);
});

test('sin becas en la base de datos no se manda la lista de reserva', async () => {
  sb.tablas.becas = [];
  await cron();
  assert.strictEqual(resend.intentos, 0);
});
