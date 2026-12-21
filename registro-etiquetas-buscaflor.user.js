// ==UserScript==
// @name         Buscaflor - Registro de cajas (etiquetas Querry -> Firebase)
// @namespace    buscaflor
// @version      0.5.0
// @description  Registra en Firebase cada caja impresa en la app de etiquetas (cliente, nº de caja, artículos y cantidades) y añade el botón «Borrar caja».
// @match        *://*/ImpresionEtiquetasRosasBuscaflor/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/diazjavierme-art/buscaflor-agente/main/registro-etiquetas-buscaflor.user.js
// @downloadURL  https://raw.githubusercontent.com/diazjavierme-art/buscaflor-agente/main/registro-etiquetas-buscaflor.user.js
// ==/UserScript==

(function () {
  'use strict';

  // ---------------- Configuración ----------------
  const DB = 'https://stock-buscaflor-default-rtdb.europe-west1.firebasedatabase.app';
  const RAIZ = 'buscaflor/etiquetas';          // documentos/, eventos/
  const PUESTO = 'almacen';                     // identifica el PC que imprime
  const API_KEY = 'AIzaSyD0UwaxdqoAgei-pqr1abceXVj5jTzYw2o'; // clave pública del proyecto Firebase (no es secreta)
  const LS_AUTH = 'bf_etiquetas_auth';           // sesión del puesto (solo el token de refresco, nunca la contraseña)
  const LS = 'bf_etiquetas_v1';                 // estado local (sobrevive a recargas)

  // ---------------- Utilidades ----------------
  const pad = n => String(n).padStart(2, '0');
  function fechaLocalISO(d = new Date()) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  function sanitizarClaveFirebase(s) { return String(s).replace(/[.#$\[\]\/]/g, '_').trim(); }
  function numES(s) { // "1.234,50" -> 1234.5
    if (s == null) return null;
    const n = parseFloat(String(s).replace(/\./g, '').replace(',', '.'));
    return isNaN(n) ? null : n;
  }
  const RE_CANT = /^-?[\d.]+,\d+$/;

  // ---------------- Motor (sin dependencias del DOM: testeable) ----------------
  function crearMotor({ leerCliente, enviar, ahora = () => new Date(), guardar = () => {}, estadoInicial = null }) {
    const S = estadoInicial || { docs: {}, docAbierto: null, ultimoDoc: null };
    const capMap = {};          // connectorId -> caption (botones, de la UIDL)
    let gridId = null;          // connector del DataCommunicator de la tabla principal
    let filas = [];             // filas actuales de la tabla principal
    let modo = null;            // 'repetir' | 'modificar' | 'cierre' | null
    let selCaja = null;         // caja seleccionada en el diálogo (Repetir / Modificar)
    let ultimoClick = null;     // texto del último botón pulsado en pantalla
    let ultimaImpresa = null;   // nº de la última caja registrada (para rellenar huecos)

    const fila = r => {
      const ks = Object.keys(r.d).map(Number).sort((a, b) => a - b).map(String);
      const [kc, kd, kq] = ks.slice(-3);
      return { codigo: String(r.d[kc]).trim(), descripcion: String(r.d[kd]).replace(/\s+/g, ' ').trim(), cantidad: numES(r.d[kq]), _k: r.k };
    };
    const esFilaPrincipal = r => {
      if (!r || !r.d || !r.cs) return false;
      const ks = Object.keys(r.d).map(Number);
      const max = String(Math.max(...ks));
      return ks.length >= 5 && r.cs[max] === 'align-right' && RE_CANT.test(r.d[max]);
    };

    function onClickTexto(t) { ultimoClick = (t || '').trim(); }

    function onRequest(body) {
      let q; try { q = JSON.parse(body); } catch (e) { return; }
      (q.rpc || []).forEach(r => {
        if (!/ButtonServerRpc$/.test(r[1]) || r[2] !== 'click') return;
        const cap = capMap[r[0]] || ultimoClick || '';
        if (/^Albar/i.test(cap)) cerrarDocumento('albaran');
        else if (/^Factura/i.test(cap)) cerrarDocumento('factura');
        else if (/^Cancelar/i.test(cap)) { modo = null; selCaja = null; }
        else if (/Reimprimir/i.test(cap)) modo = 'reimprimir';
      });
      ultimoClick = null;
    }

    function onResponse(text) {
      let arr; try { arr = JSON.parse(String(text).replace(/^for\(;;\);/, '')); } catch (e) { return; }
      if (!Array.isArray(arr)) arr = [arr];
      arr.forEach(j => {
        if (j && typeof j.uidl === 'string') { try { j = JSON.parse(j.uidl); } catch (e) { return; } }
        if (!j) return;
        const st = j.state || {};
        // 1) Captions de botones y diálogos
        Object.entries(st).forEach(([id, s]) => {
          if (s && typeof s.caption === 'string') capMap[id] = s.caption;
          if (s && typeof s.text === 'string') {
            if (s.text === 'Repetir caja') { modo = 'repetir'; selCaja = null; }
            else if (/^Selecci[oó]n de caja$/.test(s.text)) { modo = 'modificar'; selCaja = null; }
            else if (/^Cerrar documento$/.test(s.text)) modo = 'cierre';
          }
          if (s && typeof s.selectedItemCaption === 'string') {
            const m = s.selectedItemCaption.match(/Caja n[ºo°]\s*(\d+)/i);
            if (m) selCaja = +m[1];
          }
        });
        // 2) Impresión (se procesa ANTES de aplicar el reset de la tabla de esta misma respuesta)
        const ch = JSON.stringify(j.changes || []);
        if (/Trabajo enviado a la impresora/.test(ch)) {
          const ns = numerosImpresos(ch);
          if (ns.length) { const m0 = modo, s0 = selCaja; ns.forEach(n => { modo = m0; selCaja = s0; registrarImpresion(n); }); }
          else avisoImpresion(ch);
        }
        // 2b) «Caja nº N» en pantalla = la siguiente caja. Si salta, hubo impresiones que no se vieron.
        Object.values(st).forEach(s => {
          if (s && typeof s.text === 'string') { const mc = s.text.trim().match(/^Caja n[ºo°]\s*(\d+)$/i); if (mc) rellenarHueco(+mc[1]); }
        });
        // 3) Datos de la tabla principal
        (j.rpc || []).forEach(r => {
          if (!/DataCommunicatorClientRpc$/.test(r[1])) return;
          const [id, , metodo, args] = r;
          if (metodo === 'setData' || metodo === 'updateData') {
            const rows = metodo === 'setData' ? args[1] : args[0];
            if (!gridId && rows.some(esFilaPrincipal)) gridId = id;
            if (id !== gridId) return;
            if (metodo === 'setData') rows.forEach((row, i) => { filas[args[0] + i] = fila(row); });
            else rows.forEach(row => { const f = fila(row); const i = filas.findIndex(x => x && x._k === f._k); if (i >= 0) filas[i] = f; });
          } else if (metodo === 'reset' && id === gridId) {
            filas = filas.slice(0, args[0]);
          }
        });
      });
    }

    // Nº de caja(s) del mensaje de impresión: «caja nº 8», «cajas nº 8 a 10», «cajas 8, 9 y 10»
    function numerosImpresos(ch) {
      const ms = [...ch.matchAll(/"message":"([^"]*)"/g)].map(m => m[1]).filter(t => /caja/i.test(t));
      const txt = ms.find(t => /impresora/i.test(t)) || ms[0] || '';
      const r = txt.match(/cajas?\s*(?:n[ºo°.]*\s*)?(\d+(?:\s*(?:,|y|al|a|-|–)\s*\d+)*)/i);
      if (!r) return [];
      const out = [];
      r[1].split(/\s*(?:,|\by\b)\s*/).forEach(p => {
        const rg = p.match(/^(\d+)\s*(?:al|a|-|–)\s*(\d+)$/);
        if (rg) { const a = +rg[1], b = +rg[2]; if (b >= a && b - a < 50) for (let i = a; i <= b; i++) out.push(i); }
        else if (/^\d+$/.test(p.trim())) out.push(+p.trim());
      });
      return [...new Set(out)];
    }
    function avisoImpresion(ch) {
      const m = ch.match(/"message":"([^"]{0,200})/);
      enviar('POST', `${RAIZ}/eventos`, { t: fechaLocalISO(ahora()), tipo: 'impresion-sin-numero', doc: S.docAbierto || null, mensaje: m ? m[1] : ch.slice(0, 200) });
    }
    function rellenarHueco(sig) {
      const id = S.docAbierto, doc = id && S.docs[id];
      if (!doc) return;
      const cli = leerCliente();
      if (cli && cli.codigo !== doc.cliente.codigo) return;
      const nums = Object.keys(doc.cajas).map(Number);
      if (!nums.length) return;
      const max = Math.max(...nums);
      if (sig <= max + 1 || sig - max > 30) return;
      const t = fechaLocalISO(ahora());
      const nb = ultimaImpresa != null && doc.cajas[ultimaImpresa] ? ultimaImpresa : max, base = doc.cajas[nb];
      const patch = { actualizado: t };
      for (let n = max + 1; n < sig; n++) {
        const caja = { lineas: base && base.lineas ? base.lineas : null, origen: 'deducida', impresiones: 1, primera: t, ultima: t,
          aviso: `No se vio la impresión; contenido copiado de la caja ${nb} (seguramente «Repetir caja» con varias copias). Revisar.` };
        doc.cajas[n] = caja; patch[`cajas/${n}`] = caja;
        enviar('POST', `${RAIZ}/eventos`, { t, doc: id, caja: n, tipo: 'deducida', cliente: doc.cliente.codigo, lineas: caja.lineas });
      }
      doc.actualizado = t;
      guardar(S);
      enviar('PATCH', `${RAIZ}/documentos/${id}`, patch);
    }

    // «Borrar caja»: la caja se queda en el registro marcada como borrada, para que no cuente como servida
    // y para que, al cerrar, se quite del albarán/factura en AmbarX.
    function borrarCajas(ns, motivo, enQuerry) {
      const id = S.docAbierto, doc = id && S.docs[id];
      if (!doc) return { ok: false, msg: 'No hay documento abierto' };
      const t = fechaLocalISO(ahora());
      const patch = { actualizado: t }, hechas = [];
      ns.forEach(n => {
        const b = { t, motivo: motivo || 'El cliente no la quiere' };
        if (enQuerry && enQuerry.includes(n)) b.enQuerry = true;   // ya vaciada en la app de Querry: no hay que tocar AmbarX
        const previa = doc.cajas[n] || { lineas: null, origen: 'no registrada', impresiones: 1, primera: t, ultima: t, aviso: 'Caja borrada que no estaba registrada: revisar qué llevaba' };
        const caja = { ...previa, borrada: b };
        doc.cajas[n] = caja; patch[`cajas/${n}`] = caja; hechas.push(n);
        enviar('POST', `${RAIZ}/eventos`, { t, doc: id, caja: n, tipo: 'borrada', cliente: doc.cliente.codigo, lineas: caja.lineas, motivo: b.motivo });
      });
      doc.actualizado = t;
      guardar(S);
      enviar('PATCH', `${RAIZ}/documentos/${id}`, patch);
      return { ok: true, hechas };
    }
    function recuperarCaja(n) {
      const id = S.docAbierto, doc = id && S.docs[id];
      if (!doc || !doc.cajas[n] || !doc.cajas[n].borrada) return false;
      const t = fechaLocalISO(ahora());
      delete doc.cajas[n].borrada; doc.actualizado = t; guardar(S);
      enviar('PATCH', `${RAIZ}/documentos/${id}`, { actualizado: t, [`cajas/${n}/borrada`]: null });
      enviar('POST', `${RAIZ}/eventos`, { t, doc: id, caja: n, tipo: 'recuperada', cliente: doc.cliente.codigo });
      return true;
    }

    function nuevoDoc(cli) {
      const t = ahora();
      const id = sanitizarClaveFirebase(`${fechaLocalISO(t).replace(/[-:]/g, '').replace('T', '_')}_C${cli.codigo}`);
      S.docs[id] = { cliente: cli, abierto: fechaLocalISO(t), estado: 'abierto', cajas: {}, puesto: PUESTO };
      S.docAbierto = id;
      return id;
    }

    function registrarImpresion(n) {
      const t = fechaLocalISO(ahora());
      const cli = leerCliente() || { codigo: '?', nombre: '?' };
      let id = S.docAbierto;
      if (!id || !S.docs[id] || S.docs[id].cliente.codigo !== cli.codigo) id = nuevoDoc(cli);
      const doc = S.docs[id];
      const previa = doc.cajas[n];
      const lineas = filas.filter(Boolean).map(({ codigo, descripcion, cantidad }) => ({ codigo, descripcion, cantidad }));
      let caja, tipo;

      if (modo === 'repetir') {
        const origen = selCaja != null ? doc.cajas[selCaja] : null;
        tipo = 'repetida';
        caja = { lineas: origen ? origen.lineas : null, origen: `repetida de caja ${selCaja}`, impresiones: 1, primera: t, ultima: t };
        if (!origen) caja.aviso = 'Contenido de la caja origen desconocido (impresa antes de instalar el script o tras recargar)';
      } else if (lineas.length && modo !== 'reimprimir') {
        tipo = previa ? 'modificada' : 'nueva';
        caja = { lineas, origen: tipo, impresiones: (previa ? previa.impresiones : 0) + 1, primera: previa ? previa.primera : t, ultima: t };
      } else {
        tipo = 'reimpresion';
        caja = previa ? { ...previa, impresiones: previa.impresiones + 1, ultima: t }
                      : { lineas: null, origen: 'reimpresion', impresiones: 1, primera: t, ultima: t, aviso: 'Reimpresión de una caja no registrada' };
      }
      doc.cajas[n] = caja;
      doc.actualizado = t;
      modo = null; selCaja = null; ultimaImpresa = n;
      guardar(S);
      enviar('PATCH', `${RAIZ}/documentos/${id}`, { cliente: doc.cliente, abierto: doc.abierto, estado: doc.estado, puesto: PUESTO, actualizado: t, [`cajas/${n}`]: caja });
      enviar('POST', `${RAIZ}/eventos`, { t, doc: id, caja: n, tipo, cliente: cli.codigo, lineas: caja.lineas });
    }

    function cerrarDocumento(tipo) {
      const t = fechaLocalISO(ahora());
      modo = null;
      const id = S.docAbierto || S.ultimoDoc;
      if (!id || !S.docs[id]) { enviar('POST', `${RAIZ}/eventos`, { t, tipo: 'cierre-sin-cajas', cierre: tipo }); return; }
      const doc = S.docs[id];
      const yaCerrado = doc.estado !== 'abierto';
      doc.cierres = doc.cierres || {};
      doc.cierres[tipo] = t;
      if (!yaCerrado) doc.estado = tipo;
      const patch = { estado: doc.estado, [`cierres/${tipo}`]: t, actualizado: t };
      // Cajas borradas: Querry las mete igual en el albarán/factura; el robot las quita después en AmbarX.
      const quitar = {};
      Object.keys(doc.cajas).forEach(n => { const c = doc.cajas[n]; if (c && c.borrada && !c.borrada.enQuerry) (c.lineas || []).forEach(l => {
        const k = sanitizarClaveFirebase(l.codigo); const q = quitar[k] || (quitar[k] = { codigo: l.codigo, descripcion: l.descripcion, cantidad: 0, cajas: [] });
        q.cantidad += +l.cantidad || 0; if (!q.cajas.includes(+n)) q.cajas.push(+n); }); });
      const sinContenido = Object.keys(doc.cajas).filter(n => doc.cajas[n] && doc.cajas[n].borrada && !doc.cajas[n].borrada.enQuerry && !(doc.cajas[n].lineas || []).length).map(Number);
      if (!yaCerrado && (Object.keys(quitar).length || sinContenido.length))
        patch.correccion = { estado: 'pendiente', pedida: t, documento: tipo, quitar, ...(sinContenido.length ? { cajasSinContenido: sinContenido } : {}) };
      if (yaCerrado) patch.alerta = `Documento cerrado más de una vez (${Object.keys(doc.cierres).join(' + ')}): revisar duplicado en AmbarX`;
      S.ultimoDoc = id; S.docAbierto = null;
      guardar(S);
      enviar('PATCH', `${RAIZ}/documentos/${id}`, patch);
      if (patch.correccion) enviar('PUT', `${RAIZ}/correcciones/${id}`, t);   // el robot de AmbarX mira aquí
      enviar('POST', `${RAIZ}/eventos`, { t, doc: id, tipo: 'cierre', cierre: tipo, duplicado: yaCerrado });
    }

    return { onRequest, onResponse, onClickTexto, borrarCajas, recuperarCaja, estado: () => S, filas: () => filas };
  }

  // Exponer el motor para pruebas
  window.__bfCrearMotor = crearMotor;
  if (window.__bfNoInstalar) return;

  // ---------------- Instalación en la página ----------------
  let estado = null;
  try { estado = JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) {}
  // Limpia documentos de más de 7 días del estado local
  if (estado && estado.docs) {
    const lim = fechaLocalISO(new Date(Date.now() - 7 * 864e5));
    Object.keys(estado.docs).forEach(k => { if ((estado.docs[k].actualizado || estado.docs[k].abierto) < lim) delete estado.docs[k]; });
  }

  const fetchOrig = window.fetch.bind(window);
  let cola = []; try { cola = JSON.parse(localStorage.getItem(LS + '_cola') || '[]'); } catch (e) {}
  let ok = 0, err = 0, enviando = false;
  const guardarCola = () => { try { localStorage.setItem(LS + '_cola', JSON.stringify(cola)); } catch (e) {} };

  // ---------------- Sesión (Firebase Auth por REST) ----------------
  let sesion = null; try { sesion = JSON.parse(localStorage.getItem(LS_AUTH) || 'null'); } catch (e) {}
  let idToken = null, idExp = 0, errSesion = '';
  async function token() {
    if (!sesion || !sesion.rt) return null;
    if (idToken && Date.now() < idExp - 60000) return idToken;
    const r = await fetchOrig('https://securetoken.googleapis.com/v1/token?key=' + API_KEY, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(sesion.rt) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { errSesion = (j.error && j.error.message) || ('HTTP ' + r.status); if (r.status === 400) { sesion = null; localStorage.removeItem(LS_AUTH); } return null; }
    errSesion = ''; idToken = j.id_token; idExp = Date.now() + (+j.expires_in || 3600) * 1000;
    if (j.refresh_token && j.refresh_token !== sesion.rt) { sesion.rt = j.refresh_token; localStorage.setItem(LS_AUTH, JSON.stringify(sesion)); }
    return idToken;
  }
  async function entrar(email, pass) {
    const r = await fetchOrig('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + API_KEY, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pass, returnSecureToken: true }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
    sesion = { rt: j.refreshToken, email: j.email }; localStorage.setItem(LS_AUTH, JSON.stringify(sesion));
    idToken = j.idToken; idExp = Date.now() + (+j.expiresIn || 3600) * 1000; errSesion = '';
  }
  function formularioSesion() {
    if (document.getElementById('bf-login')) return;
    const f = document.createElement('div'); f.id = 'bf-login';
    f.style.cssText = 'position:fixed;left:8px;bottom:36px;z-index:100000;background:#fff;color:#222;border:1px solid #999;border-radius:6px;padding:10px;font:13px Arial,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.3);width:240px';
    f.innerHTML = '<b>Registro de cajas · iniciar sesión</b><br><br>' +
      '<input id="bf-em" type="email" placeholder="email" style="width:100%;box-sizing:border-box;margin-bottom:6px">' +
      '<input id="bf-pw" type="password" placeholder="contraseña" style="width:100%;box-sizing:border-box;margin-bottom:6px">' +
      '<div id="bf-msg" style="color:#c0392b;min-height:16px"></div>' +
      '<button id="bf-ok">Entrar</button> <button id="bf-no">Cerrar</button>' +
      (sesion ? ' <button id="bf-out" style="float:right">Salir</button>' : '');
    document.body.appendChild(f);
    const em = f.querySelector('#bf-em'); if (sesion) em.value = sesion.email || '';
    f.querySelector('#bf-no').onclick = () => f.remove();
    const out = f.querySelector('#bf-out'); if (out) out.onclick = () => { sesion = null; idToken = null; localStorage.removeItem(LS_AUTH); f.remove(); pintar(); };
    f.querySelector('#bf-ok').onclick = async () => {
      const msg = f.querySelector('#bf-msg'); msg.textContent = 'Entrando…';
      try { await entrar(em.value.trim(), f.querySelector('#bf-pw').value); f.remove(); vaciarCola(); }
      catch (e) { msg.textContent = /INVALID|PASSWORD|EMAIL/.test(e.message) ? 'Email o contraseña incorrectos' : 'Error: ' + e.message; }
      pintar();
    };
    (sesion ? f.querySelector('#bf-pw') : em).focus();
  }

  async function vaciarCola() {
    if (enviando) return; enviando = true;
    while (cola.length) {
      const w = cola[0];
      try {
        let tk = null; try { tk = await token(); } catch (e) { errSesion = String(e); }
        const r = await fetchOrig(`${DB}/${w.ruta}.json` + (tk ? '?auth=' + encodeURIComponent(tk) : ''), { method: w.metodo, body: JSON.stringify(w.datos), headers: { 'Content-Type': 'application/json' } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        cola.shift(); ok++; guardarCola();
      } catch (e) { err++; console.warn('[bf-etiquetas] envío fallido, se reintentará', e); break; }
    }
    enviando = false; pintar();
  }
  setInterval(vaciarCola, 30000);

  const motor = crearMotor({
    leerCliente: () => {
      const inp = [...document.querySelectorAll('input.v-textfield-readonly')];
      if (inp.length < 2 || inp[0].value === '') return null;
      return { codigo: inp[0].value.trim(), nombre: inp[1].value.trim() };
    },
    enviar: (metodo, ruta, datos) => { cola.push({ metodo, ruta, datos }); guardarCola(); vaciarCola(); },
    guardar: S => { try { localStorage.setItem(LS, JSON.stringify(S)); } catch (e) {} },
    estadoInicial: estado
  });

  // Interceptar las peticiones UIDL de Vaadin
  const oOpen = XMLHttpRequest.prototype.open, oSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__bfUrl = String(u); return oOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function (body) {
    const x = this;
    if (/\/UIDL\/|v-browserDetails|\?v-\d+/.test(x.__bfUrl || '') || (typeof body === 'string' && /v-browserDetails/.test(body))) {
      try { if (typeof body === 'string') motor.onRequest(body); } catch (e) { console.error('[bf-etiquetas]', e); }
      x.addEventListener('load', () => { try { motor.onResponse(x.responseText); pintar(); } catch (e) { console.error('[bf-etiquetas]', e); } });
    }
    return oSend.apply(this, arguments);
  };
  // Texto del botón pulsado (respaldo por si el caption no vino en la UIDL)
  document.addEventListener('mousedown', e => { const b = e.target.closest && e.target.closest('.v-button'); if (b) motor.onClickTexto(b.innerText); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter') { const b = document.activeElement && document.activeElement.closest && document.activeElement.closest('.v-button'); if (b) motor.onClickTexto(b.innerText); } }, true);

  // Indicador discreto
  let badge;
  function pintar() {
    if (!document.body) return;
    if (!badge) {
      badge = document.createElement('div');
      badge.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;font:12px/1.3 Arial,sans-serif;padding:4px 8px;border-radius:4px;color:#fff;opacity:.85;cursor:pointer';
      badge.title = 'Pulsa para iniciar o cerrar sesión';
      badge.onclick = formularioSesion;
      document.body.appendChild(badge);
    }
    const S = motor.estado();
    const doc = S.docAbierto && S.docs[S.docAbierto];
    const n = doc ? Object.values(doc.cajas).filter(c => c && !c.borrada).length : 0;
    const nb = doc ? Object.values(doc.cajas).filter(c => c && c.borrada).length : 0;
    badge.style.background = cola.length ? '#c0392b' : (sesion ? '#2e7d32' : '#e67e22');
    badge.textContent = `Registro cajas: ${doc ? n + ' caja(s) en doc. abierto' + (nb ? ` (+${nb} borrada${nb > 1 ? 's' : ''})` : '') : 'sin documento abierto'} · ${cola.length ? cola.length + ' pendiente(s) de enviar' : 'Firebase OK'}` +
      (sesion ? '' : ' · SIN SESIÓN (pulsa aquí)') + (errSesion ? ' · ' + errSesion : '');
  }
  // Vacía la caja n en la app de Querry: «Modificar caja» › elegir la caja › papelera de cada artículo › Aceptar.
  // Querry guarda cada borrado al momento y no imprime nada.
  const esperaMs = ms => new Promise(r => setTimeout(r, ms));
  async function hasta(fn, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = null; try { v = fn(); } catch (e) {} if (v) return v; await esperaMs(200); } return null; }
  const pulsar = el => ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(t => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0, view: window })));
  const ventana = re => [...document.querySelectorAll('.v-window')].find(w => re.test(w.innerText || ''));
  const botonEn = (raiz, re) => [...raiz.querySelectorAll('.v-button')].find(b => re.test((b.innerText || '').trim()));
  const filasTabla = () => [...document.querySelectorAll('.v-grid-body .v-grid-row')].filter(r => r.offsetParent !== null && r.querySelectorAll('td').length > 3);
  // 21-12: Querry no deja guardar una caja vacía («No puede crear una nueva caja si la etiqueta está vacía»)
  // ni cerrar el documento con ella. Lo que sí acepta: dejar las líneas con 0 unidades y guardar la caja
  // con «Nueva caja» (reimprime su etiqueta, que se tira). El albarán sale con esas líneas a 0 (probado: A-12459).
  const VACIAR_EN_QUERRY = true;
  async function vaciarCajaQuerry(n) {
    if (document.querySelector('.v-window')) throw new Error('Hay una ventana abierta en la app: ciérrala y vuelve a probar');
    if (filasTabla().length) throw new Error('La caja que estás preparando tiene artículos: imprímela («Nueva caja») o quítalos antes de borrar otra caja');
    const bm = [...document.querySelectorAll('.v-button')].find(b => /Modificar caja/i.test(b.innerText || '') && !b.closest('#bf-borrar-zona'));
    if (!bm) throw new Error('No encuentro «Modificar caja»');
    bm.click();
    const w = await hasta(() => ventana(/Selecci[oó]n de caja/i));
    if (!w) { const t = (document.body.innerText.match(/Debe crear[^\n]*/) || [''])[0]; throw new Error(t || 'No se abre «Selección de caja»'); }
    const fs = w.querySelector('.v-filterselect-button'); pulsar(fs);
    let it = null;
    for (let pag = 0; pag < 20 && !it; pag++) {
      const pop = await hasta(() => document.querySelector('.v-filterselect-suggestpopup'));
      if (!pop) throw new Error('No se abre la lista de cajas');
      const sp = [...pop.querySelectorAll('span')].find(s => new RegExp('^Caja n[ºo°]\\s*' + n + '$').test(s.textContent.trim()));
      if (sp) { it = sp.closest('td') || sp.parentElement; break; }
      const sig = [...pop.querySelectorAll('span')].find(s => s.textContent.trim() === 'Next');
      const st = (pop.querySelector('.v-filterselect-status') || {}).textContent || '';
      const m = st.match(/-(\d+)\/(\d+)/); if (!sig || (m && +m[1] >= +m[2])) break;
      pulsar(sig.parentElement || sig); await esperaMs(600);
    }
    if (!it) { const c = botonEn(w, /Cancelar/); if (c) c.click(); throw new Error('La caja ' + n + ' no está en este documento'); }
    pulsar(it); await esperaMs(400);
    botonEn(w, /^Aceptar$/).click();
    if (!await hasta(() => !ventana(/Selecci[oó]n de caja/i) && new RegExp('Caja n[ºo°]\\s*' + n + '\\b').test(document.body.innerText))) throw new Error('No se abre la caja ' + n);
    await esperaMs(800);
    const filas = filasTabla();
    if (!filas.length) throw new Error('La caja ' + n + ' ya está vacía en la app');
    for (let i = 0; i < filas.length; i++) {
      const f = filasTabla()[i]; if (!f) throw new Error('Falta una línea de la caja');
      const lapiz = f.querySelectorAll('td')[0].querySelector('.v-button');
      if (!lapiz) throw new Error('No encuentro el lápiz de la línea');
      lapiz.click();
      const we = await hasta(() => [...document.querySelectorAll('.v-window')].find(x => [...x.querySelectorAll('input.v-textfield')].some(inp => !inp.readOnly)));
      if (!we) throw new Error('No se abre la línea para cambiar la cantidad');
      const inp = [...we.querySelectorAll('input.v-textfield')].filter(x => !x.readOnly).pop();
      inp.focus(); inp.value = '0';
      inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); inp.blur();
      await esperaMs(400);
      botonEn(we, /^Aceptar$/).click();
      if (!await hasta(() => !document.body.contains(we) || we.offsetParent === null)) throw new Error('No se acepta la cantidad 0');
      await esperaMs(400);
    }
    const quedan = filasTabla().filter(f => !/(^|\D)0,00\s*$/.test((f.innerText || '').trim()));
    if (quedan.length) throw new Error('Alguna línea no se ha quedado a 0');
    // Guardar la caja: «Nueva caja» (reimprime la etiqueta de esa caja con 0) y vuelve a la caja nueva
    const bn = [...document.querySelectorAll('.v-button')].find(b => /Nueva caja/i.test(b.innerText || '') && !b.closest('#bf-borrar-zona'));
    if (!bn) throw new Error('No encuentro «Nueva caja» para guardar la caja ' + n);
    bn.click();
    if (!await hasta(() => !filasTabla().length && !new RegExp('Caja n[ºo°]\\s*' + n + '\\b').test((document.body.innerText.match(/Caja n[ºo°]\s*\d+/) || [''])[0]), 10000))
      throw new Error('La caja ' + n + ' quedó a 0 pero no se ha guardado: pulsa «Nueva caja»');
    await esperaMs(500);
    return true;
  }

  // ---------------- Botón «Borrar caja» (al lado de «Repetir caja») ----------------
  // La app de Querry no deja borrar cajas. El botón va encima de la mitad derecha de «Repetir caja»
  // y se recoloca solo si la ventana cambia de tamaño.
  // Mismo formato que los botones de Querry (copia de «Repetir caja») y con hueco entre los dos (Javier, 21-12).
  let zona = null, btnBorrar = null;
  function botonRepetir() {
    return [...document.querySelectorAll('.v-button')].find(b => /Repetir caja/i.test(b.innerText || '') && b.getBoundingClientRect().width > 0);
  }
  function fondoDe(el) {
    for (let e = el.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) return c; }
    return '#fff';
  }
  function colocarBoton() {
    if (!document.body) return;
    const rep = botonRepetir();
    if (!rep || document.querySelector('.v-window')) { if (zona) zona.style.display = 'none'; return; }
    if (!zona) {
      zona = document.createElement('div'); zona.id = 'bf-borrar-zona';
      zona.style.cssText = 'position:fixed;z-index:99998;box-sizing:border-box';
      btnBorrar = rep.cloneNode(true);
      btnBorrar.removeAttribute('id'); btnBorrar.id = 'bf-borrar';
      btnBorrar.classList.remove('v-pressed', 'v-focus', 'v-disabled');
      const cap = btnBorrar.querySelector('.v-button-caption'); if (cap) cap.textContent = 'Borrar caja'; else btnBorrar.textContent = 'Borrar caja';
      const ico = btnBorrar.querySelector('.v-icon'); if (ico) ico.textContent = '\ue80b';   // papelera de Vaadin-Icons, como la de la tabla
      btnBorrar.title = 'Quitar cajas que el cliente ya no quiere (no saldrán en el albarán/factura)';
      btnBorrar.style.cssText = 'position:absolute;top:0;right:0;bottom:0;margin:0;box-sizing:border-box;cursor:pointer';
      btnBorrar.addEventListener('mousedown', e => e.stopPropagation(), true);
      btnBorrar.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); panelBorrar(); }, true);
      zona.appendChild(btnBorrar);
      (rep.closest('.v-app') || document.body).appendChild(zona);   // dentro de la app para que coja el estilo de Querry
    }
    const r0 = rep.getBoundingClientRect(), hueco = 12, mitad = Math.round((r0.width - hueco) / 2);
    const wrap = rep.querySelector('.v-button-wrap') || rep;   // el texto «Repetir caja» se centra en su mitad
    const pr = (r0.width - mitad) + 'px';
    if (wrap.style.paddingRight !== pr) { wrap.style.boxSizing = 'border-box'; wrap.style.paddingRight = pr; }
    const r = rep.getBoundingClientRect(), cs = getComputedStyle(rep);
    Object.assign(zona.style, { display: 'block', left: (r.left + mitad) + 'px', top: r.top + 'px', width: (r.width - mitad) + 'px', height: r.height + 'px',
      background: fondoDe(rep), borderLeft: cs.borderRightWidth + ' ' + cs.borderRightStyle + ' ' + cs.borderRightColor });
    btnBorrar.style.width = mitad + 'px'; btnBorrar.style.height = r.height + 'px';
  }
  setInterval(colocarBoton, 700);
  window.addEventListener('resize', colocarBoton);

  function panelBorrar() {
    const viejo = document.getElementById('bf-panel-borrar'); if (viejo) viejo.remove();
    const S = motor.estado(), doc = S.docAbierto && S.docs[S.docAbierto];
    const cli = (doc && doc.cliente) || {};
    const p = document.createElement('div'); p.id = 'bf-panel-borrar';
    p.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:100001;background:#fff;color:#222;border:1px solid #888;border-radius:8px;' +
      'padding:16px;font:15px Arial,sans-serif;box-shadow:0 4px 20px rgba(0,0,0,.35);width:520px;max-height:80vh;overflow:auto';
    const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const filas = doc ? Object.keys(doc.cajas).map(Number).sort((a, b) => a - b).map(n => {
      const c = doc.cajas[n] || {}, cont = (c.lineas || []).map(l => `${String(l.cantidad).replace('.', ',')} ${esc(l.descripcion)}`).join(', ') || '<i>contenido desconocido</i>';
      return c.borrada
        ? `<div style="padding:6px 0;border-bottom:1px solid #eee;color:#999"><s>C-${n} · ${cont}</s> · borrada <button data-rec="${n}" style="float:right">Recuperar</button></div>`
        : `<label style="display:block;padding:6px 0;border-bottom:1px solid #eee;cursor:pointer"><input type="checkbox" data-n="${n}" style="transform:scale(1.3);margin-right:8px"> <b>C-${n}</b> · ${cont}</label>`;
    }).join('') : '';
    p.innerHTML = doc
      ? `<b style="font-size:17px">Borrar cajas · ${esc(cli.nombre)}</b><div style="color:#666;margin:4px 0 10px">Marca las cajas que el cliente ya no quiere. Se ponen a 0 unidades en la app y saldrá otra vez su etiqueta: tírala. En el albarán y la factura saldrán a 0.</div>` +
        filas +
        '<div style="margin-top:10px">Otra caja que no esté en la lista (nº): <input id="bf-otras" placeholder="ej. 9, 10" style="width:120px"></div>' +
        '<div style="margin-top:8px">Motivo: <input id="bf-motivo" value="El cliente no la quiere" style="width:300px"></div>' +
        '<div id="bf-bmsg" style="color:#c0392b;min-height:18px;margin-top:8px"></div>' +
        '<div style="text-align:right"><button id="bf-bno" style="font-size:15px;padding:6px 14px">Cancelar</button> <button id="bf-bsi" style="font-size:15px;padding:6px 14px;background:#c0392b;color:#fff;border:0;border-radius:4px">Borrar</button></div>'
      : '<b>No hay documento abierto</b><div style="margin:8px 0 12px;color:#666">Imprime alguna caja del cliente primero.</div><div style="text-align:right"><button id="bf-bno">Cerrar</button></div>';
    document.body.appendChild(p);
    p.querySelector('#bf-bno').onclick = () => p.remove();
    p.querySelectorAll('[data-rec]').forEach(b => b.onclick = () => { motor.recuperarCaja(+b.dataset.rec); pintar(); panelBorrar(); });
    const si = p.querySelector('#bf-bsi'); if (!si) return;
    si.onclick = async () => {
      const ns = [...p.querySelectorAll('input[data-n]:checked')].map(i => +i.dataset.n);
      (p.querySelector('#bf-otras').value.match(/\d+/g) || []).forEach(x => { if (!ns.includes(+x)) ns.push(+x); });
      if (!ns.length) { p.querySelector('#bf-bmsg').textContent = 'Marca al menos una caja'; return; }
      ns.sort((a, b) => a - b);
      const motivo = p.querySelector('#bf-motivo').value.trim();
      p.style.display = 'none';
      const ok = [], mal = [];
      if (VACIAR_EN_QUERRY) for (const n of ns) { try { await vaciarCajaQuerry(n); ok.push(n); } catch (e) { mal.push('C-' + n + ': ' + e.message); } }
      const r = motor.borrarCajas(ns, motivo, ok);
      p.style.display = '';
      if (!r.ok) { p.querySelector('#bf-bmsg').textContent = r.msg; return; }
      pintar();
      p.innerHTML = (ok.length ? `<b>Borradas en la app: ${ok.map(n => 'C-' + n).join(', ')}</b><div style="margin:8px 0;color:#444">Se han puesto a 0 unidades: tira la etiqueta que acaba de salir de cada una. Ya puedes seguir o cerrar el documento.</div>` : '') +
        (!VACIAR_EN_QUERRY ? `<b>Apuntadas como borradas: ${ns.map(n => 'C-' + n).join(', ')}</b><div style="margin:8px 0;color:#444">Cierra el documento como siempre. El robot quitará esas cajas del albarán o la factura en AmbarX en unos minutos; lo verás en el Resumen.</div>` : '') +
        (mal.length ? `<div style="margin:8px 0;color:#c0392b"><b>No se han podido vaciar en la app:</b><br>${mal.map(esc).join('<br>')}<br>Quedan apuntadas como borradas: al cerrar, el robot las quitará del albarán/factura en AmbarX.</div>` : '') +
        '<div style="text-align:right"><button id="bf-bno">Vale</button></div>';
      p.querySelector('#bf-bno').onclick = () => p.remove();
    };
  }

  document.addEventListener('DOMContentLoaded', () => { pintar(); vaciarCola(); colocarBoton(); });
})();
