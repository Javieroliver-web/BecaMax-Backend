const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const misDatosController = require('../controllers/misDatos.controller');
const { attachUser, requireAuth } = require('../middleware/cookieAuth');
const { requireFetchHeader } = require('../middleware/requireFetchHeader');
const { authLimiter } = require('../middleware/rateLimiter');

router.use(attachUser);
router.use(requireFetchHeader);

router.post('/register', authLimiter, authController.register);
router.post('/resend', authLimiter, authController.resendConfirmation);
router.post('/login', authLimiter, authController.login);
router.post('/forgot-password', authLimiter, authController.forgotPassword);
router.post('/nueva-contrasena', authLimiter, authController.nuevaContrasena);
// Login con Google: navegaciones GET de primer nivel (no fetch), por eso no
// les afecta requireFetchHeader, que solo exige la cabecera en escrituras.
router.get('/google', authLimiter, authController.googleStart);
router.get('/google/callback', authController.googleCallback);
router.post('/logout', authController.logout);
router.get('/session', authController.getSession);
router.post('/update-user', requireAuth, authController.updateUser);
// Eliminar la cuenta con todo lo suyo (art. 17 RGPD).
router.post('/borrar-cuenta', authLimiter, requireAuth, authController.eliminarCuenta);
// Descargar mis datos (arts. 15 y 20 RGPD). authLimiter: es una consulta
// pesada (7 tablas) y no hace falta más de unas pocas veces.
router.get('/mis-datos', authLimiter, requireAuth, misDatosController.exportar);

module.exports = router;
