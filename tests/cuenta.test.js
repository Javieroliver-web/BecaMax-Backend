'use strict';
// Borrar la cuenta y descargar los datos: la política de privacidad promete
// «todos sus datos». Por HTTP contra un Supabase y un Discord falsos.
const test = require('node:test');
const assert = require('node:assert');
const { supabaseHttp, discordFalso, arrancarApp } = require('./helpers/servidoresFalsos');

const ANA = '11111111-1111-4111-8111-111111111111';
const LUIS = '22222222-2222-4222-8222-222222222222';
const usuario = (id, email) => ({ id, email, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' });

let sb; let discord; let app;
test.before(async () => {
  sb = await supabaseHttp();
  discord = await discordFalso();
  app = await arrancarApp({ SUPABASE_URL: sb.url, DISCORD_WEBHOOK_URL: discord.url });
});
test.after(() => [app, sb, discord].forEach((s) => s?.cerrar()));
test.beforeEach(() => {
  sb.usuarios = { [ANA]: usuario(ANA, 'Ana@Example.com'), [LUIS]: usuario(LUIS, 'luis@example.com') };
  sb.sesiones = { 'token-ana': ANA, 'token-luis': LUIS };
  sb.fotos = [`${ANA}/a.jpeg`, `${ANA}/b.jpeg`, `${LUIS}/a.jpeg`];
  sb.tablas = {
    incidencias: [{ id: 1, user_id: ANA, descripcion: 'x' }, { id: 2, user_id: LUIS, descripcion: 'y' }],
    suscriptores_boletin: [{ id: 1, email: 'ana@example.com', token_baja: 'secreto-de-baja', consentimiento_texto: 'Quiero' }, { id: 2, email: 'luis@example.com' }],
    eventos_embudo: [{ id: 1, user_id: ANA }, { id: 2, user_id: LUIS }, { id: 3, user_id: null }],
    system_logs: [{ id: 1, user_id: ANA, details: 'IP: 1.2.3.4' }, { id: 2, user_id: LUIS }],
    perfiles: [{ user_id: ANA, rol: 'user' }, { user_id: LUIS, rol: 'admin' }],
    favoritos: [], filtros_guardados: [], notificaciones: [], alertas_avisos: [{ user_id: ANA, beca_id: 7 }, { user_id: LUIS, beca_id: 8 }],
  };
  sb.fallos = {}; sb.recibidas.length = 0; discord.avisos.length = 0;
});

const borrar = (token, cabeceras = { 'x-becamax-client': '1' }) => fetch(`${app.base}/api/auth/borrar-cuenta`, {
  method: 'POST', headers: { ...cabeceras, ...(token && { cookie: `sb-access-token=${token}` }) },
});
const deAna = (t) => sb.tablas[t].filter((f) => f.user_id === ANA || f.email === 'ana@example.com');

function comprobarQueNoQuedaNadaDeAna() {
  assert.ok(!sb.usuarios[ANA], 'la cuenta');
  assert.deepStrictEqual(sb.fotos, [`${LUIS}/a.jpeg`], 'las fotos, y solo las suyas');
  for (const t of ['incidencias', 'suscriptores_boletin']) {
    assert.strictEqual(deAna(t).length, 0, t);
    assert.ok(sb.tablas[t].length > 0, `${t}: lo de los demás sigue`);
  }
}

test('borrar la cuenta exige sesión y la cabecera de la web', async () => {
  assert.strictEqual((await borrar(null)).status, 401);
  assert.strictEqual((await borrar('inventado')).status, 401);
  assert.strictEqual((await borrar('token-ana', {})).status, 403);
  assert.ok(sb.usuarios[ANA]);
});

test('borrar la cuenta se lleva la foto, las incidencias y el boletín, y solo lo suyo', async () => {
  const r = await borrar('token-ana');
  assert.strictEqual(r.status, 200);
  comprobarQueNoQuedaNadaDeAna();
  assert.ok(r.headers.getSetCookie().some((c) => c.startsWith('sb-access-token=;')), 'cierra la sesión');
});

test('si algo falla a medias, la cuenta sigue y se puede repetir', async () => {
  sb.fallos['DELETE /rest/v1/suscriptores_boletin'] = [500, { message: 'caída' }];
  assert.strictEqual((await borrar('token-ana')).status, 500);
  assert.ok(sb.usuarios[ANA], 'no se borra la cuenta dejando datos sueltos detrás');
  sb.fallos = {};
  assert.strictEqual((await borrar('token-ana')).status, 200);
  comprobarQueNoQuedaNadaDeAna();
});

test('sin el SQL de permisos ejecutado, la cuenta se borra igual y se avisa de lo que queda', async () => {
  sb.fallos['DELETE /rest/v1/incidencias'] = [403, { code: '42501', message: 'permission denied for table incidencias' }];
  assert.strictEqual((await borrar('token-ana')).status, 200);
  assert.ok(!sb.usuarios[ANA]);
  assert.strictEqual(discord.avisos.length, 1);
  assert.match(JSON.stringify(discord.avisos[0]), /delete_account_setup\.sql/);
  assert.doesNotMatch(JSON.stringify(discord.avisos[0]), new RegExp(`${ANA}|example\\.com`, 'i'));
});

test('si el boletín no se ha montado nunca, no queda nada suyo ahí y no se avisa de nada', async () => {
  delete sb.tablas.suscriptores_boletin;
  assert.strictEqual((await borrar('token-ana')).status, 200);
  assert.ok(!sb.usuarios[ANA]);
  assert.strictEqual(discord.avisos.length, 0);
});

test('cuando la borra el administrador se va lo mismo', async () => {
  const r = await fetch(`${app.base}/api/admin/users/${ANA}`, { method: 'DELETE', headers: { cookie: 'sb-access-token=token-luis' } });
  assert.strictEqual(r.status, 200);
  comprobarQueNoQuedaNadaDeAna();
});

test('descargar mis datos incluye el boletín, las fotos y los avisos, sin claves internas', async () => {
  const pedir = async () => (await fetch(`${app.base}/api/auth/mis-datos`, { headers: { cookie: 'sb-access-token=token-ana' } })).json();
  const datos = await pedir();
  assert.strictEqual(datos.boletin.length, 1);
  assert.strictEqual(datos.boletin[0].email, 'ana@example.com');
  const consulta = sb.recibidas.find((x) => x.url.startsWith('/rest/v1/suscriptores_boletin'));
  assert.doesNotMatch(consulta.url, /select=\*|token/, 'los enlaces de baja y confirmación no se piden');
  assert.deepStrictEqual(datos.fotos.map((f) => f.split('/avatars/')[1]), [`${ANA}/a.jpeg`, `${ANA}/b.jpeg`]);
  assert.deepStrictEqual(datos.becas_avisadas.map((a) => a.beca_id), [7]);

  // Los dos SQL todavía sin ejecutar: la descarga sale igual, sin esas partes.
  delete sb.tablas.alertas_avisos;
  delete sb.tablas.suscriptores_boletin;
  const sinSql = await pedir();
  assert.deepStrictEqual(sinSql.becas_avisadas, []);
  assert.deepStrictEqual(sinSql.boletin, []);
  assert.strictEqual(sinSql.cuenta.id, ANA);
});
