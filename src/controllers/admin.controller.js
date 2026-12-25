const { serverError } = require('../utils/serverError');
const { createClient } = require('@supabase/supabase-js');
const { borrarCuenta } = require('../services/borrarCuenta');

const getSupabaseAdmin = () => {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('Falta configuración de Supabase URL o Service Key en el entorno del servidor.');
  }
  return createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
};

const deleteUser = async (req, res) => {
  try {
    const userIdToDelete = req.params.id;
    const token = req.cookies?.['sb-access-token'];

    if (!token) {
      return res.status(401).json({ status: 'error', message: 'Acceso denegado: Token no proporcionado' });
    }

    const supabaseAdmin = getSupabaseAdmin();
    
    // 1. Validar Token JWT contra Supabase (asegurar de que el peticionario sea quien dice ser)
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
    
    if (authError || !user) {
      return res.status(401).json({ status: 'error', message: 'Acceso denegado: Token inválido o expirado' });
    }

    // 2. Comprobar que el peticionario tiene rol de admin localmente en BecaMax
    const { data: perfil, error: dbError } = await supabaseAdmin
      .from('perfiles')
      .select('rol')
      .eq('user_id', user.id)
      .single();

    if (dbError || !perfil || perfil.rol !== 'admin') {
      return res.status(403).json({ status: 'error', message: 'Prohibido: No tienes permisos de administrador.' });
    }

    // 3. Proteger al admin de borrarse a sí mismo por accidente
    if (user.id === userIdToDelete) {
      return res.status(400).json({ status: 'error', message: 'No puedes borrar tu propia cuenta de administrador.' });
    }

    // 4. Borrar la cuenta y lo que no cae con ella (foto, incidencias, boletín).
    try {
      const { data, error } = await supabaseAdmin.auth.admin.getUserById(userIdToDelete);
      if (error) throw error;
      await borrarCuenta(supabaseAdmin, data.user);
    } catch (deleteError) {
      console.error('Error al eliminar usuario:', deleteError);
      // El detalle se queda en los logs: no devolver textos internos de Supabase.
      return res.status(500).json({ status: 'error', message: 'No se pudo eliminar el usuario.' });
    }

    // Log the action (optional but good practice)
    await supabaseAdmin.from('system_logs').insert([{
      admin_id: user.id,
      user_id: null, // Ya no existe
      action: 'USER_DELETED',
      details: `Usuario ${userIdToDelete} borrado por completo.`
    }]);

    res.status(200).json({ status: 'success', message: 'Usuario eliminado exitosamente del sistema.' });

  } catch (err) {
    console.error('Error no controlado en endpoint admin delete:', err);
    return serverError(res, err, 'admin.deleteUser');
  }
};

const postNews = async (req, res) => {
  try {
    const { content, expiration } = req.body;
    const token = req.cookies?.['sb-access-token'];

    if (!token) {
      return res.status(401).json({ status: 'error', message: 'Acceso denegado: Token no proporcionado' });
    }

    const supabaseAdmin = getSupabaseAdmin();
    
    // 1. Validar Token
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !user) {
      return res.status(401).json({ status: 'error', message: 'Acceso denegado: Token inválido' });
    }

    // 2. Comprobar Admin
    const { data: perfil, error: dbError } = await supabaseAdmin
      .from('perfiles')
      .select('rol')
      .eq('user_id', user.id)
      .single();

    if (dbError || !perfil || perfil.rol !== 'admin') {
      return res.status(403).json({ status: 'error', message: 'Prohibido: No eres administrador.' });
    }

    if (typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ status: 'error', message: 'El contenido de la noticia es obligatorio.' });
    }

    // 3. Calcular Expiración
    let expiresAt = null;
    const now = new Date();
    if (expiration === '24h') {
      expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    } else if (expiration === '7d') {
      expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    } else if (expiration === '1m') {
      expiresAt = new Date(now.setMonth(now.getMonth() + 1));
    }

    // 4. Borrar noticias anteriores (Auto-delete previous)
    await supabaseAdmin.from('noticias').delete().neq('id', '00000000-0000-0000-0000-000000000000');

    // 5. Insertar nueva
    const { data: newNews, error: insertError } = await supabaseAdmin
      .from('noticias')
      .insert([{
        content,
        expires_at: expiresAt,
        created_by: user.id
      }])
      .select()
      .single();

    if (insertError) throw insertError;

    // Log action
    await supabaseAdmin.from('system_logs').insert([{
      admin_id: user.id,
      action: 'NEWS_POSTED',
      details: `Noticia publicada: ${content.substring(0, 50)}...`
    }]);

    res.status(200).json({ status: 'success', data: newNews });

  } catch (err) {
    console.error('Error in postNews:', err);
    return serverError(res, err, 'admin.postNews');
  }
};

const deleteNews = async (req, res) => {
  try {
    const token = req.cookies?.['sb-access-token'];

    if (!token) {
      return res.status(401).json({ status: 'error', message: 'Acceso denegado: Token no proporcionado' });
    }

    const supabaseAdmin = getSupabaseAdmin();

    // 1. Validar Token
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !user) {
      return res.status(401).json({ status: 'error', message: 'Acceso denegado: Token inválido' });
    }

    // 2. Comprobar Admin
    const { data: perfil, error: dbError } = await supabaseAdmin
      .from('perfiles')
      .select('rol')
      .eq('user_id', user.id)
      .single();

    if (dbError || !perfil || perfil.rol !== 'admin') {
      return res.status(403).json({ status: 'error', message: 'Prohibido: No eres administrador.' });
    }

    // 3. Borrar la(s) noticia(s) activa(s) -- en la práctica solo hay una,
    // ver el auto-borrado al publicar en postNews().
    const { error: deleteError } = await supabaseAdmin
      .from('noticias')
      .delete()
      .neq('id', '00000000-0000-0000-0000-000000000000');

    if (deleteError) throw deleteError;

    await supabaseAdmin.from('system_logs').insert([{
      admin_id: user.id,
      action: 'NEWS_DELETED',
      details: 'Noticia global eliminada manualmente desde el panel de admin.'
    }]);

    res.status(200).json({ status: 'success' });

  } catch (err) {
    console.error('Error in deleteNews:', err);
    return serverError(res, err, 'admin.deleteNews');
  }
};

module.exports = {
  deleteUser,
  postNews,
  deleteNews
};
