// Proxy hacia Supabase Storage, solo para lo que hace la web: subir la foto de
// perfil propia. La policy del bucket sigue decidiendo por su lado; este proxy
// traduce la cookie httpOnly en el Authorization real y, desde el 25/12/2026,
// no reenvía la ruta que le den: comprueba sus dos trozos y la escribe él. Con
// la ruta tal cual, «object/avatars/%2e%2e/…» llegaba a cualquier tabla o a la
// cuenta de Supabase, saltándose los PERMISOS de dbProxy.
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

const SKIP_HEADERS = new Set([
  'host', 'connection', 'content-length', 'cookie',
  'authorization', 'apikey', 'origin', 'referer'
]);

// Sin «%», barras invertidas ni carpetas: con estos caracteres no hay forma de
// salir de la carpeta. La web guarda «<id>/<id>-0.123.jpeg» (js/perfil.js).
const RUTA_FOTO = /^object\/avatars\/([A-Za-z0-9-]+)\/([A-Za-z0-9_-][A-Za-z0-9._-]{0,150}\.(?:jpe?g|png|webp))$/i;

const empiezaPor = (b, ...bytes) => bytes.every((x, i) => b[i] === x);
const ES_IMAGEN = {
  'image/jpeg': (b) => empiezaPor(b, 0xff, 0xd8, 0xff),
  'image/png': (b) => empiezaPor(b, 0x89, 0x50, 0x4e, 0x47),
  'image/webp': (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
};
const esImagen = (tipo, bytes) => Object.hasOwn(ES_IMAGEN, tipo) && ES_IMAGEN[tipo](bytes);

// supabase-js manda la foto como formulario (el archivo y el campo
// cacheControl); se admite también el archivo suelto.
async function soloLlevaImagenes(req) {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) return false;
  const tipo = String(req.headers['content-type'] || '').toLowerCase();
  if (!tipo.startsWith('multipart/form-data')) return esImagen(tipo.split(';')[0].trim(), req.body);
  try {
    const campos = await new Response(req.body, { headers: { 'content-type': req.headers['content-type'] } }).formData();
    const archivos = [...campos.values()].filter((v) => typeof v !== 'string');
    if (archivos.length !== 1) return false;
    return esImagen(archivos[0].type, Buffer.from(await archivos[0].arrayBuffer()));
  } catch {
    return false;   // formulario mal formado
  }
}

async function proxyStorage(req, res) {
  if (!req.accessToken) {
    return res.status(401).json({ status: 'error', message: 'No autenticado' });
  }
  const [resourcePath] = req.url.slice(1).split('?');
  const [, carpeta, archivo] = RUTA_FOTO.exec(resourcePath) || [];
  if (!['POST', 'PUT'].includes(req.method) || !resourcePath.startsWith('object/avatars/') || carpeta !== req.user.id) {
    return res.status(403).json({ status: 'error', message: 'Operación no permitida' });
  }
  if (!(await soloLlevaImagenes(req))) {
    return res.status(415).json({ status: 'error', message: 'La foto tiene que ser JPG, PNG o WebP.' });
  }

  const targetUrl = `${SUPABASE_URL}/storage/v1/object/avatars/${carpeta}/${archivo}`;

  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (!SKIP_HEADERS.has(k) && typeof v === 'string') headers[k] = v;
  }
  headers['apikey'] = SUPABASE_ANON_KEY;
  headers['authorization'] = `Bearer ${req.accessToken}`;

  const init = { method: req.method, headers, body: req.body };

  try {
    const upstream = await fetch(targetUrl, init);
    const bodyText = await upstream.text();
    res.status(upstream.status);
    const contentType = upstream.headers.get('content-type');
    if (contentType) res.set('Content-Type', contentType);
    res.send(bodyText);
  } catch (err) {
    res.status(502).json({ status: 'error', message: 'Error al conectar con el almacenamiento' });
  }
}

module.exports = { proxyStorage };
