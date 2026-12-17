/**
 * Buzón Buscaflor · Archivo de albaranes y facturas firmados en Drive (03-12-2026)
 *
 * Cada entrega firmada en la app de reparto se guarda en Drive para poder demostrar,
 * meses después, que se entregó y quién la firmó:
 *   Buscaflor (carpeta raíz del buzón) / 05 Ventas y clientes / Albaranes firmados / <Cliente> / AAAA-MM /
 *   (17-12-2026, Javier: por cliente y por mes, para cruzar a final de mes que todos los albaranes de la factura están firmados;
 *    lo guardado antes en «AAAA-MM» se pasa con reorganizarFirmadosPorCliente(), una vez)
 *     AAAA-MM-DD_Cliente_A-12345.pdf               → el albarán/factura firmado: PDF oficial de AmbarX (el que deja el robot)
 * La descripción de cada fichero lleva cliente, número, hora, quién entrega y recibe, y el cobro,
 * así que se encuentra con el buscador de Drive por cliente, número o fecha.
 *
 * Deja la marca reparto/<fecha>/entregas/<nº>/archivo en Firebase y no repite lo ya guardado.
 * Espera a que el robot deje el PDF oficial (hasta 90 min desde la entrega); pasado ese tiempo
 * guarda en su lugar el justificante propio (AAAA-MM-DD_Cliente_A-12345_justificante.pdf), para no perder la entrega.
 * Junto al oficial se guarda el recibí firmado (AAAA-MM-DD_Cliente_A-12345_recibi.pdf, desde el 10-12-2026).
 * Necesita Envioentregas.gs (ee_fb, ee_pdf), FirebaseClave.gs y CONFIG.ROOT_FOLDER_ID de Código.gs.
 *
 * Instalar: pegar este archivo en el proyecto del buzón y ejecutar una vez instalarArchivoFirmados()
 * (crea el activador de cada hora y archiva ya los últimos días). Para recuperar días anteriores
 * que aún estén en Firebase: archivarEntregasFirmadas(30).
 */
var AF_CARPETA = 'Albaranes firmados';
var AF_ESPERA_PDF_MIN = 90;

function instalarArchivoFirmados() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'archivarEntregasFirmadas') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('archivarEntregasFirmadas').timeBased().everyHours(1).create();
  archivarEntregasFirmadas(7);
}

/** «05 Ventas y clientes / Albaranes firmados» (antes colgaba de la raíz). */
function af_base() {
  return af_sub(af_sub(DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID), FOLDERS.VENTAS), AF_CARPETA);
}

function af_sub(padre, nombre) {
  var it = padre.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : padre.createFolder(nombre);
}

