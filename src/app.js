const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { globalLimiter: limiter } = require('./middleware/rateLimiter');

const app = express();

// Vercel siempre corre detrás de su propio proxy/edge -- sin esto,
// express-rate-limit (y cualquier lectura de req.ip) puede detectar mal la
// IP real del cliente detrás de X-Forwarded-For.
app.set('trust proxy', 1);

// 1. Seguridad de Cabeceras (Helmet)
app.use(helmet());

// 2. CORS Restringido (Ajsutar origen según tu URL de Vercel)
// Va ANTES del rate limiter a propósito: si el limiter corriera primero,
// una petición rechazada con 429 nunca llegaría a pasar por este
// middleware, así que su respuesta saldría sin cabeceras CORS -- el
// navegador lo ve como un opaco "Failed to fetch" en vez de un 429 con
// mensaje claro (bug real encontrado en producción, con el rate limit
// agotado de verdad por trafico de pruebas).
// `origin` como función: solo refleja Access-Control-Allow-Origin cuando
// coincide exactamente con el origen permitido, en vez de devolver siempre
// un string fijo (que no validaba nada -- cualquier Origin recibía la misma
// cabecera, aunque no le sirviera de nada sin poder forjar el Bearer token).
const FRONTEND_ORIGIN = process.env.FRONTEND_URL || 'https://becamax.vercel.app';
const corsOptions = {
  origin: (origin, callback) => {
    // Peticiones sin Origin (curl, apps nativas, server-to-server) se permiten:
    // no hay navegador de por medio que necesite CORS.
    if (!origin || origin === FRONTEND_ORIGIN) return callback(null, true);
    callback(null, false);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  // Sin lista fija: supabase-js manda cabeceras propias (accept-profile,
  // content-profile, x-retry-count...) que van cambiando entre versiones --
  // una lista fija se queda desactualizada y el navegador bloquea el
  // preflight antes de que la peticion llegue al servidor (bug real
  // encontrado en produccion: rompia perfil/favoritos/alertas por completo).
  // Sin `allowedHeaders`, el paquete `cors` refleja automaticamente lo que
  // el propio preflight del navegador pide en Access-Control-Request-Headers.
  exposedHeaders: ['Content-Range'],
  // Necesario para que el navegador envie/reciba las cookies httpOnly de
  // sesion: sin esto, el fetch del frontend con credentials:'include' no
  // sirve de nada aunque el backend ponga Set-Cookie.
  credentials: true
};
app.use(cors(corsOptions));

// Todo lo de la API es de quien lo pide (su sesión, sus datos): que no lo guarde
// ninguna caché por el camino. La web la llama a través de su propio dominio
// (rewrites de su vercel.json) y ahí hay una CDN en medio.
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// 3. Limitador de peticiones - 300 cada 15 min por visitante, con tope por IP.
// Usa Upstash Redis (compartido entre invocaciones serverless) si está
// configurado; si no, cae a un limiter en memoria. Ver middleware/rateLimiter.js.
app.use(limiter);

app.use(cookieParser());
app.use(express.json());
// Express 5 deja req.body sin definir si la petición no trae cuerpo, y todo lo
// que hace `const { x } = req.body` acababa en un error 500 con su aviso.
app.use((req, res, next) => { req.body ??= {}; next(); });

// Routes
const becasRoutes     = require('./routes/becas.routes');
const adminRoutes     = require('./routes/admin.routes');
const alertsRoutes    = require('./routes/alerts.routes');
const bdnsRoutes      = require('./routes/bdns.routes');
const difusionRoutes  = require('./routes/difusion.routes');
const boletinRoutes   = require('./routes/boletin.routes');
const authRoutes      = require('./routes/auth.routes');
const dbRoutes        = require('./routes/db.routes');
const storageRoutes   = require('./routes/storage.routes');
const consentimientoRoutes = require('./routes/consentimiento.routes');

app.use('/api/becas',     becasRoutes);
app.use('/api/admin',     adminRoutes);
app.use('/api/alerts',    alertsRoutes);
app.use('/api/bdns',      bdnsRoutes);
app.use('/api/difusion',  difusionRoutes);
app.use('/api/boletin',   boletinRoutes);
app.use('/api/auth',      authRoutes);
app.use('/api/db',        dbRoutes);
app.use('/api/storage',   storageRoutes);
app.use('/api/consentimiento', consentimientoRoutes);

// Rutas de prueba. `ip` es la de quien pregunta, tal como la ve el límite de
// peticiones: para comprobar que a través de la web no sale la de Vercel.
app.get('/api/ping', (req, res) => {
  res.json({ message: 'Pong! El servidor BecaMax está funcionando correctamente.', status: 'success', ip: req.ip });
});

// 404 para cualquier ruta que no exista. Va la última, después de todas las
// rutas: sin esto Express responde con su página HTML "Cannot GET /...", que
// el frontend no sabe leer (espera JSON como en el resto de errores) y además
// revela que por detrás hay Express.
app.use((req, res) => {
  res.status(404).json({ status: 'error', message: 'Ruta no encontrada' });
});

// Errores no controlados en cualquier ruta (Express 5 también recoge aquí los
// rechazos de funciones async). Sin esto, Express respondía su página HTML de
// error y el fallo solo quedaba en los logs de Vercel, que nadie mira.
const { avisarCadaTanto } = require('./utils/discordAlert');
// eslint-disable-next-line no-unused-vars
app.use(async (err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  // Los 4xx los provoca el cliente (JSON mal formado, cuerpo demasiado grande...):
  // se responden, pero no se avisa, o cualquiera podría llenar el canal.
  if (status >= 500) {
    console.error('[Error no controlado]', req.method, req.path, err);
    // La clave no lleva la ruta: la elige quien hace la petición.
    await avisarCadaTanto(`no-controlado|${err.message}`, 10, `API: error no controlado en ${req.method} ${req.path}`, { error: err });
  }
  if (res.headersSent) return;
  res.status(status).json({ status: 'error', message: status >= 500 ? 'Error interno del servidor' : 'Petición no válida' });
});

module.exports = app;
