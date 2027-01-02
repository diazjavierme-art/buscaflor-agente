// ==UserScript==
// @name         Buscaflor - Stock y reparto de AmbarX a la app
// @namespace    buscaflor
// @version      0.9.60
// @description  Cuando en la app de pedidos se pulsa «Actualizar stock de AmbarX», genera en AmbarX el «Informe de stocks» (Formato base, solo stock > 0) y lo sube a Firebase (buscaflor/stockAmbarx). Además lee el stock solo de lunes a sábado: cada 5 minutos de 6:30 a 21:00. A las 15:00 y a las 21:00 rehace las ventas del mes con los informes de albaranes y facturas de venta (buscaflor/ventasAmbarx) para el cuadro de mando. Sube también los albaranes y facturas del día (buscaflor/reparto/<fecha>) para la app de reparto, y pasa a AmbarX las firmas de las entregas y envía el documento firmado al cliente por email desde AmbarX. Una vez al día (a partir de las 15:00) copia a la app los clientes y artículos de AmbarX (altas, nombres, PVP y familia de las rosas). El último día de cada mes, a partir de las 20:00, factura los albaranes del mes con la «Facturación automática de albaranes» (una factura por cliente).
// @match        *://*/AmbarX/*
// @run-at       document-idle
// @grant        none
// @require      https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js
// @updateURL    https://raw.githubusercontent.com/diazjavierme-art/buscaflor-agente/main/stock-ambarx-buscaflor.user.js
// @downloadURL  https://raw.githubusercontent.com/diazjavierme-art/buscaflor-agente/main/stock-ambarx-buscaflor.user.js
// ==/UserScript==

