/**
 * Buzón Buscaflor · Pagos duplicados a fincas y transitarios (28-12-2026, Javier)
 * Motivo: la guía 075-68013271 de Kuehne+Nagel se pagó el 16-12 y otra vez el 27-12, y el buzón dio los dos pagos por buenos.
 *
 * 1) Al entrar un justificante (y cada 4 horas) compara todos los pagos de cada proveedor entre sí. Si una factura o
 *    guía está en dos pagos, avisa: email, aviso en buscaflor/robotAvisos (lo cuenta el resumen diario) y tarjeta en el
 *    Resumen de la app.
 * 2) Publica en Firebase, buscaflor/pagosExterior, qué está pendiente y qué está pagado (y con qué pago), para que la app
 *    pueda comprobar una lista de guías o facturas ANTES de hacer la transferencia.
 *
 * No mueve ni cambia nada en Drive ni en la hoja: solo lee, publica y avisa.
 *
 * Rangos («pago desde 17858 a 18379»): Javier los saca del estado de cuenta, que va por FECHA y no por número. Por eso, si las
 * facturas del cruce por número no suman el pago, se leen por fecha. Sin esto, 17858 y 17860 de Rosalinda saldrían
 * como repetidas sin serlo (comprobado con su estado de cuenta: los pagos del 02-12 y 24-12 cuadran por fecha).
 */
const PDUP_DB = 'https://stock-buscaflor-default-rtdb.europe-west1.firebasedatabase.app/buscaflor/';
const PDUP_AVISAR_DESDE = '2026-12-28';   // los repetidos de pagos procesados antes salen en la app, pero no por email
const PDUP_MESES = 12;                    // facturas pagadas más antiguas que esto no se publican

function pdDig_(s) { return String(s == null ? '' : s).replace(/\D/g, ''); }
function pdSin0_(s) { return pdDig_(s).replace(/^0+/, ''); }
/** Número de factura para comparar: solo cifras sin ceros delante o, si no lleva ninguna cifra, el texto tal cual. */
function pdNum_(s) { return pdSin0_(s) || String(s == null ? '' : s).trim().toUpperCase(); }
function pdTol_(importe) { return Math.max(1, Math.min(25, Math.abs(importe) * 0.01)); }
function pdSuma_(items) { return Math.round(items.reduce((a, it) => a + it.importe, 0) * 100) / 100; }

/** Quita las copias del mismo acceso y marca los números que se repiten en guías distintas (Quimbiamba usa siempre 001005). */
function pdUnicos_(items) {
  const m = {}, porNum = {};
  items.forEach(it => {
    const k = [pdNum_(it.num), pdDig_(it.awb), it.importe.toFixed(2), it.moneda].join('|');
    if (!m[k]) m[k] = { num: it.num || '', awb: it.awb, fecha: it.fecha, importe: it.importe, moneda: it.moneda, pagada: false };
    if (it.pagada) m[k].pagada = true;
  });
  const out = Object.keys(m).map(k => m[k]).sort((a, b) => a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0);
  out.forEach(it => { const n = pdNum_(it.num); if (n) (porNum[n] = porNum[n] || {})[pdDig_(it.awb)] = 1; });
  out.forEach(it => { it.ambiguo = !!it.num && Object.keys(porNum[pdNum_(it.num)] || {}).length > 1; });
  return out;
}

