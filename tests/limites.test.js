'use strict';
// Límite de peticiones. Al pasar la API por el dominio de la web, puede que
// Vercel nos dé la misma IP para mucha gente: una persona no puede dejar sin
// servicio a las demás, y aun así tiene que haber un tope por IP.
const test = require('node:test');
const assert = require('node:assert');
const { supabaseHttp, arrancarApp } = require('./helpers/servidoresFalsos');

let sb; let app;
test.before(async () => { sb = await supabaseHttp(); app = await arrancarApp({ SUPABASE_URL: sb.url }); });
test.after(() => [app, sb].forEach((s) => s?.cerrar()));

const intento = async (email, ip, ua = 'navegador') => (await fetch(`${app.base}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-becamax-client': '1', 'x-forwarded-for': ip, 'user-agent': ua },
  body: JSON.stringify({ email, password: 'x' }),
})).status;

test('20 intentos contra una cuenta la frenan, sin bloquear a otra persona con la misma IP', async () => {
  for (let i = 0; i < 20; i++) assert.notStrictEqual(await intento('ana@example.com', '203.0.113.1', `ua-${i}`), 429);
  assert.strictEqual(await intento('ana@example.com', '203.0.113.1', 'otro'), 429, 'cambiar de navegador no sirve');
  assert.strictEqual(await intento(' ANA@example.com', '203.0.113.1'), 429, 'ni escribirlo de otra forma');
  assert.notStrictEqual(await intento('luis@example.com', '203.0.113.1'), 429);
});

test('hay un tope por IP aunque se cambie de cuenta en cada intento', async () => {
  let cortado = 0;
  for (let i = 0; i < 205; i++) if (await intento(`cuenta${i}@example.com`, '203.0.113.2', `ua-${i}`) === 429) cortado++;
  assert.strictEqual(cortado, 5);
});

test('el límite general es por visitante, no toda la IP a la vez', async () => {
  const ping = async (ua) => (await fetch(`${app.base}/api/ping`, { headers: { 'x-forwarded-for': '203.0.113.3', 'user-agent': ua } })).status;
  for (let i = 0; i < 300; i++) await ping('movil');
  assert.strictEqual(await ping('movil'), 429);
  assert.strictEqual(await ping('portatil'), 200);
});

test('quien pide no puede inventarse la IP: cuenta la última de la cabecera, la que pone Vercel', async () => {
  const r = await fetch(`${app.base}/api/ping`, { headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.9', 'x-real-ip': '1.2.3.4', 'user-agent': 'ip' } });
  assert.strictEqual((await r.json()).ip, '203.0.113.9');
});
