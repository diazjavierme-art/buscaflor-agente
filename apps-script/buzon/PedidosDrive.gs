/**
 * Buzón Buscaflor · Pedidos de clientes desde Drive (17-12-2026)
 *
 * Javier manda el pedido a Claude desde el móvil (pantallazo de WhatsApp, audio o foto de la nota).
 * Claude lo lee y deja un archivo de texto en
 *   "Buscaflor / 08 Pedidos / _Pedidos para la app"
 * con el mismo formato que «Cargar varios pedidos» de la app:
 *
 *   Cliente: Francisco Benitez Cardenas (#1091)
 *   Fecha: 18/12/2026
 *   Nota: (opcional)
 *   500 CLAVEL FANCY MIXTO (#346)
 *   10 FREEDOM 60 (#123) - nota de la línea
 *
 * (puede haber varios pedidos seguidos en el mismo archivo; sin fecha → mañana).
 * Cada vez que pasa el buzón (10 min) se meten en buscaflor/pedidosClientes igual que lo hace la app:
 * si el cliente ya tiene un pedido abierto para esa fecha, se le suman las líneas.
 * El archivo va a "08 Pedidos / Cargados". Si algo no cuadra (cliente o artículo que no existe,
 * fecha mala…), no se carga nada de ese archivo: va a "08 Pedidos / _Revisar" y llega un aviso por correo.
 *
 * Se ejecuta dentro de procesarBuzon(); también puedes lanzar procesarPedidosDrive() a mano.
 */

var PD_DB = 'https://stock-buscaflor-default-rtdb.europe-west1.firebasedatabase.app/buscaflor/';
var PD_CARPETA = '08 Pedidos';
var PD_ENTRADA = '_Pedidos para la app';

function procesarPedidosDrive() { procesarPedidosDrive_(); }

function procesarPedidosDrive_() {
  var entrada = getOrCreatePath_([PD_CARPETA, PD_ENTRADA]);
  var files = entrada.getFiles();
  if (!files.hasNext()) return;

  var clientes = pdGet_('clientes/items') || {};
  var articulos = pdGet_('articulos/items') || {};
  var stock = (pdGet_('stockAmbarx') || {}).items || {};
  var pedidos = pdGet_('pedidosClientes') || {};

  while (files.hasNext()) {
    var file = files.next();
    var nombre = file.getName();
    try {
      var texto = pdTexto_(file);
      var lote = pdLeer_(texto, clientes, articulos, stock);
      var errores = [];
      if (!lote.length) errores.push('No hay ningún pedido (falta la línea «Cliente: … (#código)»)');
      lote.forEach(function (p) { p.errores.forEach(function (e) { errores.push(p.cliente.nombre + ': ' + e); }); });
      if (errores.length) {
        file.moveTo(getOrCreatePath_([PD_CARPETA, '_Revisar']));
        MailApp.sendEmail(CONFIG.ALERT_EMAIL, '[Buzón Buscaflor] Pedido sin cargar: ' + nombre,
          'El pedido «' + nombre + '» no se ha metido en la app:\n\n- ' + errores.join('\n- ') +
          '\n\nEstá en Drive, en Buscaflor / ' + PD_CARPETA + ' / _Revisar. Corrígelo y vuelve a dejarlo en «' + PD_ENTRADA + '».');
        continue;
      }
      var hechos = lote.map(function (p, i) { return pdGuardar_(p, i, pedidos, stock, articulos); });
      file.setName(nombre.replace(/^(CARGADO_)?/, 'CARGADO_'));
      file.moveTo(getOrCreatePath_([PD_CARPETA, 'Cargados']));
      Logger.log('Pedidos desde Drive: ' + nombre + ' → ' + hechos.join(', '));
    } catch (e) {
      Logger.log('Pedidos desde Drive (' + nombre + '): ' + e);
    }
  }
}