(function () {
  'use strict';
  if (window.top !== window.self) return; // no correr dentro del marco oculto que usa el propio script

  // ---------------- Configuración ----------------
  const VERSION_SCRIPT = '0.9.60';                   // igual que @version: en el robot no hay GM_info y así se ve qué versión corre
  const DB = 'https://stock-buscaflor-default-rtdb.europe-west1.firebasedatabase.app';
  const API_KEY = 'AIzaSyD0UwaxdqoAgei-pqr1abceXVj5jTzYw2o'; // clave pública del proyecto Firebase (no es secreta)
  const RUTA_PET = 'buscaflor/peticiones/stock';     // {pedido, por, estado, hecho, registros, total, error}
  const RUTA_AGENTE = 'buscaflor/peticiones/agenteStock'; // {visto, equipo}
  const RUTA_STOCK = 'buscaflor/stockAmbarx';
  const LS_AUTH = 'bf_stock_auth';                  // solo el token de refresco, nunca la contraseña
  const YO = Math.random().toString(36).slice(2);
  const LS_LOCK = 'bf_stock_lock';                  // evita que dos pestañas de AmbarX lo hagan a la vez
  const CADA = 15000;                               // cada cuánto mira si hay peticiones
  const RUTA_PET_REP = 'buscaflor/peticiones/reparto'; // {pedido, fecha, por, estado, hecho, docs, error}
  const RUTA_REP = 'buscaflor/reparto';                // /<YYYY-MM-DD>/docs/<nº>
  const STOCK_DIA_MIN = 30;                            // stock automático cada 30 min (10-12-2026, antes 5: Querry dice que tantas llamadas colapsaban AmbarX)
  const STOCK_TARDE_MIN = 30;                          // también por la tarde cada 30 min
  const REP_AUTO_MIN = 5;                              // de 6:30 a 15:00 refresca el reparto cada 5 min (14-12-2026, Javier; antes 10, y antes 1)

  const pad = n => String(n).padStart(2, '0');
  const ahoraISO = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const espera = ms => new Promise(r => setTimeout(r, ms));

  // ---------------- Sesión de Firebase (REST) ----------------
  let sesion = null; try { sesion = JSON.parse(localStorage.getItem(LS_AUTH) || 'null'); } catch (e) {}
  let idToken = null, idExp = 0, errSesion = '';
  async function token() {
    if (window.__bfClave) return window.__bfClave; // el robot del servidor pasa la clave de Firebase a su propio Chrome: así no depende de un inicio de sesión que caduca
    if (!sesion || !sesion.rt) return null;
    if (idToken && Date.now() < idExp - 60000) return idToken;
    const r = await fetch('https://securetoken.googleapis.com/v1/token?key=' + API_KEY, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(sesion.rt) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { errSesion = (j.error && j.error.message) || ('HTTP ' + r.status); if (r.status === 400) { sesion = null; localStorage.removeItem(LS_AUTH); } return null; }
    errSesion = ''; idToken = j.id_token; idExp = Date.now() + (+j.expires_in || 3600) * 1000;
    if (j.refresh_token && j.refresh_token !== sesion.rt) { sesion.rt = j.refresh_token; localStorage.setItem(LS_AUTH, JSON.stringify(sesion)); }
    return idToken;
  }
  async function entrar(email, pass) {
    const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + API_KEY, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pass, returnSecureToken: true }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
    sesion = { rt: j.refreshToken, email: j.email }; localStorage.setItem(LS_AUTH, JSON.stringify(sesion));
    idToken = j.idToken; idExp = Date.now() + (+j.expiresIn || 3600) * 1000; errSesion = '';
  }
  async function fb(metodo, ruta, datos) {
    const tk = await token(); if (!tk) throw new Error('Sin sesión de Firebase');
    const r = await fetch(`${DB}/${ruta}.json?auth=${encodeURIComponent(tk)}`, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: datos === undefined ? undefined : JSON.stringify(datos) });
    if (!r.ok) throw new Error('Firebase HTTP ' + r.status);
    return r.json();
  }

  // ---------------- Espejos en vivo (18-12-2026: consumo de Firebase) ----------------
  // Antes, cada 15 s se bajaban enteras las entregas de todo el mes (con las firmas en PNG): decenas de GB a la semana y
  // aviso de Firebase por pasar el límite del plan gratuito. Ahora se abre una conexión en vivo (EventSource) por ruta:
  // Firebase manda los datos una vez y después solo lo que cambia. Si la conexión no está lista, se lee como antes.
  const espejos = {};
  function ponerEn(raiz, ruta, val) {
    const partes = String(ruta || '').split('/').filter(Boolean);
    if (!partes.length) return val === undefined ? null : val;
    const base = raiz && typeof raiz === 'object' ? raiz : {};
    const p = partes[0], nuevo = ponerEn(base[p], partes.slice(1).join('/'), val);
    if (nuevo === null || nuevo === undefined) delete base[p]; else base[p] = nuevo;
    return Object.keys(base).length ? base : null;
  }
  function espejo(ruta) {
    let e = espejos[ruta];
    if (e) { e.usado = Date.now(); return e; }
    e = espejos[ruta] = { listo: false, datos: null, usado: Date.now(), es: null };
    const cerrar = () => { try { e.es && e.es.close(); } catch (x) {} if (espejos[ruta] === e) delete espejos[ruta]; };
    e.cerrar = cerrar;
    token().then(tk => {
      if (!tk || espejos[ruta] !== e) { cerrar(); return; }
      const es = e.es = new EventSource(`${DB}/${ruta}.json?auth=${encodeURIComponent(tk)}`);
      const aplicar = (tipo, ev) => {
        let m; try { m = JSON.parse(ev.data); } catch (x) { return; }
        if (!m || typeof m.path !== 'string') return;
        if (tipo === 'patch') Object.keys(m.data || {}).forEach(k => { e.datos = ponerEn(e.datos, m.path + '/' + k, m.data[k]); });
        else { e.datos = ponerEn(e.datos, m.path, m.data); if (m.path === '/') e.listo = true; }
      };
      es.addEventListener('put', ev => aplicar('put', ev));
      es.addEventListener('patch', ev => aplicar('patch', ev));
      es.addEventListener('cancel', cerrar);          // sin permiso
      es.addEventListener('auth_revoked', cerrar);    // token caducado: la próxima lectura abre otra con token nuevo
      es.onerror = () => { e.listo = false; if (es.readyState === 2) cerrar(); };   // al reconectar, Firebase vuelve a mandarlo todo
    }, cerrar);
    return e;
  }
  async function fbVivo(ruta) {
    const e = espejo(ruta);
    for (let i = 0; i < 20 && !e.listo && espejos[ruta] === e; i++) await espera(500);
    if (e.listo) return e.datos == null ? null : JSON.parse(JSON.stringify(e.datos));
    return fb('GET', ruta);
  }
  setInterval(() => { Object.keys(espejos).forEach(r => { if (Date.now() - espejos[r].usado > 15 * 60000) espejos[r].cerrar(); }); }, 5 * 60000);

  // ---------------- Leer el «Informe de stocks» de AmbarX ----------------
  // Trabaja sobre un documento de AmbarX ya abierto en /almacen/informestock/stocks (un marco oculto).
  async function leerStock(doc, log) {
    const todos = sel => { const out = []; const walk = n => { if (!n || !n.querySelectorAll) return; n.querySelectorAll(sel).forEach(e => out.push(e)); n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) walk(e.shadowRoot); }); }; walk(doc); return out; };
    async function hasta(fn, ms, paso) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await espera(paso || 500); } return null; }
    const numES = s => { const n = parseFloat(String(s).replace(/\./g, '').replace(',', '.')); return isNaN(n) ? null : n; };
    const W = doc.defaultView;

    const sel = await hasta(() => todos('vaadin-select').find(s => s.label === 'Formato'), 30000);
    if (!sel) throw new Error('No se abre el informe de stocks de AmbarX (¿sesión de AmbarX cerrada?)');
    if (sel.value !== '2') { sel.value = '2'; sel.dispatchEvent(new W.CustomEvent('value-changed', { detail: { value: '2' } })); sel.dispatchEvent(new W.Event('change', { bubbles: true })); await espera(800); }
    const quiero = { 'Incluir artículos con stock menor a cero': false, 'Incluir artículos con stock igual a cero': false, 'Incluir artículos con stock mayor que cero': true };
    for (const cb of todos('vaadin-checkbox')) {
      const lab = (cb.label || cb.textContent || '').trim();
      if (lab in quiero && !!cb.checked !== quiero[lab]) { const inp = cb.querySelector('input') || (cb.shadowRoot && cb.shadowRoot.querySelector('input')); (inp || cb).click(); await espera(400); }
    }
    await espera(600);
    const mal = todos('vaadin-checkbox').filter(cb => { const lab = (cb.label || cb.textContent || '').trim(); return lab in quiero && !!cb.checked !== quiero[lab]; });
    if (mal.length || sel.value !== '2') throw new Error('No se han podido poner las opciones del informe (Formato base y solo stock > 0)');

    const antes = new Set(todos('a[href*="dynamic/resource"]').map(a => a.href));
    const gen = todos('vaadin-button').find(b => /Generar informe/i.test(b.textContent));
    if (!gen) throw new Error('No encuentro el botón «Generar informe»');
    gen.click(); log('Generando el informe en AmbarX…');
    const pdf = await hasta(() => { if (todos('*').some(e => e.childElementCount === 0 && /Ha ocurrido un error/i.test(e.textContent || ''))) return 'error'; return todos('a[href*="dynamic/resource"]').find(a => /\.pdf/i.test(a.href) && !antes.has(a.href)); }, 90000, 1000);
    if (!pdf) throw new Error('AmbarX no ha generado el informe en 90 s');
    if (pdf === 'error') throw new Error('AmbarX dice «Ha ocurrido un error» al generar el informe');

    const tt = todos('vaadin-tooltip').find(t => /HTML/i.test(t.text || t.textContent || ''));
    const bHtml = tt && (tt.target || (tt.getAttribute('for') && doc.getElementById(tt.getAttribute('for'))));
    if (!bHtml) throw new Error('No encuentro el botón «Descargar como HTML»');
    const antesH = new Set(todos('a[href*="dynamic/resource"]').map(a => a.href));
    bHtml.click(); log('Leyendo el informe…');
    const html = await hasta(() => todos('a[href*="dynamic/resource"]').find(a => /\.html?/i.test(a.href) && !antesH.has(a.href)), 60000, 1000);
    if (!html) throw new Error('AmbarX no ha dado el informe en HTML');

    const txt = await fetch(html.href, { credentials: 'include' }).then(r => r.text());
    const d = new DOMParser().parseFromString(txt, 'text/html');
    const items = {}; let total = 0;
    d.querySelectorAll('tr').forEach(tr => {
      const tx = [...tr.children].filter(c => c.tagName === 'TD').map(td => td.textContent.replace(/\s+/g, ' ').trim());
      if (tx.length === 6 && /^\d+$/.test(tx[1]) && tx[2] && tx[3] && /^-?[\d.]+(,\d+)?$/.test(tx[3])) {
        const q = numES(tx[3]); if (q == null) return; items[tx[1]] = { d: tx[2], q: q }; total += q;
      }
    });
    const m = txt.replace(/<[^>]+>/g, ' ').match(/Fecha de generaci[oó]n[^0-9]*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/i);
    const g = m ? new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0)) : new Date();
    const n = Object.keys(items).length;
    if (!n) throw new Error('El informe ha salido vacío');
    return { leido: g.toISOString().replace(/\.\d+Z$/, 'Z'), aFecha: `${g.getFullYear()}-${pad(g.getMonth() + 1)}-${pad(g.getDate())}`,
      origen: 'AmbarX · Informe de stocks · Formato base · solo stock mayor que cero · subido desde AmbarX', registros: n, total: Math.round(total * 100) / 100, items };
  }

  // Abre el informe en un marco oculto (sin tocar la pantalla en la que se está trabajando)
  // Freno (10-12-2026): si AmbarX tarda más de 60 s o falla, las tareas automáticas esperan 2, 4, 8… hasta 30 min
  let frenoHasta = 0, frenoMs = 0;
  function anotarTiempo(ms, fallo) {
    if (fallo || ms > 60000) { frenoMs = Math.min(Math.max(frenoMs * 2, 2 * 60000), 30 * 60000); frenoHasta = Date.now() + frenoMs; console.warn('[bf] AmbarX lento: freno ' + Math.round(frenoMs / 60000) + ' min'); }
    else if (ms < 20000) frenoMs = 0;
  }
  async function conMarco(fn, ruta) {
    const t0 = Date.now(); let fallo = false;
    try { return await conMarco0(fn, ruta); } catch (e) { fallo = true; throw e; } finally { anotarTiempo(Date.now() - t0, fallo); }
  }
  async function conMarco0(fn, ruta) {
    const base = location.pathname.split('/AmbarX/')[0] + '/AmbarX/';
    const fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;left:-3000px;top:0;width:1400px;height:900px;opacity:0;pointer-events:none';
    fr.src = base + (ruta || 'almacen/informestock/stocks');
    document.body.appendChild(fr);
    try {
      await new Promise((ok, ko) => { fr.onload = ok; setTimeout(() => ko(new Error('AmbarX no ha abierto ' + (ruta || 'el informe'))), 45000); });
      await espera(2500);
      return await fn(fr.contentDocument);
    } finally { setTimeout(() => fr.remove(), 1500); }
  }

  // ---------------- Leer albaranes y facturas de venta (para la app de reparto) ----------------
  const hondo = (raiz, sel) => { const out = []; const w = n => { if (!n || !n.querySelectorAll) return; n.querySelectorAll(sel).forEach(e => out.push(e)); n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) w(e.shadowRoot); }); }; w(raiz); return out; };
  async function hastaQue(fn, ms, paso) { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = null; try { v = fn(); } catch (e) {} if (v) return v; await espera(paso || 500); } return null; }
  const numEs = s => { const n = parseFloat(String(s || '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')); return isNaN(n) ? 0 : n; };
  const itemsDe = g => ((g && g._dataProviderController && g._dataProviderController.rootCache && g._dataProviderController.rootCache.items) || []).filter(Boolean);

  // Lista de albaranes o facturas: devuelve las cabeceras de la fecha dd/mm/aaaa
  async function leerListado(doc, fechaES) {
    const g = await hastaQue(() => { const x = hondo(doc, 'vaadin-grid')[0]; return x && x.size > 0 && itemsDe(x).length >= Math.min(x.size, 50) ? x : null; }, 40000);
    if (!g) throw new Error('No se abre la lista de documentos de AmbarX');
    const out = [];
    for (const it of itemsDe(g)) {
      const v = Object.entries(it);
      const lab = re => { const e = v.find(([k, x]) => /_label$/.test(k) && re.test(String(x))); return e ? String(e[1]) : ''; };
      const ref = re => { const e = v.find(([k, x]) => /_href$/.test(k) && re.test(String(x))); if (!e) return ''; const pre = e[0].replace(/_href$/, ''); return String(it[pre + '_representacion'] || ''); };
      const num = lab(/^[A-Z]{1,3}-\d+$/), fecha = lab(/^\d{2}\/\d{2}\/\d{4}$/);
      if (!num || fecha !== fechaES) continue;
      const cli = ref(/\/clientes\/editar\//), com = ref(/\/personal\/editar\//);
      const cob = v.find(([k, x]) => /_texto$/.test(k) && /cobrad/i.test(String(x)));
      out.push({ num, comercial: (com.match(/^\d+/) || [''])[0], cliCod: (cli.match(/^\d+/) || [''])[0], cliente: cli.replace(/^\d+\s*\/\s*/, ''),
        total: numEs(lab(/€/)), cobroAmbarx: cob ? String(cob[1]) : '' });
    }
    return out;
  }

  // Un documento abierto: líneas, datos del cliente y origen
  async function leerDocumento(doc) {
    const g = await hastaQue(() => { const x = hondo(doc, 'vaadin-grid')[0]; const t = doc.body && doc.body.innerText || ''; return x && /Datos fiscales/.test(t) && itemsDe(x).length >= (x.size || 0) ? x : null; }, 40000);
    if (!g) throw new Error('No se abre el documento en AmbarX');
    await espera(400);
    const lineas = itemsDe(g).map(it => {
      const l = Object.keys(it).filter(k => /_label$/.test(k)).map(k => String(it[k] || ''));
      return { c: l[0] || '', d: l[1] || '', u: numEs(l[2]), p: numEs(l[3]), dto: numEs(l[l.length - 4]), iva: numEs(l[l.length - 2]), t: numEs(l[l.length - 1]) };
    }).filter(x => x.d || x.c);
    const t = doc.body.innerText;
    const fis = ((t.split('Datos fiscales')[1] || '').split(/R[ée]g\. IVA|Recargo|Agencia transporte/)[0] || '').split('\n').map(x => x.trim()).filter(Boolean);
    const contacto = fis.find(x => /@|\d{9}/.test(x) && !/^[A-Z]?\d{7,8}[A-Z]?$/.test(x)) || '';
    const tel = (contacto.replace(/\s/g, '').match(/(?:\+34)?[6789]\d{8}/g) || []).join(' ');
    const emails = (contacto.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map(x => x.toLowerCase());
    const poblacion = fis.find(x => /,\s*\d{5}/.test(x)) || '';
    const iPob = fis.indexOf(poblacion);
    const origen = ((t.split(/\nOrigen\n/)[1] || '').split('\n')[0] || '').trim();
    const otraDir = hondo(doc, 'vaadin-checkbox').some(cb => /direcci[oó]n diferente/i.test(cb.label || cb.textContent || '') && cb.checked);
    return { v: 2, lineas, nombreFiscal: fis[0] || '', nif: fis[1] || '', direccion: iPob > 1 ? fis.slice(2, iPob).join(', ') : '', poblacion, tel, emails, origen, otraDireccion: otraDir };
  }

  async function subirReparto(fechaISO, pedidoISO, porPeticion) {
    if (ocupado || !cogerCerrojo()) return;
    ocupado = true; ultimoErr = ''; fase = 'Reparto: empezando…'; pintar();
    const f = fechaISO || ahoraISO().slice(0, 10);
    const fechaES = f.slice(8, 10) + '/' + f.slice(5, 7) + '/' + f.slice(0, 4);
    try {
      if (porPeticion) await fb('PATCH', RUTA_PET_REP, { estado: 'enCurso', empezado: ahoraISO() });
      const previos = (await fb('GET', RUTA_REP + '/' + f + '/docs')) || {};
      const docs = {};
      for (const [tipo, ruta] of [['albaran', 'ventas/albaranes'], ['factura', 'ventas/facturas']]) {
        fase = 'Reparto: lista de ' + (tipo === 'albaran' ? 'albaranes' : 'facturas') + '…'; pintar();
        const lista = await conMarco(doc => leerListado(doc, fechaES), ruta);
        let i = 0;
        for (const h of lista) {
          i++;
          const k = h.num.replace(/[.#$\/\[\]]/g, '-');
          const prev = previos[k];
          let det = prev && prev.v === 2 && prev.total === h.total && prev.lineas ? prev : null;
          if (!det) {
            fase = 'Reparto: ' + tipo + ' ' + h.num + ' (' + i + '/' + lista.length + ')'; pintar();
            try { det = await conMarco(doc => leerDocumento(doc), ruta + '/editar/' + encodeURIComponent(h.num)); }
            catch (e) { det = { error: String(e.message || e) }; }
          }
          docs[k] = Object.assign({}, det, h, { tipo, fecha: f, leido: (prev && det === prev && prev.leido) || ahoraISO() });
        }
      }
      fase = 'Reparto: subiendo…'; pintar();
      await fb('PUT', RUTA_REP + '/' + f + '/docs', docs);
      await fb('PUT', RUTA_REP + '/' + f + '/leido', ahoraISO());
      const n = Object.keys(docs).length;
      if (porPeticion) await fb('PATCH', RUTA_PET_REP, { estado: 'hecho', hecho: ahoraISO(), atendido: pedidoISO, docs: n, error: null });
      ultimo = { hora: ahoraISO(), n, que: 'docs de reparto' };
    } catch (e) {
      ultimoErr = 'Reparto: ' + String(e.message || e);
      if (porPeticion) { try { await fb('PATCH', RUTA_PET_REP, { estado: 'error', error: ultimoErr, atendido: pedidoISO, hecho: ahoraISO() }); } catch (e2) {} }
      console.error('[bf-reparto]', e);
    } finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
  }

  // ---------------- Ventas diarias del cuadro de mando (Javier, 01-12-2026) ----------------
  // Lunes a sábado a las 15:00 y a las 21:00 (y cuando se pida en buscaflor/peticiones/ventas) rehace el mes en curso
  // con los informes de AmbarX y lo deja en buscaflor/ventasAmbarx/dias/<fecha>:
  //  · «Informe de albaranes de venta», «Bases e IVA» → base de TODOS los albaranes por su fecha (facturados o no).
  //  · «Informe de albaranes de venta», «Detallado (Líneas)» → artículos de esos albaranes.
  //  · «Informe de facturas de venta», formato «Facturas de ventas» → base de cada factura (Base 1 + 2 + 3).
  //  · «Informe de facturas de venta», «Detallado (Líneas)», día a día → qué facturas agrupan albaranes (traen
  //    líneas «Albarán: …»; no se suman porque sus albaranes ya cuentan en su fecha) y los artículos de las directas.
  //    Se guarda en buscaflor/ventasAmbarx/facturas/<nº> para no repetirlo.
  // El primer día del mes rehace también el mes anterior, salvo que esté cerrado (buscaflor/ventasAmbarx/meses/<AAAA-MM>/cerrado).
  const LECTURA_FAC = 3;   // versión de la lectura de facturas guardada en ventasAmbarx/facturas (2 = junta los documentos de varias páginas; 3 = apunta también el último precio de cada cliente)
  const RUTA_VEN = 'buscaflor/ventasAmbarx';
  const RUTA_PET_VEN = 'buscaflor/peticiones/ventas';   // {pedido, desde, hasta, estado, hecho, error}
  const VENTAS_HORAS = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21].map(x => x * 60);   // 10-12-2026 (Javier): cada hora de 9:00 a 21:00 (antes solo 15:00 y 21:00); tarda unos 30 s
  const claveFb = t => limpioV(t).replace(/[.#$\/\[\]]/g, '-') || '?';
  const limpioV = t => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
  const numV = t => { const n = parseFloat(String(t).replace(/\./g, '').replace(',', '.')); return isNaN(n) ? 0 : n; };
  const r2 = v => Math.round(v * 100) / 100;
  const esDocV = t => /^[A-Z]{1,2}[-\/]\d+$/.test(t || ''), esFechaV = t => /^\d\d\/\d\d\/\d{4}$/.test(t || '');
  const isoV = f => f.slice(6) + '-' + f.slice(3, 5) + '-' + f.slice(0, 2);
  const numDoc = t => String(t).replace('/', '-');
  function familiaV(desc) { const d = String(desc || '').toUpperCase();
    if (/CLAVEL/.test(d)) return 'Clavel'; if (/ALSTRO/.test(d)) return 'Alstroemeria'; if (/PANICUL/.test(d)) return 'Paniculata';
    if (/\d+\s*CM\s*\/?\s*\d+\s*T|\d+\s*CM\b.*25/.test(d)) return 'Rosas'; if (/HORTENS/.test(d)) return 'Hortensia'; if (/NARDO/.test(d)) return 'Nardos';
    if (/PORTE|TRANSPORTE|PALET|BOLSA|ALQUILER|COMUNIDAD|TIPSA|CAJA/.test(d)) return 'Otros'; return 'Otras flores'; }
  function filasInforme(html) {
    const d = new DOMParser().parseFromString(html, 'text/html');
    return [...d.querySelectorAll('tr')].filter(tr => !tr.querySelector('tr'))
      .map(tr => [...tr.children].map(td => limpioV(td.textContent)).filter(x => x !== '')).filter(r => r.length);
  }
  // Genera un informe de ventas (albaranes o facturas) en un marco oculto y devuelve su HTML
  async function informeVentas(ruta, formato, desde, hasta, avisar) {
    return conMarco(async doc => {
      const W = doc.defaultView;
      const sel = await hastaQue(() => hondo(doc, 'vaadin-select').find(s => s.label === 'Formato'), 30000);
      if (!sel) throw new Error('No se abre ' + ruta + ' (¿sesión de AmbarX cerrada?)');
      sel.value = formato; sel.dispatchEvent(new W.CustomEvent('value-changed', { detail: { value: formato } })); sel.dispatchEvent(new W.Event('change', { bubbles: true }));
      await espera(700);
      const dps = hondo(doc, 'vaadin-date-picker').filter(d => /^(Desde|Hasta)$/.test(d.label || ''));
      if (dps.length < 2) throw new Error('No encuentro las fechas del informe ' + ruta);
      for (const d of dps) { d.value = d.label === 'Desde' ? desde : hasta; d.dispatchEvent(new W.CustomEvent('change', { bubbles: true })); await espera(400); }
      await espera(600);
      if (sel.value !== formato || dps.some(d => d.value !== (d.label === 'Desde' ? desde : hasta))) throw new Error('No se han podido poner formato y fechas en ' + ruta);
      const antes = new Set(hondo(doc, 'a[href*="dynamic/resource"]').map(a => a.href));
      const gen = hondo(doc, 'vaadin-button').find(b => /Generar informe/i.test(b.textContent));
      if (!gen) throw new Error('No encuentro «Generar informe» en ' + ruta);
      gen.click(); if (avisar) avisar('Generando ' + ruta + ' (' + desde + ' a ' + hasta + ')…');
      const pdf = await hastaQue(() => { if (hondo(doc, '*').some(e => e.childElementCount === 0 && /Ha ocurrido un error/i.test(e.textContent || ''))) return 'error'; return hondo(doc, 'a[href*="dynamic/resource"]').find(a => /\.pdf/i.test(a.href) && !antes.has(a.href)); }, 150000, 1000);
      if (!pdf) throw new Error('AmbarX no ha generado ' + ruta + ' en 150 s');
      if (pdf === 'error') throw new Error('AmbarX dice «Ha ocurrido un error» en ' + ruta);
      const tt = hondo(doc, 'vaadin-tooltip').find(t => /Descargar como HTML/i.test(t.text || t.textContent || ''));
      const bH = tt && (tt.target || (tt.getAttribute('for') && doc.getElementById(tt.getAttribute('for'))));
      if (!bH) throw new Error('No encuentro «Descargar como HTML» en ' + ruta);
      const antesH = new Set(hondo(doc, 'a[href*="dynamic/resource"]').map(a => a.href));
      bH.click();
      const h = await hastaQue(() => hondo(doc, 'a[href*="dynamic/resource"]').find(a => /\.html?/i.test(a.href) && !antesH.has(a.href)), 90000, 1000);
      if (!h) throw new Error('AmbarX no ha dado ' + ruta + ' en HTML');
      const txt = await fetch(h.href, { credentials: 'include' }).then(r => r.text());
      const filtro = (txt.replace(/<[^>]+>/g, ' ').match(/Se muestran los registros[^.]*/) || [''])[0];
      const fES = f => f.slice(8) + '/' + f.slice(5, 7) + '/' + f.slice(0, 4);
      if (!filtro.includes(fES(desde)) || !filtro.includes(fES(hasta))) throw new Error('El informe ' + ruta + ' no trae las fechas pedidas (' + filtro + ')');
      return txt;
    }, ruta);
  }
  // Cabeceras de documento: [nº, fecha, …]. En el detallado, a veces el nº, la fecha y el cliente salen en filas sueltas.
  // 30-12-2026: si el documento pasa de página, AmbarX repite su cabecera; antes se empezaba de cero y se perdían las líneas y los
  // «Albarán nº…» de la página anterior (A-64275 contó como factura directa el 15-12). Ahora se sigue sumando al mismo documento.
  function leerDetallado(html) {
    const docs = {}; let cur = null, falta = null;
    const abrir = n => docs[n] || (docs[n] = { fecha: '', cod: '', lineas: [], albaranes: [] });
    for (const r of filasInforme(html)) {
      if (esDocV(r[0]) && esFechaV(r[1])) { cur = abrir(numDoc(r[0])); cur.fecha = isoV(r[1]); if (/^\d+$/.test(r[2] || '')) cur.cod = r[2]; falta = null; continue; }
      if (esDocV(r[0]) && r.length === 1) { cur = abrir(numDoc(r[0])); falta = cur.fecha ? null : 'fecha'; continue; }
      if (!cur) continue;
      if (falta === 'fecha' && esFechaV(r[0])) { cur.fecha = isoV(r[0]); if (/^\d+$/.test(r[1] || '')) cur.cod = r[1]; falta = null; continue; }
      if (/^Albar[aá]n(?: n[ºo°]|:)/i.test(r[0])) { cur.albaranes.push(r[0]); continue; }
      if (/^\d+$/.test(r[0]) && r.length >= 6 && /\d,\d\d$/.test(r[5])) cur.lineas.push({ c: r[0], d: r[1], u: numV(r[2]), dto: numV(r[3]), p: numV(r[4]), t: numV(r[5]) });
    }
    return docs;
  }
  function sumarLineas(dest, lineas) {
    for (const l of lineas) {
      const k = claveFb(l.d), fa = familiaV(l.d);
      dest.art[k] = r2((dest.art[k] || 0) + l.t);
      if (/60\s*CM/i.test(l.d) && fa === 'Rosas' && l.p > 0 && l.p < 18) { dest.rb = r2((dest.rb || 0) + (18 - l.p) * l.u); dest.rbn = (dest.rbn || 0) + 1; }
      if (fa === 'Clavel' && l.p > 0 && l.p < 0.30) dest.cb = (dest.cb || 0) + l.u;
      if (l.t === 0 && fa !== 'Otros' && l.u > 0) dest.z = (dest.z || 0) + 1;
    }
  }
  // Último precio de cada cliente por artículo (Javier, 2-1-2027), sin IVA: buscaflor/ultimosPrecios/<cliente>/<artículo> = {p, f}.
  // Lo enseña la app de pedidos. Sale de los mismos informes que las ventas (no hace ninguna lectura más en AmbarX) y solo se
  // escribe lo que cambia. No cuentan: devoluciones, líneas a 0 €, ni líneas con el nombre cambiado a mano por otra flor u
  // otra medida (p. ej. una rosa surtida de 40 vendida con el código de Freedom 60), ni la quincena de San Valentín.
  const RUTA_PRE = 'buscaflor/ultimosPrecios';
  const SIN_SAN_VALENTIN = true;
  let preciosVistos = null, nombresArt = null;
  const firmaArt = d => { const t = String(d || '').toUpperCase(), n = re => (t.match(re) || [])[1] || '';
    return ((t.match(/[A-ZÁÉÍÓÚÑ]+/) || [''])[0]) + '|' + n(/(\d+)\s*CM/) + '|' + n(/(\d+)\s*T(?:ALLOS)?\b/); };
  const enSanValentin = f => /-02-(0\d|1[0-4])$/.test(f);
  function juntarPrecios(docs, vistos, nombres, cambios) {
    for (const x of docs) {
      if (!x.cod || !x.fecha || (SIN_SAN_VALENTIN && enSanValentin(x.fecha))) continue;
      for (const l of x.lineas) {
        if (!(l.u > 0 && l.p > 0) || l.dto >= 100) continue;
        const nom = nombres[l.c]; if (nom && firmaArt(nom) !== firmaArt(l.d)) continue;
        const de = vistos[x.cod] || (vistos[x.cod] = {}), ya = de[l.c], p = Math.round(l.p * (100 - (l.dto || 0)) * 100) / 10000;
        if (ya && (ya.f > x.fecha || (ya.f === x.fecha && ya.p === p))) continue;
        cambios[x.cod + '/' + l.c] = de[l.c] = { p, f: x.fecha };
      }
    }
    return cambios;
  }
  async function apuntarPrecios(docs) {
    try {
      if (!nombresArt) { const a = (await fb('GET', 'buscaflor/articulos/items')) || {}; nombresArt = {}; for (const k of Object.keys(a)) nombresArt[k] = (a[k] && a[k].descripcion) || ''; }
      if (!preciosVistos) { const v = (await fb('GET', RUTA_PRE)) || {}; preciosVistos = {}; for (const c of Object.keys(v)) preciosVistos[c] = Object.assign({}, v[c]); }
      const cambios = juntarPrecios(docs, preciosVistos, nombresArt, {});
      if (Object.keys(cambios).length) await fb('PATCH', RUTA_PRE, cambios);
    } catch (e) { preciosVistos = null; console.error('[bf-precios]', e); }   // los precios nunca paran las ventas
  }
  async function hacerVentas(desde, hasta) {
    const avisar = t => { fase = t; pintar(); };
    // 1. Albaranes: base por documento y artículos
    const albB = {};
    for (const r of filasInforme(await informeVentas('informe/albaranesventa', '3', desde, hasta, avisar)))
      if (esDocV(r[0]) && esFechaV(r[1]) && r.length >= 8) albB[numDoc(r[0])] = { f: isoV(r[1]), cli: r[3], base: numV(r[r.length - 3]) };
    const albD = leerDetallado(await informeVentas('informe/albaranesventa', '2', desde, hasta, avisar));
    // 2. Facturas: base por documento
    const facB = {}, conPrecio = Object.values(albD);
    // 10-12-2026: AmbarX cambió los formatos del informe de facturas: 1 = «Facturas de ventas» (con bases), 5 = «Detallado (Líneas)»
    const filasF = filasInforme(await informeVentas('informe/facturasventa', '1', desde, hasta, avisar));
    for (const r of filasF) {
      if (!(esDocV(r[0]) && esFechaV(r[1]) && r.length >= 12)) continue;
      const L = r.length, conNif = /^\d+$/.test(r[3] || '') && !/^\d+$/.test(r[4] || '');
      facB[numDoc(r[0])] = { f: isoV(r[1]), cli: conNif ? r[4] : r[3], base: r2(numV(r[L - 7]) + numV(r[L - 6]) + numV(r[L - 5])) };
    }
    // 10-12-2026: el informe de facturas salió sin ninguna factura legible (tras el arreglo de AmbarX) y se guardó el mes
    // sin facturas directas. Si en más de 2 días no hay ninguna, se guarda una muestra para revisarlo y NO se sobrescribe nada.
    if (!Object.keys(facB).length && desde < hasta && (new Date(hasta) - new Date(desde)) / 864e5 >= 2) {
      await fb('PUT', 'buscaflor/exploraciones/informeFacturas', { hora: ahoraISO(), desde, hasta, filas: filasF.slice(0, 40).map(r => r.join(' | ').slice(0, 300)), n: filasF.length }).catch(() => {});
      throw new Error('el informe de facturas no trae ninguna factura legible (' + filasF.length + ' filas); no se actualiza para no borrar ventas');
    }
    // 3. ¿Qué facturas agrupan albaranes? (detallado de cada día que tenga facturas sin clasificar)
    const cache = (await fb('GET', RUTA_VEN + '/facturas')) || {};
    // 30-12-2026: las leídas antes de arreglar el cambio de página no llevan `n: LECTURA_FAC` y se vuelven a leer una vez.
    // Si son más de 3 días, un solo informe para todo el tramo (un mes tarda unos 25 s) en vez de uno por día.
    const porLeer = k => { const c = cache[claveFb(k)]; return !c || c.n !== LECTURA_FAC; };
    const dias = [...new Set(Object.entries(facB).filter(([k]) => porLeer(k)).map(([, x]) => x.f))].sort();
    const tramosF = dias.length > 3 ? [[dias[0], dias[dias.length - 1]]] : dias.map(d => [d, d]);
    for (const [d1, d2] of tramosF) {
      const det = leerDetallado(await informeVentas('informe/facturasventa', '5', d1, d2, avisar));
      const nuevas = {};
      for (const [k, x] of Object.entries(facB)) {
        if (x.f < d1 || x.f > d2 || !porLeer(k)) continue;
        const dd = det[k];
        if (!dd) continue;   // no ha salido en el detallado: se vuelve a intentar en la próxima pasada
        const c = { f: x.f, n: LECTURA_FAC, a: dd.albaranes.length > 0, art: {} };
        if (!c.a) { sumarLineas(c, dd.lineas); conPrecio.push(dd); }
        nuevas[claveFb(k)] = cache[claveFb(k)] = c;
      }
      if (Object.keys(nuevas).length) await fb('PATCH', RUTA_VEN + '/facturas', nuevas);
    }
    conPrecio.sort((a, b) => a.fecha.localeCompare(b.fecha));
    await apuntarPrecios(conPrecio);
    // 4. Suma por día
    const out = {};
    const dia = f => out[f] || (out[f] = { v: 0, docs: 0, cli: {}, art: {}, rb: 0, rbn: 0, cb: 0, z: 0, alb: 0, fac: 0, facAgrupan: 0 });
    for (const [k, x] of Object.entries(albB)) {
      const o = dia(x.f); o.v += x.base; o.docs++; o.alb++; o.cli[claveFb(x.cli)] = r2((o.cli[claveFb(x.cli)] || 0) + x.base);
      if (albD[k]) sumarLineas(o, albD[k].lineas);
    }
    const sinClasificar = [];
    for (const [k, x] of Object.entries(facB)) {
      const c = cache[claveFb(k)];
      if (!c) sinClasificar.push(k);
      if (c && c.a) { dia(x.f).facAgrupan++; continue; }
      const o = dia(x.f); o.v += x.base; o.docs++; o.fac++; o.cli[claveFb(x.cli)] = r2((o.cli[claveFb(x.cli)] || 0) + x.base);
      if (c) { for (const [a, t] of Object.entries(c.art || {})) o.art[a] = r2((o.art[a] || 0) + t); o.rb = r2(o.rb + (c.rb || 0)); o.rbn += c.rbn || 0; o.cb += c.cb || 0; o.z += c.z || 0; }
    }
    const leido = ahoraISO();
    for (const [f, o] of Object.entries(out)) {
      o.v = r2(o.v); o.leido = leido;
      o.fuente = 'robot · informes de AmbarX: albaranes (bases) + facturas directas (bases); las facturas que agrupan albaranes no suman';
      await fb('PUT', RUTA_VEN + '/dias/' + f, o);
    }
    await fb('PATCH', RUTA_VEN, { hasta: hasta, actualizado: leido });
    return { dias: Object.keys(out).length, v: r2(Object.values(out).reduce((s, o) => s + o.v, 0)), alb: Object.keys(albB).length, fac: Object.keys(facB).length, sinClasificar };
  }
  async function subirVentas(pedidoISO, desde, hasta) {
    if (ocupado || !cogerCerrojo()) return false;
    ocupado = true; ultimoErr = ''; fase = 'Ventas: empezando…'; pintar();
    const hoy = ahoraISO().slice(0, 10);
    try {
      if (pedidoISO) await fb('PATCH', RUTA_PET_VEN, { estado: 'enCurso', empezado: ahoraISO() });
      const tramos = [];
      if (desde && hasta) tramos.push([desde, hasta]);
      else {
        tramos.push([hoy.slice(0, 8) + '01', hoy]);
        if (hoy.slice(8) === '01') {   // el día 1 cierra también el mes anterior (si no está cerrado a mano)
          const a = new Date(+hoy.slice(0, 4), +hoy.slice(5, 7) - 1, 0), mes = a.getFullYear() + '-' + pad(a.getMonth() + 1);
          const m = await fb('GET', RUTA_VEN + '/meses/' + mes).catch(() => null);
          if (!(m && m.cerrado)) tramos.unshift([mes + '-01', mes + '-' + pad(a.getDate())]);
          tramos[tramos.length - 1] = [hoy, hoy];
        }
      }
      let res = null;
      for (const [d, h] of tramos) res = await hacerVentas(d, h);
      const r = { estado: 'hecho', hecho: ahoraISO(), atendido: pedidoISO || ahoraISO(), dias: res.dias, venta: res.v, albaranes: res.alb, facturas: res.fac, sinClasificar: res.sinClasificar.slice(0, 20), error: null };
      await fb('PATCH', RUTA_PET_VEN, r);
      ultimo = { hora: ahoraISO(), n: res.dias, que: 'días de ventas' };
      return true;
    } catch (e) {
      ultimoErr = 'Ventas: ' + String(e.message || e);
      try { await fb('PATCH', RUTA_PET_VEN, { estado: 'error', error: ultimoErr, atendido: pedidoISO || ahoraISO(), hecho: ahoraISO() }); } catch (e2) {}
      console.error('[bf-ventas]', e);
      return false;
    } finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
  }

  // ---------------- Firmas y emails de las entregas (app de reparto → AmbarX) ----------------
  const boton = (doc, re) => hondo(doc, 'vaadin-button').find(b => re.test((b.textContent || '').trim()) && !b.disabled && b.offsetParent !== null) || hondo(doc, 'vaadin-button').find(b => re.test((b.textContent || '').trim()) && !b.disabled);
  const textoDe = doc => hondo(doc, '*').filter(e => e.childElementCount === 0).map(e => e.textContent || '').join('\n') + '\n' + (doc.body ? doc.body.innerText : '');

  // Abre /AmbarX/movil › Firmar, carga el documento y estampa la firma (la misma pantalla que usa la app de Querry)
  async function firmarEnAmbarx(doc, tipo, num, firma, obs) {
    const W = doc.defaultView;
    const bF = await hastaQue(() => boton(doc, /^Firmar$/), 30000); if (!bF) throw new Error(/\/movil/.test(doc.defaultView.location.pathname) ? 'No se abre el menú móvil de AmbarX' : 'AmbarX no deja abrir su pantalla móvil con este usuario (redirige a ' + doc.defaultView.location.pathname + ')');
    bF.click();
    const cb = await hastaQue(() => { const c = hondo(doc, 'vaadin-combo-box')[0]; return c && (c.filteredItems || []).length ? c : null; }, 20000); if (!cb) throw new Error('No se abre «Firmar documento»');
    const clave = tipo === 'factura' ? '2' : '1';
    if (cb.value !== clave) {
      // Se elige como lo haría una persona (abrir la lista y pulsar), para que el servidor de AmbarX se entere
      cb.opened = true;
      const op = await hastaQue(() => hondo(doc, 'vaadin-combo-box-item').find(x => clave === '2' ? /Factura venta/.test(x.textContent) : /Albar[aá]n venta/.test(x.textContent)), 5000);
      if (op) op.click();
      await espera(800);
    }
    if (!await hastaQue(() => cb.value === clave, 5000)) throw new Error('No se puede elegir el tipo de documento');
    await espera(400);
    const tf = hondo(doc, 'vaadin-text-field')[0]; tf.value = num; tf.dispatchEvent(new W.CustomEvent('change', { bubbles: true })); await espera(600);
    const cargar = async () => { boton(doc, /^Cargar$/).click(); return hastaQue(() => { const t = textoDe(doc); if (/ya est[aá] firmado/i.test(t)) return 'ya'; if (new RegExp('Documento:[^\\n]*' + num.replace('-', '\\-')).test(t) && boton(doc, /^Firmar documento$/)) return 'ok'; if (/no existe|no encontrado|no se ha encontrado/i.test(t)) return 'no'; return null; }, 20000); };
    const r = await cargar();
    if (r === 'ya') return { r: 'yaFirmado', email: 'noConsta' };
    if (r !== 'ok') throw new Error(r === 'no' ? 'AmbarX no encuentra el documento ' + num : 'AmbarX no carga el documento ' + num);
    boton(doc, /^Firmar documento$/).click();
    const sp = await hastaQue(() => { const x = hondo(doc, 'signature-pad')[0]; return x && x._pad && x._canvas && x._canvas.width ? x : null; }, 15000);
    if (!sp) throw new Error('No se abre el recuadro de firma de AmbarX');
    // Encaja la firma en el recuadro de AmbarX sin deformarla
    const img = await new Promise((ok, ko) => { const i = new W.Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error('Firma ilegible')); i.src = firma; });
    const cw = sp._canvas.width, ch = sp._canvas.height, k = Math.min(cw / img.width, ch / img.height);
    const w = Math.round(img.width * k), h = Math.round(img.height * k);
    await sp._pad.fromDataURL(firma, { ratio: 1, width: w, height: h, xOffset: Math.round((cw - w) / 2), yOffset: Math.round((ch - h) / 2) });
    await espera(400);
    if (sp.estaVacia()) throw new Error('La firma no se ha podido pasar a AmbarX');
    const ta = hondo(doc, 'vaadin-text-area')[0];
    if (ta && obs) { ta.value = obs.slice(0, 250); ta.dispatchEvent(new W.CustomEvent('change', { bubbles: true })); await espera(400); }
    boton(doc, /^Aceptar$/).click();
    await hastaQue(() => !hondo(doc, 'signature-pad').length, 20000);
    // Al aceptar, AmbarX firma y, si el cliente tiene email, se lo manda él mismo
    await hastaQue(() => /firmado correctamente/i.test(textoDe(doc)), 15000);
    const em = await hastaQue(() => { const t = textoDe(doc); if (/Email enviado correctamente/i.test(t)) return 'enviado'; if (/error[^\n]*email|email[^\n]*error|no se ha podido enviar/i.test(t)) return 'error'; return null; }, 12000, 500);
    await espera(1000);
    // Comprobación: al volver a cargarlo, AmbarX debe decir que ya está firmado
    const bc = boton(doc, /^Cargar$/);
    if (bc) { bc.click(); const ok = await hastaQue(() => /ya est[aá] firmado/i.test(textoDe(doc)), 12000); if (!ok) throw new Error('AmbarX no confirma la firma'); }
    return { r: 'firmado', email: em || 'noConsta' };
  }

  // Firmado por la pantalla móvil pero AmbarX no confirma el email (24-11: A-12225 no llegó): el robot lo manda
  // él con «Enviar por email» del documento, que ya lleva la firma. Solo firmas desde EMAIL_REPARO_DESDE, o las
  // marcadas a mano con ambarx.reenviarAmbarx = true. 'yaFirmado' no entra (lo firmó otro y pudo mandarlo).
  const EMAIL_REPARO_DESDE = '2026-11-24T14:40:00';
  const EMAIL_BUZON = true;    // el email con el PDF firmado lo manda el buzón (Gmail), no AmbarX: AmbarX siempre añade su PDF sin firmar (26-11-2026)
  const OBS_AMBARX = true;     // 10-12-2026: escribir la entrega en la pestaña «Observaciones» del documento
  const RECIBI_BUZON = true;   // 10-12-2026: al cliente solo le llega el recibí (lo manda el buzón); aquí ya no se manda email del firmado
  const FIRMA_MOVIL = false;   // pantalla de firma de AmbarX móvil (desactivada el 26-11-2026)
  const reenvioAmbarx = a => a.firma === 'firmado' && a.firmaAmbarx === 'firmado' && (a.email === 'noConsta' || a.email === 'error') &&
    (String(a.firmaHora || '') >= EMAIL_REPARO_DESDE || a.reenviarAmbarx === true);

  // Copia oculta al buzón (facturasbuscaflor@gmail.com): el buzón la apunta en buscaflor/reparto/copias/<nº> y así se
  // sabe si el email salió aunque AmbarX no lo confirme. Una sola copia (no a expansion@, que se reenvía y llegaría doble).
  const CCO_BUZON = 'facturasbuscaflor@gmail.com';
  async function ponerCco(doc) {
    try {
      const yaEsta = () => hondo(doc, '*').some(e => e.childElementCount === 0 && (e.textContent || '').indexOf(CCO_BUZON) >= 0);
      if (yaEsta()) return true;
      const b = hondo(doc, 'vaadin-button').find(x => /^CCO/.test((x.textContent || '').trim()) && x.getBoundingClientRect().width > 0);
      if (b) { b.click(); await espera(1200); }
      const lab = hondo(doc, 'label,span,div').filter(e => e.childElementCount === 0 && /^CCO$/i.test((e.textContent || '').trim()) && e.getBoundingClientRect().width > 0)[0];
      if (!lab) return false;
      const y = lab.getBoundingClientRect().bottom;
      const inp = hondo(doc, 'input').filter(i => { const r = i.getBoundingClientRect(); return r.width > 0 && r.top >= y - 5 && r.top < y + 60; }).sort((a, c) => a.getBoundingClientRect().top - c.getBoundingClientRect().top)[0];
      if (!inp) return false;
      inp.focus(); await espera(300);
      if (typeof window.bfTeclear === 'function') await window.bfTeclear(CCO_BUZON, ['Enter', 'Tab']);   // teclado real (robot)
      else {
        inp.value = CCO_BUZON; inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, composed: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true })); inp.blur();
      }
      await espera(1000);
      return yaEsta();
    } catch (e) { console.error('[bf-reparto] CCO', e); return false; }
  }
  // Abre el documento y lo envía por email con el formato habitual y los correos del cliente
  async function emailDesdeAmbarx(doc, esperados) {
    const env = await hastaQue(() => hondo(doc, 'vaadin-button').find(b => { const i = b.querySelector('vaadin-icon'); return i && i.getAttribute('icon') === 'vaadin:envelope'; }), 40000);
    if (!env) throw new Error('No encuentro «Enviar por email» en el documento');
    await espera(800); env.click();
    const sig = await hastaQue(() => boton(doc, /^Siguiente$/), 20000); if (!sig) throw new Error('No sale la ventana de formato del email');
    await espera(500); sig.click();
    const enviar = await hastaQue(() => /Enviar email/.test(textoDe(doc)) && boton(doc, /^Enviar$/), 30000);
    if (!enviar) throw new Error('No se abre la ventana «Enviar email»');
    await espera(1200);
    const txt = hondo(doc, '*').map(e => e.childElementCount === 0 ? (e.textContent || '') : '').join(' ');
    const vistos = (txt.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map(x => x.toLowerCase());
    const para = (esperados || []).map(x => String(x).toLowerCase()).filter(x => vistos.includes(x));
    if (!para.length) { cerrarDialogo(doc); return { email: 'sinEmail', para: [] }; }
    const cco = await ponerCco(doc);
    enviar.click();
    const fin = await hastaQue(() => { const t = textoDe(doc); if (/error al enviar|no se ha podido enviar/i.test(t)) return 'error'; return !/Enviar email/.test(t) ? 'ok' : null; }, 60000, 1000);
    // Ya se ha pulsado «Enviar»: si AmbarX no lo confirma a tiempo NO se reintenta (26-11: el A-12240 le llegó 4 veces al cliente)
    if (fin === 'error') throw new Error('AmbarX da error al enviar el email');
    return { email: fin === 'ok' ? 'enviado' : 'sinConfirmar', para, cco };
  }

  // PDF oficial de AmbarX (formato aBuscaflor Normal, con la firma): Imprimir › Aceptar abre la vista previa con el PDF
  async function pdfOficial(doc) {
    const W = doc.defaultView;
    const imp = await hastaQue(() => hondo(doc, 'vaadin-button').find(b => { const i = b.querySelector('vaadin-icon'); return i && i.getAttribute('icon') === 'vaadin:print'; }), 40000);
    if (!imp) throw new Error('No encuentro «Imprimir» en el documento');
    await espera(800); imp.click();
    const ok = await hastaQue(() => /Desea imprimir/.test(textoDe(doc)) && boton(doc, /^Aceptar$/), 20000);
    if (!ok) throw new Error('No sale la ventana de imprimir');
    // que no lo mande también por email
    hondo(doc, 'vaadin-checkbox').forEach(cb => { if (/Enviar por Email/i.test(cb.label || cb.textContent || '') && cb.checked) { const i = cb.querySelector('input') || (cb.shadowRoot && cb.shadowRoot.querySelector('input')); (i || cb).click(); } });
    await espera(500);
    const antes = new Set(hondo(doc, 'a[href*="dynamic/resource"]').map(a => a.href));
    ok.click();
    const a = await hastaQue(() => hondo(doc, 'a[href*="dynamic/resource"]').find(x => /\.pdf/i.test(x.href) && !antes.has(x.href)), 120000, 800);   // 10-12-2026: 40 s se quedaba corto cuando AmbarX va cargado
    if (!a) throw new Error('AmbarX no ha generado el PDF');
    const buf = await fetch(a.href, { credentials: 'include' }).then(r => r.arrayBuffer());
    let bin = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 8192) bin += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
    if (!/^%PDF/.test(bin.slice(0, 5))) throw new Error('El PDF de AmbarX ha salido vacío');
    return 'data:application/pdf;base64,' + W.btoa(bin);
  }

  // ---------------- Firma sin AmbarX móvil: PDF oficial + firma en el recuadro «Firma» → adjunto del documento ----------------
  const b64aBytes = d => { const s = atob(String(d).split(',').pop()); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const bytesAb64 = u => { let bin = ''; for (let i = 0; i < u.length; i += 8192) bin += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return 'data:application/pdf;base64,' + btoa(bin); };

  // pdf-lib: si el @require no la ha dejado en window (AmbarX puede tener un cargador AMD), se carga con una etiqueta <script>
  async function cargarPdfLib() {
    if (window.PDFLib && window.PDFLib.PDFDocument) return window.PDFLib;
    const amd = window.define;
    try {
      window.define = undefined;
      await new Promise((ok, ko) => {
        const sc = document.createElement('script');
        sc.src = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';
        sc.onload = ok; sc.onerror = () => ko(new Error('No se pudo cargar la librería de PDF (sin internet en el servidor)'));
        document.head.appendChild(sc);
      });
    } finally { window.define = amd; }
    if (!window.PDFLib || !window.PDFLib.PDFDocument) throw new Error('Falta la librería de PDF');
    return window.PDFLib;
  }

  // Recuadro «Firma» del formato aBuscaflor (A4, puntos PDF desde abajo): albarán 415-575 × 45-90; factura, bajo la palabra «Firma»
  // Original sin firmar para el email del recibí (Javier, 10-12-2026): solo la hoja ORIGINAL, sin la COPIA
  async function soloOriginal(pdfDataUrl) {
    const P = await cargarPdfLib();
    const pdf = await P.PDFDocument.load(b64aBytes(pdfDataUrl));
    try { const n0 = pdf.getPageCount(); if (n0 >= 2 && n0 % 2 === 0) for (let i = n0 - 1; i >= n0 / 2; i--) pdf.removePage(i); }
    catch (e) { console.error('[bf-reparto] original', e); }
    return bytesAb64(await pdf.save());
  }
  async function guardarOriginal(f, k, oficial) {
    try { await fb('PUT', RUTA_REP + '/' + f + '/originales/' + k, await soloOriginal(oficial)); }
    catch (e) { console.error('[bf-reparto] no se pudo guardar el original', e); }
  }
  async function estamparFirma(pdfDataUrl, firma, tipo, pie) {
    const P = await cargarPdfLib();
    const pdf = await P.PDFDocument.load(b64aBytes(pdfDataUrl));
    const img = /image\/png/.test(String(firma).slice(0, 30)) ? await pdf.embedPng(b64aBytes(firma)) : await pdf.embedJpg(b64aBytes(firma));
    // El formato aBuscaflor saca ORIGINAL + COPIA en el mismo PDF y la firma va en la última página: se deja solo la
    // copia que lleva la firma (Javier, 26-11-2026: «o manda uno u otro», no el albarán sin firmar y luego el firmado)
    try {
      const n0 = pdf.getPageCount();
      if (n0 >= 2 && n0 % 2 === 0) {
        const mitad = n0 / 2, bytesPag = i => { const c = pdf.getPage(i).node.Contents(); const o = c && pdf.context.lookup(c); return o && o.contents ? o.contents.length : (o && o.size ? o.size() : -1); };
        let iguales = true;
        for (let i = 0; i < mitad && iguales; i++) { const a = bytesPag(i), b = bytesPag(i + mitad); if (a < 0 || b < 0 || Math.abs(a - b) > Math.max(40, a * 0.02)) iguales = false; }
        if (iguales || n0 === 2) for (let i = mitad - 1; i >= 0; i--) pdf.removePage(i);
      }
    } catch (e) { console.error('[bf-reparto] no se pudo quitar la copia duplicada', e); }
    const pgs = pdf.getPages(), pg = pgs[pgs.length - 1], H = pg.getSize().height;
    const c = tipo === 'factura' ? { x: 410, y: H - 805, w: 165, h: 48 } : { x: 415, y: H - 797, w: 160, h: 45 };
    const m = 3, k = Math.min((c.w - 2 * m) / img.width, (c.h - 2 * m) / img.height), w = img.width * k, h = img.height * k;
    pg.drawRectangle({ x: c.x + 1, y: c.y + 1, width: c.w - 2, height: c.h - 2, color: P.rgb(1, 1, 1) });
    pg.drawImage(img, { x: c.x + (c.w - w) / 2, y: c.y + (c.h - h) / 2, width: w, height: h });
    // Hora de la firma (Javier, 26-11-2026), en letra pequeña bajo el recuadro
    if (pie) {
      try {
        const f = await pdf.embedFont(P.StandardFonts.Helvetica);
        const t = String(pie).replace(/[^\x20-\xFF]/g, '').slice(0, 90);
        let tam = 7; while (tam > 5 && f.widthOfTextAtSize(t, tam) > c.w + 20) tam -= 0.5;
        pg.drawText(t, { x: c.x, y: c.y - tam - 2, size: tam, font: f, color: P.rgb(0, 0, 0) });
      } catch (e) { console.error('[bf-reparto] hora de firma', e); }
    }
    return await pdf.save();
  }

  // Sube un fichero con el vaadin-upload que aparece al abrir una ventana (adjuntos o email)
  async function subirConUpload(doc, up, bytes, nombre) {
    const W = doc.defaultView;
    if (!up) throw new Error('AmbarX no deja subir el fichero');
    const fichero = new W.File([new Uint8Array(bytes)], nombre, { type: 'application/pdf' });
    // Igual que en «Importación de documentos»: meter el fichero en el input del vaadin-upload y lanzar «change»
    const inp = (up.shadowRoot && up.shadowRoot.querySelector('input[type=file]')) || up.querySelector('input[type=file]');
    if (inp) { const dt = new W.DataTransfer(); dt.items.add(fichero); inp.files = dt.files; inp.dispatchEvent(new W.Event('change', { bubbles: true })); }
    // 10-12-2026: si AmbarX ya lo subió con el «change» (sube y vacía la lista en menos de un segundo), NO se vuelve a añadir:
    // antes la lista vacía parecía «no ha entrado» y se subía otra vez (salía «Recibi_X.pdf» y «X#Recibi_X_v1.pdf»)
    const yaEntro = () => (up.files || []).some(x => x.name === nombre) || textoDe(doc).includes(nombre + ':') || textoDe(doc).includes(nombre.replace(/\.pdf$/i, ''));
    const entro = inp ? await hastaQue(() => yaEntro() || null, 4000, 250) : null;
    if (!entro && typeof up._addFiles === 'function') up._addFiles([fichero]);
    await espera(500);
    const f0 = (up.files || []).find(x => x.name === nombre);
    if (f0 && !f0.uploading && !f0.complete && typeof up.uploadFiles === 'function') up.uploadFiles(); // la ventana de adjuntos no sube sola (no-auto)
    // AmbarX vacía la lista del vaadin-upload al terminar y deja el texto «<nombre>: 100%»
    const r = await hastaQue(() => { const f = (up.files || []).find(x => x.name === nombre); if (f && (f.complete || f.error)) return f; return textoDe(doc).includes(nombre + ': 100%') ? { complete: true } : null; }, 40000, 500);
    if (!r || !r.complete) {
      const f = (up.files || []).find(x => x.name === nombre);
      const info = f ? ' (estado: ' + [f.status, f.error, f.progress != null ? f.progress + '%' : '', f.held ? 'retenido' : ''].filter(Boolean).join(', ') + '; target: ' + (up.target || '-') + ', noAuto: ' + !!up.noAuto + ', maxSize: ' + up.maxFileSize + ', accept: ' + (up.accept || '-') + ')' : ' (el fichero no entra en la lista: accept=' + (up.accept || '-') + ', maxFiles=' + up.maxFiles + ')';
      throw new Error('No se ha podido subir ' + nombre + info);
    }
  }

  async function adjuntarEnAmbarx(doc, bytes, nombre) {
    const clip = await hastaQue(() => hondo(doc, 'vaadin-button').find(b => { const i = b.querySelector('vaadin-icon'); return i && i.getAttribute('icon') === 'vaadin:paperclip'; }), 40000);
    if (!clip) throw new Error('No encuentro «Adjuntos» en el documento');
    await espera(800);
    const antes = new Set(hondo(doc, 'vaadin-upload'));
    clip.click();
    const up = await hastaQue(() => hondo(doc, 'vaadin-upload').find(u => !antes.has(u)), 15000);
    if (!up) throw new Error('No se abre la ventana de adjuntos');
    await espera(800);
    await subirConUpload(doc, up, bytes, nombre);
    const visto = await hastaQue(() => textoDe(doc).includes(nombre.replace(/\.pdf$/i, '')), 15000);
    if (!visto) throw new Error('El adjunto no aparece en la lista de AmbarX');
    return 'ok';
  }

  // Forma de pago del documento: si está vacía, escribe el código (PE) en el campo y AmbarX lo resuelve a «PE - Pendiente»
  const FORMA_PAGO_FIJA = 'PE';
  async function ponerFormaPago(doc, codigo) {
    const W = doc.defaultView;
    const cf = hondo(doc, 'vaadin-custom-field').find(c => { const l = c.querySelector(':scope > label'); return l && /^Forma pago/i.test((l.textContent || '').trim()) && c.getBoundingClientRect().width > 0; });
    if (!cf) return 'sinCampo';
    const tf = hondo(cf, 'vaadin-text-field')[0];
    if (!tf) return 'sinCampo';
    if (String(tf.value || '').trim()) return 'yaTenia';
    tf.focus(); tf.value = codigo;
    tf.dispatchEvent(new W.CustomEvent('input', { bubbles: true })); tf.dispatchEvent(new W.CustomEvent('change', { bubbles: true }));
    // AmbarX resuelve el código al salir del campo; en el marco oculto no hay foco real, así que se manda el evento a mano,
    // después de dejarle un momento para recibir el valor (si se manda enseguida, no lo resuelve)
    const resuelto = () => new RegExp('^' + codigo + '\\b', 'i').test(String(tf.value || '')) && / - /.test(String(tf.value || ''));
    await espera(1000);
    let ok = false;
    for (let i = 0; i < 4 && !ok; i++) {
      tf.blur(); tf.dispatchEvent(new W.FocusEvent('blur')); tf.dispatchEvent(new W.FocusEvent('focusout', { bubbles: true, composed: true }));
      ok = !!(await hastaQue(resuelto, 1500));
    }
    if (!ok) throw new Error('No he podido poner la forma de pago ' + codigo + ' en AmbarX');
    return 'puesta';
  }

  // Observaciones de la entrega en la pestaña «Observaciones» del documento (Javier, 10-12-2026: hora, quién recibe, repartidor, cobro y nota)
  async function anotarEnAmbarx(doc, texto) {
    const W = doc.defaultView;
    // 15-12-2026: si el documento ya tiene observaciones, AmbarX pone el número delante («1Observaciones»)
    const tab = await hastaQue(() => hondo(doc, 'vaadin-tab').find(t => /^\d*\s*Observaciones$/i.test((t.textContent || '').trim())), 40000);
    if (!tab) throw new Error('No encuentro la pestaña «Observaciones» del documento');
    tab.click(); await espera(1200);
    const ta = await hastaQue(() => hondo(doc, 'vaadin-text-area').find(x => x.getBoundingClientRect().width > 0), 10000);
    if (!ta) throw new Error('No encuentro el campo de observaciones');
    const clave = texto.slice(0, 25);
    if (String(ta.value || '').includes(clave)) return 'yaEstaba';
    ta.value = (ta.value ? String(ta.value).replace(/\s+$/, '') + '\n' : '') + texto;
    ta.dispatchEvent(new W.CustomEvent('input', { bubbles: true })); ta.dispatchEvent(new W.CustomEvent('change', { bubbles: true }));
    await espera(600);
    // 15-12-2026: AmbarX no guarda el documento si la «Forma pago» está vacía (campo obligatorio) y no avisa;
    // las observaciones no se guardaban desde el 10-12. Si está vacía se pone la fija PE (Pendiente), decisión de Javier.
    // No cambia el cobro: el cobro real lo sigue grabando el robot en «Gestión de cobros».
    await ponerFormaPago(doc, FORMA_PAGO_FIJA);
    const g = hondo(doc, 'vaadin-button').find(b => { const i = b.querySelector('vaadin-icon'); return i && /vaadin:(check|disc)/.test(i.getAttribute('icon') || '') && b.offsetParent !== null && !b.disabled; }) || boton(doc, /^Guardar$/i);
    if (!g) throw new Error('No encuentro «Guardar» en el documento');
    g.click(); await espera(2500);
    if (/error/i.test(hondo(doc, 'vaadin-notification-card').map(n => n.textContent || '').join(' '))) throw new Error('AmbarX ha dado un error al guardar las observaciones');
    // Al guardar una factura AmbarX pregunta si imprimirla: se cancela
    const imp = await hastaQue(() => hondo(doc, 'vaadin-dialog-overlay').find(o => /imprimir/i.test(o.textContent || '')), 4000);
    if (imp) { const c = hondo(imp, 'vaadin-button').find(b => /^Cancelar$/i.test((b.textContent || '').trim())); if (c) { c.click(); await espera(800); } }
    // Si queda algún campo obligatorio en rojo, AmbarX no ha guardado: se da como error en vez de «ok»
    const malos = hondo(doc, '[invalid]').filter(e => e.getBoundingClientRect().width > 0);
    if (malos.length) {
      const nombres = malos.map(e => { const l = e.querySelector && e.querySelector(':scope > label'); return (e.label || (l && l.textContent) || e.tagName).trim(); });
      throw new Error('AmbarX no ha guardado las observaciones: campo obligatorio vacío (' + [...new Set(nombres)].join(', ') + ')');
    }
    return imp ? 'ok' : 'okSinConfirmar';
  }

  // «Enviar por email» del documento, cambiando el PDF sin firmar por el firmado
  // Cierra la ventana «Enviar email» sin enviar (no tiene botón Cancelar, solo la X)
  function cerrarDialogo(doc) { const x = boton(doc, /^Cancelar$|^Cerrar$/); if (x) { x.click(); return; } hondo(doc, 'vaadin-dialog').forEach(d => { if (d.opened) d.opened = false; }); }

  async function emailConPdf(doc, bytes, nombre, esperados) {
    const env = await hastaQue(() => hondo(doc, 'vaadin-button').find(b => { const i = b.querySelector('vaadin-icon'); return i && i.getAttribute('icon') === 'vaadin:envelope'; }), 40000);
    if (!env) throw new Error('No encuentro «Enviar por email» en el documento');
    await espera(800); env.click();
    const sig = await hastaQue(() => boton(doc, /^Siguiente$/), 20000); if (!sig) throw new Error('No sale la ventana de formato del email');
    const antesUp = new Set(hondo(doc, 'vaadin-upload'));
    await espera(500); sig.click();
    const enviar = await hastaQue(() => /Enviar email/.test(textoDe(doc)) && boton(doc, /^Enviar$/), 30000);
    if (!enviar) throw new Error('No se abre la ventana «Enviar email»');
    await espera(1500);
    const txt = hondo(doc, '*').map(e => e.childElementCount === 0 ? (e.textContent || '') : '').join(' ');
    const vistos = (txt.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map(x => x.toLowerCase());
    const para = (esperados || []).map(x => String(x).toLowerCase()).filter(x => vistos.includes(x));
    if (!para.length) { cerrarDialogo(doc); return { email: 'sinEmail', para: [] }; }
    const up = hondo(doc, 'vaadin-upload').find(u => !antesUp.has(u)) || hondo(doc, 'vaadin-upload').pop();
    // Quitar el PDF sin firmar que adjunta AmbarX: hay que esperar a que aparezca (tarda unos segundos en generarlo)
    const ajenos = () => (up.files || []).filter(x => x.name !== nombre);
    await hastaQue(() => ajenos().length, 15000, 500);
    for (let i = 0; i < 3 && ajenos().length; i++) {
      for (const fi of hondo(up, 'vaadin-upload-file')) {
        if ((fi.fileName || (fi.file && fi.file.name)) === nombre) continue;
        const rm = fi.shadowRoot && fi.shadowRoot.querySelector('[part="remove-button"]'); if (rm) { rm.click(); await espera(700); }
      }
      if (ajenos().length) { up.files = (up.files || []).filter(x => x.name === nombre); await espera(700); }
    }
    if (ajenos().length) { cerrarDialogo(doc); throw new Error('No se ha podido quitar el PDF sin firmar del email'); }
    await subirConUpload(doc, up, bytes, nombre);
    await espera(800);
    // Comprobación final: solo debe ir el PDF firmado, una vez
    const nombres = (up.files || []).map(x => x.name);
    if (nombres.length !== 1 || nombres[0] !== nombre) { cerrarDialogo(doc); throw new Error('El email no lleva solo el PDF firmado (' + nombres.join(', ') + ')'); }
    const cco = await ponerCco(doc);
    enviar.click();
    const fin = await hastaQue(() => { const t = textoDe(doc); if (/error al enviar|no se ha podido enviar/i.test(t)) return 'error'; return !/Enviar email/.test(t) ? 'ok' : null; }, 60000, 1000);
    // Ya se ha pulsado «Enviar»: si AmbarX no lo confirma a tiempo NO se reintenta (26-11: el A-12240 le llegó 4 veces al cliente)
    if (fin === 'error') throw new Error('AmbarX da error al enviar el email');
    return { email: fin === 'ok' ? 'enviado' : 'sinConfirmar', para, cco };
  }

  // Cobro en AmbarX (botón € del documento › Gestión de cobros): efectivo = EF, tarjeta = TPV (Javier, 24-11-2026)
  const FORMA_AMBARX = { efectivo: 'EF', tarjeta: 'TP' };   // forma de pago en «Gestión de cobros»
  const BANCO_AMBARX = { tarjeta: '51' };                   // tarjeta: banco 51 CAIXA TPV (efectivo deja el banco por defecto)
  async function cobrarEnAmbarx(doc, codigo, importe, banco) {
    const W = doc.defaultView;
    const eur = await hastaQue(() => hondo(doc, 'vaadin-button').find(b => { const i = b.querySelector('vaadin-icon'); return i && i.getAttribute('icon') === 'vaadin:euro'; }), 40000);
    if (!eur) throw new Error('No encuentro «Cobrar» en el documento');
    // Si AmbarX ya lo da por cobrado (p. ej. ventas de contado), no se abre la ventana: no hay nada que hacer
    const yaC = (textoDe(doc) || '').match(/Cobro\s*Cobrado\s*([\d.,]+)\s*\/\s*([\d.,]+)\s*€/);
    if (yaC && numEs(yaC[2]) > 0 && numEs(yaC[1]) >= numEs(yaC[2]) - 0.005) return 'yaCobrado';
    await espera(800); eur.click();
    const caja = await hastaQue(() => { const fc = hondo(doc, 'vaadin-date-picker').find(e => e.label === 'Fecha cobro'); let c = fc; while (c && !(c.innerText || '').includes('Importe a cobrar')) c = c.parentElement; return c; }, 20000);
    if (!caja) throw new Error('No se abre la ventana de cobro');
    await espera(800);
    const estado = () => { const m = (caja.innerText || '').match(/([\d.,]+)\s*\/\s*([\d.,]+)\s*€/); return m ? [numEs(m[1]), numEs(m[2])] : null; };
    let dlg = caja; while (dlg && !(dlg.innerText || '').includes('Gestión de cobros')) dlg = dlg.parentElement;
    const cancelar = () => { const b = [...(dlg || doc).querySelectorAll('vaadin-button')].find(x => /^Cancelar$/.test(x.textContent.trim())); if (b) b.click(); };
    // 21-12-2026: ya NO se mira el «x / y €» de esta ventana para decidir si está cobrado. AmbarX abre la ventana con el
    // «Importe contado» ya relleno con todo lo pendiente (sale 71,30/71,30 aunque no haya nada cobrado), y el robot lo daba
    // por «yaCobrado» y cancelaba (A-64318 de Yolanda, y otros desde noviembre). Lo que vale es el estado del documento (arriba).
    const tfs = [...caja.querySelectorAll('vaadin-text-field')];
    if (banco) {
      // El banco solo se resuelve con eventos del input nativo y al perder el foco (probado en AmbarX, 24-11)
      const fb0 = tfs[0], ib = fb0 && (fb0.inputElement || fb0.querySelector('input'));
      if (!ib) { cancelar(); throw new Error('No encuentro «Banco» en la ventana de cobro'); }
      ib.focus(); ib.value = banco;
      ib.dispatchEvent(new W.InputEvent('input', { bubbles: true, composed: true }));
      ib.dispatchEvent(new W.Event('change', { bubbles: true, composed: true }));
      ib.dispatchEvent(new W.FocusEvent('blur')); ib.dispatchEvent(new W.FocusEvent('focusout', { bubbles: true, composed: true }));
      const okB = await hastaQue(() => String(fb0.value || '').indexOf(banco + ' - ') === 0, 8000);
      if (!okB) { cancelar(); throw new Error('AmbarX no reconoce el banco ' + banco + ' (' + fb0.value + ')'); }
      await espera(600);
    }
    const fp = tfs[1];
    if (!fp) { cancelar(); throw new Error('No encuentro «Forma de pago» en la ventana de cobro'); }
    fp.focus(); fp.value = codigo; fp.dispatchEvent(new W.CustomEvent('change', { bubbles: true }));
    const inp = fp.inputElement || fp.querySelector('input'); if (inp) { inp.dispatchEvent(new W.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); inp.blur(); }
    // 21-12-2026: también vale si el «TP - TPV» está en un vaadin-text-field (A-64235 del 10-12 falló con la forma ya puesta)
    const okForma = await hastaQue(() => [...caja.querySelectorAll('vaadin-custom-field,vaadin-text-field')].some(x => String(x.value || '').indexOf(codigo + ' - ') === 0), 8000);
    if (!okForma) {
      // Para saber qué enseña AmbarX: valores de los campos de la ventana y textos de listas abiertas
      const vals = [...caja.querySelectorAll('vaadin-custom-field,vaadin-text-field,vaadin-combo-box')].map(x => (x.label || '?') + '=' + String(x.value || '')).join(' | ');
      const pops = hondo(doc, 'vaadin-grid-cell-content,vaadin-combo-box-item,vaadin-item').map(x => (x.textContent || '').trim()).filter(t => /\bT[A-Z]*\b/.test(t)).slice(0, 15).join(' ; ');
      const cf = [...caja.querySelectorAll('vaadin-custom-field')].map(x => (x.label || x.getAttribute('label') || '?') + ':' + [...x.querySelectorAll('vaadin-text-field')].map(t => t.value).join('/')).join(' | ');
      const txt = (dlg || caja).innerText.replace(/\s+/g, ' ').slice(0, 700);
      cancelar(); throw new Error('AmbarX no reconoce la forma de pago ' + codigo + ' · campos: ' + vals.slice(0, 300) + ' · grupos: ' + cf.slice(0, 300) + ' · texto: ' + txt + ' · listas: ' + pops.slice(0, 200));
    }
    const imp = tfs.find(t => t.label === 'Importe contado');
    imp.value = String(importe.toFixed(2)).replace('.', ','); imp.dispatchEvent(new W.CustomEvent('change', { bubbles: true }));
    await espera(1200);
    const e1 = estado();
    if (!e1 || Math.abs(e1[0] - importe) > 0.01) { cancelar(); throw new Error('El importe no ha entrado bien en AmbarX'); }
    const cobrar = [...(dlg || doc).querySelectorAll('vaadin-button')].find(x => /^Cobrar$/.test(x.textContent.trim()));
    if (!cobrar) { cancelar(); throw new Error('No encuentro el botón «Cobrar»'); }
    cobrar.click();
    const fin = await hastaQue(() => !hondo(doc, 'vaadin-date-picker').some(e => e.label === 'Fecha cobro'), 20000);
    if (!fin) throw new Error('AmbarX no ha cerrado la ventana de cobro');
    await espera(1500);
    return 'cobrado';
  }

  const DIAS_ENTREGAS = 3; // hoy y los 2 días anteriores
  // 15-12-2026 (Javier): repasar todo el mes para escribir las observaciones que no se guardaron; en esos días solo se hace ese paso
  const OBS_DESDE = '2026-12-01';
  const LS_OBS_HECHOS = 'bf_obs_hechos';   // días anteriores ya repasados sin nada pendiente (18-12-2026)
  const obsHechos = new Set((() => { try { return JSON.parse(localStorage.getItem(LS_OBS_HECHOS) || '[]'); } catch (e) { return []; } })());
  const obsMirado = {};
  async function pasarEntregas() {
    if (ocupado) return;
    // Repasa hoy y los 2 días anteriores (3 días): si el servidor estuvo parado, las entregas firmadas que quedaron
    // sin pasar a AmbarX se terminan al volver. Va día a día (primero hoy); el resto en las vueltas siguientes.
    let f = '', ent = {}, pend = [], soloObs = false;
    // Cada paso (firma, cobro, PDF) va por su lado: si uno falla, los demás se hacen igual (3 intentos cada uno)
    // Observaciones pendientes: sin la marca obsV (guardadas de verdad). Las que dieron error una vez se reintentan (obsReint),
    // porque hasta 0.9.49 fallaban las de documentos que ya tenían alguna observación (15-12-2026)
    const obsPend = (e, a, n) => OBS_AMBARX && e.estado === 'entregado' && !a.obsV && (a.obs === 'error' ? !a.obsReint : (n.obs || 0) < 3);
    const pasos = e => { const a = e.ambarx || {}, c = e.cobro || {}, n = a.n || {};
      if (soloObs) return { obs: obsPend(e, a, n) };
      return {
        firma: !!e.firma && !a.firma && (n.firma || 0) < 3,
        cobro: !!FORMA_AMBARX[c.forma] && (+c.importe || 0) > 0 && !a.cobro && (n.cobro || 0) < 3,
        email: ((a.firma === 'adjunto' && !a.email || reenvioAmbarx(a)) && (n.email || 0) < 3) || (a.email === 'sinConfirmar' && a.cco === true && !a.reintento),
        pdf: !a.pdf && (n.pdf || 0) < 3 && (a.firma === 'firmado' || a.firma === 'error' || !e.firma),
        obs: obsPend(e, a, n),   // 15-12-2026: obsV marca las guardadas con forma de pago; las «ok» de antes no se guardaron y se repiten
        recibi: !!e.firma && !!e.emailDirecto && !a.recibi && (n.recibi || 0) < 3   // 10-12-2026: el recibí queda adjunto al documento en AmbarX
      }; };
    const yaPasados = new Set(); // documentos que ya se firmaron en AmbarX desde un día posterior: no se repiten (ni firma ni email)
    const diasObs = Math.max(DIAS_ENTREGAS, Math.floor((Date.now() - new Date(OBS_DESDE + 'T00:00:00').getTime()) / 864e5) + 1);
    for (let atras = 0; atras < diasObs; atras++) {
      soloObs = atras >= DIAS_ENTREGAS;
      const d0 = new Date(); d0.setDate(d0.getDate() - atras);
      const fd = ahoraISO(d0).slice(0, 10);
      if (fd < OBS_DESDE) break;
      // 18-12-2026: los días ya repasados (solo observaciones) no se vuelven a bajar; los 3 últimos, por espejo en vivo
      if (soloObs && obsHechos.has(fd)) continue;
      if (soloObs && Date.now() - (obsMirado[fd] || 0) < 30 * 60000) continue;
      if (soloObs) obsMirado[fd] = Date.now();
      const en = (soloObs ? await fb('GET', RUTA_REP + '/' + fd + '/entregas') : await fbVivo(RUTA_REP + '/' + fd + '/entregas')) || {};
      const pe = Object.keys(en).filter(k => { const e = en[k]; if (e.estado !== 'entregado' || yaPasados.has(k)) return false; const rd = (e.ambarx || {}).reintentoDesde; if (rd && Date.now() - new Date(rd).getTime() < 10 * 60000) return false; const p = pasos(e); return p.firma || p.cobro || p.email || p.pdf || p.obs || p.recibi; });
      if (pe.length) { f = fd; ent = en; pend = pe; break; }
      if (soloObs) { obsHechos.add(fd); try { localStorage.setItem(LS_OBS_HECHOS, JSON.stringify([...obsHechos])); } catch (e) {} }
      for (const k of Object.keys(en)) { const a = en[k].ambarx || {}; if (a.firma || a.email) yaPasados.add(k); }
    }
    if (!pend.length || !cogerCerrojo()) return;
    if (!(await cerrojoComun())) { soltarCerrojo(); return; }
    ocupado = true; ultimoErr = ''; pintar();
    try {
      const docs = (await fb('GET', RUTA_REP + '/' + f + '/docs')) || {};
      for (const k of pend) {
        const e = ent[k], d = docs[k] || {}, a = Object.assign({}, e.ambarx || {});
        a.n = Object.assign({}, a.n || {}); a.errores = Object.assign({}, a.errores || {});
        const tipo = e.tipo || d.tipo || 'albaran', num = e.num || d.num || k;
        const ruta = (tipo === 'factura' ? 'ventas/facturas' : 'ventas/albaranes') + '/editar/' + encodeURIComponent(num);
        const paso = async (nombre, fn) => {
          try { await fn(); delete a.errores[nombre]; }
          catch (err) {
            a.n[nombre] = (a.n[nombre] || 0) + 1; a.errores[nombre] = String(err.message || err); a.reintentoDesde = ahoraISO();
            if (a.n[nombre] >= 3) a[nombre] = 'error';
            console.error('[bf-reparto] ' + num + ' ' + nombre, err);
          }
        };
        let p = pasos(Object.assign({}, e, { ambarx: a }));
        const nombrePdf = (tipo === 'factura' ? 'FV-' : 'AV-') + String(num).replace('-', '') + '_firmado.pdf';
        const correos = (d.emails || []).filter(Boolean);
        if (p.firma) await paso('firma', async () => {
          // Si el buzón ya mandó el email directo (AmbarX falló o el servidor estuvo parado), no se usa la pantalla móvil
          // porque AmbarX mandaría un segundo email: solo se guarda el PDF firmado como adjunto.
          const directo = RECIBI_BUZON || (e.emailDirecto && e.emailDirecto.estado === 'enviado');
          // Javier, 26-11-2026: ya NO se usa la pantalla de firma móvil (fallaba todo el día y retrasaba 10-15 min; además manda
          // su propio email sin copia al buzón y con original + copia). Siempre: PDF firmado (solo la copia firmada) + email del robot.
          if (FIRMA_MOVIL && (a.n.firma || 0) < 2 && !directo) {
            // Vía principal: la pantalla de firma de AmbarX (deja «Firmado», mete la firma en su PDF y manda el email)
            fase = 'Firmando ' + num + ' en AmbarX…'; pintar();
            const h = String(e.hora || '');
            const obs = 'Entregado ' + h.slice(8, 10) + '/' + h.slice(5, 7) + ' ' + h.slice(11, 16) + (e.por ? ' por ' + e.por : '') + (e.recibe ? ' · Recibe: ' + e.recibe : '') +
              (FORMA_AMBARX[(e.cobro || {}).forma] ? ' · Cobro: ' + e.cobro.forma + ' ' + String((+e.cobro.importe || 0).toFixed(2)).replace('.', ',') + ' €' : '') + (e.nota ? ' · ' + e.nota : '');
            const r = await conMarco(doc => firmarEnAmbarx(doc, tipo, num, e.firma, obs), 'movil');
            a.firma = 'firmado'; a.firmaHora = ahoraISO(); a.firmaAmbarx = r.r;
            if (!correos.length) a.email = 'sinEmail';
            else { a.email = r.email; a.para = correos; }   // 'enviado' · 'error' · 'noConsta' (no se reenvía para no duplicar)
            a.emailHora = ahoraISO();
            return;
          }
          // Último intento: PDF firmado como adjunto (por si la pantalla móvil no está disponible)
          fase = 'Firmando ' + num + ' (adjunto)…'; pintar();
          const oficial = await conMarco(doc => pdfOficial(doc), ruta);
          await guardarOriginal(f, k, oficial);
          if (RECIBI_BUZON) {
            // 10-12-2026 (Javier): en AmbarX solo queda adjunto el recibí (paso «recibi»); ya no se adjunta el albarán con la firma estampada
            await fb('PUT', RUTA_REP + '/' + f + '/pdfs/' + k, await soloOriginal(oficial));
            a.pdf = 'ok'; a.pdfHora = ahoraISO(); a.email = 'directo'; a.emailHora = ahoraISO();
            a.firma = 'adjunto'; a.firmaHora = ahoraISO(); a.sinEstampar = true;
            return;
          }
          const hf = String(e.hora || '');
          const firmado = await estamparFirma(oficial, e.firma, tipo, 'Firmado el ' + hf.slice(8, 10) + '/' + hf.slice(5, 7) + '/' + hf.slice(0, 4) + ' a las ' + hf.slice(11, 16) + (e.recibe ? ' · Recibe: ' + e.recibe : ''));
          await fb('PUT', RUTA_REP + '/' + f + '/pdfs/' + k, bytesAb64(firmado));
          a.pdf = 'ok'; a.pdfHora = ahoraISO();
          // Si el cliente tiene email, NO se adjunta aquí: al subir el PDF en «Enviar por email» AmbarX ya lo guarda
          // como adjunto del documento, y si ya estuviera adjunto lo mete otra vez en el email (salían dos PDF, 23-11)
          if (!correos.length || directo || EMAIL_BUZON) {
            fase = 'Guardando ' + num + ' firmado en AmbarX…'; pintar();
            await conMarco(doc => adjuntarEnAmbarx(doc, firmado, nombrePdf), ruta);
            a.email = directo ? 'directo' : (!correos.length ? 'sinEmail' : 'buzon'); a.emailHora = ahoraISO();
            if (a.email === 'buzon') a.para = correos;   // lo manda el buzón en unos minutos y apunta «enviado»
          }
          a.firma = 'adjunto'; a.firmaHora = ahoraISO(); a.nombrePdf = nombrePdf;
        });
        p = pasos(Object.assign({}, e, { ambarx: a }));
        if (p.cobro) await paso('cobro', async () => {
          const co = e.cobro || {};
          fase = 'Cobro de ' + num + ' en AmbarX…'; pintar();
          a.cobro = await conMarco(doc => cobrarEnAmbarx(doc, FORMA_AMBARX[co.forma], +co.importe, BANCO_AMBARX[co.forma]), ruta);
          a.cobroHora = ahoraISO();
        });
        p = pasos(Object.assign({}, e, { ambarx: a }));
        if (p.email && a.email === 'sinConfirmar') {
          // Enviado pero AmbarX no lo confirmó: ¿ha llegado la copia oculta al buzón?
          const cp = await fb('GET', RUTA_REP + '/copias/' + encodeURIComponent(num)).catch(() => null);
          if (cp && String(cp.hora || '') >= String(a.emailHora || '').slice(0, 16)) { a.email = 'enviado'; a.emailVia = 'copiaBuzon'; }
          else if (Date.now() - new Date(a.emailHora).getTime() >= 15 * 60000) { a.reintento = true; if (a.firma === 'firmado') a.email = 'error'; else delete a.email; }   // no llegó: un único reintento
          p = pasos(Object.assign({}, e, { ambarx: a }));
          if (a.email) p.email = false;
        }
        if (p.email) await paso('email', async () => {
          fase = 'Enviando ' + num + ' firmado por email…'; pintar();
          if (a.firma === 'firmado') {
            if (!correos.length) { a.email = 'sinEmail'; return; }
            const r = await conMarco(doc => emailDesdeAmbarx(doc, correos), ruta);
            a.email = r.email; a.para = r.para; a.emailHora = ahoraISO(); a.emailVia = 'robot'; a.cco = !!r.cco; delete a.reenviarAmbarx;
            return;
          }
          const pdf = await fb('GET', RUTA_REP + '/' + f + '/pdfs/' + k);
          if (!pdf) throw new Error('No encuentro el PDF firmado');
          try {
            const r = await conMarco(doc => emailConPdf(doc, b64aBytes(pdf), nombrePdf, correos), ruta);
            a.email = r.email; a.para = r.para; a.emailHora = ahoraISO(); a.cco = !!r.cco;
            if (r.email === 'sinEmail') await conMarco(doc => adjuntarEnAmbarx(doc, b64aBytes(pdf), nombrePdf), ruta);
          } catch (err) {
            // Último intento fallido: que al menos quede el PDF firmado como adjunto del documento
            if ((a.n.email || 0) >= 2) { try { await conMarco(doc => adjuntarEnAmbarx(doc, b64aBytes(pdf), nombrePdf), ruta); } catch (e2) {} }
            throw err;
          }
        });
        p = pasos(Object.assign({}, e, { ambarx: a }));
        if (p.pdf) await paso('pdf', async () => {
          fase = 'PDF de ' + num + '…'; pintar();
          const pdf = await conMarco(doc => pdfOficial(doc), ruta);
          await fb('PUT', RUTA_REP + '/' + f + '/pdfs/' + k, pdf);
          await guardarOriginal(f, k, pdf);
          a.pdf = 'ok'; a.pdfHora = ahoraISO();
        });
        p = pasos(Object.assign({}, e, { ambarx: a }));
        if (p.obs && a.obs === 'error') { a.obsReint = 1; a.n.obs = 0; delete a.obs; }
        if (p.obs) await paso('obs', async () => {
          const h = String(e.hora || ''), co = e.cobro || {};
          const cob = co.forma === 'aCuenta' ? 'Sin cobrar · Entrega a cuenta ' + String((+co.importe || 0).toFixed(2)).replace('.', ',') + ' € (no aplicada)' : co.forma && co.forma !== 'pendiente' ? co.forma.charAt(0).toUpperCase() + co.forma.slice(1) + ' ' + String((+co.importe || 0).toFixed(2)).replace('.', ',') + ' €' : 'Sin cobrar';
          const texto = 'Entregado ' + h.slice(8, 10) + '/' + h.slice(5, 7) + '/' + h.slice(0, 4) + ' ' + h.slice(11, 16) + (e.por ? ' por ' + e.por : '') +
            (e.recibe ? ' · Recibe: ' + e.recibe : '') + ' · Cobro: ' + cob + (e.firma ? ' · Firmado' : ' · Sin firma') + (e.nota ? ' · Nota: ' + e.nota : '');
          fase = 'Observaciones de ' + num + ' en AmbarX…'; pintar();
          a.obs = await conMarco(doc => anotarEnAmbarx(doc, texto.slice(0, 500)), ruta);
          a.obsHora = ahoraISO(); a.obsV = 2;
        });
        p = pasos(Object.assign({}, e, { ambarx: a }));
        if (p.recibi) await paso('recibi', async () => {
          const rec = await fb('GET', RUTA_REP + '/' + f + '/recibis/' + k);
          if (!rec) { a.recibi = 'sinPdf'; return; }   // entregas anteriores a este cambio
          fase = 'Recibí de ' + num + ' en AmbarX…'; pintar();
          await conMarco(doc => adjuntarEnAmbarx(doc, b64aBytes(rec), 'Recibi_' + String(num).replace('-', '') + '.pdf'), ruta);
          a.recibi = 'adjunto'; a.recibiHora = ahoraISO();
        });
        a.error = Object.values(a.errores).join(' · ') || null;
        await fb('PUT', RUTA_REP + '/' + f + '/entregas/' + k + '/ambarx', a);
      }
      ultimo = { hora: ahoraISO(), n: pend.length, que: 'entregas a AmbarX' };
    } catch (e) { ultimoErr = 'Entregas: ' + String(e.message || e); }
    finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
  }

  // ---------------- «Sale el reparto» (17-12-2026, Javier: como Verdnatura) ----------------
  // La app de reparto escribe reparto/<fecha>/salidas/<comercial> {pedido, por, estado: 'pedido'} al pulsar «Sale el reparto».
  // Aquí se relee AmbarX, se apuntan en salidas/<com>/docs los documentos de ese repartidor que aún no se han entregado ni
  // enviado (o que han cambiado de importe desde que se enviaron) y de cada uno se saca el PDF oficial (solo la hoja ORIGINAL)
  // a originales/<nº>. Cuando está, se marca salidas/<com>/hechos/<nº> y el buzón (Envioentregas.gs) lo manda al cliente.
  // Si no se puede sacar el PDF queda en salidas/<com>/fallos/<nº> y ese documento sale por email al firmar, como antes.
  const envioDeSal = d => { const t = (d.lineas || []).map(l => String(l.d || l.c || '')).join(' ').toUpperCase(); return /TIPSA/.test(t) ? 'T' : /AUTOB[UÚ]S/.test(t) ? 'B' : ''; };
  async function fbClaves(ruta) {   // solo las claves (sin bajar firmas ni PDF)
    const tk = await token(); if (!tk) throw new Error('Sin sesión de Firebase');
    const r = await fetch(`${DB}/${ruta}.json?shallow=true&auth=${encodeURIComponent(tk)}`);
    if (!r.ok) throw new Error('Firebase HTTP ' + r.status);
    return Object.keys((await r.json()) || {});
  }
  async function pasarSalidas() {
    if (ocupado) return false;
    const f = ahoraISO().slice(0, 10);
    const sal = (await fb('GET', RUTA_REP + '/' + f + '/salidas')) || {};
    const com = Object.keys(sal).find(c => { const s = sal[c] || {}; return s.estado === 'pedido' || (s.estado === 'enCurso' && Date.now() - new Date(s.empezado || 0).getTime() > 20 * 60000); });
    if (com == null) return false;
    const rutaS = RUTA_REP + '/' + f + '/salidas/' + com, pedido = sal[com].pedido;
    await fb('PATCH', rutaS, { estado: 'enCurso', empezado: ahoraISO(), error: null });
    await subirReparto(f, null, false);   // lo último de AmbarX antes de sacar los PDF (pedidos de última hora)
    if (ocupado || !cogerCerrojo()) { await fb('PATCH', rutaS, { estado: 'pedido' }); return true; }
    if (!(await cerrojoComun())) { soltarCerrojo(); await fb('PATCH', rutaS, { estado: 'pedido' }); return true; }
    ocupado = true; ultimoErr = ''; fase = 'Sale el reparto: preparando…'; pintar();
    try {
      const base = RUTA_REP + '/' + f + '/';
      const docs = (await fb('GET', base + 'docs')) || {}, asig = (await fb('GET', base + 'asignar')) || {};
      const env = (await fb('GET', base + 'enviosSalida')) || {}, entregadas = new Set(await fbClaves(base + 'entregas'));
      const lista = {};
      for (const k of Object.keys(docs)) {
        const d = docs[k] || {};
        if (d.tipo === 'factura' && d.origen && !/directa/i.test(d.origen)) continue;   // facturas de albaranes: no se entregan
        const c = asig[k] != null ? String(asig[k]) : (envioDeSal(d) || String(d.comercial || ''));
        if (c !== String(com) || entregadas.has(k)) continue;
        const e0 = env[k];
        if (e0 && e0.estado === 'enviado' && Math.abs((+e0.total || 0) - (+d.total || 0)) < 0.005) continue;   // ya enviado y sin cambios
        lista[k] = +d.total || 0;
      }
      await fb('PATCH', rutaS, { docs: Object.keys(lista).length ? lista : null });
      for (const k of Object.keys(lista)) {
        if ((await fb('GET', rutaS + '/pedido')) !== pedido) break;   // se ha vuelto a pulsar: la nueva petición lo hace
        const d = docs[k], num = d.num || k;
        const ruta = (d.tipo === 'factura' ? 'ventas/facturas' : 'ventas/albaranes') + '/editar/' + encodeURIComponent(num);
        let ok = false, err = '';
        for (let i = 0; i < 2 && !ok; i++) {
          try {
            fase = 'Sale el reparto: PDF de ' + num + '…'; pintar();
            const pdf = await conMarco(doc => pdfOficial(doc), ruta);
            await fb('PUT', base + 'originales/' + k, await soloOriginal(pdf));
            await fb('PUT', rutaS + '/hechos/' + k, ahoraISO());
            ok = true;
          } catch (e) { err = String(e.message || e); console.error('[bf-reparto] salida ' + num, e); }
        }
        if (!ok) await fb('PUT', rutaS + '/fallos/' + k, err.slice(0, 300));
      }
      if ((await fb('GET', rutaS + '/pedido')) === pedido) await fb('PATCH', rutaS, { estado: 'hecho', hecho: ahoraISO() });
      ultimo = { hora: ahoraISO(), n: Object.keys(lista).length, que: 'PDF de salida' };
    } catch (e) {
      ultimoErr = 'Salida: ' + String(e.message || e);
      try { await fb('PATCH', rutaS, { estado: 'error', error: ultimoErr, hecho: ahoraISO() }); } catch (e2) {}
    } finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
    return true;
  }

  let ultimoAutoRep = 0;

  // ---------------- Hacer la subida ----------------
  let ocupado = false, ultimo = null, ultimoErr = '', fase = '';
  function cogerCerrojo() {
    try { const l = JSON.parse(localStorage.getItem(LS_LOCK) || 'null'); if (l && l.yo !== YO && Date.now() - l.t < 120000) return false; localStorage.setItem(LS_LOCK, JSON.stringify({ t: Date.now(), yo: YO })); return true; } catch (e) { return true; }
  }
  function soltarCerrojo() { try { localStorage.removeItem(LS_LOCK); } catch (e) {} if (tengoComun) { tengoComun = false; fb('PUT', 'buscaflor/peticiones/cerrojoAmbarx', null).catch(() => {}); } }
  // Un solo proceso a la vez aunque haya AmbarX abierto con dos direcciones (cada dirección tiene su propio localStorage)
  let tengoComun = false;
  // Mientras trabaja, renueva los cerrojos cada 30 s; si la pestaña se cierra o recarga, caducan en 2 minutos
  setInterval(() => { if (!ocupado) return; try { localStorage.setItem(LS_LOCK, JSON.stringify({ t: Date.now(), yo: YO })); } catch (e) {} if (tengoComun) fb('PUT', 'buscaflor/peticiones/cerrojoAmbarx', { yo: YO, t: Date.now(), equipo: location.host }).catch(() => {}); }, 30000);
  window.addEventListener('beforeunload', () => { if (ocupado) soltarCerrojo(); });
  async function cerrojoComun() {
    try {
      const l = await fb('GET', 'buscaflor/peticiones/cerrojoAmbarx');
      if (l && l.yo !== YO && Date.now() - (l.t || 0) < 120000) return false;
      await fb('PUT', 'buscaflor/peticiones/cerrojoAmbarx', { yo: YO, t: Date.now(), equipo: location.host });
      await new Promise(r => setTimeout(r, 1500));
      const l2 = await fb('GET', 'buscaflor/peticiones/cerrojoAmbarx');
      tengoComun = !!l2 && l2.yo === YO; return tengoComun;
    } catch (e) { return true; }
  }

  let ultimoStock = '';
  async function subirStock(pedidoISO) {
    if (ocupado || !cogerCerrojo()) return;
    ocupado = true; ultimoErr = ''; fase = 'Empezando…'; pintar();
    try {
      if (pedidoISO) await fb('PATCH', RUTA_PET, { estado: 'enCurso', empezado: ahoraISO() });
      const s = await conMarco(doc => leerStock(doc, t => { fase = t; pintar(); }));
      fase = 'Subiendo a la app…'; pintar();
      await fb('PUT', RUTA_STOCK, s);
      await fb('PATCH', RUTA_PET, { estado: 'hecho', hecho: ahoraISO(), atendido: pedidoISO || ahoraISO(), leido: s.leido, registros: s.registros, total: s.total, error: null });
      ultimo = { hora: ahoraISO(), n: s.registros, total: s.total, que: 'art.' }; ultimoStock = ultimo.hora;
    } catch (e) {
      ultimoErr = String(e.message || e);
      try { await fb('PATCH', RUTA_PET, { estado: 'error', error: ultimoErr, atendido: pedidoISO || ahoraISO(), hecho: ahoraISO() }); } catch (e2) {}
      console.error('[bf-stock]', e);
    } finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
  }


  // ---------------- Catálogo diario: clientes y artículos de AmbarX → app ----------------
  // AmbarX manda. Solo añade y actualiza: nunca borra nada en Firebase.
  const RUTA_CAT = 'buscaflor/peticiones/catalogo';   // {hecho, clientes, articulos, error, pedido}
  const CAT_DESDE = 15 * 60;                          // a partir de las 15:00, una vez al día (Javier, 01-12-2026; antes 6:10)
  const limpio = t => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
  const sinRaros = t => limpio(t).replace(/[.#$\/\[\]]/g, '-');   // regla fija: sin . # $ / [ ] en variedad y medida
  // Lee una lista de AmbarX (vaadin-grid) entera y devuelve filas {cabecera: texto} + los enlaces de cada fila
  async function leerTabla(doc) {
    const g = await hastaQue(() => { const x = hondo(doc, 'vaadin-grid')[0]; return x && x.size > 0 && itemsDe(x).length >= x.size ? x : null; }, 60000);
    if (!g) throw new Error('No se abre la lista en AmbarX');
    await espera(800);
    const it = itemsDe(g);
    const cols = [...g.querySelectorAll('vaadin-grid-column, vaadin-grid-sort-column')];
    const txtCelda = td => { const sl = td && td.querySelector('slot'); const c = sl && sl.assignedNodes()[0]; return c ? limpio(c.textContent) : ''; };
    const cab = [...g.shadowRoot.querySelectorAll('thead tr:last-child th')].map(th => ({ col: cols.indexOf(th._column), t: txtCelda(th) })).filter(h => h.t);
    const filas = [...g.shadowRoot.querySelectorAll('tbody tr')].filter(tr => it[tr.index]);
    const mapa = {};
    cab.forEach(h => {
      const n = {};
      filas.forEach(tr => { const item = it[tr.index]; const td = [...tr.querySelectorAll('td')].find(d => cols.indexOf(d._column) === h.col); const t = txtCelda(td); if (!t) return;
        Object.keys(item).forEach(k => { if (/_(label|representacion)$/.test(k) && limpio(item[k]) === t) n[k] = (n[k] || 0) + 1; }); });
      const mejor = Object.entries(n).sort((a, b) => b[1] - a[1])[0]; if (mejor) mapa[h.t] = mejor[0];
    });
    return it.map(item => {
      const o = { _href: Object.keys(item).filter(k => /_href$/.test(k)).map(k => String(item[k] || '')) };
      Object.keys(mapa).forEach(h => { o[h] = limpio(item[mapa[h]]); });
      o._fam = (Object.keys(item).find(k => /_href$/.test(k) && /\/familias\/editar\/[^?]/.test(String(item[k])) && !/\/subfamilias/.test(String(item[k]))) || '');
      if (o._fam) o._fam = decodeURIComponent(String(item[o._fam]).split('/editar/')[1].split('?')[0]);
      return o;
    });
  }
  const codigoDe = (f, re) => { const h = f._href.find(x => re.test(x)); return h ? decodeURIComponent(h.split('/editar/')[1].split('?')[0]) : ''; };
  // «FREEDOM 90CM/25T» → variedad FREEDOM, medida 90, 25 tallos
  function trocear(desc) {
    const d = limpio(desc);
    let m = d.match(/^(.*?)\s*(\d+)\s*CM\s*\/\s*(\d+)\s*T/i);
    if (m) return { variedad: sinRaros(m[1]), medida: +m[2], tallosPaquete: +m[3], rosa: true };
    m = d.match(/^(.*?)\s*(\d+)\s*CM\b/i);
    if (m) return { variedad: sinRaros(m[1]), medida: +m[2], tallosPaquete: null, rosa: false };
    return { variedad: sinRaros(d), medida: null, tallosPaquete: null, rosa: false };
  }
  async function subirCatalogo(pedidoISO) {
    if (ocupado || !cogerCerrojo()) return;
    if (!(await cerrojoComun())) { soltarCerrojo(); return; }
    ocupado = true; ultimoErr = ''; pintar();
    try {
      // Clientes
      fase = 'Leyendo clientes de AmbarX…'; pintar();
      const cl = await conMarco(doc => leerTabla(doc), 'clientes');
      const fbCli = (await fb('GET', 'buscaflor/clientes/items')) || {};
      const upd = {}; let nCliNuevos = 0, nCliCambios = 0;
      cl.forEach(f => {
        const c = codigoDe(f, /\/clientes\/editar\//); if (!c || /[.#$\/\[\]]/.test(c)) return;
        const v = { codigo: c, nombre: f['Nombre'] || '', denominacion: f['Denominación'] || '', poblacion: f['Población'] || '' };
        const a = fbCli[c];
        if (!a) { upd['clientes/items/' + c] = v; nCliNuevos++; return; }
        let cambia = false;
        ['nombre', 'denominacion', 'poblacion'].forEach(k => { if (v[k] && limpio(a[k]) !== v[k]) { upd['clientes/items/' + c + '/' + k] = v[k]; cambia = true; } });
        if (cambia) nCliCambios++;
      });
      // Artículos
      fase = 'Leyendo artículos de AmbarX…'; pintar();
      const ar = await conMarco(doc => leerTabla(doc), 'articulos');
      const fbArt = (await fb('GET', 'buscaflor/articulos/items')) || {};
      let nArtNuevos = 0, nArtCambios = 0, nFam = 0;
      ar.forEach(f => {
        const c = codigoDe(f, /\/articulos\/editar\//); if (!c || /[.#$\/\[\]]/.test(c)) return;
        const desc = limpio(f['Descripción']); if (!desc) return;
        const pvp = (() => { const t = f['P.V.P. (Sin I.V.A.)'] || ''; if (!/\d/.test(t)) return null; const n = parseFloat(t.replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')); return isNaN(n) ? null : Math.round(n * 1000) / 1000; })();
        const tr = trocear(desc);
        const fam = (f._fam || '').split(' / ')[0];
        const a = fbArt[c], base = 'articulos/items/' + c;
        if (!a) {
          const v = { codigo: c, descripcion: desc, variedad: tr.variedad };
          if (tr.medida != null) v.medida = tr.medida; if (tr.tallosPaquete != null) v.tallosPaquete = tr.tallosPaquete; if (pvp != null) v.pvp = pvp;
          if (tr.rosa && fam) v.familia = fam;
          upd[base] = v; nArtNuevos++; return;
        }
        let cambia = false;
        if (limpio(a.descripcion) !== desc) {
          upd[base + '/descripcion'] = desc; upd[base + '/variedad'] = tr.variedad;
          if (tr.medida != null) upd[base + '/medida'] = tr.medida; if (tr.tallosPaquete != null) upd[base + '/tallosPaquete'] = tr.tallosPaquete; cambia = true;
        }
        if (pvp != null && +a.pvp !== pvp) { upd[base + '/pvp'] = pvp; cambia = true; }
        // La familia solo se copia en las rosas (en AmbarX «VERDE» sirve también para los verdes)
        if (tr.rosa && fam && a.familia !== fam) { upd[base + '/familia'] = fam; cambia = true; nFam++; }
        if (cambia) nArtCambios++;
      });
      fase = 'Subiendo a la app…'; pintar();
      const ahora = ahoraISO();
      upd['clientes/actualizado'] = ahora.slice(0, 16); upd['clientes/fuente'] = 'AmbarX - Clientes (copia diaria automática)';
      upd['clientes/total'] = Object.keys(fbCli).length + nCliNuevos;
      upd['articulos/actualizado'] = ahora.slice(0, 16) + ':00'; upd['articulos/fuente'] = 'AmbarX - Archivo de artículos (copia diaria automática)';
      upd['articulos/total'] = Object.keys(fbArt).length + nArtNuevos;
      await fb('PATCH', 'buscaflor', upd);
      const res = { estado: 'hecho', hecho: ahora, atendido: pedidoISO || ahora, error: null,
        clientes: { leidos: cl.length, nuevos: nCliNuevos, cambiados: nCliCambios },
        articulos: { leidos: ar.length, nuevos: nArtNuevos, cambiados: nArtCambios, familias: nFam } };
      await fb('PATCH', RUTA_CAT, res);
      ultimo = { hora: ahora, n: cl.length + ar.length, que: 'clientes y art.' };
    } catch (e) {
      ultimoErr = String(e.message || e);
      try { await fb('PATCH', RUTA_CAT, { estado: 'error', error: ultimoErr, atendido: pedidoISO || ahoraISO() }); } catch (e2) {}
      console.error('[bf-catalogo]', e);
    } finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
  }


  // ---------------- Fin de mes: facturación automática de albaranes ----------------
  // Último día del mes, de 20:00 a 23:50. Una factura por cliente, banco 20, forma de pago del cliente.
  // 02-01-2027 (Javier): los albaranes C (particulares) van a la serie D (factura simplificada); todos los demás, a la A.
  // Son dos pasadas, y en cada una se marcan solo sus albaranes. Si falla la de la D, los C se quedan sin facturar y se avisa.
  // Ensayo sin facturar: buscaflor/peticiones/facturacionPrueba {estado:'pedida', serie:'A'|'D'|…, desde?:'AAAA-MM-DD'}.
  const SERIES_FACT = ['A', 'D'];
  const serieDeAlbaran = num => /^C-/.test(num) ? 'D' : 'A';
  const RUTA_FACT_PRUEBA = 'buscaflor/peticiones/facturacionPrueba';
  // Si algo no está como se espera, NO factura y deja el aviso en peticiones/facturacionMes.
  const RUTA_FACT = 'buscaflor/peticiones/facturacionMes';
  const btnTxt = (doc, re) => hondo(doc, 'vaadin-button').filter(x => re.test((x.textContent || '').trim())).pop();
  async function pendientesDelMes(doc, prueba) {
    const rango = await hastaQue(() => hondo(doc, 'vaadin-select').find(x => x.label === 'Rangos frecuentes'), 30000);
    if (!rango) throw new Error('No encuentro el filtro de fechas');
    rango.value = '7'; rango.dispatchEvent(new CustomEvent('change', { bubbles: true })); // «Este mes»
    await espera(1500);
    const dps = hondo(doc, 'vaadin-date-picker');
    const desde = (dps.find(d => d.label === 'Desde') || {}).value || '', hasta = (dps.find(d => d.label === 'Hasta') || {}).value || '';
    const hoy = ahoraISO().slice(0, 10);
    if (desde !== hoy.slice(0, 8) + '01' || (hasta !== hoy && !prueba)) throw new Error('El filtro de fechas no es este mes (' + desde + ' a ' + hasta + ')');
    // En un ensayo antes de fin de mes, «Este mes» llega hasta el último día; se puede empezar en otra fecha
    if (prueba && prueba.desde) { const d = dps.find(x => x.label === 'Desde'); d.value = prueba.desde; d.dispatchEvent(new CustomEvent('change', { bubbles: true })); await espera(1500); }
    const sig = btnTxt(doc, /^Siguiente$/); if (!sig) throw new Error('No encuentro «Siguiente»');
    sig.click();
    const g = await hastaQue(() => { const x = hondo(doc, 'vaadin-grid')[0]; return x && btnTxt(doc, /^Facturar$/) && (x.size === 0 || itemsDe(x).length >= x.size) ? x : null; }, 90000, 1000);
    if (!g) throw new Error('No sale la lista de albaranes a facturar');
    await espera(1500);
    return { g, filas: filasFact(g) };
  }
  function filasFact(g) {
    return itemsDe(g).map(it => { const v = Object.entries(it);
      const lab = re => v.filter(([k, y]) => /_label$/.test(k) && re.test(String(y))).map(z => String(z[1]));
      const cli = (v.find(([k, y]) => /_representacion$/.test(k) && / - /.test(String(y))) || [])[1] || '';
      const e = lab(/€/); const num = v.find(([k, y]) => /_(representacion|label)$/.test(k) && /^[A-Z]{1,2}-\d+$/.test(String(y)));   // AmbarX lo da como enlace
      return { doc: num ? String(num[1]) : '', cli: String(cli), total: numEs(e[2]) }; });
  }
  const textoSerie = sel => { const i = sel.querySelector('vaadin-select-item[selected]'), b = sel.querySelector('vaadin-select-value-button');
    return limpio((i && i.textContent) || (b && b.textContent) || (sel.value === '2' ? 'A' : sel.value)); };
  // Pone la serie de la factura eligiéndola en el desplegable y devuelve las opciones que ofrece AmbarX
  async function ponerSerie(doc, serie) {
    const sel = () => hondo(doc, 'vaadin-select').find(x => x.label === 'Serie');
    if (!sel()) throw new Error('No encuentro la serie de la factura');
    sel().opened = true;
    const ops = () => hondo(doc, 'vaadin-select-item').filter(i => i.getBoundingClientRect().width > 0).map(i => ({ i, t: limpio(i.textContent) })).filter(o => o.t);
    await hastaQue(() => ops().length > 0, 8000, 300); await espera(500);
    const series = ops().map(o => o.t);
    const op = ops().filter(o => o.t === serie || o.t.indexOf(serie + ' ') === 0);
    if (textoSerie(sel()) !== serie && op.length === 1) op[0].i.click();
    await espera(1500);
    if (sel().opened) { sel().opened = false; await espera(500); }
    const t = textoSerie(sel());
    if (t !== serie && t.indexOf(serie + ' ') !== 0) throw new Error('No se ha podido poner la serie ' + serie + ' (está «' + t + '»; AmbarX ofrece: ' + series.join(', ') + ')');
    return series;
  }
  async function facturarMes(doc, letra, prueba) {
    const ahora = ahoraISO(), hoy = ahora.slice(0, 10);
    // Ajustes: una factura por cliente y forma de pago del cliente
    const aj = btnTxt(doc, /^Ajustes$/); if (!aj) throw new Error('No encuentro «Ajustes»');
    aj.click(); await espera(1500);
    const radio = hondo(doc, 'vaadin-radio-button').find(x => (x.label || x.textContent || '').trim() === 'Cliente');
    const fp = hondo(doc, 'vaadin-checkbox').find(x => /Tomar forma de pago del cliente/.test(x.label || x.textContent || ''));
    if (!radio || !fp) throw new Error('No encuentro los ajustes de agrupar y forma de pago');
    if (!radio.checked) { radio.click(); await espera(600); }
    if (!fp.checked) { fp.click(); await espera(600); }
    if (!radio.checked || !fp.checked) throw new Error('No se han podido poner los ajustes');
    const ac = btnTxt(doc, /^Aceptar$/); if (ac) ac.click(); await espera(1200);
    const antes = (await pendientesDelMes(doc, prueba)).filas.map(f => f.doc);
    if (antes.some(d => !d)) throw new Error('Hay albaranes cuyo número no se lee; no se factura la serie ' + letra);
    const mios = antes.filter(d => serieDeAlbaran(d) === letra);
    const foto = m => { if (prueba) { const x = hondo(doc, 'vaadin-grid')[0]; (prueba.vistas = prueba.vistas || {})[m] = { size: x ? x.size : null, cabecera: x ? limpio(hondo(x, 'th').map(h => { const s = h.querySelector('slot'), c = s && s.assignedNodes()[0]; return c ? c.textContent : ''; }).join(' | ')).slice(0, 300) : '',
      filas: itemsDe(x).slice(0, 4).map(i => JSON.stringify(i).slice(0, 1500)), campos: hondo(doc, 'vaadin-select,vaadin-date-picker,vaadin-text-field').map(f => (f.label || '') + '=' + (f.tagName === 'VAADIN-SELECT' ? textoSerie(f) : f.value || '')).join(' | ').slice(0, 600) }; } };
    foto('antes');
    const series = await ponerSerie(doc, letra);
    // AmbarX vuelve a pintar la lista al cambiar la serie, y con la D quita albaranes que no se pueden facturar en ella
    // (visto el 02-01-2027). Da igual que falten los de la otra serie, pero tienen que seguir todos los de esta.
    const faltan = () => { const x = hondo(doc, 'vaadin-grid')[0]; if (!x || itemsDe(x).length < x.size) return mios; const hay = new Set(filasFact(x).map(f => f.doc)); return mios.filter(d => !hay.has(d)); };
    await hastaQue(() => !faltan().length, 20000, 500); await espera(1000);
    foto('despues');
    const g = hondo(doc, 'vaadin-grid')[0], todas = filasFact(g);
    if (faltan().length) throw new Error('AmbarX no deja facturar en la serie ' + letra + ' estos albaranes: ' + faltan().slice(0, 15).join(', '));
    const filas = todas.filter(f => serieDeAlbaran(f.doc) === letra);
    if (todas.some(f => !f.doc)) throw new Error('Hay albaranes cuyo número no se lee; no se factura la serie ' + letra);
    const total = Math.round(filas.reduce((a, f) => a + f.total, 0) * 100) / 100;
    const clientes = new Set(filas.map(f => f.cli)).size;
    if (!filas.length) return { estado: 'nadaQueFacturar', mes: hoy.slice(0, 7), hecho: ahora, albaranes: 0, clientes: 0, total: 0, series, enLista: todas.length };
    // Datos de la factura: fecha de hoy (último día del mes), banco 20
    const fecha = hondo(doc, 'vaadin-date-picker').find(x => x.label === 'Fecha');
    const banco = hondo(doc, 'vaadin-text-field').map(t => t.value || '').find(v => /^\d+ - /.test(v)) || '';
    if (!fecha || fecha.value !== hoy) throw new Error('La fecha de factura no es hoy (' + (fecha && fecha.value) + ')');
    if (!/^20 - /.test(banco)) throw new Error('El banco para efectos no es el 20 (' + banco + ')');
    // Marcar solo los albaranes de esta serie, uno a uno, y comprobar que han quedado marcados esos y ninguno más
    const sc = g.querySelector('vaadin-grid-flow-selection-column');
    if (!sc) throw new Error('No encuentro las casillas de los albaranes');
    const casillas = () => { const it = itemsDe(g), m = {};
      [...g.shadowRoot.querySelectorAll('tbody tr')].forEach(tr => { if (!it[tr.index] || tr.hidden) return;
        const td = [...tr.querySelectorAll('td')].find(d => d._column === sc), sl = td && td.querySelector('slot');
        const c = sl && sl.assignedNodes()[0] && sl.assignedNodes()[0].querySelector('vaadin-checkbox'); if (c) m[tr.index] = c; });
      return m; };
    const quiere = todas.map(f => serieDeAlbaran(f.doc) === letra);
    for (let i = 0; i < todas.length; i++) { let c = casillas()[i];
      if (!c && g.scrollToIndex) { g.scrollToIndex(i); await espera(400); c = casillas()[i]; }
      if (!c) throw new Error('No encuentro la casilla del albarán ' + todas[i].doc);
      if (!!c.checked !== quiere[i]) { c.click(); await espera(150); } }
    await espera(2500);
    const sel = new Set((g.selectedItems || []).map(x => x.key));
    const mal = itemsDe(g).map((it, i) => sel.has(it.key) !== quiere[i] ? todas[i].doc : '').filter(Boolean);
    if (sel.size !== filas.length || mal.length) throw new Error('No cuadran los albaranes marcados para la serie ' + letra + ' (' + sel.size + ' de ' + filas.length + '; revisar ' + mal.slice(0, 10).join(', ') + ')');
    if (textoSerie(hondo(doc, 'vaadin-select').find(x => x.label === 'Serie')).split(' ')[0] !== letra) throw new Error('La serie ha cambiado sola; no se factura la ' + letra);
    if (prueba) return { estado: 'ensayado', serie: letra, hecho: ahoraISO(), series, enLista: todas.length, albaranes: filas.length, clientes, total, marcados: filas.map(f => f.doc).join(', ') };
    // Facturar (y confirmar si AmbarX lo pregunta)
    btnTxt(doc, /^Facturar$/).click();
    const t0 = Date.now(); let confirmado = false;
    while (Date.now() - t0 < 240000) {
      await espera(1500);
      const dlg = hondo(doc, 'vaadin-dialog, vaadin-confirm-dialog').find(d => d.opened);
      if (dlg && !confirmado) { const b = hondo(doc, 'vaadin-button').filter(x => /^(Aceptar|Sí|Si|Confirmar|Facturar)$/.test((x.textContent || '').trim()) && x.closest && !x.closest('vaadin-grid')).pop(); if (b) { b.click(); confirmado = true; continue; } }
      const gg = hondo(doc, 'vaadin-grid')[0];
      if (!dlg && (!gg || gg.size === 0 || !btnTxt(doc, /^Facturar$/))) break;
      // Los de la otra serie siguen en la lista: se acaba cuando ya no está ninguno de los que se han facturado
      if (!dlg) { const quedan = new Set(filasFact(gg).map(f => f.doc)); if (!filas.some(f => quedan.has(f.doc))) break; }
      if (!dlg && Date.now() - t0 > 30000 && hondo(doc, 'vaadin-notification-card').length) break;
    }
    const aviso = hondo(doc, 'vaadin-notification-card').map(c => limpio(c.innerText || c.textContent)).filter(Boolean).join(' | ');
    return { estado: 'facturado', mes: hoy.slice(0, 7), hecho: ahoraISO(), albaranes: filas.length, clientes, total, aviso: aviso.slice(0, 500) };
  }
  // Ensayo: hace todo menos pulsar «Facturar». Como el marco se cierra después, en AmbarX no queda nada.
  async function ensayarFacturacion(p) {
    if (ocupado || !cogerCerrojo()) return;
    if (!(await cerrojoComun())) { soltarCerrojo(); return; }
    ocupado = true; fase = 'Ensayando la facturación (sin facturar)…'; pintar();
    const prueba = { desde: p.desde || null };
    try {
      await fb('PATCH', RUTA_FACT_PRUEBA, { estado: 'enCurso' });
      const letra = /^[A-Z]$/.test(p.serie || '') ? p.serie : 'A';
      const r = await conMarco(doc => facturarMes(doc, letra, prueba), 'ventas/facturacion/albaranes-automatica');
      await fb('PUT', RUTA_FACT_PRUEBA, Object.assign({ pet: p }, r, { estado: 'hecha', resultado: r.estado, vistas: prueba.vistas || null }));
    } catch (e) { await fb('PATCH', RUTA_FACT_PRUEBA, { estado: 'error', error: String(e.message || e), hecho: ahoraISO(), vistas: prueba.vistas || null }).catch(() => {}); }
    finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
  }
  // ---------------- Revisión de la facturación de fin de mes (antes la hacía una tarea de Claude el día 1) ----------------
  // Sobre las facturas copiadas en buscaflor/revisionFacturas/<mes>: duplicados, precios raros, líneas sin cobrar e IVA raro.
  // Deja el resultado en buscaflor/revisionFacturas/<mes>/revision y un aviso en buscaflor/robotAvisos (lo cuenta el resumen diario).
  async function revisarFacturacion(mes, datos) {
    const facts = Object.values((datos && datos.facturas) || {});
    const arts = (await fb('GET', 'buscaflor/articulos/items').catch(() => null)) || {};
    const fam = d => { const x = String(d || '').toUpperCase();
      if (/PORTE|TRANSPORTE|PALET|BOLSA|ALQUILER|COMUNIDAD|TIPSA|CAJA|CUBO|MATERIAL|GASTOS/.test(x)) return 'Otros'; if (/CLAVEL/.test(x)) return 'Clavel'; return 'Flor'; };
    const inc = [], r2x = v => Math.round(v * 100) / 100;
    const add = (tipo, f, texto, importe, art) => inc.push({ tipo, factura: f.num, cliente: f.cliente || f.cliCod || '', articulo: art || '', texto, importe: r2x(Math.abs(importe || 0)) });
    // precios habituales de cada cliente y artículo en esta facturación (mediana)
    const precios = {};
    facts.forEach(f => (f.lineas || []).forEach(l => { if (l.c && +l.p > 0) (precios[f.cliCod + '|' + l.c] = precios[f.cliCod + '|' + l.c] || []).push(+l.p); }));
    const mediana = a => { const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
    const albVisto = {}, porCliente = {};
    for (const f of facts) {
      if (f.error) add('lectura', f, 'No se pudo leer la factura: ' + f.error, f.total);
      if (+f.total <= 0) add('sin cobrar', f, 'Factura con total ' + f.total + ' €', f.total);
      { const k = f.cliCod + '|' + String(f.num).split('-')[0]; (porCliente[k] = porCliente[k] || []).push(f); }   // A y D del mismo cliente no es un duplicado
      const ls = f.lineas || [];
      ls.forEach((l, i) => {
        if (!l.c) { const m = /Albar[aá]n n?º?\s*([A-Z]{1,2})\s*-?\s*(\d+)/i.exec(l.d || ''); if (m) { const k = m[1] + '-' + m[2]; if (albVisto[k] && albVisto[k] !== f.num) add('duplicado', f, 'El albarán ' + k + ' está también en la factura ' + albVisto[k], 0); else if (albVisto[k] === f.num) add('duplicado', f, 'El albarán ' + k + ' aparece dos veces en la factura', 0); albVisto[k] = f.num; } return; }
        const fa = fam(l.d), p = +l.p, u = +l.u, t = +l.t;
        const prev = ls[i - 1];
        if (prev && prev.c === l.c && +prev.u === u && +prev.p === p) add('duplicado', f, 'Línea repetida seguida: ' + u + ' × ' + p + ' €', t, l.d);
        if (fa !== 'Otros' && u > 0 && (p === 0 || t === 0 || +l.dto >= 100) && !/SIN CARGO|SIN CARG|REGALO|ABONO|MUESTRA/i.test(l.d || '')) { const ref = (arts[l.c] && +arts[l.c].pvp) || 0; add('sin cobrar', f, 'Línea a 0 € (' + u + ' uds.)', ref * u, l.d); }
        if (u < 0 && !/ABONO/i.test(l.d || '')) add('negativa', f, 'Unidades negativas (' + u + ')', t, l.d);
        if (fa !== 'Otros' && l.iva != null && +l.iva !== 10) add('IVA', f, 'IVA del ' + l.iva + ' % en flor', t * Math.abs(+l.iva - 10) / 100, l.d);
        if (p > 0 && fa !== 'Otros') {
          const hist = precios[f.cliCod + '|' + l.c] || [];
          if (hist.length >= 3) { const md = mediana(hist); if (md > 0 && Math.abs(p - md) / md > 0.25) add('precio', f, 'Precio ' + p + ' € frente a ' + r2x(md) + ' € habitual de este cliente', (md - p) * u, l.d); }
          else { const pvp = arts[l.c] && +arts[l.c].pvp; if (pvp > 0 && p < pvp * 0.65) add('precio', f, 'Precio ' + p + ' €, muy por debajo de la tarifa de AmbarX (' + pvp + ' €)', (pvp - p) * u, l.d); }   // la tarifa de AmbarX está baja: solo se avisa si se vende muy por debajo
        }
      });
    }
    // 10-12-2026 (Javier): cada albarán facturado (o factura entregada directamente) debe tener su firma en el reparto
    try {
      const entregas = {};
      const d0 = new Date(mes + '-01T12:00:00'); d0.setDate(d0.getDate() - 3);
      const fin = new Date(mes + '-01T12:00:00'); fin.setMonth(fin.getMonth() + 1); fin.setDate(fin.getDate() + 2);
      for (const d = new Date(d0); d <= fin; d.setDate(d.getDate() + 1)) {
        const fd = ahoraISO(d).slice(0, 10);
        const en = (await fb('GET', RUTA_REP + '/' + fd + '/entregas').catch(() => null)) || {};
        Object.keys(en).forEach(k => { const e = en[k] || {}; const prev = entregas[k]; if (!prev || (e.firma && !prev.firma) || (e.estado === 'entregado' && prev.estado !== 'entregado')) entregas[k] = { estado: e.estado, firma: !!e.firma, fecha: fd, por: e.por || '' }; });
      }
      const sinFirma = (f, doc) => { const e = entregas[doc];
        if (!e) return 'no salió en el reparto de la app';
        if (e.estado !== 'entregado') return 'en el reparto del ' + e.fecha.slice(8, 10) + '/' + e.fecha.slice(5, 7) + ' pero sin marcar como entregado';
        if (!e.firma) return 'entregado el ' + e.fecha.slice(8, 10) + '/' + e.fecha.slice(5, 7) + (e.por ? ' por ' + e.por : '') + ' sin firma';
        return null; };
      for (const f of facts) {
        const albs = (f.lineas || []).map(l => !l.c && /Albar[aá]n n?º?\s*([A-Z]{1,2})\s*-?\s*(\d+)/i.exec(l.d || '')).filter(Boolean).map(m => m[1] + '-' + m[2]);
        const docs = albs.length ? [...new Set(albs)] : [f.num];
        docs.forEach(doc => { const r = sinFirma(f, doc); if (r) add('sin firma', f, (doc === f.num ? 'Factura ' : 'Albarán ') + doc + ': ' + r, 0); });
      }
    } catch (e) { add('lectura', { num: '-', cliente: '' }, 'No se pudo comprobar las firmas: ' + (e.message || e), 0); }
    for (const lista of Object.values(porCliente)) if (lista.length > 1) {
      const nums = lista.map(x => x.num).join(', ');
      add('duplicado', lista[0], 'El cliente tiene ' + lista.length + ' facturas en la facturación automática: ' + nums, 0);
      const vistos = {}; lista.forEach(x => { const k = String(x.total); if (vistos[k]) add('duplicado', x, 'Mismo importe (' + x.total + ' €) que la factura ' + vistos[k], x.total); vistos[k] = x.num; });
    }
    const orden = { lectura: 0, duplicado: 1, 'sin cobrar': 2, negativa: 3, precio: 4, IVA: 5, 'sin firma': 6 };
    inc.sort((a, b) => (orden[a.tipo] - orden[b.tipo]) || (b.importe - a.importe));
    const resumen = inc.length ? inc.length + ' incidencias en ' + facts.length + ' facturas (' + Object.entries(inc.reduce((o, x) => (o[x.tipo] = (o[x.tipo] || 0) + 1, o), {})).map(([k, v]) => v + ' ' + k).join(', ') + ')' : 'Sin incidencias en ' + facts.length + ' facturas';
    await fb('PUT', 'buscaflor/revisionFacturas/' + mes + '/revision', { hecho: ahoraISO(), facturas: facts.length, resumen, incidencias: inc.slice(0, 400) });
    await fb('POST', 'buscaflor/robotAvisos', { fecha: ahoraISO(), tipo: 'facturacion', mes, texto: 'Facturación de ' + mes + ': ' + resumen, nivel: inc.some(x => x.tipo !== 'precio' && x.tipo !== 'sin firma') ? 'bad' : (inc.length ? 'warn' : 'ok'), visto: false }).catch(() => {});
    return resumen;
  }

  async function hacerFacturacionMes() {
    if (ocupado || !cogerCerrojo()) return;
    if (!(await cerrojoComun())) { soltarCerrojo(); return; }
    ocupado = true; ultimoErr = ''; fase = 'Facturando albaranes del mes…'; pintar();
    const mes = ahoraISO().slice(0, 7);
    try {
      await fb('PATCH', RUTA_FACT, { mes, estado: 'enCurso', empezado: ahoraISO(), error: null });
      const porSerie = {};
      for (const letra of SERIES_FACT) {
        fase = 'Facturando albaranes del mes, serie ' + letra + '…'; pintar();
        try { porSerie[letra] = await conMarco(doc => facturarMes(doc, letra), 'ventas/facturacion/albaranes-automatica'); }
        catch (e) { if (letra === 'A') throw e; porSerie[letra] = { estado: 'error', error: String(e.message || e), albaranes: 0, clientes: 0, total: 0 }; }
        await espera(3000);
        // Comprobación: que no quede sin facturar ningún albarán de esta serie
        if (porSerie[letra].estado === 'facturado') { let n = null;
          try { n = await conMarco(doc => pendientesDelMes(doc).then(x => x.filas.filter(f => serieDeAlbaran(f.doc) === letra).length), 'ventas/facturacion/albaranes-automatica'); } catch (e) { porSerie[letra].pendientes = 'sin comprobar: ' + (e.message || e); }
          if (n != null) { porSerie[letra].pendientes = n; if (n > 0) { const m = 'Tras facturar la serie ' + letra + ' quedan ' + n + ' albaranes sin facturar. ' + (porSerie[letra].aviso || ''); if (letra === 'A') { await fb('PATCH', RUTA_FACT, { porSerie }).catch(() => {}); throw new Error(m); } porSerie[letra].estado = 'error'; porSerie[letra].error = m; } } }
        await fb('PATCH', RUTA_FACT, { porSerie }).catch(() => {});
      }
      const pasadas = Object.values(porSerie), suma = k => Math.round(pasadas.reduce((a, x) => a + (+x[k] || 0), 0) * 100) / 100;
      const r = { estado: pasadas.some(x => x.estado === 'facturado') ? 'facturado' : 'nadaQueFacturar', mes, hecho: ahoraISO(), albaranes: suma('albaranes'), clientes: suma('clientes'), total: suma('total'),
        aviso: pasadas.map(x => x.aviso).filter(Boolean).join(' | '), porSerie };
      const malD = porSerie.D && porSerie.D.estado === 'error' ? porSerie.D.error : null;
      if (malD) { r.errorD = malD; await fb('POST', 'buscaflor/robotAvisos', { fecha: ahoraISO(), tipo: 'facturacion', mes, texto: 'Los albaranes C de ' + mes + ' no se han podido facturar en la serie D: ' + malD, nivel: 'bad', visto: false }).catch(() => {}); }
      // Comprobación: vuelve a mirar cuántos albaranes del mes quedan sin facturar
      if (r.estado === 'facturado') { fase = 'Comprobando…'; pintar(); await espera(3000);
        try { const c = await conMarco(doc => pendientesDelMes(doc).then(x => x.filas.length), 'ventas/facturacion/albaranes-automatica'); r.pendientesDespues = c; } catch (e) { r.pendientesDespues = 'sin comprobar: ' + (e.message || e); } }
      await fb('PUT', RUTA_FACT, r);
      ultimo = { hora: ahoraISO(), n: r.albaranes, que: 'albaranes facturados' };
      // Para la revisión del día 1: copia las facturas de hoy con sus líneas (duplicados, precios raros, líneas sin cobrar)
      if (r.estado === 'facturado') {
        try {
          const hoy = ahoraISO().slice(0, 10), fechaES = hoy.slice(8, 10) + '/' + hoy.slice(5, 7) + '/' + hoy.slice(0, 4);
          fase = 'Leyendo las facturas para revisarlas…'; pintar();
          const lista = await conMarco(doc => leerListado(doc, fechaES), 'ventas/facturas');
          const facturas = {}; let i = 0;
          for (const h of lista) {
            i++; fase = 'Leyendo factura ' + h.num + ' (' + i + '/' + lista.length + ')'; pintar();
            let det; try { det = await conMarco(doc => leerDocumento(doc), 'ventas/facturas/editar/' + encodeURIComponent(h.num)); } catch (e) { det = { error: String(e.message || e) }; }
            facturas[h.num.replace(/[.#$\/\[\]]/g, '-')] = { num: h.num, cliCod: h.cliCod, cliente: h.cliente, total: h.total, origen: det.origen || '', lineas: det.lineas || [], error: det.error || null };
          }
          await fb('PUT', 'buscaflor/revisionFacturas/' + hoy.slice(0, 7), { leido: ahoraISO(), fecha: hoy, n: lista.length, facturas });
          await fb('PATCH', RUTA_FACT, { facturasLeidas: lista.length });
          try { fase = 'Revisando las facturas…'; pintar(); const rv = await revisarFacturacion(hoy.slice(0, 7), { facturas }); await fb('PATCH', RUTA_FACT, { revision: rv }); }
          catch (e) { await fb('PATCH', RUTA_FACT, { revision: 'error: ' + (e.message || e) }).catch(() => {}); }
        } catch (e) { try { await fb('PATCH', RUTA_FACT, { facturasLeidas: 'error: ' + (e.message || e) }); } catch (e2) {} }
      }
    } catch (e) {
      ultimoErr = String(e.message || e);
      try { await fb('PATCH', RUTA_FACT, { mes, estado: 'error', error: ultimoErr, hecho: ahoraISO() }); } catch (e2) {}
      console.error('[bf-facturacion]', e);
    } finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
  }

  // Mira cada 15 s si alguien ha pedido actualizar desde la app
  // ---------------- Sesión de AmbarX: que no caduque y avisar si pide contraseña ----------------
  // La contraseña de AmbarX nunca la escribe el script: si la sesión se pierde, avisa y la pone Javier.
  const BASE_AMBARX = location.pathname.split('/AmbarX/')[0] + '/AmbarX/';
  let estadoAmbarx = 'ok';
  const estaEnLogin = () => /\/login/i.test(location.pathname) || hondo(document, 'vaadin-login-form, vaadin-login-overlay').length > 0;
  async function mantenerAmbarx() {
    if (estaEnLogin()) { estadoAmbarx = 'login'; return; }
    try {
      const r = await fetch(BASE_AMBARX, { credentials: 'include', cache: 'no-store' });
      if ((r.redirected && /login/i.test(r.url)) || r.status === 401 || r.status === 403) { estadoAmbarx = 'caducada'; if (!ocupado) location.href = BASE_AMBARX; }
      else estadoAmbarx = 'ok';
    } catch (e) { estadoAmbarx = 'sinRespuesta'; }
  }
  setInterval(mantenerAmbarx, 4 * 60000);
  setTimeout(mantenerAmbarx, 20000);

  // ---------------- Resumen de cajas del día (lo lee Claude sin clave) ----------------
  // Lee buscaflor/etiquetas/documentos (cajas impresas por el almacén) y deja en buscaflor/resumenCajas
  // solo cliente y nº de cajas por día (últimos 4 días). Nada más: sin artículos ni precios.
  let ultResumenCajas = 0;
  async function resumenCajas() {
    ultResumenCajas = Date.now();
    const docs = await fb('GET', 'buscaflor/etiquetas/documentos'); if (!docs) return;
    const lim = new Date(Date.now() - 4 * 86400000), limISO = lim.getFullYear() + '-' + String(lim.getMonth() + 1).padStart(2, '0') + '-' + String(lim.getDate()).padStart(2, '0');
    const dias = {};
    Object.keys(docs).forEach(id => {
      const d = docs[id] || {}; const dia = String(d.abierto || d.actualizado || '').slice(0, 10); if (!dia || dia < limISO) return;
      const n = Object.values(d.cajas || {}).filter(x => x && typeof x === 'object' && !x.borrada).length; if (!n) return; // Firebase devuelve un hueco (null) en la posición 0 si las cajas empiezan en 1
      const cli = String((d.cliente && (d.cliente.nombre || d.cliente)) || 'SIN CLIENTE').replace(/[.#$\[\]\/]/g, '-').trim();
      const D = dias[dia] || (dias[dia] = { total: 0, clientes: {} }); const c = D.clientes[cli] || (D.clientes[cli] = { cajas: 0, cerrado: true, docs: 0 });
      c.cajas += n; c.docs++; if (d.estado === 'abierto') c.cerrado = false; D.total += n;
    });
    await fb('PUT', 'buscaflor/resumenCajas', { actualizado: ahoraISO(), dias });
  }

  // ---------------- «Borrar caja» (21-12-2026, Javier) ----------------
  // La app de etiquetas de Querry mete en el albarán/factura todas las cajas impresas, también las que se
  // borraron con el botón «Borrar caja». Al cerrar, el script de etiquetas deja en el documento
  // buscaflor/etiquetas/documentos/<id>/correccion { estado:'pendiente', documento:'albaran'|'factura', quitar:{ k:{codigo,cantidad} } }.
  // Aquí se busca ese albarán/factura en AmbarX (mismo cliente, día del cierre, que lleve lo que hay que quitar),
  // se bajan las unidades de esas líneas (o se borra la línea si se queda en 0), se guarda y se comprueba.
  const RUTA_ETQ = 'buscaflor/etiquetas/documentos';
  let ultCorreccion = 0;
  // Baja `cantidad` unidades del artículo `codigo` en el documento abierto (pantalla «editar»)
  async function quitarDeDocumento(doc, codigo, cantidad) {
    const W = doc.defaultView;
    const grid = () => hondo(doc, 'vaadin-grid').find(g => g.shadowRoot && g.shadowRoot.querySelector('tbody#items') && hondo(g, 'vaadin-button').some(b => /geditor-menu-fila/.test(b.className)))
      || hondo(doc, 'vaadin-grid').find(g => [...(g.querySelectorAll('vaadin-button') || [])].some(b => /geditor-menu-fila/.test(b.className)));
    const filas = () => { const g = grid(); if (!g) return []; return [...g.shadowRoot.querySelectorAll('tbody#items tr')].map(tr => {
      const cel = [...tr.querySelectorAll('td')].map(td => { const sl = td.querySelector('slot'); return sl && sl.assignedElements()[0]; });
      const txt = cel.map(c => c ? (c.innerText || '').trim() : '');
      const menu = cel.map(c => c && c.querySelector('vaadin-button.geditor-menu-fila')).find(Boolean);
      return { tr, codigo: txt[1], desc: txt[2], uds: numEs(txt[3]), menu, visible: !tr.hidden && tr.getBoundingClientRect().height > 0 };
    }).filter(f => f.visible && f.menu && f.codigo); };
    let resto = cantidad;
    for (let vuelta = 0; resto > 0.0001 && vuelta < 6; vuelta++) {
      const f = filas().filter(x => x.codigo === String(codigo) && x.uds > 0).sort((a, b) => a.uds - b.uds)[0];
      if (!f) break;
      const quita = Math.min(resto, f.uds), nueva = Math.round((f.uds - quita) * 100) / 100;
      f.menu.click();
      const item = await hastaQue(() => hondo(doc, 'vaadin-context-menu-item,vaadin-menu-bar-item,vaadin-item').find(i => i.offsetParent !== null && new RegExp('^' + (nueva > 0 ? 'Editar' : 'Borrar') + '$').test((i.textContent || '').trim())), 8000);
      if (!item) throw new Error('No sale el menú de la línea ' + codigo);
      item.click();
      if (nueva > 0) {
        const uds = await hastaQue(() => hondo(doc, 'vaadin-text-field').find(t => t.label === 'Uds' && t.offsetParent !== null), 8000);
        if (!uds) throw new Error('No se abre la edición de la línea ' + codigo);
        await espera(400);
        uds.value = String(nueva).replace('.', ','); uds.dispatchEvent(new W.CustomEvent('input', { bubbles: true })); uds.dispatchEvent(new W.CustomEvent('change', { bubbles: true }));
        await espera(700);
        const ok = boton(doc, /^Aceptar$/); if (!ok) throw new Error('No encuentro «Aceptar» en la línea ' + codigo);
        ok.click();
        if (!await hastaQue(() => !hondo(doc, 'vaadin-text-field').some(t => t.label === 'Uds' && t.offsetParent !== null), 8000)) throw new Error('La línea ' + codigo + ' no acepta el cambio');
      } else {
        // Puede pedir confirmación
        const conf = await hastaQue(() => boton(doc, /^(S[ií]|Aceptar|Borrar|Confirmar)$/), 3000);
        if (conf) conf.click();
      }
      const antes = filas().filter(x => x.codigo === String(codigo)).reduce((s2, x) => s2 + x.uds, 0) + 0;
      await hastaQue(() => filas().filter(x => x.codigo === String(codigo)).reduce((s2, x) => s2 + x.uds, 0) < antes - 0.001 || antes === 0, 6000);
      await espera(800);
      resto = Math.round((resto - quita) * 100) / 100;
    }
    if (resto > 0.0001) throw new Error('No se han podido quitar ' + resto + ' uds del artículo ' + codigo);
  }
  async function guardarDocumento(doc) {
    const b = hondo(doc, 'vaadin-button').find(x => /mnto-app__editor__btn-guardar/.test(x.className) && !x.disabled);
    if (!b) throw new Error('No encuentro el botón de guardar');
    b.click();
    await espera(2500);
    const t = textoDe(doc);
    if (/error|no se puede|no se ha podido/i.test((t.match(/[^\n]*(error|no se puede|no se ha podido)[^\n]*/i) || [''])[0]) && !/Datos fiscales/.test(t)) throw new Error('AmbarX no guarda: ' + (t.match(/[^\n]*(error|no se puede|no se ha podido)[^\n]*/i) || [''])[0].slice(0, 150));
  }
  async function corregirBorradas() {
    ultCorreccion = Date.now();
    // Índice pequeño (buscaflor/etiquetas/correcciones/<id>) para no bajar todos los documentos (consumo de Firebase)
    const idx = await fbVivo('buscaflor/etiquetas/correcciones').catch(() => null);
    if (!idx || !Object.keys(idx).length) return false;
    const pend = [];
    for (const id of Object.keys(idx)) {
      const d = await fb('GET', RUTA_ETQ + '/' + id);
      if (d && d.correccion && d.correccion.estado === 'pendiente' && d.estado !== 'anulado' && d.estado !== 'abierto') pend.push([id, d]);
      else if (!d || !d.correccion || d.correccion.estado === 'hecha' || d.estado === 'anulado') await fb('PUT', 'buscaflor/etiquetas/correcciones/' + id, null);
    }
    if (!pend.length) return false;
    if (ocupado || !cogerCerrojo()) return false;
    ocupado = true; ultimoErr = ''; pintar();
    try {
      for (const [id, d] of pend) {
        const c = d.correccion, tipo = c.documento === 'factura' ? 'factura' : 'albaran', ruta = tipo === 'factura' ? 'ventas/facturas' : 'ventas/albaranes';
        const quitar = Object.values(c.quitar || {}).filter(q => q && q.codigo && +q.cantidad > 0);
        const marca = async (x) => fb('PATCH', RUTA_ETQ + '/' + id + '/correccion', Object.assign({ intentado: ahoraISO() }, x));
        if (!quitar.length) { await marca({ estado: 'error', error: 'Cajas borradas sin contenido conocido: hay que quitarlas a mano.' }); continue; }
        if ((c.intentos || 0) >= 3) { await marca({ estado: 'error', error: 'Tres intentos fallidos: ' + (c.error || '') }); continue; }
        try {
          const dia = String((d.cierres && d.cierres[tipo]) || c.pedida || d.actualizado || '').slice(0, 10);
          const fechaES = dia.slice(8, 10) + '/' + dia.slice(5, 7) + '/' + dia.slice(0, 4);
          fase = 'Cajas borradas: buscando ' + tipo + ' de ' + ((d.cliente && d.cliente.nombre) || '') + '…'; pintar();
          const cand = (await conMarco(doc => leerListado(doc, fechaES), ruta)).filter(h => String(h.cliCod) === String(d.cliente && d.cliente.codigo));
          const valen = [];
          for (const h of cand) {
            const det = await conMarco(doc => leerDocumento(doc), ruta + '/editar/' + encodeURIComponent(h.num));
            const tiene = {}; (det.lineas || []).forEach(l => { tiene[l.c] = (tiene[l.c] || 0) + l.u; });
            if (quitar.every(q => (tiene[String(q.codigo)] || 0) >= +q.cantidad)) valen.push({ num: h.num, tiene });
          }
          if (!valen.length) throw new Error('No encuentro en AmbarX ' + (tipo === 'factura' ? 'una factura' : 'un albarán') + ' de este cliente del ' + fechaES + ' que lleve lo que hay que quitar (puede que ya esté quitado a mano).');
          if (valen.length > 1) throw new Error('Hay varios documentos posibles (' + valen.map(v => v.num).join(', ') + '): hay que quitarlo a mano en el que toque.');
          const num = valen[0].num;
          fase = 'Cajas borradas: corrigiendo ' + num + '…'; pintar();
          await conMarco(async doc => {
            await hastaQue(() => /Datos fiscales/.test(doc.body && doc.body.innerText || ''), 40000); await espera(800);
            for (const q of quitar) await quitarDeDocumento(doc, q.codigo, +q.cantidad);
            await guardarDocumento(doc);
          }, ruta + '/editar/' + encodeURIComponent(num));
          // Comprobación: se vuelve a leer el documento
          const det2 = await conMarco(doc => leerDocumento(doc), ruta + '/editar/' + encodeURIComponent(num));
          const ahora = {}; (det2.lineas || []).forEach(l => { ahora[l.c] = (ahora[l.c] || 0) + l.u; });
          const mal = quitar.filter(q => Math.abs((ahora[String(q.codigo)] || 0) - ((valen[0].tiene[String(q.codigo)] || 0) - q.cantidad)) > 0.001);
          if (mal.length) throw new Error('Guardado en ' + num + ' pero no cuadra: ' + mal.map(q => q.descripcion || q.codigo).join(', ') + '. Revísalo.');
          await marca({ estado: 'hecha', hecha: ahoraISO(), hechaPor: 'robot', ambarx: num, error: null });
          await fb('PUT', 'buscaflor/etiquetas/correcciones/' + id, null);
          await fb('PATCH', RUTA_ETQ + '/' + id, { ambarx: num });
          ultimo = { hora: ahoraISO(), n: quitar.length, que: 'líneas quitadas de ' + num };
        } catch (e) {
          const msg = String(e.message || e);
          await marca({ estado: /varios documentos|No encuentro en AmbarX|no cuadra/.test(msg) ? 'error' : 'pendiente', error: msg, intentos: (c.intentos || 0) + 1 }).catch(() => {});
          console.error('[bf-borradas]', e);
        }
      }
    } finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
    return true;
  }

  // ---------------- Exploración (solo lectura) para las altas y pedidos de la web (30-11-2026) ----------------
  // Mira la ficha de cliente nuevo, la importación de documentos y las pantallas de pedidos de venta y deja lo que ve
  // en buscaflor/exploraciones/ventasWeb. No pulsa Guardar ni graba nada. Se repite solo si se pide (estado 'pedido').
  const RUTA_EXP = 'buscaflor/exploraciones/ventasWeb';
  let ultExp = 0;
  function camposDe(doc) {
    const sel = 'vaadin-text-field,vaadin-text-area,vaadin-email-field,vaadin-integer-field,vaadin-number-field,vaadin-big-decimal-field,vaadin-combo-box,vaadin-select,vaadin-checkbox,vaadin-date-picker,vaadin-radio-group';
    return hondo(doc, sel).filter(e => e.getBoundingClientRect().width > 0).slice(0, 150).map(e => {
      const o = { tag: e.localName.replace('vaadin-', ''), label: limpio(e.label || e.getAttribute('aria-label') || e.textContent || '').slice(0, 80) };
      if (e.required) o.obligatorio = true;
      if (e.value !== undefined && e.value !== null && e.value !== '' && typeof e.value !== 'object') o.valor = String(e.value).slice(0, 60);
      if (e.checked !== undefined && e.localName === 'vaadin-checkbox') o.valor = e.checked ? 'sí' : 'no';
      const its = e.filteredItems || e.items;
      if (Array.isArray(its) && its.length) o.opciones = its.slice(0, 40).map(i => limpio(typeof i === 'object' ? (i.label || i.text || i.nombre || JSON.stringify(i)) : i).slice(0, 60));
      return o;
    });
  }
  async function pantalla(doc, conPestanas) {
    await espera(3000);
    const r = { campos: camposDe(doc), botones: hondo(doc, 'vaadin-button').filter(b => b.getBoundingClientRect().width > 0).map(b => limpio(b.textContent) || ((b.querySelector('vaadin-icon') || {}).icon || '')).filter(Boolean).slice(0, 60), texto: limpio((doc.body.innerText || '').slice(0, 2500)) };
    if (conPestanas) {
      // Secciones de la ficha (Información general, Datos comerciales, Datos fiscales…): se pulsa cada una y se leen sus campos
      const SECC = ['Información general', 'Datos comerciales', 'Datos bancarios', 'Datos fiscales', 'Reparto', 'Precios', 'Configuración', 'Riesgo'];
      r.pestanas = [];
      for (const nom of SECC) {
        const el = hondo(doc, '*').filter(e => e.getBoundingClientRect().width > 0 && limpio(e.textContent) === nom && ![...e.children].some(c => limpio(c.textContent) === nom)).pop();
        if (!el) { r.pestanas.push({ nombre: nom, error: 'no la encuentro' }); continue; }
        (el.closest('vaadin-tab, vaadin-button, vaadin-details-summary, vaadin-side-nav-item, a, [role=tab], [role=button]') || el).click(); await espera(1800);
        r.pestanas.push({ nombre: nom, campos: camposDe(doc) });
      }
    }
    return r;
  }
  async function explorarVentasWeb(pedido) {
    if (ocupado || !cogerCerrojo()) return;
    if (!(await cerrojoComun())) { soltarCerrojo(); return; }
    ocupado = true; ultExp = Date.now(); fase = 'Mirando pantallas de AmbarX…'; pintar();
    const out = { estado: 'hecho', hecho: ahoraISO(), version: '0.9.31', pedido: pedido || null, error: null };
    try {
      out.rutas = [...new Set(hondo(document, 'a[href], vaadin-side-nav-item[path]').map(a => a.getAttribute('path') || a.getAttribute('href')).filter(h => h && !/^(https?:|#|mailto|tel|javascript)/.test(h)))].slice(0, 300);
      out.menu = hondo(document, 'vaadin-side-nav-item, vaadin-menu-bar-button, vaadin-menu-bar-item').map(e => limpio(e.textContent).slice(0, 60) + ' > ' + (e.getAttribute('path') || e.getAttribute('href') || '')).slice(0, 200);
      try { out.altaCliente = await conMarco(d => pantalla(d, true), 'clientes/nuevo'); } catch (e) { out.altaCliente = { error: String(e.message || e) }; }
      try { out.importacion = await conMarco(d => pantalla(d, false), 'utilidades/importacion-documentos'); } catch (e) { out.importacion = { error: String(e.message || e) }; }
      try { out.clienteWeb1080 = await conMarco(d => pantalla(d, true), 'clientes/editar/1080'); } catch (e) { out.clienteWeb1080 = { error: String(e.message || e) }; }
      const cand = ['ventas/pedidos', 'ventas/pedidos/nuevo'];
      out.pedidos = [];
      for (const r of cand) { try { out.pedidos.push(Object.assign({ ruta: r }, await conMarco(d => pantalla(d, false), r.replace(/^\/?(AmbarX\/)?/, '')))); } catch (e) { out.pedidos.push({ ruta: r, error: String(e.message || e) }); } }
    } catch (e) { out.estado = 'error'; out.error = String(e.message || e); }
    try { await fb('PUT', RUTA_EXP, JSON.parse(JSON.stringify(out).replace(/"([^"]*)":/g, (m, k) => '"' + k.replace(/[.#$\/\[\]]/g, '-') + '":'))); } catch (e) { console.error('[bf-explorar]', e); }
    finally { ocupado = false; fase = ''; soltarCerrojo(); pintar(); }
  }

  async function vigilar() {
    if ((!sesion && !window.__bfClave) || ocupado) return;
    try {
      if (estaEnLogin()) estadoAmbarx = 'login';
      await fb('PUT', RUTA_AGENTE, { visto: ahoraISO(), equipo: location.host, ambarx: estadoAmbarx, version: (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || VERSION_SCRIPT });
      if (estadoAmbarx !== 'ok' && estadoAmbarx !== 'sinRespuesta') return; // sin sesión en AmbarX no se puede hacer nada
      const p = await fb('GET', RUTA_PET);
      if (p && p.pedido && p.estado === 'pedido' && (!p.atendido || p.pedido > p.atendido)) { await subirStock(p.pedido); return; }
      const r = await fb('GET', RUTA_PET_REP);
      if (r && r.pedido && (r.estado === 'pedido' || (r.estado === 'enCurso' && Date.now() - new Date(r.empezado || 0).getTime() > 20 * 60000)) && (!r.atendido || r.pedido > r.atendido)) { ultimoAutoRep = Date.now(); await subirReparto(r.fecha, r.pedido, true); return; }
      if (await pasarSalidas()) return;   // «Sale el reparto»: se atiende aunque AmbarX vaya lento
      if (Date.now() - ultCorreccion > 3 * 60000 && await corregirBorradas()) return;   // «Borrar caja» de la app de etiquetas
      if (Date.now() < frenoHasta) { pintar(); return; }   // AmbarX lento: solo se atienden peticiones de stock y reparto
      await pasarEntregas(); if (ocupado) return;
      { const ex = await fb('GET', RUTA_EXP + '/estado').catch(() => 'x'), exv = await fb('GET', RUTA_EXP + '/version').catch(() => '0.9.31'); if ((ex === null || ex === 'pedido' || exv !== '0.9.31') && Date.now() - ultExp > 30 * 60000) { await explorarVentasWeb(ahoraISO()); return; } }
      { const hh = new Date(), mm = hh.getHours() * 60 + hh.getMinutes(); if (hh.getDay() === 1 && mm >= 390 && mm < 600 && Date.now() - ultResumenCajas > 20 * 60000) { try { await resumenCajas(); } catch (e) { console.warn('[bf] resumenCajas', e); } } }
      { const d = new Date(), manana = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1), mF = d.getHours() * 60 + d.getMinutes();
        if (manana.getDate() === 1 && mF >= 20 * 60 && mF <= 23 * 60 + 50) {
          const pf = await fb('GET', RUTA_FACT); const mes = ahoraISO().slice(0, 7);
          if (!pf || pf.mes !== mes) { await hacerFacturacionMes(); return; }
        } }
      { const fp = await fb('GET', RUTA_FACT_PRUEBA); if (fp && fp.estado === 'pedida') { await ensayarFacturacion(fp); return; } }
      const pc = await fb('GET', RUTA_CAT);
      const hoyC = ahoraISO().slice(0, 10), mC = new Date().getHours() * 60 + new Date().getMinutes();
      if (pc && pc.pedido && pc.estado === 'pedido' && (!pc.atendido || pc.pedido > pc.atendido)) { await subirCatalogo(pc.pedido); return; }
      if (mC >= CAT_DESDE && (!pc || !pc.hecho || String(pc.hecho).slice(0, 10) < hoyC) && !(pc && pc.estado === 'error' && String(pc.atendido || '').slice(0, 10) === hoyC && Date.now() - new Date(pc.atendido).getTime() < 3600000)) { await subirCatalogo(null); return; }
      const h = new Date(), min = h.getHours() * 60 + h.getMinutes(), hoyR = ahoraISO().slice(0, 10);
      // Ventas del día: repaso de noche (20:00) para coger lo hecho por la tarde, y repaso del día anterior a primera hora (6:15)
      if (h.getDay() !== 0 && min >= 20 * 60 && localStorage.getItem('bf_rep_noche') !== hoyR) { localStorage.setItem('bf_rep_noche', hoyR); await subirReparto(hoyR, null, false); return; }
      if (h.getDay() !== 0 && min >= 375 && localStorage.getItem('bf_rep_ayer') !== hoyR) {
        localStorage.setItem('bf_rep_ayer', hoyR);
        const a = new Date(h.getFullYear(), h.getMonth(), h.getDate() - (h.getDay() === 1 ? 2 : 1), 12);
        await subirReparto(a.getFullYear() + '-' + String(a.getMonth() + 1).padStart(2, '0') + '-' + String(a.getDate()).padStart(2, '0'), null, false); return; }
      // Ventas del día para el cuadro de mando: a las 15:00 y a las 21:00 (lunes a sábado), o cuando se pida
      { const pv = await fb('GET', RUTA_PET_VEN).catch(() => null);
        if (pv && pv.pedido && pv.estado === 'pedido' && (!pv.atendido || pv.pedido > pv.atendido)) { await subirVentas(pv.pedido, pv.desde, pv.hasta); return; }
        if (h.getDay() !== 0) for (const hv of VENTAS_HORAS) {
          const marca = 'bf_ventas_' + hoyR + '_' + hv;
          if (min >= hv && min < hv + 60 && localStorage.getItem(marca) !== 'ok') {
            const n = +(localStorage.getItem(marca + '_n') || 0); if (n >= 3) break;   // como mucho 3 intentos por pasada
            localStorage.setItem(marca + '_n', String(n + 1));
            if (await subirVentas(null)) localStorage.setItem(marca, 'ok');
            return;
          } } }
      // Stock automático (lunes a sábado): cada 5 min de 6:30 a 21:00 (desde las 6:30 para recoger lo grabado por la tarde y a las 6:00; Javier, 01-12)
      if (h.getDay() !== 0 && min >= 6 * 60 + 30 && min < 21 * 60) {
        const cada = (min < 15 * 60 ? STOCK_DIA_MIN : STOCK_TARDE_MIN) * 60000;
        const ult = p && p.hecho ? new Date(p.hecho).getTime() : 0;
        if (!(ult > 0) || Date.now() - ult >= cada - 20000) { await subirStock(null); return; }
      }
      if (h.getDay() !== 0 && min >= 390 && min <= 900 && Date.now() - ultimoAutoRep > REP_AUTO_MIN * 60000) { ultimoAutoRep = Date.now(); await subirReparto(null, null, false); }
    } catch (e) { errSesion = String(e.message || e); pintar(); }
  }
  setInterval(vigilar, CADA);
  setTimeout(vigilar, 3000);

  // ---------------- Indicador y menú en la página de AmbarX ----------------
  let badge;
  function pintar() {
    if (!document.body) return;
    if (!badge) {
      badge = document.createElement('div');
      badge.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:99999;font:12px/1.3 Arial,sans-serif;padding:5px 9px;border-radius:4px;color:#fff;opacity:.9;cursor:pointer;max-width:420px';
      badge.title = 'Stock y reparto de AmbarX → app (pulsa para opciones)';
      badge.onclick = menu;
      document.body.appendChild(badge);
    }
    badge.style.background = (!sesion && !window.__bfClave) ? '#e67e22' : (ultimoErr ? '#c0392b' : (ocupado ? '#1f3a5f' : '#2e7d32'));
    badge.textContent = 'AmbarX → app: ' + ((!sesion && !window.__bfClave) ? 'SIN SESIÓN (pulsa aquí)' : ocupado ? (fase || 'trabajando…') :
      ultimoErr ? 'ERROR · ' + ultimoErr : ultimo ? 'subido ' + ultimo.hora.slice(11, 16) + ' (' + ultimo.n + ' ' + (ultimo.que || 'art.') + ')' : 'esperando peticiones') + (ultimoStock ? ' · stock ' + ultimoStock.slice(11, 16) : '') + ' · v' + ((typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '?') + (errSesion && sesion ? ' · ' + errSesion : '');
  }
  function menu() {
    if (document.getElementById('bf-stock-menu')) return;
    const f = document.createElement('div'); f.id = 'bf-stock-menu';
    f.style.cssText = 'position:fixed;right:8px;bottom:40px;z-index:100000;background:#fff;color:#222;border:1px solid #999;border-radius:6px;padding:10px;font:13px Arial,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.3);width:260px';
    f.innerHTML = '<b>Stock de AmbarX → app de pedidos</b><br><br>' + (sesion
      ? '<div style="margin-bottom:8px">Sesión: ' + (sesion.email || '') + '</div><button id="bf-ya">Subir el stock ahora</button> <button id="bf-rep">Subir reparto de hoy</button><br><br><button id="bf-cat">Copiar clientes y artículos</button><br><br><button id="bf-out">Salir</button> <button id="bf-no">Cerrar</button>'
      : '<input id="bf-em" type="email" placeholder="email" style="width:100%;box-sizing:border-box;margin-bottom:6px"><input id="bf-pw" type="password" placeholder="contraseña" style="width:100%;box-sizing:border-box;margin-bottom:6px"><div id="bf-msg" style="color:#c0392b;min-height:16px"></div><button id="bf-ok">Entrar</button> <button id="bf-no">Cerrar</button>');
    document.body.appendChild(f);
    f.querySelector('#bf-no').onclick = () => f.remove();
    if (sesion) {
      f.querySelector('#bf-ya').onclick = () => { f.remove(); subirStock(null); };
      f.querySelector('#bf-cat').onclick = () => { f.remove(); subirCatalogo(null); };
      f.querySelector('#bf-rep').onclick = () => { f.remove(); ultimoAutoRep = Date.now(); subirReparto(null, null, false); };
      f.querySelector('#bf-out').onclick = () => { sesion = null; idToken = null; localStorage.removeItem(LS_AUTH); f.remove(); pintar(); };
    } else {
      f.querySelector('#bf-em').focus();
      f.querySelector('#bf-ok').onclick = async () => {
        const msg = f.querySelector('#bf-msg'); msg.textContent = 'Entrando…';
        try { await entrar(f.querySelector('#bf-em').value.trim(), f.querySelector('#bf-pw').value); f.remove(); vigilar(); }
        catch (e) { msg.textContent = /INVALID|PASSWORD|EMAIL/.test(e.message) ? 'Email o contraseña incorrectos' : 'Error: ' + e.message; }
        pintar();
      };
    }
  }
  pintar();
})();
