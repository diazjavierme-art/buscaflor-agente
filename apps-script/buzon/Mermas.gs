/**
 * Buzón Buscaflor · Mermas y quejas de clientes (29-12-2026, Javier)
 *
 * El equipo apunta las mermas con fotos en la pestaña Mermas de la app (mermas.html). Desde aquí:
 *  1) publicarCatalogoMermas_ (cada hora): deja en buscaflor/mermas/catalogo todos los proveedores y las líneas de sus facturas de las
 *     dos últimas semanas (fincas, compras nacionales y Verdnatura). SIN precios: lo ve todo el equipo.
 *  2) atenderMermas_ (cada 5 min, desde atenderEstadosCuenta): pasa las fotos a la carpeta del proveedor, junto a sus facturas pendientes,
 *     «01 Importación / Por proveedor / <Proveedor> / Pendientes de pago / Mermas / <fecha flor>» (los de España, en «04 Gastos España / Mermas»),
 *     apunta la merma en la hoja «Registro de mermas» (01 Importación), pone el precio de la factura en mermasOficina (solo Javier)
 *     y borra las fotos grandes de Firebase. El cruce de pagos solo mira los archivos sueltos de «Pendientes de pago», no sus subcarpetas.
 *  3) Manda al proveedor el correo que Javier ha revisado y enviado desde la app (mermasOficina/envios), con las fotos adjuntas.
 *     Nunca sale un correo sin que Javier pulse «Enviar reclamación»: en mermasOficina solo puede escribir él.
 *
 * buscaflor/mermas/cola/<id> = 'parte' | 'envio' dice qué hay pendiente: si está vacía no se lee nada más.
 * No hay que instalar nada: usa los activadores que ya existen.
 */
var ME_CARPETA = 'Mermas';
var ME_SIN_PROVEEDOR = 'Mermas sin proveedor';
var ME_DIAS_CATALOGO = 16;   // dos semanas (Javier) más los dos días que tarda la flor desde la fecha de la factura
var ME_DIAS_PRECIO = 60;     // para poner el precio a una merma aunque su factura ya no salga en la app
var ME_MAX_ADJUNTOS = 20 * 1024 * 1024;   // Gmail admite 25 MB por correo
var ME_CABECERA = ['Id', 'Fecha', 'Tipo', 'Cliente', 'Variedad', 'Medida', 'Proveedor', 'Factura', 'HAWB', 'Guía', 'Cantidad', 'Venían', 'Unidad', 'Problema', 'Nota',
  'Apuntada por', 'Estado', 'Reclamado', 'Abonado', 'Moneda', 'Correo enviado', 'Carpeta'];