function af_limpio(s) {
  return String(s == null ? '' : s).replace(/[\\\/:*?"<>|#\[\]$]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function archivarEntregasFirmadas(dias) {
  // 15-12-2026: el activador pasa un objeto de evento, no un número; con él el bucle no se ejecutaba y no se archivaba nada desde el 03-12
  dias = (typeof dias === 'number' && dias > 0) ? dias : 3;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return;
  try {
    var base = af_base();
    for (var atras = 0; atras < dias; atras++) {
      var f = Utilities.formatDate(new Date(Date.now() - atras * 864e5), EE_ZONA, 'yyyy-MM-dd');
      var ent = ee_fb('GET', f + '/entregas') || {}, docs = null;
      Object.keys(ent).forEach(function (k) {
        var e = ent[k] || {}, a = e.ambarx || {};
        if (e.estado !== 'entregado' || !e.firma || e.archivo) return;
        var pdf = null;
        if (a.pdf === 'ok') pdf = ee_fb('GET', f + '/pdfs/' + k);
        var espera = (Date.now() - ee_ms(e.hora)) / 60000;
        if (!pdf && espera < AF_ESPERA_PDF_MIN) return;   // el robot aún no ha dejado el PDF oficial
        if (!e.emailDirecto && espera < AF_ESPERA_PDF_MIN) return;   // falta el recibí (lo hace el envío al firmar)
        docs = docs || (ee_fb('GET', f + '/docs') || {});
        var d = docs[k] || {};
        try {
          var num = e.num || d.num || k;
          var hora = String(e.hora || (f + 'T00:00:00'));
          var carpeta = af_sub(af_sub(base, af_limpio(d.cliente || d.nombreFiscal || 'Sin cliente') || 'Sin cliente'), hora.slice(0, 7));
          var nombre = hora.slice(0, 10) + '_' + af_limpio(d.cliente || d.nombreFiscal || 'cliente') + '_' + af_limpio(num);
          var desc = (e.tipo || d.tipo) === 'factura' ? 'Factura ' : 'Albarán ';
          desc += num + ' · ' + (d.nombreFiscal || d.cliente || '') + ' · entregado ' + hora.slice(8, 10) + '/' + hora.slice(5, 7) + '/' + hora.slice(0, 4) + ' ' + hora.slice(11, 16) +
            (e.por ? ' · entrega: ' + e.por : '') + (e.recibe ? ' · recibe: ' + e.recibe : '') +
            ((e.cobro || {}).forma ? ' · cobro: ' + e.cobro.forma + ' ' + (+e.cobro.importe || 0).toFixed(2) + ' €' : '') + (e.nota ? ' · ' + e.nota : '');
          var ids = {};
          if (pdf) {
            var blob = Utilities.newBlob(Utilities.base64Decode(String(pdf).split(',').pop()), 'application/pdf', nombre + '.pdf');
            var fo = carpeta.createFile(blob); fo.setDescription(desc); ids.oficial = fo.getId();
          }
          var rec = ee_fb('GET', f + '/recibis/' + k);   // 10-12-2026: el recibí firmado, junto al original
          if (rec) {
            var fr = carpeta.createFile(Utilities.newBlob(Utilities.base64Decode(String(rec).split(',').pop()), 'application/pdf', nombre + '_recibi.pdf'));
            fr.setDescription(desc); ids.recibi = fr.getId();
          }
          if (!pdf && !rec) {   // solo si el robot no llegó a dejar el PDF oficial: se guarda el justificante propio para no perder la entrega
            var just = ee_pdf(d, e, k).setName(nombre + '_justificante.pdf');
            var fj = carpeta.createFile(just); fj.setDescription(desc); ids.justificante = fj.getId();
          }
          ee_fb('PATCH', f + '/entregas/' + k, { archivo: Object.assign({ hora: ee_ahora(), carpeta: carpeta.getId() }, ids) });
        } catch (err) {
          Logger.log('Archivo ' + k + ': ' + err);
        }
      });
    }
  } finally { lock.releaseLock(); }
}

/**
 * Una vez (17-12-2026): pasa lo archivado en «Albaranes firmados / AAAA-MM» a «Albaranes firmados / <Cliente> / AAAA-MM».
 * El cliente sale del nombre del fichero (AAAA-MM-DD_Cliente_A-12345[_recibi].pdf). Lo que no encaja se queda donde está
 * y se apunta en el registro. Si se corta por tiempo, se vuelve a ejecutar y sigue.
 */
function reorganizarFirmadosPorCliente(maxMs) {
  maxMs = (typeof maxMs === 'number' && maxMs > 0) ? maxMs : 5 * 60000;
  var base = af_base(), t0 = Date.now(), movidos = 0, raros = 0;
  var meses = base.getFolders();
  while (meses.hasNext()) {
    var mes = meses.next();
    if (!/^\d{4}-\d{2}$/.test(mes.getName())) continue;
    var fs = mes.getFiles();
    while (fs.hasNext()) {
      if (Date.now() - t0 > maxMs) { Logger.log('Corte por tiempo: ' + movidos + ' movidos. Vuelve a ejecutarlo.'); return false; }
      var f = fs.next(), m = /^(\d{4}-\d{2})-\d{2}_(.+)_[A-Z]{1,3}-\d+(_recibi|_justificante)?\.pdf$/i.exec(f.getName());
      if (!m) { raros++; Logger.log('Sin mover (nombre raro): ' + f.getName()); continue; }
      f.moveTo(af_sub(af_sub(base, af_limpio(m[2]) || 'Sin cliente'), m[1]));
      movidos++;
    }
  }
  Logger.log('Hecho: ' + movidos + ' movidos, ' + raros + ' sin mover. Las carpetas AAAA-MM vacías se pueden borrar a mano.');
  return true;
}
// Lo lanza solo el envío de entregas (cada 5 min) hasta terminar, en tandas de 2 min; luego deja la marca y no vuelve a hacerlo
function af_reorganizarUnaVez() {
  var pr = PropertiesService.getScriptProperties();
  if (pr.getProperty('AF_REORG_CLIENTE') === 'hecho') return;
  try { if (reorganizarFirmadosPorCliente(2 * 60000)) pr.setProperty('AF_REORG_CLIENTE', 'hecho'); }
  catch (e) { Logger.log('Reorganizar firmados: ' + e); }
}

/** Ejecutar a mano para buscar: buscarAlbaranFirmado('A-12345') o buscarAlbaranFirmado('Ludiflora') → escribe los enlaces en el registro. */
function buscarAlbaranFirmado(texto) {
  var q = "fullText contains '" + String(texto).replace(/'/g, "\\'") + "' and trashed = false and '" + af_base().getId() + "' in parents";
  var it = DriveApp.searchFiles("title contains '" + String(texto).replace(/'/g, "\\'") + "'");
  var n = 0;
  while (it.hasNext() && n < 50) { var f = it.next(); Logger.log(f.getName() + ' · ' + f.getUrl()); n++; }
  if (!n) Logger.log('Sin resultados para ' + texto + ' (' + q.length + ')');
}