/** Facturas de un pago. p: {fecha, importe, moneda, concepto, pagadas, estado} → { items, exacto } (null si el cruce no es fiable) */
function pdCobertura_(p, items) {
  if (/^(DESHECHO|APLICADO|NO APLICA)/.test(p.estado)) return null;
  const ids = String(p.pagadas == null ? '' : p.pagadas).split(',').map(s => s.trim()).filter(Boolean);
  const cub = items.filter(it => ids.some(id => /^Gu[ií]a/i.test(id) ? pdDig_(it.awb) === pdDig_(id) : !!it.num && pdNum_(it.num) === pdNum_(id)));
  const dif = xs => Math.abs(p.importe - pdSuma_(xs));
  const tol = pdTol_(p.importe);
  const misma = xs => xs.every(it => it.moneda === p.moneda);
  if (!cub.length || !misma(cub) || dif(cub) <= tol) return { items: cub, exacto: cub.length > 0 && misma(cub) && dif(cub) <= tol };
  const ref = refsDePago_({ concepto: p.concepto }, p.fecha);
  if (!ref.d || !ref.h) return { items: cub, exacto: false };
  // rango que no cuadra por número: se lee por fecha, entre la primera y la última factura del concepto
  const fechaDe = t => {
    const n = pdSin0_(t);
    const x = items.filter(it => it.num && pdSin0_(it.num) === n)[0] ||
      (n.length >= 4 ? items.filter(it => pdDig_(it.awb).slice(-pdDig_(t).length) === pdDig_(t))[0] : null);
    return x ? x.fecha : '';
  };
  const f1 = fechaDe(ref.d), f2 = fechaDe(ref.h);
  const enFecha = it => (!f1 || it.fecha >= f1) && (!f2 || it.fecha <= f2);
  if (f1 && f2) {
    const porFecha = items.filter(it => enFecha(it) && it.moneda === p.moneda);
    // se admite que falte hasta un 3 % (descuentos y notas de crédito que se restan al pagar)
    const falta = pdSuma_(porFecha) - p.importe;
    if (porFecha.length && falta >= -tol && falta <= p.importe * 0.03) return { items: porFecha, exacto: Math.abs(falta) <= tol };
  }
  return { items: cub.filter(enFecha), exacto: false };
}

/**
 * Pagos repetidos de UN proveedor. pagos por orden de fecha.
 * → [{ seguro, motivo, antes, ahora, items }]   seguro: los dos pagos cuadran con sus facturas y comparten alguna.
 */
function pdRepetidos_(pagos, items) {
  const out = [];
  const xs = pagos.map(p => ({ p: p, c: pdCobertura_(p, items) }));
  const tokens = p => refsDePago_({ concepto: p.concepto }, p.fecha).f.map(pdSin0_).filter(t => t.length >= 4 && !/^20[2-3]\d$/.test(t));
  for (let i = 1; i < xs.length; i++) for (let j = 0; j < i; j++) {
    const a = xs[j], b = xs[i];
    if (a.p.moneda !== b.p.moneda) continue;
    let comunes = [];
    if (a.c && b.c) comunes = b.c.items.filter(it => !it.ambiguo && a.c.items.indexOf(it) >= 0);
    if (comunes.length) {
      // si al quitar las comunes uno de los dos pagos cuadra, es que ese pago no las incluía
      const sinEllas = x => Math.abs(x.p.importe - pdSuma_(x.c.items.filter(it => comunes.indexOf(it) < 0))) <= pdTol_(x.p.importe);
      if (!sinEllas(a) && !sinEllas(b)) out.push({ seguro: a.c.exacto && b.c.exacto, motivo: 'factura', antes: a.p, ahora: b.p, items: comunes });
      continue;
    }
    const dias = (new Date(b.p.fecha + 'T12:00:00') - new Date(a.p.fecha + 'T12:00:00')) / 864e5;
    // mismo número en los dos conceptos y sin factura en Drive con la que cruzarlo
    const tb = tokens(b.p), rep = tokens(a.p).filter(t => tb.indexOf(t) >= 0 && !items.some(it => pdSin0_(it.num) === t || pdDig_(it.awb).slice(-t.length) === t));
    if (rep.length) out.push({ seguro: false, motivo: 'concepto', antes: a.p, ahora: b.p, items: [], refs: rep });
    else if (dias <= 45 && Math.abs(a.p.importe - b.p.importe) < 0.01 && !(a.c && a.c.exacto && b.c && b.c.exacto))
      out.push({ seguro: false, motivo: 'importe', antes: a.p, ahora: b.p, items: [] });
  }
  return out;
}

