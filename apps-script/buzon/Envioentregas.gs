/**
 * Buzón Buscaflor · Envío directo de entregas firmadas (23-11-2026)
 *
 * Si una entrega está firmada en la app de reparto pero AmbarX no ha podido firmarla
 * (3 intentos fallidos, o 30 minutos sin pasar porque el servidor está parado),
 * manda al cliente desde esta cuenta (facturasbuscaflor@gmail.com) el justificante
 * de entrega firmado en PDF: documento, líneas, total, hora, quién recibe y firma.
 * Responder a: expansion@rosasdebuscaflor.com. Sin copia oculta a expansion@ (22-12-2026): esa cuenta reenvía todo a
 * facturasbuscaflor@gmail.com y Gmail lo rebotaba. La copia de cada envío queda en «Enviados» de facturasbuscaflor@gmail.com.
 *
 * Deja la marca entregas/<nº>/emailDirecto en Firebase. Con esa marca, el script del
 * servidor ya no firma esa entrega por la pantalla de AmbarX móvil (que mandaría un
 * segundo email): solo guarda el PDF firmado como adjunto del documento.
 *
 * Además atiende el botón «Reenviar email» de la oficina (entregas/<nº>/reenviar):
 * manda el mismo justificante a los emails que se pongan allí.
 *
 * «Sale el reparto» (17-12-2026, Javier; como Verdnatura): al pulsarlo en la app, el robot saca de AmbarX el PDF oficial
 * de cada documento de esa ruta (salidas/<com>/hechos/<nº>) y desde aquí se manda al cliente en ese momento
 * (enviosSalida/<nº>). Al firmar ya no sale otro email con el documento: el recibí se guarda y se adjunta en AmbarX.
 * Si el documento cambió de importe después de salir, o no se pudo enviar al salir, al firmar sale como antes
 * (documento + recibí).
 *
 * Instalar: pegar este archivo en el proyecto del buzón y ejecutar una vez
 * instalarEnvioEntregas() (crea el activador de cada 5 minutos).
 */
var EE_DB = 'https://stock-buscaflor-default-rtdb.europe-west1.firebasedatabase.app/buscaflor/reparto/';
var EE_RESPONDER = 'expansion@rosasdebuscaflor.com';
var EE_MINUTOS = 30;      // sin pasar a AmbarX en este tiempo → envío directo
var EE_RECIBI = true;     // 10-12-2026 (Javier): al firmar, el cliente recibe un email con el albarán o la factura (PDF de AmbarX) y el RECIBÍ
var EE_DIAS = 3;          // repasa hoy y los 2 días anteriores
var EE_ZONA = 'Europe/Madrid';
var EE_RECIBI_TRAS_SALIDA = false;   // 17-12-2026: si el documento ya salió por email con el reparto, al firmar no se manda nada más (true = mandar también el recibí solo)

function instalarEnvioEntregas() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'enviarEntregasSinAmbarx') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('enviarEntregasSinAmbarx').timeBased().everyMinutes(5).create();
  enviarEntregasSinAmbarx();
}

