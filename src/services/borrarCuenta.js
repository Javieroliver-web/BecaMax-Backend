// Borrar una cuenta y todo lo que no cae solo con ella. Lo usan «Eliminar
// cuenta» (Configuración) y el panel de administración.
//
// Al borrar el usuario de Auth se van en cascada su perfil, favoritos, alertas
// y notificaciones. NO se iban la foto (está en Storage, que no entiende de
// cascadas), el texto de sus incidencias ni su suscripción al boletín. Los
// pasos de uso se quedan sin dueño (ON DELETE SET NULL): ya no son de nadie.
//
// El usuario se borra lo ÚLTIMO: si algo falla antes, la cuenta sigue y se
// puede repetir; al revés quedarían datos sueltos que nadie sabría de quién son.
const { notifyDiscord } = require('../utils/discordAlert');

const FOTOS_POR_PAGINA = 100;
const SIN_PERMISO = '42501';                              // falta ejecutar un SQL: los datos siguen ahí
const SIN_TABLA = new Set(['42P01', 'PGRST205']);         // no hay tabla, así que tampoco hay nada suyo que borrar

async function borrarFotos(supabase, id) {
  const bucket = supabase.storage.from('avatars');
  for (;;) {
    const { data, error } = await bucket.list(id, { limit: FOTOS_POR_PAGINA });
    if (error) throw new Error(`fotos: ${error.message}`);
    if (!data?.length) return;
    const { error: e2 } = await bucket.remove(data.map((f) => `${id}/${f.name}`));
    if (e2) throw new Error(`fotos: ${e2.message}`);
    if (data.length < FOTOS_POR_PAGINA) return;
  }
}

/** @param {object} supabase  Cliente con la clave de servicio.  @param {{id: string, email?: string}} usuario */
async function borrarCuenta(supabase, { id, email }) {
  await borrarFotos(supabase, id);

  const pendientes = [];
  const borrarFilas = async (tabla, columna, valor) => {
    const { error } = await supabase.from(tabla).delete().eq(columna, valor);
    if (!error || SIN_TABLA.has(error.code)) return;
    if (error.code !== SIN_PERMISO) throw new Error(`${tabla}: ${error.message}`);
    pendientes.push(`${tabla}: ${error.message}`);
  };
  await borrarFilas('incidencias', 'user_id', id);
  // En el boletín el correo se guarda siempre en minúsculas.
  if (email) await borrarFilas('suscriptores_boletin', 'email', email.trim().toLowerCase());

  const { error } = await supabase.auth.admin.deleteUser(id);
  if (error) throw new Error(`usuario: ${error.message}`);

  // Un permiso que falta no puede impedir que alguien se vaya, pero hay que saberlo.
  if (pendientes.length > 0) {
    await notifyDiscord('Cuenta borrada, pero han quedado datos por falta de permisos', {
      error: pendientes.join('\n'), fields: { 'Qué hacer': 'Ejecutar supabase/delete_account_setup.sql en Supabase.' },
    });
  }
}

module.exports = { borrarCuenta };