function pdClave_(s) { return String(s).replace(/[.#$\/\[\]]/g, '-').trim(); }
function pdEs_(n) { return Number(n).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
function pdDia_(f) { return f.slice(8, 10) + '-' + f.slice(5, 7) + '-' + f.slice(0, 4); }

/** Lo que se guarda en Firebase para un proveedor. */
function pdPublicar_(nombre, pagos, items, desde) {
  const cob = pagos.map(p => pdCobertura_(p, items));
  const facturas = [];
  items.forEach(it => {
    const pg = [];
    pagos.forEach((p, i) => { if (cob[i] && cob[i].items.indexOf(it) >= 0) pg.push({ f: p.fecha, i: p.importe, s: cob[i].exacto && !it.ambiguo ? 1 : 0 }); });
    if (it.pagada && it.fecha < desde && !pg.some(x => x.f >= desde)) return;
    const o = { n: it.num, a: it.awb, f: it.fecha, i: it.importe, m: it.moneda, p: it.pagada ? 1 : 0 };
    if (pg.length) o.pg = pg;
    facturas.push(o);
  });
  const repetidos = pdRepetidos_(pagos, items).map(r => {
    const refs = r.items.length ? r.items.map(it => it.num || it.awb) : (r.refs || []);
    return {
      id: pdClave_([nombre, r.antes.fecha, r.antes.importe.toFixed(2), r.ahora.fecha, r.ahora.importe.toFixed(2)].join('_')),
      proveedor: nombre, seguro: r.seguro ? 1 : 0, motivo: r.motivo, moneda: r.ahora.moneda,
      antes: { f: r.antes.fecha, i: r.antes.importe, c: r.antes.concepto }, ahora: { f: r.ahora.fecha, i: r.ahora.importe, c: r.ahora.concepto },
      refs: refs, items: r.items.map(it => ({ n: it.num, a: it.awb, i: it.importe })),
      importe: r.items.length ? pdSuma_(r.items) : (r.motivo === 'importe' ? r.ahora.importe : 0),
      procesado: r.ahora.procesado || ''
    };
  });
  // pagos que no se han podido enlazar con facturas: lo que cubren puede seguir saliendo como pendiente, y la app lo avisa
  const sinEnlazar = pagos.filter((p, i) => p.fecha >= desde && !/^CUADRA/.test(p.estado) && (!cob[i] || !cob[i].items.length))
    .map(p => ({ f: p.fecha, i: p.importe, m: p.moneda, c: p.concepto }));
  return { facturas: facturas, repetidos: repetidos, sinEnlazar: sinEnlazar };
}

/** Lo que hay dentro de varias carpetas → [{ id, title, padre }]. */
function pdHijos_(ids, carpetas) {
  const out = [];
  for (let i = 0; i < ids.length; i += 25) {
    const lote = ids.slice(i, i + 25);
    let token;
    do {
      const r = Drive.Files.list({ maxResults: 1000, pageToken: token, fields: 'nextPageToken,items(id,title,parents(id))',
        q: 'trashed = false and mimeType ' + (carpetas ? '=' : '!=') + " 'application/vnd.google-apps.folder' and (" + lote.map(id => "'" + id + "' in parents").join(' or ') + ')' });
      (r.items || []).forEach(f => {
        const p = (f.parents || []).filter(x => lote.indexOf(x.id) >= 0)[0];
        if (p) out.push({ id: f.id, title: f.title, padre: p.id });
      });
      token = r.nextPageToken;
    } while (token);
  }
  return out;
}

/** A mano: revisarPagosDuplicados(). El buzón la llama cada 4 horas y siempre que entra un justificante. */
function revisarPagosDuplicados() { revisarPagosDuplicados_(true); }
function revisarPagosDuplicados_(forzar) {
  const t0 = Date.now();
  // el resultado de cada pasada queda en buscaflor/pagosExteriorEstado: el registro de Apps Script no se ve desde fuera
  const estado = o => UrlFetchApp.fetch(PDUP_DB + 'pagosExteriorEstado.json' + fbAuth_(), { method: 'put', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify(Object.assign({ fecha: Utilities.formatDate(new Date(), 'Europe/Madrid', "yyyy-MM-dd'T'HH:mm:ss"), segundos: Math.round((Date.now() - t0) / 1000) }, o)) });
  try {
    const n = pdRevisar_(forzar, t0);
    if (n) estado(Object.assign({ ok: true }, n));
  } catch (e) { estado({ ok: false, error: String(e && e.message || e).slice(0, 300) }); throw e; }
}
function pdRevisar_(forzar, t0) {
  const props = PropertiesService.getScriptProperties();
  const ss = getRegistro_(), sh = ss.getSheetByName('Pagos exterior');
  if (!sh || sh.getLastRow() < 2) return;
  const filas = sh.getLastRow();
  // cada 4 horas (recorre todas las carpetas de proveedor y gasta cuota de ejecución) o en cuanto entra un pago nuevo
  if (!forzar && String(filas) === props.getProperty('PDUP_FILAS4') && Date.now() - Number(props.getProperty('PDUP_TS') || 0) < 4 * 3600 * 1000 - 5 * 60 * 1000) return;
  // si esta pasada no termina, se repite dentro de una hora
  props.setProperties({ PDUP_FILAS4: String(filas), PDUP_TS: String(Date.now() - 3 * 3600 * 1000) });
  const tz = ss.getSpreadsheetTimeZone();
  const dia = (v, z) => v instanceof Date ? Utilities.formatDate(v, z, 'yyyy-MM-dd') : String(v).slice(0, 10);

  // pagos por carpeta de proveedor (la misma que usa el cruce, así los alias valen igual)
  const cache = {}, porProv = {};
  sh.getRange(2, 1, filas - 1, COL_CRUCE - 1 + PAGOS_COLS.length).getValues().forEach(r => {
    if (r[1] !== 'PAGO' || !r[0] || !Number(r[4])) return;
    const k = r[2] + '|' + r[3];
    if (!(k in cache)) { const c = carpetaProveedorPago_(r[2], r[3]); cache[k] = c ? c.getName() : String(r[2] || r[3]); }
    const nombre = cache[k];
    (porProv[nombre] = porProv[nombre] || []).push({ fecha: dia(r[0], tz), importe: Number(r[4]), moneda: String(r[5] || 'USD').toUpperCase(),
      concepto: String(r[COL_CRUCE - 1] || ''), pagadas: r[COL_CRUCE + 1], estado: String(r[COL_CRUCE + 3] || ''), procesado: dia(r[9], tz) });
  });

  // facturas de cada carpeta de proveedor (en bloque con la API de Drive: carpeta a carpeta no daba tiempo)
  const itemsDe = {}, provs = pdHijos_([getOrCreatePath_([FOLDERS.IMPORTACION, 'Por proveedor']).getId()], true);
  const provDe = {}, estadoDe = {};
  provs.forEach(c => { provDe[c.id] = c.title; itemsDe[c.title] = []; });
  const subs = pdHijos_(provs.map(c => c.id), true), empresas = [];
  const anotar = (c, nombre) => { if (c.title === 'Pendientes de pago' || c.title === 'Pagadas') estadoDe[c.id] = { nombre: nombre, pagada: c.title === 'Pagadas' }; };
  subs.forEach(c => {
    const nombre = provDe[c.padre];
    anotar(c, nombre);
    if ((GRUPOS_EMPRESAS[nombre] || []).some(e => e.nombre === c.title)) { provDe[c.id] = nombre; empresas.push(c.id); }
  });
  pdHijos_(empresas, true).forEach(c => anotar(c, provDe[c.padre]));
  const archivos = {};
  pdHijos_(Object.keys(estadoDe), false).forEach(f => { (archivos[f.padre] = archivos[f.padre] || []).push({ getName: () => f.title }); });
  Object.keys(archivos).forEach(id => {
    let i = 0; const xs = archivos[id], e = estadoDe[id];
    itemsDe[e.nombre] = itemsDe[e.nombre].concat(facturasDeCarpeta_({ getFiles: () => ({ hasNext: () => i < xs.length, next: () => xs[i++] }) }, e.pagada));
  });
  Object.keys(itemsDe).forEach(n => { itemsDe[n] = pdUnicos_(itemsDe[n]); });
  if (!Object.keys(archivos).length) throw new Error('Drive no ha devuelto ninguna factura');

  const lim = new Date(); lim.setMonth(lim.getMonth() - PDUP_MESES);
  const desde = Utilities.formatDate(lim, tz, 'yyyy-MM-dd');
  const proveedores = {}, repetidos = {};
  Object.keys(Object.assign({}, porProv, itemsDe)).forEach(nombre => {
    const pagos = (porProv[nombre] || []).sort((a, b) => a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0);
    const r = pdPublicar_(nombre, pagos, itemsDe[nombre] || [], desde);
    r.repetidos.forEach(x => { repetidos[x.id] = x; });
    if (r.facturas.length || r.sinEnlazar.length) proveedores[pdClave_(nombre)] = { nombre: nombre, facturas: r.facturas, sinEnlazar: r.sinEnlazar };
  });

  const datos = { actualizado: Utilities.formatDate(new Date(), 'Europe/Madrid', "yyyy-MM-dd'T'HH:mm:ss"), proveedores: proveedores, repetidos: repetidos };
  const resp = UrlFetchApp.fetch(PDUP_DB + 'pagosExterior.json' + fbAuth_(), { method: 'put', contentType: 'application/json', payload: JSON.stringify(datos), muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) throw new Error('Firebase respondió ' + resp.getResponseCode());
  props.setProperty('PDUP_TS', String(t0));
  pdAvisar_(Object.keys(repetidos).map(k => repetidos[k]), props);
  return { proveedores: Object.keys(proveedores).length, repetidos: Object.keys(repetidos).length };
}

/** Un solo aviso por cada par de pagos. */
function pdAvisar_(lista, props) {
  let hechos = []; try { hechos = JSON.parse(props.getProperty('PDUP_AVISADOS') || '[]'); } catch (e) { hechos = []; }
  lista.filter(r => r.procesado >= PDUP_AVISAR_DESDE && hechos.indexOf(r.id) < 0).forEach(r => {
    const que = r.motivo === 'importe' ? 'dos pagos con el mismo importe' : r.refs.join(', ');
    const titulo = (r.seguro ? 'PAGO REPETIDO' : 'Posible pago repetido') + ' a ' + r.proveedor + ': ' + que + (r.importe ? ' (' + pdEs_(r.importe) + ' ' + r.moneda + ')' : '');
    const linea = p => pdDia_(p.f) + ' · ' + pdEs_(p.i) + ' ' + r.moneda + ' · «' + p.c + '»';
    MailApp.sendEmail(CONFIG.ALERT_EMAIL, '[Buzón Buscaflor] ⚠️ ' + titulo,
      titulo + '\n\nPrimer pago: ' + linea(r.antes) + '\nSegundo pago: ' + linea(r.ahora) + '\n\n' +
      (r.seguro ? 'Los dos pagos cuadran con sus facturas y comparten lo de arriba.\n' : 'Los importes no cuadran del todo, así que puede no ser un error. Compruébalo.\n') +
      'Si la transferencia es de hoy o de los últimos días, pregunta al banco si aún se puede anular. Si no, pide al proveedor que lo aplique a otra factura pendiente.');
    hechos.push(r.id);
    props.setProperty('PDUP_AVISADOS', JSON.stringify(hechos.slice(-60)));
    UrlFetchApp.fetch(PDUP_DB + 'robotAvisos.json' + fbAuth_(), { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ fecha: Utilities.formatDate(new Date(), 'Europe/Madrid', "yyyy-MM-dd'T'HH:mm:ss"), tipo: 'pago-repetido', nivel: 'bad', texto: titulo, visto: false }) });
  });
}
