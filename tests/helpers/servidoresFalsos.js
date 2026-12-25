'use strict';
// Servidores locales de mentira para probar la app entera por HTTP, sin red:
// un Supabase (PostgREST + Auth + Storage, solo lo que usa el backend), un
// Resend y un Discord. Apuntan lo que les llega para poder comprobarlo.
const http = require('node:http');

const JSON_CT = { 'content-type': 'application/json' };

function escuchar(manejador) {
  const servidor = http.createServer((req, res) => {
    const trozos = [];
    req.on('data', (c) => trozos.push(c));
    req.on('end', () => manejador(req, res, Buffer.concat(trozos)));
  });
  return new Promise((ok) => servidor.listen(0, '127.0.0.1', () => ok({
    servidor, url: `http://127.0.0.1:${servidor.address().port}`,
    cerrar: () => { servidor.closeAllConnections?.(); servidor.close(); },
  })));
}

// Filtros de PostgREST que usa el backend. Lo que no se entienda, lanza: así
// un filtro nuevo no pasa las pruebas sin que nadie lo haya simulado.
function cumple(fila, campo, expresion) {
  const valor = fila[campo] ?? null;
  const [, negado, op, resto] = /^(not\.)?(eq|neq|gte|lte|lt|gt|is|in)\.(.*)$/s.exec(expresion) || [];
  if (!op) throw new Error(`filtro sin simular: ${campo}=${expresion}`);
  const comparar = {
    eq: () => String(valor) === resto,
    neq: () => String(valor) !== resto,
    gte: () => valor !== null && String(valor) >= resto,
    lte: () => valor !== null && String(valor) <= resto,
    gt: () => valor !== null && String(valor) > resto,
    lt: () => valor !== null && String(valor) < resto,
    is: () => (resto === 'null' ? valor === null : String(valor) === resto),
    in: () => resto.slice(1, -1).split(',').map((v) => v.replace(/^"|"$/g, '')).includes(String(valor)),
  }[op]();
  return negado ? !comparar : comparar;
}

const NO_SON_FILTROS = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);

/**
 * @param {object} o
 * @param {Record<string, object[]>} o.tablas   Filas por tabla. Una tabla que no esté da el error de PostgREST «no existe».
 * @param {Record<string, string[]>} [o.unicos] Columnas de la clave única (compuesta) por tabla.
 * @param {Record<string, object>} [o.usuarios] id → usuario de Auth.
 * @param {Record<string, string>} [o.sesiones] access token → id de usuario.
 */