function me_clave_(s) { return String(s == null ? '' : s).replace(/[.#$\/\[\]\s]+/g, '-'); }

/** Para comparar nombres de proveedor: «HNOS. PALACIOS» = «Hnos. Palacios». */
function me_igual_(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
/** TFDC SAS factura por The Farm Direct (Javier, 29-12-2026): en Mermas sale con ese nombre y va a su carpeta. */
function me_finca_(n) { return /^tfdc\b/i.test(n) ? 'The Farm Direct' : n; }
/** Un nombre todo en mayúsculas se escribe normal («FLORES MIRANDA» → «Flores Miranda»), para que salga una sola vez. */
function me_nombreEs_(s) {
  s = String(s || '').trim();
  return s !== s.toUpperCase() ? s : s.toLowerCase().replace(/(^|[\s.\-])([a-zñáéíóú])/g, function (_, a, b) { return a + b.toUpperCase(); });
}

function me_dia_(s) { return (String(s || '').match(/^\d{4}-\d{2}-\d{2}/) || [''])[0]; }

/**
 * Líneas de las facturas recientes → [{i, v variedad, m medida, t tipo, q cantidad facturada, u unidad, tp tallos por paquete,
 * f proveedor, p 'EXT'|'ES', n factura, h HAWB, a guía, d fecha, usd precio (de un tallo, o de una unidad en España)}]
 */
function me_lineas_(docs, nac, dias) {
  var desde = Utilities.formatDate(new Date(Date.now() - dias * 864e5), EE_ZONA, 'yyyy-MM-dd'), hoy = Utilities.formatDate(new Date(), EE_ZONA, 'yyyy-MM-dd'), out = [], vistas = {}, usados = {};
  var poner = function (o) {
    var k = me_clave_([o.a || o.d, o.f, o.n, o.v, o.m].join('_'));
    usados[k] = (usados[k] || 0) + 1; if (usados[k] > 1) k += '_' + usados[k];
    o.i = k; out.push(o);
  };
  // Solo lo que voló de verdad, con el mismo control que el inventario: una factura cuyo HAWB no está en la Final Alert o la
  // Master de esa guía se quedó en origen y no sale (cuando vuele en otra guía, reubicarPorHawb_ la pasa y entonces aparece)
  var porGuia = {}, vuelan = {};
  Object.keys(docs).forEach(function (id) { var d = docs[id]; if (d.awb) (porGuia[d.awb] = porGuia[d.awb] || []).push(d); });
  Object.keys(porGuia).forEach(function (a) { vuelan[a] = hawbsDelVuelo_(porGuia[a]); });
  Object.keys(docs).reverse().forEach(function (id) {   // la última lectura de una factura repetida es la que vale
    var x = docs[id], f = x.data || {};
    if (x.tipo !== 'FINCA' || !x.awb || !Array.isArray(f.lineas)) return;
    var fecha = me_dia_(f.fecha) || me_dia_(x.nombre);
    if (!fecha || fecha < desde) return;
    var hs = hawbsFactura_(f), hv = vuelan[x.awb];
    if (hv && hs.length && !hs.some(function (h) { return hv.set[h]; })) return;
    corregirTipoOtros_(f);
    var finca = me_finca_(provFactura_(f)), kf = [finca, f.numero, normHawb_(f.hawb), x.awb].join('|');
    if (vistas[kf]) return; vistas[kf] = 1;
    // La misma flor en dos cajas de la factura (mismo paquete y precio) es una sola línea: «4 de 24», no 14 y 10 por separado
    var juntas = {};
    f.lineas.forEach(function (l) {
      if (!l || !l.variedad || String(l.tipo).toUpperCase() === 'OTROS') return;
      var kl = [l.variedad, l.medida || '', Number(l.tallos_paquete) || 0, Number(l.usd_tallo) || 0].join('|');
      if (juntas[kl]) juntas[kl].paquetes += Number(l.paquetes) || 0;
      else juntas[kl] = Object.assign({}, l, { paquetes: Number(l.paquetes) || 0 });
    });
    Object.keys(juntas).forEach(function (kl) {
      var l = juntas[kl], tp = Number(l.tallos_paquete) || 0;
      poner({ v: String(l.variedad), m: String(l.medida || ''), t: String(l.tipo || ''), q: l.paquetes, u: tp === 1 ? 'tallos' : 'paquetes', tp: tp,
        f: finca, p: 'EXT', n: String(f.numero || ''), h: String(f.hawb || ''), a: x.awb, d: fecha, usd: Number(l.usd_tallo) || 0 });
    });
  });
  // Proveedores de España: compras nacionales y tickets de Verdnatura (los abonos no)
  var es = function (prov, num, fecha, l, nombre) {
    if (!l || !nombre || !(Number(l.cantidad) > 0) || !fecha || fecha < desde || fecha > hoy) return;   // lo de mañana aún no ha llegado
    poner({ v: String(nombre).replace(/^[·\s]+/, ''), m: '', t: '', q: Number(l.cantidad), u: 'unidades', tp: 0, f: prov, p: 'ES', n: String(num || ''), h: '', a: '', d: fecha, usd: Number(l.precio) || 0 });
  };
  Object.keys(nac.compras || {}).forEach(function (id) {
    var c = nac.compras[id] || {}; if (!c.nombre) return;
    me_lista_(c.lineas).forEach(function (l) { es(me_nombreEs_(c.nombre), c.referencia, me_dia_(c.fecha), l, l && l.descripcion); });
  });
  Object.keys(nac.verdnatura || {}).forEach(function (id) {
    var t = nac.verdnatura[id] || {}; if (t.abono) return;
    me_lista_(t.lineas).forEach(function (l) { es('Verdnatura', t.numero || id, me_dia_(t.entrega), l, l && l.nombre); });
  });
  return out;
}
function me_lista_(x) { return Array.isArray(x) ? x : Object.keys(x || {}).map(function (k) { return x[k]; }); }
function me_nacionales_() { return { compras: ee_fbRaiz('GET', 'comprasNacionales') || {}, verdnatura: ee_fbRaiz('GET', 'verdnatura/tickets') || {} }; }

/** Todos los proveedores: los de «Por proveedor» (sin transitarios; los grupos, por empresa), los nacionales y los de las facturas. */
function me_proveedores_(lineas, nac) {
  // Carpetas antiguas con el nombre a medias («Thanks», «Monterosaslimitada») son el mismo proveedor que «Thanks Flowers» y «Monterosas»
  var out = {}, vistos = [], poner = function (n, p) {
    n = String(n || '').trim(); var k = me_igual_(n);
    if (!k || k === 'buscaflor' || vistos.some(function (v) { return v === k || (Math.min(v.length, k.length) > 4 && (v.indexOf(k) === 0 || k.indexOf(v) === 0)); })) return;
    vistos.push(k); out[me_clave_(n)] = { n: n, p: p };
  };
  lineas.forEach(function (l) { poner(l.f, l.p); });
  var it = getOrCreatePath_([FOLDERS.IMPORTACION, 'Por proveedor']).getFolders();
  while (it.hasNext()) {
    var n = it.next().getName();
    if (/^[_.]/.test(n) || CARGUERAS_GUIA.indexOf(n) >= 0 || /cargo|vallinoto|cargex|transitario/i.test(n)) continue;
    if (GRUPOS_EMPRESAS[n]) GRUPOS_EMPRESAS[n].forEach(function (e) { poner(e.nombre, 'EXT'); }); else poner(me_finca_(n), 'EXT');
  }
  Object.keys(nac.compras || {}).forEach(function (id) { poner(me_nombreEs_((nac.compras[id] || {}).nombre), 'ES'); });
  poner('Verdnatura', 'ES');
  return out;
}

/** La llama revisarVuelos cada hora con las facturas ya leídas. Solo escribe si ha cambiado algo. */
function publicarCatalogoMermas_(docs) {
  var nac = me_nacionales_(), todas = me_lineas_(docs, nac, ME_DIAS_CATALOGO), lineas = {}, provs = me_proveedores_(todas, nac);
  todas.forEach(function (l) { var o = Object.assign({}, l); delete o.usd; lineas[l.i] = o; });
  var datos = { lineas: lineas, proveedores: provs };
  var firma = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(datos), Utilities.Charset.UTF_8));
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('MERMAS_CATALOGO') === firma) return;
  ee_fbRaiz('PUT', 'mermas/catalogo', { actualizado: ee_ahora(), lineas: lineas, proveedores: provs });
  props.setProperty('MERMAS_CATALOGO', firma);
}

/** A mano, la primera vez: publica el catálogo sin esperar a la siguiente hora. */
function publicarCatalogoMermas() { publicarCatalogoMermas_(cargarDocs_()); }

/** Se llama con el candado del script ya cogido. */
function atenderMermas_() {
  var cola = ee_fbRaiz('GET', 'mermas/cola') || {}, ids = Object.keys(cola);
  if (!ids.length) return;
  var t0 = Date.now(), ctx = { precios: null }, sigue = {};
  ids.filter(function (id) { return cola[id] !== 'envio'; }).forEach(function (id) {
    if (Date.now() - t0 > 3 * 60000) { sigue[id] = 1; return; }
    try { me_parte_(id, ctx); ee_fbRaiz('DELETE', 'mermas/cola/' + id); }
    catch (e) { sigue[id] = 1; Logger.log('Merma ' + id + ': ' + e); try { ee_fbRaiz('PATCH', 'mermasOficina/partes/' + id, { error: String(e && e.message || e).slice(0, 200) }); } catch (e2) {} }
  });
  ids.filter(function (id) { return cola[id] === 'envio'; }).forEach(function (id) {
    if (Date.now() - t0 > 3 * 60000) return;
    try { if (me_envio_(id, sigue)) ee_fbRaiz('DELETE', 'mermas/cola/' + id); } catch (e) { Logger.log('Correo de merma ' + id + ': ' + e); }
  });
}

/** Carpeta de Drive donde van las mermas de un proveedor: junto a sus facturas pendientes. */
function me_ruta_(p) {
  if (!p.finca || !p.pais) return [FOLDERS.IMPORTACION, ME_SIN_PROVEEDOR];
  if (p.pais === 'ES') return [FOLDERS.GASTOS_ES, ME_CARPETA, af_limpio(p.finca)];
  return [FOLDERS.IMPORTACION, 'Por proveedor'].concat(rutaProveedor_(p.finca, p.factura), ['Pendientes de pago', ME_CARPETA]);
}

function me_parte_(id, ctx) {
  var p = ee_fbRaiz('GET', 'mermas/partes/' + id);
  if (!p) return;
  var o = ee_fbRaiz('GET', 'mermasOficina/partes/' + id) || {}, cambios = { error: null };
  // Carpeta de la merma (se mueve si luego se sabe la finca o se corrige)
  var ruta = me_ruta_(p), nombre = String(p.fecha).slice(0, 10) + ' ' + af_limpio([p.variedad, p.medida].filter(Boolean).join(' ')) + ' ' + id.slice(-4);
  var carpeta;
  if (o.carpeta) {
    carpeta = DriveApp.getFolderById(o.carpeta);
    if (o.ruta !== ruta.join(' / ')) carpeta.moveTo(getOrCreatePath_(ruta));
    if (carpeta.getName() !== nombre) carpeta.setName(nombre);
  } else {
    carpeta = getOrCreateFolder_(getOrCreatePath_(ruta), nombre);
    cambios.carpeta = carpeta.getId();
  }
  cambios.ruta = ruta.join(' / ');
  carpeta.setDescription([p.tipo === 'cliente' ? 'Queja de ' + p.cliente : 'Llegó mal a la nave', p.cantidad + (p.venian && p.unidad === p.uniFactura ? ' de ' + p.venian : '') + ' ' + p.unidad, p.motivo, p.factura ? 'factura ' + p.factura : '',
    p.awb ? 'guía ' + p.awb : '', p.nota || '', 'apuntada por ' + p.por].filter(Boolean).join(' · '));
  // Fotos: a Drive una a una; solo se borran de Firebase cuando están todas
  var fotos = ee_fbRaiz('GET', 'mermas/fotos/' + id);
  if (fotos) {
    Object.keys(fotos).sort().forEach(function (k) {
      var n = nombre + ' ' + k.replace(/^f/, 'foto ') + '.jpg';
      if (carpeta.getFilesByName(n).hasNext()) return;
      carpeta.createFile(Utilities.newBlob(Utilities.base64Decode(String(fotos[k]).split(',').pop()), 'image/jpeg', n));
    });
  }
  // Precio de la factura (solo en mermasOficina, que solo ve Javier)
  if (p.lin && (!o.usd || o.usdDe !== p.lin)) {
    if (!ctx.precios) { ctx.precios = {}; me_lineas_(cargarDocs_(), me_nacionales_(), ME_DIAS_PRECIO).forEach(function (l) { ctx.precios[l.i] = l.usd; }); }
    if (ctx.precios[p.lin]) { cambios.usd = ctx.precios[p.lin]; cambios.usdDe = p.lin; if (!o.moneda) cambios.moneda = p.pais === 'ES' ? 'EUR' : 'USD'; }
    else if (o.usdDe !== p.lin) cambios.usd = null;
  }
  me_registro_(id, p, Object.assign({}, o, cambios));
  ee_fbRaiz('PATCH', 'mermasOficina/partes/' + id, cambios);
  if (fotos) ee_fbRaiz('DELETE', 'mermas/fotos/' + id);
}

/** Correo al proveedor. Devuelve true cuando ya no hay nada más que hacer con él. */
function me_envio_(id, sigue) {
  var e = ee_fbRaiz('GET', 'mermasOficina/envios/' + id);
  if (!e || (e.estado !== 'pedido' && e.estado !== 'enviando')) return true;
  var ids = Object.keys(e.partes || {});
  if (ids.some(function (x) { return sigue[x]; })) return false;   // aún faltan fotos por pasar a Drive
  var falla = function (txt) {
    ee_fbRaiz('PATCH', 'mermasOficina/envios/' + id, { estado: 'error', error: txt });
    ids.forEach(function (x) { ee_fbRaiz('PATCH', 'mermas/partes/' + x, { estado: 'nueva' }); ee_fbRaiz('PATCH', 'mermasOficina/partes/' + x, { errorEnvio: txt }); });
    return true;
  };
  // Se cortó justo al enviar: no se repite solo, para no mandarlo dos veces
  if (e.estado === 'enviando') return falla('se cortó al enviarlo; mira en Enviados de facturasbuscaflor@gmail.com si llegó a salir antes de repetirlo');
  var adj = [], bytes = 0, fuera = 0, enlaces;
  try {
    if (!ids.length || !e.para || !e.texto) throw new Error('faltan datos');
    ids.forEach(function (x) {
      var c = ee_fbRaiz('GET', 'mermasOficina/partes/' + x + '/carpeta');
      if (!c) throw new Error('las fotos no están en Drive');
      var it = DriveApp.getFolderById(c).getFiles(), fs = [];
      while (it.hasNext()) fs.push(it.next());
      fs.filter(function (f) { return /^image\//.test(f.getMimeType()); }).sort(function (a, b) { return a.getName() < b.getName() ? -1 : 1; }).forEach(function (f) {
        if (bytes + f.getSize() > ME_MAX_ADJUNTOS) { fuera++; return; }
        bytes += f.getSize(); adj.push(f.getBlob());
      });
    });
    ee_fbRaiz('PATCH', 'mermasOficina/envios/' + id, { estado: 'enviando' });
  } catch (err) { return falla(String(err && err.message || err)); }
  try {
    GmailApp.sendEmail(e.para, e.asunto, e.texto + (fuera ? '\n\n(Tenemos ' + fuera + ' fotos más que no caben en este correo; se las enviamos si las necesitan.)' : ''),
      { name: 'Rosas de Buscaflor', replyTo: EE_RESPONDER, attachments: adj });
  } catch (err) { return falla(String(err && err.message || err)); }
  var hora = ee_ahora();
  ee_fbRaiz('PATCH', 'mermasOficina/envios/' + id, { estado: 'enviado', enviado: hora, fotos: adj.length });
  ids.forEach(function (x) {
    ee_fbRaiz('PATCH', 'mermas/partes/' + x, { estado: 'reclamada' });
    ee_fbRaiz('PATCH', 'mermasOficina/partes/' + x, { enviado: hora });
    try { me_registro_(x, ee_fbRaiz('GET', 'mermas/partes/' + x) || {}, ee_fbRaiz('GET', 'mermasOficina/partes/' + x) || {}); } catch (err) { Logger.log('Registro de mermas: ' + err); }
  });
  return true;
}

/** Una fila por merma en «01 Importación / Registro de mermas»; si ya está, se actualiza. */
function me_registro_(id, p, o) {
  var base = getOrCreatePath_([FOLDERS.IMPORTACION]), it = base.getFilesByName('Registro de mermas'), ss;
  if (it.hasNext()) ss = SpreadsheetApp.open(it.next());
  else {
    ss = SpreadsheetApp.create('Registro de mermas');
    DriveApp.getFileById(ss.getId()).moveTo(base);
    ss.getSheets()[0].appendRow(ME_CABECERA);
    ss.getSheets()[0].getRange(1, 1, 1, ME_CABECERA.length).setFontWeight('bold');
    ss.getSheets()[0].setFrozenRows(1);
  }
  var sh = ss.getSheets()[0], n = sh.getLastRow(), fila = 0;
  if (n > 1) sh.getRange(2, 1, n - 1, 1).getValues().some(function (r, i) { if (r[0] === id) { fila = i + 2; return true; } return false; });
  var txt = function (s) { s = String(s == null ? '' : s); return /^[=+\-@]/.test(s) ? "'" + s : s; };   // lo escrito a mano no puede ser una fórmula
  var vals = [id, String(p.fecha || '').replace('T', ' ').slice(0, 16), p.tipo === 'cliente' ? 'Queja de cliente' : 'Llegó mal', txt(p.cliente), txt(p.variedad), txt(p.medida), txt(p.finca),
    txt(p.factura), txt(p.hawb), txt(p.awb), Number(p.cantidad) || 0, Number(p.venian) || '', txt(p.unidad), txt(p.motivo), txt(p.nota), txt(p.por), txt(p.estado), Number(o.reclamado) || '', Number(o.abonado) || '',
    o.moneda || 'USD', String(o.enviado || '').replace('T', ' ').slice(0, 16), o.carpeta ? 'https://drive.google.com/drive/folders/' + o.carpeta : ''];
  if (fila) sh.getRange(fila, 1, 1, vals.length).setValues([vals]); else sh.appendRow(vals);
}
