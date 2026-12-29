// Buscaflor · quién ve qué (18-12-2026)
// Javier (diazjavierme@gmail.com): todo. Resumen y Pedidos solo los ve él (Javier, 18-12-2026).
// Cuenta compartida de los repartidores (facturasbuscaflor@gmail.com): Reparto y Equipo.
// Mermas la ven los mismos que Equipo: el personal propio, no Cecotrans (29-12-2026).
// Cada repartidor con su móvil y PIN: Reparto, y Equipo si Javier se lo marca (Cecotrans: solo Reparto) en Reparto › Menú › Repartidores y accesos
// (se guarda en buscaflor/configPedidos/accesos/<uid> y las reglas de Firebase lo respetan).
// Los repartidores entran con su móvil (600123456) y su PIN: el móvil se convierte en su email de acceso
function bfEmailDeLogin(t){ var n=String(t||'').replace(/[\s.\-()]/g,'').replace(/^(\+34|0034)/,''); return /^[67]\d{8}$/.test(n) ? n+'@reparto.rosasdebuscaflor.com' : String(t||'').trim(); }
var BF_JAVIER = 'diazjavierme@gmail.com', BF_COMPARTIDA = 'facturasbuscaflor@gmail.com';
function bfPermisos(u, db){
  var em = (u && u.email || '').toLowerCase();
  if (em === BF_JAVIER) return Promise.resolve({ javier:true, resumen:true, pedidos:true, reparto:true, equipo:true, oficina:true, equipoId:'javier' });
  if (em === BF_COMPARTIDA) return Promise.resolve({ resumen:false, pedidos:false, reparto:true, equipo:true, oficina:true, compartida:true });
  if (!u) return Promise.resolve({ resumen:false, pedidos:false, reparto:false, equipo:false });
  return db.ref('buscaflor/configPedidos/accesos/' + u.uid).once('value').then(function(s){
    var a = s.val() || {};
    return { resumen:false, pedidos:false, reparto:a.reparto===true, equipo:a.equipo===true, oficina:a.oficina===true, com:a.com||null };
  }, function(){ return { resumen:false, pedidos:false, reparto:false, equipo:false }; });
}
// Avisa a la app general (app.html) de qué pestañas tiene que enseñar
function bfAvisarMarco(p){
  try { localStorage.setItem('bf_permisos', JSON.stringify(p)); localStorage.setItem('bf_sin_resumen', p.resumen ? '' : '1'); } catch(e){}
  try { if (window.top !== window.self) window.parent.postMessage({ bf:'usuario', sinResumen: !p.resumen, permisos: p }, '*'); } catch(e){}
}
// Página sin permiso: dentro de la app general solo avisa (la pestaña se oculta); suelta, manda a la primera que sí puede
function bfSinPermiso(){
  var p = {}; try { p = JSON.parse(localStorage.getItem('bf_permisos') || '{}'); } catch(e){}
  if (window.top === window.self) {
    var ir = p.reparto ? 'reparto.html' : p.pedidos ? 'pedidos.html' : null;
    if (ir && location.pathname.indexOf(ir) < 0) { location.replace(ir); return; }
  }
  document.body.innerHTML = '<div style="padding:40px 24px;font-family:system-ui,sans-serif;color:#444">Esta parte no está disponible con tu cuenta. <a href="#" onclick="firebase.auth().signOut();return false">Cerrar sesión</a></div>';
}
// Al cerrar sesión se olvida quién era (la pestaña Equipo lo lee de aquí)
window.addEventListener('load', function(){
  try { firebase.auth().onAuthStateChanged(function(u){ if (!u) { try { localStorage.removeItem('bf_permisos'); } catch(e){} } }); } catch(e){}
});