async function supabaseHttp({ tablas = {}, unicos = {}, usuarios = {}, sesiones = {}, fotos = [] } = {}) {
  const estado = { tablas, unicos, usuarios, sesiones, fotos, recibidas: [], fallos: {} };
  let secuencia = 5000;

  const { servidor, url, cerrar } = await escuchar((req, res, cuerpoCrudo) => {
    const u = new URL(req.url, 'http://falso');
    const texto = cuerpoCrudo.toString('utf8');
    estado.recibidas.push({ method: req.method, url: req.url, headers: req.headers, cuerpo: texto });
    const responder = (status, cuerpo) => { res.writeHead(status, JSON_CT); res.end(cuerpo === undefined ? '' : JSON.stringify(cuerpo)); };
    const json = () => (texto ? JSON.parse(texto) : null);
    const token = String(req.headers.authorization || '').replace('Bearer ', '');

    // Fallos a propósito: { 'POST /rest/v1/becas': [500, { message }] }
    const fallo = estado.fallos[`${req.method} ${u.pathname}`];
    if (fallo) return responder(...fallo);

    if (u.pathname === '/auth/v1/user') {
      const usuario = estado.usuarios[estado.sesiones[token]];
      if (!usuario) return responder(401, { message: 'invalid JWT' });
      if (req.method === 'PUT') estado.cambiosDeUsuario = [...(estado.cambiosDeUsuario || []), { id: usuario.id, ...json() }];
      return responder(200, usuario);
    }
    if (u.pathname === '/auth/v1/logout') return responder(204);
    if (u.pathname === '/auth/v1/recover') return responder(200, {});
    if (u.pathname === '/auth/v1/token') {
      // refresh_token (renovar) o pkce (la vuelta de Google: auth_code 'codigo-<id>').
      const id = String(json()?.refresh_token || json()?.auth_code || '').replace(/^(refresco|codigo)-/, '');
      const pkce = u.searchParams.get('grant_type') === 'pkce';
      const usuario = (!pkce || json().code_verifier) && estado.usuarios[id];
      if (!usuario) return responder(400, { error_code: 'invalid_grant', msg: 'Invalid Refresh Token' });
      return responder(200, { access_token: `token-${id}`, refresh_token: `refresco-${id}`, expires_in: 3600, token_type: 'bearer', user: usuario });
    }
    const admin = /^\/auth\/v1\/admin\/users\/([^/]+)$/.exec(u.pathname);
    if (admin) {
      const usuario = estado.usuarios[admin[1]];
      if (!usuario) return responder(404, { msg: 'User not found' });
      if (req.method === 'DELETE') { delete estado.usuarios[admin[1]]; return responder(200, {}); }
      return responder(200, usuario);
    }

    if (u.pathname === '/storage/v1/object/list/avatars') {
      const { prefix } = json();
      const carpeta = prefix.endsWith('/') ? prefix : `${prefix}/`;
      return responder(200, estado.fotos.filter((f) => f.startsWith(carpeta)).map((f) => ({ name: f.slice(carpeta.length), id: f })));
    }
    if (u.pathname === '/storage/v1/object/avatars' && req.method === 'DELETE') {
      const { prefixes } = json();
      estado.fotos = estado.fotos.filter((f) => !prefixes.includes(f));
      return responder(200, []);
    }

    const tabla = /^\/rest\/v1\/([a-z_]+)$/.exec(u.pathname)?.[1];
    if (!tabla) return responder(200, {});
    if (!estado.tablas[tabla]) return responder(404, { code: 'PGRST205', message: `Could not find the table 'public.${tabla}' in the schema cache` });
    const filas = estado.tablas[tabla];
    const prefer = String(req.headers.prefer || '');
    const clave = (f) => (estado.unicos[tabla] || []).map((c) => String(f[c])).join('|');

    if (req.method === 'POST') {
      const nuevas = [json()].flat().map((f) => ({ id: ++secuencia, ...f }));
      const guardadas = [];
      for (const f of nuevas) {
        const repetida = estado.unicos[tabla] && filas.some((x) => clave(x) === clave(f));
        if (repetida && prefer.includes('ignore-duplicates')) continue;
        if (repetida) return responder(409, { code: '23505', message: 'duplicate key' });
        filas.push(f); guardadas.push(f);
      }
      return responder(201, prefer.includes('return=representation') ? guardadas : undefined);
    }
    let elegidas;
    try {
      elegidas = filas.filter((f) => [...u.searchParams].every(([c, v]) => NO_SON_FILTROS.has(c) || cumple(f, c, v)));
    } catch (err) {
      return responder(400, { message: err.message });
    }
    if (req.method === 'PATCH') { for (const f of elegidas) Object.assign(f, json()); }
    if (req.method === 'DELETE') estado.tablas[tabla] = filas.filter((f) => !elegidas.includes(f));
    const limite = Number(u.searchParams.get('limit')) || Infinity;
    elegidas = elegidas.slice(0, limite);
    if (String(req.headers.accept).includes('vnd.pgrst.object')) {
      return elegidas.length === 1 ? responder(200, elegidas[0]) : responder(406, { code: 'PGRST116', message: 'no rows' });
    }
    return responder(200, elegidas);
  });
  return Object.assign(estado, { servidor, url, cerrar });
}

async function resendFalso() {
  const estado = { enviados: [], intentos: 0, rechazar: null };
  const { url, cerrar } = await escuchar((req, res, cuerpo) => {
    estado.intentos++;
    const correo = JSON.parse(cuerpo.toString('utf8') || '{}');
    const error = typeof estado.rechazar === 'function' ? estado.rechazar(correo) : estado.rechazar;
    if (error) { res.writeHead(error.statusCode || 403, JSON_CT); return res.end(JSON.stringify(error)); }
    estado.enviados.push(correo);
    res.writeHead(200, JSON_CT);
    return res.end('{"id":"correo-1"}');
  });
  return Object.assign(estado, { url, cerrar });
}

async function discordFalso() {
  const estado = { avisos: [] };
  const { url, cerrar } = await escuchar((req, res, cuerpo) => {
    estado.avisos.push(JSON.parse(cuerpo.toString('utf8')));
    res.writeHead(204); res.end();
  });
  return Object.assign(estado, { url, cerrar });
}

// Arranca la app real en un puerto libre con esas direcciones. Las variables se
// fijan ANTES de cargarla: dotenv no pisa las que ya existen (el .env no se usa).
async function arrancarApp(env) {
  Object.assign(process.env, {
    SUPABASE_ANON_KEY: 'clave-anonima-de-prueba', SUPABASE_SERVICE_KEY: 'clave-servicio-de-prueba',
    FRONTEND_URL: 'https://becamax.vercel.app', BACKEND_URL: '', DISCORD_WEBHOOK_URL: '', RESEND_API_KEY: '', BOLETIN_FROM: '',
    UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '', CRON_SECRET: '', VERCEL: '1', ...env,
  });
  const app = require('../../src/app');
  const servidor = app.listen(0, '127.0.0.1');
  await new Promise((ok) => servidor.once('listening', ok));
  return { base: `http://127.0.0.1:${servidor.address().port}`, cerrar: () => { servidor.closeAllConnections?.(); servidor.close(); } };
}

module.exports = { supabaseHttp, resendFalso, discordFalso, arrancarApp };