function pdTexto_(file) {
  var mime = file.getMimeType();
  if (mime === MimeType.GOOGLE_DOCS) {
    var r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + file.getId() + '/export?mimeType=text%2Fplain',
      { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
    return r.getContentText();
  }
  return file.getBlob().getDataAsString('UTF-8');
}

function pdGet_(ruta) {
  var r = UrlFetchApp.fetch(PD_DB + ruta + '.json' + fbAuth_(), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('Firebase ' + ruta + ': ' + r.getResponseCode());
  return JSON.parse(r.getContentText());
}

function pdPut_(ruta, datos, metodo) {
  var r = UrlFetchApp.fetch(PD_DB + ruta + '.json' + fbAuth_(),
    { method: metodo || 'put', contentType: 'application/json', payload: JSON.stringify(datos), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('Firebase ' + ruta + ': ' + r.getResponseCode() + ' ' + r.getContentText());
}

function pdPad_(n) { return (n < 10 ? '0' : '') + n; }
function pdAhora_() { return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss"); }
function pdManana_() { return Utilities.formatDate(new Date(Date.now() + 24 * 3600 * 1000), CONFIG.TIMEZONE, 'yyyy-MM-dd'); }
function pdLineas_(x) { return Array.isArray(x) ? x.filter(Boolean) : (x ? Object.keys(x).map(function (k) { return x[k]; }).filter(Boolean) : []); }
function pdEsContado_(cli) { return !cli || !cli.codigo || /^\s*VENTA\s+CONTADO\s*$/i.test(cli.nombre || ''); }
function pdNombreArt_(c, articulos, stock) { return (articulos[c] && articulos[c].descripcion) || (stock[c] && stock[c].d) || ('#' + c); }
function pdUnidad_(c, articulos, stock) { return /CLAVEL/i.test(pdNombreArt_(c, articulos, stock)) ? 'tallos' : 'paq.'; }

/** Mismo formato que leerLote() de pedidos.html. */
function pdLeer_(texto, clientes, articulos, stock) {
  var pedidos = [], act = null;
  String(texto || '').replace(/^\uFEFF/, '').split(/\r?\n/).forEach(function (raw) {
    var t = raw.replace(/^[\s`*•\-]+(?=\S)/, '').trim(); if (!t || /^```/.test(t)) return;
    var mc = t.match(/^cliente\s*:\s*(.*)$/i);
    if (mc) {
      var cod = (mc[1].match(/\(#\s*(\d+)\)/) || [])[1] || null;
      act = { cliente: { codigo: cod, nombre: mc[1].replace(/\(#\s*\d+\)/, '').trim() }, fecha: '', nota: '', lineas: [], errores: [] };
      pedidos.push(act); return;
    }
    if (!act) return;
    var mf = t.match(/^fecha(?: de entrega)?\s*:\s*(.*)$/i);
    if (mf) {
      var m = String(mf[1]).match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
      if (m) { var a = +m[3]; if (a < 100) a += 2000; act.fecha = a + '-' + pdPad_(+m[2]) + '-' + pdPad_(+m[1]); }
      else act.errores.push('Fecha no válida: ' + mf[1]);
      return;
    }
    var mn = t.match(/^nota\s*:\s*(.*)$/i);
    if (mn) { act.nota = mn[1].trim(); return; }
    var ml = t.match(/^(\d+(?:[.,]\d+)?)\s+.*?\(#\s*(\d+)\)\s*(?:[-–—]\s*(.*))?$/);
    if (ml) { act.lineas.push({ codigo: ml[2], cantidad: +ml[1].replace(',', '.'), nota: (ml[3] || '').trim() }); return; }
    if (/^\d/.test(t)) act.errores.push('Línea sin código (#…): «' + t + '»');
  });
  pedidos.forEach(function (p) {
    if (!p.cliente.codigo) p.errores.push('Cliente sin código (#…)');
    else if (clientes[p.cliente.codigo]) p.cliente.nombre = clientes[p.cliente.codigo].nombre || p.cliente.nombre;
    else p.errores.push('El cliente #' + p.cliente.codigo + ' no está en AmbarX');
    if (!p.fecha) p.fecha = pdManana_();
    if (!p.lineas.length) p.errores.push('Sin líneas');
    p.lineas.forEach(function (l) {
      if (!articulos[l.codigo] && !stock[l.codigo]) p.errores.push('Artículo #' + l.codigo + ' no existe');
      if (!(l.cantidad > 0)) p.errores.push('Cantidad no válida en #' + l.codigo);
    });
  });
  return pedidos;
}

/** Igual que cargarLote() de pedidos.html: suma al pedido abierto del cliente para esa fecha o crea uno nuevo. */
function pdGuardar_(r, i, pedidos, stock, articulos) {
  var ahora = pdAhora_();
  // Reserva: lo pedido en los demás pedidos abiertos (sin descontar lo ya servido; queda del lado prudente)
  var pend = {};
  Object.keys(pedidos).forEach(function (id) {
    var p = pedidos[id]; if (!p || p.estado !== 'abierto') return;
    pdLineas_(p.lineas).forEach(function (l) { pend[l.codigo] = (pend[l.codigo] || 0) + (+l.cantidad || 0); });
  });
  var porCod = {};
  r.lineas.forEach(function (l) {
    if (!porCod[l.codigo]) porCod[l.codigo] = { codigo: l.codigo, descripcion: pdNombreArt_(l.codigo, articulos, stock), cantidad: 0,
      unidad: pdUnidad_(l.codigo, articulos, stock), nota: '', alternativas: [] };
    porCod[l.codigo].cantidad += l.cantidad;
    if (l.nota) porCod[l.codigo].nota = porCod[l.codigo].nota ? porCod[l.codigo].nota + ' · ' + l.nota : l.nota;
  });
  var finales = Object.keys(porCod).map(function (c) {
    var l = porCod[c], disp = (stock[c] ? (+stock[c].q || 0) : 0) - (pend[c] || 0);
    l.pedir = disp < l.cantidad; return l;
  });
  var otro = pdEsContado_(r.cliente) ? null : Object.keys(pedidos).filter(function (id) {
    var p = pedidos[id];
    return p && p.estado === 'abierto' && p.cliente && String(p.cliente.codigo) === String(r.cliente.codigo) && (p.fechaEntrega || '') === r.fecha;
  })[0];
  if (otro) {
    var p = pedidos[otro], ex = {};
    pdLineas_(p.lineas).forEach(function (l) { ex[l.codigo] = JSON.parse(JSON.stringify(l)); });
    finales.forEach(function (l) {
      if (ex[l.codigo]) {
        ex[l.codigo].cantidad = (+ex[l.codigo].cantidad || 0) + l.cantidad;
        ex[l.codigo].pedir = !!(ex[l.codigo].pedir || l.pedir);
        if (l.nota) ex[l.codigo].nota = (ex[l.codigo].nota ? ex[l.codigo].nota + ' · ' : '') + l.nota;
      } else ex[l.codigo] = l;
    });
    var cambios = { lineas: Object.keys(ex).map(function (k) { return ex[k]; }), actualizado: ahora,
      nota: [p.nota, r.nota].filter(Boolean).join(' · ') };
    pdPut_('pedidosClientes/' + otro, cambios, 'patch');
    Object.keys(cambios).forEach(function (k) { p[k] = cambios[k]; });
    return otro + ' (sumado)';
  }
  var id = 'P' + ahora.replace(/[-:T]/g, '') + '_' + r.cliente.codigo + '_' + i;
  var nuevo = { id: id, cliente: r.cliente, fechaEntrega: r.fecha, nota: r.nota, lineas: finales, origen: 'claude',
    textoOriginal: '', creado: ahora, actualizado: ahora, estado: 'abierto' };
  pdPut_('pedidosClientes/' + id, nuevo);
  pedidos[id] = nuevo;
  return id;
}