function ee_fb(metodo, ruta, datos) {
  var o = { method: metodo, muteHttpExceptions: true, contentType: 'application/json' };
  if (datos !== undefined) o.payload = JSON.stringify(datos);
  var r = UrlFetchApp.fetch(EE_DB + ruta + '.json' + fbAuth_(), o);
  if (r.getResponseCode() >= 300) throw new Error('Firebase ' + r.getResponseCode() + ': ' + r.getContentText());
  return JSON.parse(r.getContentText() || 'null');
}
function ee_fbRaiz(metodo, ruta, datos) {   // ruta bajo buscaflor/ (EE_DB apunta a buscaflor/reparto/)
  var o = { method: metodo, muteHttpExceptions: true, contentType: 'application/json' };
  if (datos !== undefined) o.payload = JSON.stringify(datos);
  var r = UrlFetchApp.fetch(EE_DB.replace(/reparto\/?$/, '') + ruta + '.json' + fbAuth_(), o);
  if (r.getResponseCode() >= 300) throw new Error('Firebase ' + r.getResponseCode() + ': ' + r.getContentText());
  return JSON.parse(r.getContentText() || 'null');
}
// Texto de un error sin la clave de Firebase, que va en la dirección y puede salir en los fallos de red
function ee_err(err) { return String(err && err.message || err).replace(/auth=[^&\s"')]+/g, 'auth=***'); }
function ee_ahora() { return Utilities.formatDate(new Date(), EE_ZONA, "yyyy-MM-dd'T'HH:mm:ss"); }
function ee_ms(hora) { try { return Utilities.parseDate(String(hora).slice(0, 19), EE_ZONA, "yyyy-MM-dd'T'HH:mm:ss").getTime(); } catch (e) { return 0; } }
function ee_esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
// Correos válidos, uno por elemento, sin repetir y como mucho 10
function ee_correos(v) {
  var out = [];
  (Array.isArray(v) ? v : Object.keys(v || {}).map(function (i) { return v[i]; })).forEach(function (x) {
    x = String(x || '').trim();
    if (x.length <= 120 && /^[A-Za-z0-9._%+&'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(x) && out.indexOf(x) < 0 && out.length < 10) out.push(x);
  });
  return out;
}
// La firma solo puede ser la imagen que dibuja la app; la hora, AAAA-MM-DDTHH:MM
function ee_firma(s) { s = String(s || ''); return /^data:image\/(png|jpeg);base64,[A-Za-z0-9+\/]+=*$/.test(s) ? s : ''; }
function ee_hora(s) { s = String(s || ''); return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s) ? s : ''; }
function ee_eur(n) { return (Math.round((+n || 0) * 100) / 100).toFixed(2).replace('.', ',') + ' €'; }
function ee_num(n) { var x = +n || 0; return (Math.round(x * 100) / 100).toString().replace('.', ','); }

/**
 * 1-1-2027 (Javier): quién lleva cada entrega, para que lo recogido en el almacén (repartidor 0) no cuente los 12 € de reparto.
 * Mismo criterio que comDe() en reparto.html: «Cambiar repartidor», si no Tipsa/Autobús, si no el comercial de AmbarX.
 * El documento se lee una sola vez (queda en «com» del resumen; si venía de «Cambiar repartidor» se marca «asig» y se vuelve a leer al quitarlo) para no gastar descargas de Firebase.
 */
function ee_repartidores(f, ent) {
  var out = {}, ks = Object.keys(ent);
  if (!ks.length) return out;
  var antes = ee_fbRaiz('GET', 'repartoResumen/' + f) || {}, asig = ee_fb('GET', f + '/asignar') || {};
  ks.forEach(function (k) {
    if (asig[k] != null) { out[k] = { com: String(asig[k]), asig: 1 }; return; }
    var p = antes[k] || {};
    if (p.com && !p.asig) { out[k] = { com: String(p.com) }; return; }
    var d = ee_fb('GET', f + '/docs/' + k);
    if (!d) return;
    var t = (d.lineas || []).map(function (l) { return String((l || {}).d || (l || {}).c || ''); }).join(' ').toUpperCase();
    out[k] = { com: /TIPSA/.test(t) ? 'T' : /AUTOB[UÚ]S/.test(t) ? 'B' : String(d.comercial || '') };
  });
  return out;
}

function enviarEntregasSinAmbarx() {
  try { ee_copiasAmbarx(); } catch (e) { Logger.log('Copias AmbarX: ' + e); }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return;
  try {
    for (var atras = 0; atras < EE_DIAS; atras++) {
      var f = Utilities.formatDate(new Date(Date.now() - atras * 864e5), EE_ZONA, 'yyyy-MM-dd');
      var ent = ee_fb('GET', f + '/entregas') || {}, docs = null;
      // 10-12-2026: resumen ligero de las entregas para el cuadro de mando (sin firmas ni PDF), en buscaflor/repartoResumen/<fecha>
      try { var rs = {}, coms = ee_repartidores(f, ent); Object.keys(ent).forEach(function (k) { var e = ent[k] || {}, c = e.cobro || {}; rs[k] = { estado: e.estado || '', firmado: e.firma ? 1 : 0, forma: c.forma || '', importe: +c.importe || 0 }; Object.assign(rs[k], coms[k]); });
        if (Object.keys(rs).length) ee_fbRaiz('PUT', 'repartoResumen/' + f, rs); } catch (e) { Logger.log('resumen reparto ' + f + ': ' + e); }
      // «Sale el reparto»: el albarán o la factura oficial de AmbarX a cada cliente al salir la ruta
      var envS = {};
      try { envS = ee_salidas(f, ent) || {}; } catch (e) { Logger.log('Salidas ' + f + ': ' + e); }
      // Envíos pedidos desde la oficina (documento sin firmar, cuando quiera la oficina)
      var envs = ee_fb('GET', f + '/envios') || {};
      Object.keys(envs).forEach(function (k) {
        var v = envs[k] || {};
        if (v.hecho || v.error) return;
        docs = docs || (ee_fb('GET', f + '/docs') || {});
        try {
          var pr = ee_correos(v.para);
          if (!pr.length) throw new Error('sin destinatarios');
          if (!docs[k]) throw new Error('el documento no está en el reparto de ese día');
          ee_enviarDoc(docs[k], k, pr);
          ee_fb('PATCH', f + '/envios/' + k, { hecho: ee_ahora() });
        } catch (err) { ee_fb('PATCH', f + '/envios/' + k, { error: ee_err(err) }); }
      });
      Object.keys(ent).forEach(function (k) {
        var e = ent[k] || {}, a = e.ambarx || {};
        // Reenvío pedido desde la oficina
        if (e.reenviar && !e.reenviar.hecho && !e.reenviar.error && e.firma) {
          docs = docs || (ee_fb('GET', f + '/docs') || {});
          try {
            var pr = ee_correos(e.reenviar.para);
            if (!pr.length) throw new Error('sin destinatarios');
            if (!docs[k]) throw new Error('el documento no está en el reparto de ese día');
            ee_enviar(docs[k], e, k, pr);
            ee_fb('PATCH', f + '/entregas/' + k + '/reenviar', { hecho: ee_ahora() });
          } catch (err) { ee_fb('PATCH', f + '/entregas/' + k + '/reenviar', { error: ee_err(err) }); }
        }
        // Email del PDF firmado: el robot deja el PDF en pdfs/<nº> y ambarx.email = 'buzon'; sale desde aquí con un único adjunto
        // (AmbarX siempre añade su propio PDF sin firmar y con dos copias, y no se puede quitar de su ventana de email)
        if (!EE_RECIBI && e.estado === 'entregado' && a.email === 'buzon' && !e.emailBuzon && (+e.emailBuzonN || 0) < 3) {
          docs = docs || (ee_fb('GET', f + '/docs') || {});
          try { ee_enviarFirmado(docs[k] || {}, e, k, f); }
          catch (err) { ee_fb('PATCH', f + '/entregas/' + k, { emailBuzonN: (+e.emailBuzonN || 0) + 1, emailBuzonError: ee_err(err) }); }
          return;
        }
        if (e.estado !== 'entregado' || !e.firma || e.emailDirecto) return;
        if (EE_RECIBI) {
          // Recibí al momento, sin esperar a AmbarX
          docs = docs || (ee_fb('GET', f + '/docs') || {});
          if (!docs[k]) { ee_fb('PUT', f + '/entregas/' + k + '/emailDirecto', { estado: 'error', hora: ee_ahora(), error: 'el documento no está en el reparto de ese día' }); return; }
          var dr = docs[k];
          var pr2 = ee_correos(dr.emails);
          // 17-12-2026: el documento ya le llegó al salir el reparto y no ha cambiado → no se repite el email
          var es = envS[k], cambiado = es && Math.abs((+es.total || 0) - (+dr.total || 0)) >= 0.005;
          if (es && es.estado === 'enviado' && !cambiado) {
            var rec = ee_pdfRecibi(dr, e, k);
            ee_guardarRecibi(f, k, rec);   // el robot lo adjunta al documento en AmbarX y el archivo lo guarda en Drive
            var marca = { estado: 'alSalir', hora: ee_ahora(), tipo: 'recibi', envio: es.hora || '', para: es.para || [] };
            if (EE_RECIBI_TRAS_SALIDA && pr2.length) {
              try { ee_enviarSoloRecibi(dr, e, k, pr2, rec); marca.recibiEnviado = ee_ahora(); } catch (err) { marca.recibiError = ee_err(err); }
            }
            ee_fb('PUT', f + '/entregas/' + k + '/emailDirecto', marca);
            return;
          }
          if (!pr2.length) {
            ee_guardarRecibi(f, k, ee_pdfRecibi(dr, e, k));   // aunque no tenga email, el recibí se adjunta en AmbarX
            ee_fb('PUT', f + '/entregas/' + k + '/emailDirecto', { estado: 'sinEmail', hora: ee_ahora(), tipo: 'recibi' }); return;
          }
          // 10-12-2026 (Javier): con el recibí va también el albarán o la factura. Se espera a que el robot deje el PDF
          // original de AmbarX sin firmar en originales/<nº> (tarda segundos); si en 15 min no está, va el documento hecho aquí con sus líneas.
          var pdfOf = ee_fb('GET', f + '/originales/' + k);   // original de AmbarX SIN firmar (solo la hoja ORIGINAL)
          var espera = (Date.now() - ee_ms(e.firmaHora || e.hora)) / 60000;
          // 10-12-2026 (Javier): siempre el albarán o la factura OFICIAL de AmbarX. Se espera hasta 3 h a que el robot lo saque
          // (reintenta cada 10 min); solo si en 3 h no lo consigue sale el documento hecho por el buzón.
          if (!pdfOf && espera < 180) return;
          // Si cambió después de salir, el original guardado al salir es el viejo: se espera al que saca el robot al firmar
          if (cambiado && (e.ambarx || {}).firma !== 'adjunto' && espera < 180) return;
          try {
            var via = ee_enviarRecibi(dr, e, k, pr2, pdfOf, f);
            ee_fb('PUT', f + '/entregas/' + k + '/emailDirecto', { estado: 'enviado', hora: ee_ahora(), para: pr2, tipo: 'recibi', documento: via });
          } catch (err) {
            ee_fb('PUT', f + '/entregas/' + k + '/emailDirectoError', { hora: ee_ahora(), error: ee_err(err) });
          }
          return;
        }
        if (a.firma === 'firmado' || a.firma === 'adjunto') return;           // AmbarX ya lo hizo (y mandó su email)
        var falla = a.firma === 'error';
        var tarde = (Date.now() - ee_ms(e.hora)) / 60000 >= EE_MINUTOS;
        if (!falla && !tarde) return;
        docs = docs || (ee_fb('GET', f + '/docs') || {});
        var d = docs[k] || {};
        var para = ee_correos(d.emails);
        if (!para.length) { ee_fb('PUT', f + '/entregas/' + k + '/emailDirecto', { estado: 'sinEmail', hora: ee_ahora() }); return; }
        try {
          ee_enviar(d, e, k, para);
          ee_fb('PUT', f + '/entregas/' + k + '/emailDirecto', { estado: 'enviado', hora: ee_ahora(), para: para, motivo: falla ? 'AmbarX falló' : 'Sin pasar a AmbarX en ' + EE_MINUTOS + ' min' });
        } catch (err) {
          ee_fb('PUT', f + '/entregas/' + k + '/emailDirectoError', { hora: ee_ahora(), error: ee_err(err) });
        }
      });
    }
  } finally { lock.releaseLock(); }
}

function ee_enviar(d, e, k, para) {
  var pdf = ee_pdf(d, e, k);
  var tipo = (d.tipo || e.tipo) === 'factura' ? 'Factura' : 'Albarán';
  var num = d.num || e.num || k;
  var fechaE = String(e.hora || '').slice(0, 10).split('-').reverse().join('/');
  GmailApp.sendEmail(para.join(','), 'Rosas de Buscaflor · ' + tipo + ' ' + num + ' firmado (entrega ' + fechaE + ')',
    'Buenos días:\n\nLe adjuntamos el justificante de entrega firmado del ' + tipo.toLowerCase() + ' ' + num + ', entregado el ' + fechaE +
    ' a las ' + String(e.hora || '').slice(11, 16) + '.\n\nPara cualquier consulta, responda a este correo.\n\nUn saludo,\nRosas de Buscaflor La Mejor S.L.',
    { attachments: [pdf], name: 'Rosas de Buscaflor', replyTo: EE_RESPONDER });
}

// Manda el PDF oficial firmado (una sola copia, el que guardó el robot) desde esta cuenta, con el mismo asunto y texto que AmbarX
function ee_enviarFirmado(d, e, k, f) {
  var pdf = ee_fb('GET', f + '/pdfs/' + k);
  if (!pdf) throw new Error('No encuentro el PDF firmado');
  var para = ee_correos(d.emails);
  if (!para.length) throw new Error('sin destinatarios');
  var fact = (d.tipo || e.tipo) === 'factura';
  var num = d.num || e.num || k;
  var fecha = String(d.fecha || e.hora || '').slice(0, 10).split('-').reverse().join('/');
  var nombre = (fact ? 'FV-' : 'AV-') + String(num).replace('-', '') + '_firmado.pdf';
  var blob = Utilities.newBlob(Utilities.base64Decode(String(pdf).split(',').pop()), 'application/pdf', nombre);
  GmailApp.sendEmail(para.join(','), 'ROSAS DE BUSCAFLOR LAMEJOR, S.L.. ' + (fact ? 'Factura ' : 'Albarán ') + num,
    'Adjunto remitimos ' + (fact ? 'la factura' : 'el albarán') + ' nº ' + num + ' de fecha ' + fecha + '.\n\nUn saludo,\nRosas de Buscaflor La Mejor S.L.',
    { attachments: [blob], name: 'Rosas de Buscaflor La Mejor SL', replyTo: EE_RESPONDER });
  var hora = ee_ahora();
  ee_fb('PATCH', f + '/entregas/' + k, { emailBuzon: { hora: hora, para: para } });
  ee_fb('PATCH', f + '/entregas/' + k + '/ambarx', { email: 'enviado', emailHora: hora, emailVia: 'buzon', para: para });
}

// «Sale el reparto» (17-12-2026): manda el PDF oficial de cada documento que el robot ha dejado listo al salir la ruta.
// Devuelve enviosSalida/<nº> ya actualizado para que el paso de firma sepa qué ya se mandó.
function ee_salidas(f, ent) {
  var sal = ee_fb('GET', f + '/salidas');
  var envS = ee_fb('GET', f + '/enviosSalida') || {};
  if (!sal) return envS;
  var docs = null;
  Object.keys(sal).forEach(function (c) {
    var s = sal[c] || {}, hechos = s.hechos || {};
    Object.keys(hechos).forEach(function (k) {
      var prev = envS[k];
      if (prev && prev.salida === s.pedido) return;      // ya atendido en esta salida
      if (ent[k]) return;                                  // ya entregado (o intentado): lo lleva el paso de firma
      docs = docs || (ee_fb('GET', f + '/docs') || {});
      var d = docs[k] || {}, num = d.num || k, fact = d.tipo === 'factura';
      if (prev && prev.estado === 'enviado' && Math.abs((+prev.total || 0) - (+d.total || 0)) < 0.005) { ee_fb('PATCH', f + '/enviosSalida/' + k, { salida: s.pedido || '' }); return; }   // ya lo tiene el cliente y no ha cambiado
      var reg = { salida: s.pedido || '', com: c, num: num, total: +d.total || 0, hora: ee_ahora() };
      var para = ee_correos(d.emails);
      try {
        if (!para.length) { reg.estado = 'sinEmail'; }
        else {
          var pdf = ee_fb('GET', f + '/originales/' + k);
          if (!pdf) throw new Error('el robot no ha dejado el PDF');
          var blob = Utilities.newBlob(Utilities.base64Decode(String(pdf).split(',').pop()), 'application/pdf', (fact ? 'FV-' : 'AV-') + String(num).replace('-', '') + '.pdf');
          GmailApp.sendEmail(para.join(','), 'Rosas de Buscaflor · ' + (fact ? 'Factura ' : 'Albarán ') + num,
            'Buenos días:\n\nLe adjuntamos ' + (fact ? 'la factura ' : 'el albarán ') + num + ' de su pedido de hoy, que acaba de salir en el reparto. ' +
            'Con la entrega le llevamos también la copia en papel.\n\nPara cualquier consulta, responda a este correo.\n\nUn saludo,\nRosas de Buscaflor La Mejor S.L.',
            { attachments: [blob], name: 'Rosas de Buscaflor', replyTo: EE_RESPONDER });
          reg.estado = 'enviado'; reg.para = para;
        }
      } catch (err) { reg.estado = 'error'; reg.error = ee_err(err); }
      ee_fb('PUT', f + '/enviosSalida/' + k, reg);
      envS[k] = reg;
    });
  });
  return envS;
}
function ee_enviarSoloRecibi(d, e, k, para, rec) {
  var fact = (d.tipo || e.tipo) === 'factura', num = d.num || e.num || k;
  var fechaE = String(e.hora || '').slice(0, 10).split('-').reverse().join('/');
  GmailApp.sendEmail(para.join(','), 'Rosas de Buscaflor · Recibí de la entrega ' + (fact ? 'de la factura ' : 'del albarán ') + num,
    'Buenos días:\n\nLe adjuntamos el recibí firmado de la entrega del ' + fechaE + ' a las ' + String(e.hora || '').slice(11, 16) +
    '.\n\nUn saludo,\nRosas de Buscaflor La Mejor S.L.', { attachments: [rec], name: 'Rosas de Buscaflor', replyTo: EE_RESPONDER });
}

// Documento sin firmar que manda la oficina (09-12-2026)
function ee_enviarDoc(d, k, para) {
  var tipo = d.tipo === 'factura' ? 'Factura' : 'Albarán', num = d.num || k;
  var pdf = ee_pdf(d, { tipo: d.tipo, num: num, total: d.total, sinEntrega: true }, k);
  GmailApp.sendEmail(para.join(','), 'Rosas de Buscaflor · ' + tipo + ' ' + num,
    'Buenos días:\n\nLe adjuntamos el ' + tipo.toLowerCase() + ' ' + num + ' de Rosas de Buscaflor, por importe de ' + ee_eur(d.total) + '.\n\nUn saludo,\nRosas de Buscaflor',
    { attachments: [pdf], name: 'Rosas de Buscaflor', replyTo: EE_RESPONDER });
}

// Recibí de la entrega (10-12-2026): sin líneas (el albarán o la factura ya le llegó desde AmbarX), con la firma
// El robot lo adjunta al albarán o la factura en AmbarX (paso «recibi»)
function ee_guardarRecibi(f, k, blob) {
  try { ee_fb('PUT', f + '/recibis/' + k, 'data:application/pdf;base64,' + Utilities.base64Encode(blob.getBytes())); } catch (e) {}
}
function ee_enviarRecibi(d, e, k, para, pdfOf, f) {
  var fact = (d.tipo || e.tipo) === 'factura', tipo = fact ? 'factura' : 'albarán', num = d.num || e.num || k;
  var fechaE = String(e.hora || '').slice(0, 10).split('-').reverse().join('/');
  var docPdf, via, recPdf = ee_pdfRecibi(d, e, k);
  if (pdfOf) {
    docPdf = Utilities.newBlob(Utilities.base64Decode(String(pdfOf).split(',').pop()), 'application/pdf', (fact ? 'FV-' : 'AV-') + String(num).replace('-', '') + '.pdf');
    via = 'ambarx';
  } else { docPdf = ee_pdf(d, { tipo: e.tipo || d.tipo, num: num, total: d.total || e.total, sinEntrega: true }, k); via = 'buzon'; }
  GmailApp.sendEmail(para.join(','), 'Rosas de Buscaflor · ' + (fact ? 'Factura ' : 'Albarán ') + num + ' y recibí de la entrega',
    'Buenos días:\n\nLe adjuntamos ' + (fact ? 'la factura ' : 'el albarán ') + num + ' y el recibí firmado de la entrega del ' + fechaE + ' a las ' + String(e.hora || '').slice(11, 16) +
    '.\n\nPara cualquier consulta, responda a este correo.\n\nUn saludo,\nRosas de Buscaflor La Mejor S.L.',
    { attachments: [docPdf, recPdf], name: 'Rosas de Buscaflor', replyTo: EE_RESPONDER });
  if (f) ee_guardarRecibi(f, k, recPdf);
  return via;
}
function ee_pdfRecibi(d, e, k) {
  var tipo = (d.tipo || e.tipo) === 'factura' ? 'Factura' : 'Albarán', num = d.num || e.num || k;
  var c = e.cobro || {}, fo = c.forma || 'pendiente';
  var cobro = fo === 'efectivo' ? 'Efectivo ' + ee_eur(c.importe) : fo === 'tarjeta' ? 'Tarjeta ' + ee_eur(c.importe) : fo === 'transferencia' ? 'Transferencia ' + ee_eur(c.importe) : fo === 'aCuenta' ? 'Sin cobrar · entrega a cuenta de ' + ee_eur(c.importe) + ' para facturas anteriores' : 'Sin cobrar en la entrega';
  var h = ee_hora(e.hora), fdoc = String(d.fecha || '').split('-').reverse().join('/');
  var cli = d.nombreFiscal || d.cliente || '';
  var html = '<html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;font-size:11pt;color:#000;margin:32px}h1{font-size:14pt;margin:0}' +
    'h2{font-size:16pt;text-align:center;margin:28px 0 18px}.peq{font-size:9pt}table{border-collapse:collapse;margin:14px 0}td{padding:4px 10px 4px 0;vertical-align:top}</style></head><body>' +
    '<h1>Rosas de Buscaflor La Mejor S.L.</h1><div class="peq">CIF B91821579</div>' +
    '<h2>RECIBÍ</h2>' +
    '<p>Entrega de la mercancía a <b>' + ee_esc(cli) + '</b>' + (d.nif ? ' (' + ee_esc(d.nif) + ')' : '') + ', correspondiente al documento que se indica.</p>' +
    '<table><tr><td>Documento</td><td><b>' + tipo + ' ' + ee_esc(num) + '</b> de fecha ' + ee_esc(fdoc) + '</td></tr>' +
    (e.recibe ? '<tr><td>Recibe</td><td>' + ee_esc(e.recibe) + '</td></tr>' : '') +
    '<tr><td>Importe</td><td><b>' + ee_eur(d.total || e.total) + '</b> (IVA incluido)</td></tr>' +
    '<tr><td>Entrega</td><td>' + h.slice(0, 10).split('-').reverse().join('/') + ' a las ' + h.slice(11, 16) + (e.por ? ' · repartidor: ' + ee_esc(e.por) : '') + '</td></tr>' +
    (d.direccion || d.poblacion ? '<tr><td>Lugar</td><td>' + ee_esc([d.direccion, d.poblacion].filter(Boolean).join(', ')) + '</td></tr>' : '') +
    '<tr><td>Cobro</td><td>' + cobro + '</td></tr>' + (e.nota ? '<tr><td>Nota</td><td>' + ee_esc(e.nota) + '</td></tr>' : '') + '</table>' +
    (ee_firma(e.firma) ? '<p>Firma:<br><img src="' + ee_firma(e.firma) + '" style="width:260px;height:auto;border-bottom:1px solid #000"></p>' : '') +
    '<p class="peq">Recibí de la entrega ' + (tipo === 'Factura' ? 'de la factura' : 'del albarán') + ' indicado.</p></body></html>';
  return Utilities.newBlob(html, 'text/html', 'x.html').getAs('application/pdf').setName('Recibi_' + String(num).replace('-', '') + '.pdf');
}

// Justificante de entrega firmado (HTML → PDF)
function ee_pdf(d, e, k) {
  var tipo = (d.tipo || e.tipo) === 'factura' ? 'Factura' : 'Albarán', num = d.num || e.num || k;
  var filas = (d.lineas || []).map(function (l) {
    return '<tr><td>' + ee_esc(l.d) + '</td><td class="r">' + ee_num(l.u) + '</td><td class="r">' + ee_num(l.p) + '</td><td class="r">' + (l.dto ? ee_num(l.dto) : '') +
      '</td><td class="r">' + ee_num(l.iva) + '</td><td class="r">' + ee_num(l.t) + '</td></tr>';
  }).join('');
  var c = e.cobro || {}, f = c.forma || 'pendiente';
  var cobro = f === 'efectivo' ? 'Efectivo ' + ee_eur(c.importe) : f === 'tarjeta' ? 'Tarjeta ' + ee_eur(c.importe) : f === 'transferencia' ? 'Transferencia ' + ee_eur(c.importe) : f === 'aCuenta' ? 'Sin cobrar · entrega a cuenta de ' + ee_eur(c.importe) + ' para facturas anteriores' : 'Sin cobrar en la entrega';
  var h = ee_hora(e.hora);
  var html = '<html><head><meta charset="utf-8"><style>' +
    'body{font-family:Arial,sans-serif;font-size:10pt;color:#000;margin:24px}h1{font-size:14pt;margin:0}' +
    'table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border-bottom:1px solid #999;padding:4px 3px;text-align:left}th{border-bottom:1.5px solid #000}' +
    '.r{text-align:right}.cab{display:table;width:100%}.cab div{display:table-cell;vertical-align:top}.peq{font-size:9pt}</style></head><body>' +
    '<div class="cab"><div><h1>Rosas de Buscaflor La Mejor S.L.</h1><div class="peq">CIF B91821579</div></div>' +
    '<div class="r"><b style="font-size:12pt">' + tipo + ' ' + ee_esc(num) + '</b><br><span class="peq">Fecha: ' + ee_esc(String(d.fecha || '').split('-').reverse().join('/')) + '</span></div></div>' +
    '<p>' + [d.nombreFiscal || d.cliente, d.nif, d.direccion, d.poblacion].filter(Boolean).map(ee_esc).join('<br>') + '</p>' +
    '<table><tr><th>Artículo</th><th class="r">Uds</th><th class="r">Precio</th><th class="r">%Dto</th><th class="r">IVA %</th><th class="r">Importe</th></tr>' + filas + '</table>' +
    '<p class="r"><b>Total (IVA incluido): ' + ee_eur(d.total || e.total) + '</b></p>' +
    (e.sinEntrega ? '' : '<p>Entregado el ' + h.slice(0, 10).split('-').reverse().join('/') + ' a las ' + h.slice(11, 16) + (e.por ? ' por ' + ee_esc(e.por) : '') + (e.recibe ? ' · Recibe: ' + ee_esc(e.recibe) : '') +
    '<br>Cobro: ' + cobro + (e.nota ? '<br>Nota: ' + ee_esc(e.nota) : '') + '</p>' +
    (ee_firma(e.firma) ? '<p>Firma del cliente:<br><img src="' + ee_firma(e.firma) + '" style="width:260px;height:auto;border-bottom:1px solid #000"></p>' : '') +
    '<p class="peq">Justificante de entrega firmado. El ' + tipo.toLowerCase() + ' original está registrado en nuestro sistema de gestión.</p>') +
    '</body></html>';
  return Utilities.newBlob(html, 'text/html', 'x.html').getAs('application/pdf')
    .setName((tipo === 'Factura' ? 'FV-' : 'AV-') + String(num).replace('-', '') + (e.sinEntrega ? '' : '_firmado') + '.pdf');
}

/**
 * Copias ocultas (CCO) que el robot pone al mandar un albarán o factura desde AmbarX (26-11-2026).
 * Asunto de AmbarX: «ROSAS DE BUSCAFLOR LAMEJOR, S.L.. Albarán A-12240». Se apunta en
 * buscaflor/reparto/copias/<nº> {hora, asunto, para}: con eso el robot sabe que el email salió aunque AmbarX
 * no lo confirmara, y no lo repite. El correo se marca como leído y se archiva.
 */
function ee_copiasAmbarx() {
  var hilos = GmailApp.search('newer_than:2d from:expansion@rosasdebuscaflor.com subject:"ROSAS DE BUSCAFLOR" is:unread', 0, 30);
  if (!hilos.length) return;
  var et = GmailApp.getUserLabelByName('Buzón/Copias-AmbarX') || GmailApp.createLabel('Buzón/Copias-AmbarX');
  hilos.forEach(function (th) {
    var ok = true;
    th.getMessages().forEach(function (m) {
      var asunto = m.getSubject() || '', mm = /(Albar[aá]n|Factura)\s+([A-Z]{1,3}-\d+)/i.exec(asunto);
      if (!mm) { ok = false; return; }
      try {
        ee_fb('PATCH', 'copias/' + mm[2].toUpperCase(), { hora: Utilities.formatDate(m.getDate(), EE_ZONA, "yyyy-MM-dd'T'HH:mm:ss"), asunto: asunto, para: m.getTo() || '' });
      } catch (e) { ok = false; Logger.log('Copia ' + mm[2] + ': ' + e); }
    });
    if (ok) { th.addLabel(et); th.markRead(); th.moveToArchive(); }
  });
}
