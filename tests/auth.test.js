'use strict';
// Recuperar la contraseña, la vuelta de Google y la sesión, por HTTP contra un
// Supabase falso.
const test = require('node:test');
const assert = require('node:assert');
const { supabaseHttp, discordFalso, arrancarApp } = require('./helpers/servidoresFalsos');

const ANA = '11111111-1111-4111-8111-111111111111';
const usuario = (id, email) => ({ id, email, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' });

let sb; let discord; let app;
test.before(async () => {
  sb = await supabaseHttp();
  discord = await discordFalso();
  app = await arrancarApp({ SUPABASE_URL: sb.url, DISCORD_WEBHOOK_URL: discord.url });
});
test.after(() => [app, sb, discord].forEach((s) => s?.cerrar()));
test.beforeEach(() => {
  sb.usuarios = { [ANA]: usuario(ANA, 'ana@example.com') };
  sb.sesiones = { [`token-${ANA}`]: ANA, 'token-del-correo': ANA };
  sb.tablas = { perfiles: [{ user_id: ANA, estado: 'activo' }] };
  sb.cambiosDeUsuario = []; sb.fallos = {}; sb.recibidas.length = 0; discord.avisos.length = 0;
});

const post = (ruta, cuerpo, cookie) => fetch(`${app.base}/api/auth/${ruta}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-becamax-client': '1', ...(cookie && { cookie }) }, body: JSON.stringify(cuerpo),
});
const cookies = (r) => Object.fromEntries(r.headers.getSetCookie().map((c) => c.split(';')[0].split(/=(.*)/s).slice(0, 2)));

// ── Contraseña olvidada ──

test('el correo de recuperación lleva a la página donde se pone la contraseña nueva', async () => {
  assert.strictEqual((await post('forgot-password', { email: 'ana@example.com', captchaToken: 'x' })).status, 200);
  const llamada = sb.recibidas.find((x) => x.url.startsWith('/auth/v1/recover'));
  assert.strictEqual(new URL(llamada.url, 'http://x').searchParams.get('redirect_to'), 'https://becamax.vercel.app/pages/nueva-contrasena');
});

test('con el enlace del correo se cambia la contraseña y se queda dentro', async () => {
  const r = await post('nueva-contrasena', { access_token: 'token-del-correo', refresh_token: `refresco-${ANA}`, password: 'una-clave-nueva' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual((await r.json()).data, { sesion: true });
  assert.deepStrictEqual(sb.cambiosDeUsuario, [{ id: ANA, password: 'una-clave-nueva' }]);
  assert.strictEqual(cookies(r)['sb-access-token'], `token-${ANA}`);
});

test('con un enlace caducado o una contraseña corta no se cambia nada y se explica', async () => {
  const caducado = await post('nueva-contrasena', { access_token: 'caducado', refresh_token: 'x', password: 'una-clave-nueva' });
  assert.strictEqual(caducado.status, 400);
  assert.match((await caducado.json()).message, /caducado/);
  for (const cuerpo of [{ password: 'una-clave-nueva' }, { access_token: 'token-del-correo', password: 'corta' }, { access_token: 'token-del-correo', password: { a: 1 } }]) {
    assert.strictEqual((await post('nueva-contrasena', cuerpo)).status, 400);
  }
  assert.strictEqual(sb.cambiosDeUsuario.length, 0);
  assert.strictEqual(discord.avisos.length, 0);
});

test('una cuenta bloqueada, o sin token para renovar, cambia la contraseña pero no entra', async () => {
  const sinRenovar = await post('nueva-contrasena', { access_token: 'token-del-correo', password: 'una-clave-nueva' });
  assert.deepStrictEqual((await sinRenovar.json()).data, { sesion: false });
  sb.tablas.perfiles[0].estado = 'bloqueado';
  const bloqueada = await post('nueva-contrasena', { access_token: 'token-del-correo', refresh_token: `refresco-${ANA}`, password: 'una-clave-nueva' });
  assert.deepStrictEqual((await bloqueada.json()).data, { sesion: false });
  assert.ok(!cookies(bloqueada)['sb-access-token']);
});

// ── La web llama a la API por su propio dominio (vercel.json de la web) ──

test('Google: empezado en el dominio de la web, la vuelta por el de la API pasa a la web, que tiene la cookie', async () => {
  const pedir = (ruta, cookie) => fetch(app.base + ruta, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  const inicio = await pedir('/api/auth/google?returnUrl=%2Fpages%2Fperfil');
  assert.strictEqual(inicio.status, 303);
  const aSupabase = new URL(inicio.headers.get('location'));
  assert.match(aSupabase.searchParams.get('redirect_to'), /\/api\/auth\/google\/callback$/);
  const pkce = inicio.headers.getSetCookie().find((c) => c.startsWith('sb-google-pkce=')).split(';')[0];

  // Supabase vuelve al dominio de la API, donde el navegador no tiene la cookie.
  const enLaApi = await pedir(`/api/auth/google/callback?code=codigo-${ANA}`);
  const destino = new URL(enLaApi.headers.get('location'));
  assert.strictEqual(destino.origin + destino.pathname, 'https://becamax.vercel.app/api/auth/google/callback');
  assert.strictEqual(destino.searchParams.get('code'), `codigo-${ANA}`);

  // Y en el de la web, con la cookie, se completa.
  const enLaWeb = await pedir(destino.pathname + destino.search, pkce);
  assert.strictEqual(enLaWeb.headers.get('location'), 'https://becamax.vercel.app/pages/perfil');
  assert.strictEqual(cookies(enLaWeb)['sb-access-token'], `token-${ANA}`);

  // Sin cookie tampoco allí: error normal, sin dar vueltas.
  const sinCookie = await pedir(destino.pathname + destino.search);
  assert.strictEqual(sinCookie.headers.get('location'), 'https://becamax.vercel.app/pages/auth?error=google');
});

test('Google con la web antigua (todo en el dominio de la API) sigue funcionando', async () => {
  const inicio = await fetch(`${app.base}/api/auth/google`, { redirect: 'manual' });
  const pkce = inicio.headers.getSetCookie().find((c) => c.startsWith('sb-google-pkce=')).split(';')[0];
  const vuelta = await fetch(`${app.base}/api/auth/google/callback?code=codigo-${ANA}`, { redirect: 'manual', headers: { cookie: pkce } });
  assert.strictEqual(vuelta.headers.get('location'), 'https://becamax.vercel.app/pages/dashboard');
  const cancelado = await fetch(`${app.base}/api/auth/google/callback?error=access_denied`, { redirect: 'manual' });
  assert.strictEqual(cancelado.headers.get('location'), 'https://becamax.vercel.app/pages/auth?error=google');
});

test('la sesión se renueva con la cookie de refresco y sin ella no hay sesión', async () => {
  const r = await fetch(`${app.base}/api/auth/session`, { headers: { cookie: `sb-refresh-token=refresco-${ANA}` } });
  assert.strictEqual((await r.json()).data.session.user.id, ANA);
  assert.strictEqual(cookies(r)['sb-access-token'], `token-${ANA}`);
  const nada = await fetch(`${app.base}/api/auth/session`);
  assert.strictEqual((await nada.json()).data.session, null);
});

test('ninguna caché intermedia puede guardar una respuesta de la API', async () => {
  for (const ruta of ['/api/auth/session', '/api/db/perfiles?select=*', '/api/becas', '/api/no-existe']) {
    assert.match((await fetch(app.base + ruta)).headers.get('cache-control') || '', /no-store/, ruta);
  }
});

test('/api/ping dice con qué IP te ve la API, para comprobar el límite tras publicar', async () => {
  assert.match((await (await fetch(`${app.base}/api/ping`, { headers: { 'x-forwarded-for': '203.0.113.9' } })).json()).ip, /203\.0\.113\.9/);
});
