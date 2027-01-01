// Buscaflor - Robot de AmbarX
// Abre AmbarX en un Chrome invisible con su propio perfil y le carga el script de siempre
// (stock-ambarx-buscaflor.user.js, descargado de GitHub). Si AmbarX cierra la sesión, vuelve a entrar
// con el usuario del robot (config.json). Si Chrome se cuelga, lo reinicia. No necesita que nadie abra Chrome.
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const DIR = __dirname;
const CFG = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
const VISIBLE = process.argv.includes('--visible') || CFG.visible === true;
const URL_AMBARX = (CFG.ambarxUrl || 'http://localhost:9070/AmbarX/').replace(/\/?$/, '/');
const URL_SCRIPT = 'https://raw.githubusercontent.com/diazjavierme-art/buscaflor-agente/main/stock-ambarx-buscaflor.user.js';
const URL_PDFLIB = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';
const PERFIL = CFG.perfil || path.join(DIR, 'perfil');
const LOG = path.join(DIR, 'robot.log');
const espera = ms => new Promise(r => setTimeout(r, ms));

function log(...a) {
  const l = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' ' + a.join(' ');
  console.log(l);
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 5e6) fs.renameSync(LOG, LOG + '.1');
    fs.appendFileSync(LOG, l + '\r\n');
  } catch (e) {}
}

let codigo = '', version = '';
async function bajarScript() {
  try {
    const [s, p] = await Promise.all([fetch(URL_SCRIPT + '?t=' + Date.now()).then(r => { if (!r.ok) throw new Error('script HTTP ' + r.status); return r.text(); }),
                                      fetch(URL_PDFLIB).then(r => { if (!r.ok) throw new Error('pdf-lib HTTP ' + r.status); return r.text(); })]);
    const v = (s.match(/@version\s+([\d.]+)/) || [])[1] || '?';
    const envuelto = p + '\n;(function(){ var arrancar = function(){ if (window.__bfRobot) return; window.__bfRobot = 1;\n' + s +
      '\n}; if (document.readyState === "complete" || document.readyState === "interactive") setTimeout(arrancar, 1500); else document.addEventListener("DOMContentLoaded", function(){ setTimeout(arrancar, 1500); }); })();';
    try { fs.writeFileSync(path.join(DIR, 'script-cache.js'), envuelto); } catch (e) {}
    const cambio = v !== version; codigo = envuelto; version = v; return cambio;
  } catch (e) {
    log('No se pudo descargar el script:', e.message);
    if (!codigo && fs.existsSync(path.join(DIR, 'script-cache.js'))) { codigo = fs.readFileSync(path.join(DIR, 'script-cache.js'), 'utf8'); version = 'cache'; }
    return false;
  }
}

async function entrarSiHaceFalta(page) {
  const enLogin = await page.evaluate(() => {
    const hondo = (raiz, sel) => { const out = []; const w = n => { if (!n || !n.querySelectorAll) return; n.querySelectorAll(sel).forEach(e => out.push(e)); n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) w(e.shadowRoot); }); }; w(raiz); return out; };
    return /\/login/i.test(location.pathname) || hondo(document, 'vaadin-login-form, vaadin-login-overlay').length > 0;
  }).catch(() => false);
  if (!enLogin) return false;
  if (!CFG.usuario || !CFG.clave) { log('AmbarX pide iniciar sesión y no hay usuario en config.json'); return true; }
  log('AmbarX pide iniciar sesión: entrando con el usuario del robot');
  const ok = await page.evaluate((u, c) => {
    const hondo = (raiz, sel) => { const out = []; const w = n => { if (!n || !n.querySelectorAll) return; n.querySelectorAll(sel).forEach(e => out.push(e)); n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) w(e.shadowRoot); }); }; w(raiz); return out; };
    const vis = e => e && e.getBoundingClientRect().width > 0;
    const us = hondo(document, 'vaadin-text-field[name="username"], input[name="username"], input[autocomplete="username"]')[0]
      || hondo(document, 'vaadin-text-field, vaadin-email-field').find(f => vis(f) && /usuario|correo|user/i.test(f.label || f.getAttribute('aria-label') || ''))
      || hondo(document, 'input[type="text"], input[type="email"]').find(vis);
    const pw = hondo(document, 'vaadin-password-field, input[name="password"], input[type="password"]').find(vis);
    if (!us || !pw) return false;
    for (const [el, v] of [[us, u], [pw, c]]) { el.focus && el.focus(); el.value = v; const inp = el.inputElement || (el.querySelector && el.querySelector('input')); if (inp && inp !== el) { inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); } el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
    const btn = hondo(document, 'vaadin-button[theme~="submit"], vaadin-button[part="submit"], button[type="submit"]')[0]
      || hondo(document, 'vaadin-button, button').find(b => /iniciar sesi[oó]n|entrar|acceder/i.test((b.textContent || '').trim()));
    const form = hondo(document, 'vaadin-login-form')[0];
    setTimeout(() => { if (btn) btn.click(); else if (form && form.submit) form.submit(); }, 500);
    return true;
  }, CFG.usuario, CFG.clave).catch(() => false);
  if (!ok) { log('No encuentro los campos de usuario y contraseña de AmbarX'); return true; }
  await espera(6000);
  return true;
}


// Pantalla de elegir empresa tras iniciar sesión: busca el texto BUSCAFLOR en cualquier elemento visible y lo pulsa con el ratón
async function buscarEmpresa(page) {
  return page.evaluate((emp) => {
    const re = new RegExp(emp, 'i');
    const htmlTodo = []; const w0 = n => { if (!n || !n.querySelectorAll) return; n.querySelectorAll('input').forEach(e => htmlTodo.push(e)); n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) w0(e.shadowRoot); }); }; w0(document);
    const enElegir = htmlTodo.some(i => /buscar empresa/i.test(i.placeholder || '') && i.getBoundingClientRect().width > 0);
    if (!enElegir) return null;
    const todos = []; const w = n => { if (!n || !n.querySelectorAll) return; n.querySelectorAll('*').forEach(e => { todos.push(e); if (e.shadowRoot) w(e.shadowRoot); }); }; w(document);
    let mejor = null, area = 1e12;
    for (const e of todos) {
      if (/^(SCRIPT|STYLE|HTML|BODY|TITLE)$/.test(e.tagName)) continue;
      const t = e.textContent || ''; if (!re.test(t) || t.length > 200) continue;
      const r = e.getBoundingClientRect(); if (r.width < 5 || r.height < 5) continue;
      const a = r.width * r.height; if (a < area) { area = a; mejor = { x: r.x + r.width / 2, y: r.y + r.height / 2, izq: r.x, tag: e.tagName, texto: t.trim().slice(0, 60) }; }
    }
    if (!mejor && re.test(document.body ? document.body.innerText : '')) return { invisible: true };
    return mejor;
  }, CFG.empresa || 'BUSCAFLOR').catch(e => ({ error: e.message }));
}
async function elegirEmpresaSiHaceFalta(page, esperar) {
  let pos = null;
  for (let i = 0; i < (esperar ? 10 : 1); i++) { pos = await buscarEmpresa(page); if (pos && pos.x) break; if (esperar) await espera(1500); }
  if (!pos) return false;
  if (!pos.x) { log('Elegir empresa: no puedo pulsarla', JSON.stringify(pos)); return false; }
  log('Pantalla de elegir empresa: pulsando «' + pos.texto + '» (' + pos.tag + ')');
  await page.mouse.click(pos.x, pos.y); await espera(2500);
  let p2 = await buscarEmpresa(page);
  if (p2 && p2.x) { await page.mouse.click(p2.x, p2.y, { clickCount: 2 }); await espera(2500); p2 = await buscarEmpresa(page); }
  if (p2 && p2.x) { await page.mouse.click(Math.max(5, p2.izq - 40), p2.y); await espera(2500); p2 = await buscarEmpresa(page); }
  if (p2 && p2.x) { await page.keyboard.press('Enter').catch(() => {}); await espera(3000); p2 = await buscarEmpresa(page); }
  log(p2 && p2.x ? 'La empresa sigue sin elegirse' : 'Empresa elegida');
  return true;
}

// ---------------- Verdnatura: albaranes confirmados a la app (buscaflor/verdnatura) ----------------
// A las 15:00 y a las 21:00 (y cuando se pida desde la app en buscaflor/peticiones/verdnatura) lee en shop.verdnatura.es
// la lista de «Pedidos confirmados» y guarda en Firebase cada ticket nuevo con sus líneas. La sesión de
// Verdnatura la inicia Javier una vez en el Chrome del robot (configurar.cmd); el robot nunca escribe contraseñas.
const DB = 'https://stock-buscaflor-default-rtdb.europe-west1.firebasedatabase.app';
const VN_DESDE = '2026-11-25'; // los tickets con entrega anterior ya se grabaron a mano
const MESES = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
const fechaEs = t => { const m = /(\d{1,2}) de ([a-záéíóú]+) de (\d{4})/i.exec(t || ''); return m && MESES[m[2].toLowerCase()] ? m[3] + '-' + String(MESES[m[2].toLowerCase()]).padStart(2, '0') + '-' + m[1].padStart(2, '0') : null; };
const num = t => { const v = parseFloat(String(t || '').replace(/[^\d.,-]/g, '').replace(',', '.')); return isNaN(v) ? null : v; };
// Desde el 25-11-2026 Firebase solo responde con clave. La clave va en clave-firebase.txt, en esta carpeta
// (la pega Javier desde su documento privado; no se sube a GitHub).
function claveFb() { try { return fs.readFileSync(path.join(__dirname, 'clave-firebase.txt'), 'utf8').trim(); } catch (e) { return ''; } }
async function fb(metodo, ruta, datos) {
  const k = claveFb();
  if (!k) log('Firebase: falta clave-firebase.txt en la carpeta del robot');
  const r = await fetch(DB + '/' + ruta + '.json' + (k ? '?auth=' + encodeURIComponent(k) : ''), { signal: AbortSignal.timeout(30000), method: metodo, headers: { 'Content-Type': 'application/json' }, body: datos === undefined ? undefined : JSON.stringify(datos) });
  if (!r.ok) throw new Error('Firebase ' + r.status);
  return r.json();
}
// Espejos en vivo (18-12-2026, consumo de Firebase): en vez de bajar cada 30 s nodos con PDF en base64 (cobros/pdf,
// cobros/envios, importacionesPendientes), se abre una conexión en vivo (streaming REST): Firebase manda los datos una vez
// y luego solo los cambios. Si la conexión no está lista, se lee como antes.
const ESPEJOS = {};
function ponerEn(raiz, ruta, val) {
  const partes = String(ruta || '').split('/').filter(Boolean);
  if (!partes.length) return val === undefined ? null : val;
  const base = raiz && typeof raiz === 'object' ? raiz : {};
  const p = partes[0], nuevo = ponerEn(base[p], partes.slice(1).join('/'), val);
  if (nuevo === null || nuevo === undefined) delete base[p]; else base[p] = nuevo;
  return Object.keys(base).length ? base : null;
}
function espejo(ruta) {
  if (ESPEJOS[ruta]) return ESPEJOS[ruta];
  const e = ESPEJOS[ruta] = { listo: false, datos: null };
  (async () => {
    for (;;) {
      try {
        const k = claveFb();
        const r = await fetch(DB + '/' + ruta + '.json' + (k ? '?auth=' + encodeURIComponent(k) : ''), { headers: { Accept: 'text/event-stream' } });
        if (!r.ok || !r.body) throw new Error('Firebase ' + r.status);
        const dec = new TextDecoder(); let buf = '', ultimo = Date.now();
        const vigia = setInterval(() => { if (Date.now() - ultimo > 120000) { r.body.cancel().catch(() => {}); } }, 30000);   // Firebase manda keep-alive cada 30 s
        try {
          for await (const trozo of r.body) {
            ultimo = Date.now(); buf += dec.decode(trozo, { stream: true });
            let i;
            while ((i = buf.indexOf('\n\n')) >= 0) {
              const bloque = buf.slice(0, i); buf = buf.slice(i + 2);
              const ev = (/^event: *(.*)$/m.exec(bloque) || [])[1], dat = (/^data: *(.*)$/m.exec(bloque) || [])[1];
              if (ev === 'cancel' || ev === 'auth_revoked') throw new Error('Firebase: ' + ev);
              if (ev !== 'put' && ev !== 'patch') continue;
              let m; try { m = JSON.parse(dat); } catch (x) { continue; }
              if (!m || typeof m.path !== 'string') continue;
              if (ev === 'patch') Object.keys(m.data || {}).forEach(c => { e.datos = ponerEn(e.datos, m.path + '/' + c, m.data[c]); });
              else { e.datos = ponerEn(e.datos, m.path, m.data); if (m.path === '/') e.listo = true; }
            }
          }
        } finally { clearInterval(vigia); }
      } catch (err) { log('Espejo ' + ruta + ':', err.message); }
      e.listo = false;
      await espera(30000);
    }
  })();
  return e;
}
async function fbVivo(ruta) {
  const e = espejo(ruta);
  for (let i = 0; i < 20 && !e.listo; i++) await espera(500);
  if (e.listo) return e.datos == null ? null : JSON.parse(JSON.stringify(e.datos));
  return fb('GET', ruta);
}
const ahoraLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19); };
let vnUltimoDia = '', vnOcupado = false;
async function leerVerdnatura(browser, motivo) {
  if (vnOcupado) return; vnOcupado = true;
  const page = await browser.newPage();
  try {
    log('Verdnatura: leyendo pedidos confirmados (' + motivo + ')');
    await page.goto('https://shop.verdnatura.es/#/ecomerce/orders', { waitUntil: 'networkidle2', timeout: 90000 });
    let lista = [];
    for (let i = 0; i < 20 && !lista.length; i++) {
      await espera(1500);
      if (/login|acceder|iniciar sesi/i.test(page.url()) && !/ecomerce/.test(page.url())) break;
      lista = await page.evaluate(() => [...document.querySelectorAll('a[href*="ecomerce/ticket/"]')].map(a => ({ n: (a.getAttribute('href').match(/ticket\/(\d+)/) || [])[1], t: a.innerText })).filter(x => x.n));
    }
    if (!lista.length) {
      const sinSesion = await page.evaluate(() => /contraseña|iniciar sesión|recuérdame/i.test(document.body ? document.body.innerText : '')).catch(() => false);
      log(sinSesion ? 'Verdnatura: pide iniciar sesión (hay que entrar con configurar.cmd)' : 'Verdnatura: no veo la lista de pedidos');
      await fb('PATCH', 'buscaflor/verdnatura/estado', { leido: ahoraLocal(), error: sinSesion ? 'sinSesion' : 'sinLista' });
      return;
    }
    const ya = (await fb('GET', 'buscaflor/verdnatura/tickets', undefined).catch(() => null)) || {};
    let nuevos = 0;
    for (const it of lista) {
      if (ya[it.n]) continue;
      const entregaLista = fechaEs(it.t);
      if (!entregaLista || entregaLista < VN_DESDE) continue;
      await page.goto('about:blank').catch(() => {});
      await page.goto('https://shop.verdnatura.es/#/ecomerce/ticket/' + it.n, { waitUntil: 'networkidle2', timeout: 90000 });
      let d = null;
      for (let i = 0; i < 15; i++) {
        await espera(1000);
        d = await page.evaluate(() => {
          const m = document.querySelector('main'); if (!m) return null;
          const txt = m.innerText;
          const filas = [...m.querySelectorAll('[data-cy="basketItemRow"]')].map(r => {
            const lab = [...r.querySelectorAll('.q-item__label')];
            const img = r.querySelector('img'); const id = img ? ((img.getAttribute('src') || '').match(/\/(\d+)(?:\?|$)/) || [])[1] : null;
            const cxp = (r.querySelector('.flex.justify-between > div') || {}).innerText || '';
            const imp = (r.querySelector('.flex.justify-between span') || {}).innerText || '';
            return { id, nombre: (lab[0] || {}).innerText || '', detalle: (lab[1] || {}).innerText || '', cxp, imp };
          });
          return { txt, filas };
        }).catch(() => null);
        if (d && d.filas.length && d.txt.includes('#' + it.n)) break;
        d = null;
      }
      if (!d || !d.filas.length) { log('Verdnatura: ticket ' + it.n + ' sin líneas, se reintenta en la próxima lectura'); continue; }
      const lineas = d.filas.map(f => { const m = /([\d.,]+)\s*x\s*([\d.,]+)/.exec(f.cxp) || []; return { idVerdnatura: f.id || '', nombre: f.nombre.trim(), detalle: f.detalle.trim(), cantidad: num(m[1]), precio: num(m[2]), importe: num(f.imp) }; });
      const tot = /Total\s+([\d.,-]+)\s*€/.exec(d.txt), totIva = /Total \+ IVA\s+([\d.,-]+)\s*€/.exec(d.txt);
      const ticket = { numero: it.n, entrega: fechaEs(d.txt) || entregaLista, abono: /abono/i.test(it.t), abonoDe: ((/Abono del:\s*(\d+)/i.exec(it.t) || [])[1]) || '', total: tot ? num(tot[1]) : null, totalIva: totIva ? num(totIva[1]) : null, lineas, leido: ahoraLocal(), estado: 'pendiente' };
      await fb('PUT', 'buscaflor/verdnatura/tickets/' + it.n, ticket);
      nuevos++; log('Verdnatura: ticket ' + it.n + ' (entrega ' + ticket.entrega + ', ' + lineas.length + ' líneas, ' + ticket.total + ' €) guardado');
    }
    await fb('PATCH', 'buscaflor/verdnatura/estado', { leido: ahoraLocal(), error: null, nuevos });
    log('Verdnatura: ' + nuevos + ' ticket(s) nuevo(s)');
  } catch (e) { log('Verdnatura: error', e.message); }
  finally { vnOcupado = false; await page.close().catch(() => {}); }
}

// ---------------- Verdnatura: grabar en AmbarX los tickets leídos (AC serie E, plantilla Excel) ----------------
const zlib = require('zlib');
const CRC_T = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (const x of b) c = CRC_T[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(archivos) { // [{nombre, datos(Buffer)}] -> Buffer
  const partes = [], central = []; let off = 0;
  for (const f of archivos) {
    const nom = Buffer.from(f.nombre), comp = zlib.deflateRawSync(f.datos), crc = crc32(f.datos);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(8, 8); h.writeUInt32LE(0, 10);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(f.datos.length, 22); h.writeUInt16LE(nom.length, 26); h.writeUInt16LE(0, 28);
    partes.push(h, nom, comp);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(0, 12);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(f.datos.length, 24); c.writeUInt16LE(nom.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, nom); off += 30 + nom.length + comp.length;
  }
  const cd = Buffer.concat(central), fin = Buffer.alloc(22); fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(archivos.length, 8); fin.writeUInt16LE(archivos.length, 10);
  fin.writeUInt32LE(cd.length, 12); fin.writeUInt32LE(off, 16);
  return Buffer.concat([...partes, cd, fin]);
}
const xmlEsc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function xlsx(filas) { // filas: array de arrays; Date -> fecha dd/mm/yyyy; número -> número; resto texto
  const col = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const serie = d => (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 86400000;
  const hoja = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    filas.map((f, r) => '<row r="' + (r + 1) + '">' + f.map((v, c) => { const ref = col(c) + (r + 1);
      if (v === null || v === undefined || v === '') return '';
      if (v instanceof Date) return '<c r="' + ref + '" s="1"><v>' + serie(v) + '</v></c>';
      if (typeof v === 'number') return '<c r="' + ref + '"><v>' + v + '</v></c>';
      return '<c r="' + ref + '" t="inlineStr"><is><t>' + xmlEsc(v) + '</t></is></c>'; }).join('') + '</row>').join('') + '</sheetData></worksheet>';
  const A = (n, t) => ({ nombre: n, datos: Buffer.from(t) });
  return zip([
    A('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    A('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    A('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Documentos" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    A('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    A('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>'),
    A('xl/worksheets/sheet1.xml', hoja),
  ]);
}

const sinAcentos = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const COLORES = { RED: 'ROJO', WHITE: 'BLANCO', PINK: 'ROSA', 'LIGHT PINK': 'ROSA', YELLOW: 'AMARILLO', ORANGE: 'NARANJA', PURPLE: 'MORADO', CARAMEL: 'CARAMELO', BURGUNDY: 'BURGUNDY', FUCHSIA: 'FUCSIA', FUCSIA: 'FUCSIA', 'DARK PINK': 'FUCSIA', BICOLOR: 'BICOLOR', MIX: 'MIXTO', MIXED: 'MIXTO' };
const GENERICOS = [[/^CALA\b/, '868'], [/^LO\b|^LILIUM ORIENTAL/, '352'], [/^HC\b|^HYPERICUM|^HIPERICUM/, '587'], [/^TANACETUM|^MANZANILLA/, '298'], [/^EUCALIPTO/, '903']];
// 29-12-2026 (Javier): Verdnatura escribió «· Rosa Mondial SEL» en vez de «RS Mondial SEL» y el robot creó un artículo repetido.
// Se quita lo que haya delante del nombre y «Rosa <variedad> <calidad>» se lee como «RS <variedad> <calidad>».
const formaRS = nombre => String(nombre || '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/^rosas?\s+(?=.+\s(?:SEL|SUP|FCY|PRE|EXT)\s*$)/i, 'RS ');
function buscarIgual(nombre, medida, cat) {
  const n = sinAcentos(formaRS(nombre)), porDesc = d => Object.values(cat).find(a => sinAcentos(a.descripcion) === d);
  let m = /^CL (.+?) (FCY|FANCY|SEL|SELECT)\b/.exec(n);
  if (m) { const col = COLORES[m[1]]; if (col) { const f = /^F/.test(m[2]); const a = porDesc(f ? 'CLAVEL FCY ' + col : 'CLAVEL SELECT ' + col) || (f ? porDesc('CLAVEL FANCY ' + col) : porDesc('CLAVEL ' + col + ' SELECT')); if (a) return { codigo: a.codigo, factor: 1, desc: a.descripcion }; } return null; }
  m = /^ALS\b.*\b(FCY|SEL|SUP)\b/.exec(n);
  if (m) return { FCY: { codigo: '367', factor: 10, desc: 'ALSTROEMERIAS 60CM FANCY' }, SEL: { codigo: '245', factor: 10, desc: 'ALSTROEMERIAS SELECT' }, SUP: { codigo: '454', factor: 10, desc: 'ALSTROEMERIAS SUPER SELECT' } }[m[1]];
  m = /^RS (.+?) (SEL|SUP|FCY|PRE|EXT)?\s*$/.exec(n);
  if (m && medida) { const v = m[1].replace(/\s+/g, ''); const a = Object.values(cat).find(x => x.variedad && sinAcentos(x.variedad).replace(/\s+/g, '') === v && Number(x.medida) === Number(medida)); if (a) return { codigo: a.codigo, factor: 25, desc: a.descripcion }; return null; }
  for (const [re, cod] of GENERICOS) if (re.test(n) && cat[cod]) return { codigo: cod, factor: 1, desc: cat[cod].descripcion };
  return null;
}
// 22-12-2026 (Javier): los artículos nuevos se creaban con la abreviatura de Verdnatura («HYD PINTADO GRANATE SUP 60CM»)
// y en el almacén no se reconocen. El nombre se escribe en claro: «HORTENSIA TINTURADA GRANATE», «GERBERA …», «ROSA RAMIFICADA …».
const SIGLAS_VN = [[/^HYD\b/, 'HORTENSIA'], [/^RSR\b/, 'ROSA RAMIFICADA'], [/^RS\b/, 'ROSA'], [/^GRS\b/, 'ROSA JARDIN'], [/^CL\b/, 'CLAVEL'], [/^ALS\b/, 'ALSTROEMERIA'],
  [/^GE MI\b/, 'MINI GERBERA'], [/^GE( GR)?\b/, 'GERBERA'], [/^ANT\b/, 'ANTHURIUM'], [/^CRS( SANT)?\b/, 'CRISANTEMO SANTINI'], [/^CR[CU]\b/, 'CRISANTEMO'],
  [/^PAN TEN\b/, 'PANICULATA TINTURADA'], [/^PAN\b/, 'PANICULATA'], [/^RANUN( ELE)?\b/, 'RANUNCULO']];
const COLORES_HORTENSIA = { 'CANDY PINK': 'ROSA', 'GREEN EMERALD': 'VERDE ESMERALDA', GREEN: 'VERDE', BLUE: 'AZUL' };
function nombreClaro(nombre, medida) {
  let n = sinAcentos(formaRS(nombre)).replace(/[^A-Z0-9 .,+\/&-]/g, '').replace(/[.#$\/\[\]]/g, '-').replace(/\s+/g, ' ').trim();
  if (/^HYD\b/.test(n)) { // las hortensias de AmbarX van por color, sin calidad ni medida
    n = n.replace(/^HYD\s*/, '').replace(/\s+(FCY|SEL|SUP|PRE|EXT)$/, '');
    const tint = /^(PINTAD[OA]|TENID[OA]|TEN)\b/.test(n), color = n.replace(/^(PINTAD[OA]|TENID[OA]|TEN)\s*/, '');
    return ('HORTENSIA ' + (tint ? 'TINTURADA ' : '') + (COLORES_HORTENSIA[color] || COLORES[color] || color)).trim().slice(0, 60);
  }
  for (const [re, t] of SIGLAS_VN) if (re.test(n)) { n = n.replace(re, t); break; }
  return (n + (medida ? ' ' + medida + 'CM' : '')).slice(0, 60);
}
// 09-12-2026 (Javier): AmbarX va muy lento y cada pantalla tarda ~2 min. Al conectarse, el robot espera hasta 2 min
// a que termine «Cargando escritorio…» antes de hacer nada (sigue antes si ya ha cargado).
async function esperarCarga(page, motivo) {
  const t0 = Date.now();
  await espera(5000);
  while (Date.now() - t0 < 120000) {
    const cargando = await page.evaluate(() => /Cargando escritorio/i.test(document.body ? document.body.innerText : '') || !document.body || document.body.innerText.trim().length < 20).catch(() => true);
    if (!cargando) { log('AmbarX cargado' + (motivo ? ' (' + motivo + ')' : '') + ' en ' + Math.round((Date.now() - t0) / 1000) + ' s'); return true; }
    await espera(3000);
  }
  log('AmbarX sigue cargando tras 2 min' + (motivo ? ' (' + motivo + ')' : '') + '; sigo igualmente');
  return false;
}
async function abrirAmbarx(page, motivo) {
  await page.goto(URL_AMBARX, { waitUntil: 'domcontentloaded', timeout: 240000 }).catch(e => log('goto AmbarX:', e.message));
  await esperarCarga(page, motivo);
}
async function irAmbarx(page, ruta) {
  if (!/\/AmbarX\//.test(page.url())) await abrirAmbarx(page, ruta);
  // 01-12-2026: mientras AmbarX muestra «Cargando escritorio…» ignora la navegación (Verdnatura fallaba desde el 28-11).
  // Se espera a que termine de cargar (hasta ~60 s) y se comprueba que de verdad ha cambiado de pantalla; hasta 3 intentos.
  // 08-12-2026 (petición de Javier): AmbarX a veces tarda en cargar. Si está cargando, espera 30 s sin tocar nada
  // y luego vuelve a mirar cada 3 s, hasta 90 s más.
  const estaCargando = () => page.evaluate(() => /Cargando escritorio/i.test(document.body ? document.body.innerText : '')).catch(() => true);
  if (await estaCargando()) {
    log('AmbarX está cargando: espero 30 s antes de seguir');
    await espera(30000);
    for (let i = 0; i < 30 && await estaCargando(); i++) await espera(3000);
    if (await estaCargando()) log('AmbarX sigue cargando después de 2 min; lo intento igualmente');
  }
  const destino = String(ruta).replace(/^\/+/, '');
  for (let intento = 0; intento < 3; intento++) {
    await page.evaluate(r => { const a = document.createElement('a'); a.href = r; a.setAttribute('router-link', ''); document.body.appendChild(a); a.click(); a.remove(); }, ruta);
    let ok = false;
    for (let t = 0; t < (intento === 0 ? 40 : 3) && !ok; t++) { await espera(3000); ok = await page.evaluate(d => decodeURIComponent(location.pathname).indexOf('/AmbarX/' + d) >= 0, destino).catch(() => false); }
    if (ok) { await esperarCarga(page, destino); return; }
    log('AmbarX: no ha abierto ' + destino + ' (intento ' + (intento + 1) + '), reintento');
  }
  // 08-12-2026: si el escritorio se queda en «Cargando escritorio…» los enlaces internos no responden
  // (Verdnatura falló así el 8-12). Último recurso: abrir la pantalla con su dirección completa.
  log('AmbarX: abro ' + destino + ' con su dirección completa');
  await page.goto(URL_AMBARX + destino, { waitUntil: 'domcontentloaded', timeout: 240000 }).catch(e => log('goto ' + destino + ':', e.message));
  await espera(30000); // 30 s de margen para que AmbarX termine de cargar
  for (let i = 0; i < 30; i++) {
    const ok = await page.evaluate(d => decodeURIComponent(location.pathname).indexOf('/AmbarX/' + d) >= 0, destino).catch(() => false);
    if (ok && !(await estaCargando())) { await espera(2000); return; }
    await espera(3000);
  }
  log('AmbarX: tampoco se abre ' + destino + ' con la dirección completa');
}
const HONDO = `const hondo=(r,s)=>{const o=[];const w=n=>{if(!n||!n.querySelectorAll)return;n.querySelectorAll(s).forEach(e=>o.push(e));n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)w(e.shadowRoot)})};w(r);return o};const vis=e=>e.getBoundingClientRect().width>0;`;
async function crearArticulo(page, codigo, descripcion) {
  await irAmbarx(page, 'articulos/nuevo');
  for (const [lab, val] of [['Código', codigo], ['Descripción', descripcion]]) {
    const ok = await page.evaluate(new Function('lab', HONDO + "const f=hondo(document,'vaadin-text-field').find(x=>x.label===lab&&vis(x)); if(!f) return false; f.inputElement.focus(); f.inputElement.select(); return true;"), lab);
    if (!ok) throw new Error('no encuentro el campo ' + lab + ' en el alta de artículo');
    await page.keyboard.type(String(val)); await page.keyboard.press('Tab'); await espera(600);
  }
  await page.evaluate(new Function(HONDO + "hondo(document,'vaadin-button').find(b=>vis(b)&&(b.querySelector('vaadin-icon')||{}).icon==='vaadin:check').click();"));
  for (let i = 0; i < 15; i++) {
    await espera(1000);
    const t = await page.evaluate(new Function(HONDO + "return hondo(document,'vaadin-notification-card').map(n=>n.innerText).join(' | ');")).catch(() => '');
    if (/creado/i.test(t)) return true;
    if (/error|existe|no se puede/i.test(t)) throw new Error('alta de artículo: ' + t.slice(0, 150));
  }
  throw new Error('el alta del artículo ' + codigo + ' no se confirmó');
}
async function importarPlantilla(page, ruta) {
  await irAmbarx(page, 'utilidades/importacion-documentos');
  let input = null;
  for (let i = 0; i < 20 && !input; i++) {          // espera hasta ~30 s a que cargue la pantalla
    await espera(1500);
    const h = await page.evaluateHandle(new Function(HONDO + "return hondo(document,'input[type=file]')[0];"));
    if (h && h.asElement()) input = h.asElement();
  }
  if (!input) {
    const diag = await page.evaluate(() => location.href + ' | ' + document.body.innerText.slice(0, 150).replace(/\s+/g, ' ')).catch(() => '');
    throw new Error('no encuentro el botón de subir ficheros. Pantalla: ' + diag);
  }
  await input.uploadFile(ruta);
  await espera(4000);
  await page.evaluate(new Function(HONDO + "const b=hondo(document,'vaadin-button').find(b=>vis(b)&&/^Leer \\d+ documento/.test((b.innerText||'').trim())); if(b) b.click();"));
  const nombre = path.basename(ruta);
  for (let i = 0; i < 40; i++) {
    await espera(1500);
    const t = await page.evaluate(n => (document.body.innerText.split('\n').filter(l => l.startsWith(n + ':') && !/100%$/.test(l)).pop() || ''), nombre).catch(() => '');
    if (/grabado/i.test(t)) return t;
    if (/error|no se ha|rechaz/i.test(t)) throw new Error(t.slice(0, 200));
  }
  throw new Error('AmbarX no confirmó la importación de ' + nombre);
}
async function grabarVerdnatura(browser) {
  const tickets = (await fb('GET', 'buscaflor/verdnatura/tickets').catch(() => null)) || {};
  const pend = Object.values(tickets).filter(t => t.estado === 'pendiente' || (t.estado === 'error' && (t.intentos || 0) < 3)).sort((a, b) => String(a.numero).localeCompare(String(b.numero)));
  if (!pend.length) return;
  const cat = (await fb('GET', 'buscaflor/articulos/items').catch(() => null)) || {};
  const equiv = (await fb('GET', 'buscaflor/verdnatura/equivalencias').catch(() => null)) || {};
  const page = await browser.newPage();
  try {
    for (const t of pend) {
      try {
        const filas = [['DOC', 'TIPO', 'SERIE', 'FECHA', 'CLIENTE', 'PROVEEDOR', 'REFERENCIA', 'FECHA_REFERENCIA', 'ALMACEN', 'OBSERVACIONES', 'ARTICULO', 'DESCRIPCION', 'CANTIDAD', 'PRECIO', 'DTO1', 'DTO2', 'DTO3', 'IVA%', 'LOTE', 'CADUCIDAD']];
        const [y, mo, d] = String(t.entrega).split('-').map(Number); const fecha = new Date(y, mo - 1, d);
        const codigos = [], nuevos = [], usados = [];
        for (const l of t.lineas || []) {
          const medida = ((/(\d+)\s*cm/i.exec(l.detalle || '') || [])[1]) || '';
          const clave = (l.nombre + '|' + medida).replace(/[.#$\/\[\]]/g, '-');
          let e = equiv[clave] || equiv[(formaRS(l.nombre) + '|' + medida).replace(/[.#$\/\[\]]/g, '-')];   // la misma rosa escrita «RS …» ya puede tener su equivalencia
          if (!e) {
            e = buscarIgual(l.nombre, medida, cat);
            if (e) { e = { ...e, origen: 'busqueda' }; usados.push(l.nombre + ' ' + medida + ' → ' + e.codigo + ' ' + e.desc); }
            else {
              const desc = nombreClaro(l.nombre, medida), igual = Object.values(cat).find(a => a && sinAcentos(a.descripcion) === desc);
              if (igual) { e = { codigo: String(igual.codigo), factor: 1, desc: igual.descripcion, origen: 'busqueda' }; usados.push(l.nombre + ' ' + medida + ' → ' + e.codigo + ' ' + e.desc); }
              else {
              const max = Math.max(...Object.keys(cat).filter(c => /^\d+$/.test(c)).map(Number), 0);
              const codigo = String(max + 1);
              await crearArticulo(page, codigo, desc);
              cat[codigo] = { codigo, descripcion: desc };
              await fb('PATCH', 'buscaflor/articulos/items/' + codigo, { codigo, descripcion: desc, origen: 'verdnatura robot ' + ahoraLocal().slice(0, 10) }).catch(() => {});   // 10-12-2026: que no se vuelva a usar el código
              e = { codigo, factor: 1, desc, origen: 'nuevo' }; nuevos.push(codigo + ' ' + desc);
              log('Verdnatura: artículo nuevo ' + codigo + ' ' + desc);
              }
            }
            equiv[clave] = e; await fb('PUT', 'buscaflor/verdnatura/equivalencias/' + encodeURIComponent(clave), e).catch(() => {});
          }
          const f = Number(e.factor) || 1;
          let cant = Math.round((Number(l.cantidad) / f) * 1000) / 1000, precio = Math.round(Number(l.precio) * f * 10000) / 10000;
          if (t.abono && cant > 0) cant = -cant;
          codigos.push(e.codigo);
          filas.push(['VN-' + t.numero, 'AC', 'E', fecha, null, '149', String(t.numero), fecha, null, 'Verdnatura ' + (t.abono ? 'abono ' + t.numero + (t.abonoDe ? ' del ticket ' + t.abonoDe : '') : 'ticket ' + t.numero), String(e.codigo), ((e.desc ? e.desc + ' · ' : '') + l.nombre + ' · ' + (l.detalle || '')).slice(0, 100), cant, precio, null, null, null, 10, null, null]);
        }
        const dirTmp = path.join(DIR, 'tmp'); fs.mkdirSync(dirTmp, { recursive: true });
        const ruta = path.join(dirTmp, 'VN-' + t.numero + '.xlsx'); fs.writeFileSync(ruta, xlsx(filas));
        const res = await importarPlantilla(page, ruta);
        const ac = ((/(AC\s+[A-Z]-\d+)/.exec(res) || [])[1]) || res;
        await fb('PATCH', 'buscaflor/verdnatura/tickets/' + t.numero, { estado: 'grabado', ambarx: ac, grabado: ahoraLocal(), por: 'robot', codigos, error: null });
        if (nuevos.length || usados.length) await fb('POST', 'buscaflor/verdnatura/avisos', { fecha: ahoraLocal(), ticket: t.numero, ambarx: ac, articulosNuevos: nuevos, equivalenciasNuevas: usados, visto: false }).catch(() => {});
        log('Verdnatura: ticket ' + t.numero + ' grabado en AmbarX como ' + ac + (nuevos.length ? ' (artículos nuevos: ' + nuevos.join(', ') + ')' : ''));
      } catch (e) {
        log('Verdnatura: no se pudo grabar el ticket ' + t.numero + ': ' + e.message);
        await fb('PATCH', 'buscaflor/verdnatura/tickets/' + t.numero, { estado: 'error', error: e.message.slice(0, 300), intentos: (t.intentos || 0) + 1 }).catch(() => {});
      }
    }
  } finally { await page.close().catch(() => {}); }
}

// ---------------- Compras nacionales (Flores Miranda, Palacios…) → albarán de compra AC serie E (10-12-2026) ----------------
// buscaflor/comprasNacionales/<id> = { estado:'pendiente', tipo ('FC' factura por defecto · 'AC' albarán), proveedor (código AmbarX; Flores Miranda = 229, el 114 está de baja), nombre, referencia (nº factura),
//   fecha 'AAAA-MM-DD', lineas:[{codigo, descripcion, cantidad, precio (sin IVA), iva}], total, driveId }.
// La deja el buzón (o Claude) al recibir la factura; el robot la graba como AC serie E y apunta el nº.
async function grabarComprasNacionales(browser) {
  const todas = (await fbVivo('buscaflor/comprasNacionales').catch(() => null)) || {};
  const pend = Object.entries(todas).filter(([, c]) => c && (c.estado === 'pendiente' || (c.estado === 'error' && (c.intentos || 0) < 3)));
  if (!pend.length) return;
  const page = await browser.newPage();
  try {
    for (const [id, c] of pend) {
      try {
        const filas = [['DOC', 'TIPO', 'SERIE', 'FECHA', 'CLIENTE', 'PROVEEDOR', 'REFERENCIA', 'FECHA_REFERENCIA', 'ALMACEN', 'OBSERVACIONES', 'ARTICULO', 'DESCRIPCION', 'CANTIDAD', 'PRECIO', 'DTO1', 'DTO2', 'DTO3', 'IVA%', 'LOTE', 'CADUCIDAD']];
        const [y, mo, d] = String(c.fecha).split('-').map(Number); const fecha = new Date(y, mo - 1, d);
        for (const l of c.lineas || []) filas.push(['CN-' + id, c.tipo || 'FC', 'E', fecha, null, String(c.proveedor), String(c.referencia), fecha, null, (c.nombre || '') + ' factura ' + c.referencia, String(l.codigo), String(l.descripcion || '').slice(0, 100), Number(l.cantidad), Number(l.precio), null, null, null, l.iva == null ? 10 : Number(l.iva), null, null]);
        const dirTmp = path.join(DIR, 'tmp'); fs.mkdirSync(dirTmp, { recursive: true });
        const ruta = path.join(dirTmp, 'CN-' + id + '.xlsx'); fs.writeFileSync(ruta, xlsx(filas));
        const res = await importarPlantilla(page, ruta);
        const ac = ((/((?:AC|FC)\s+[A-Z]-\d+)/.exec(res) || [])[1]) || res;
        await fb('PATCH', 'buscaflor/comprasNacionales/' + id, { estado: 'grabado', ambarx: ac, grabado: ahoraLocal(), por: 'robot', error: null });
        log('Compras nacionales: ' + (c.nombre || c.proveedor) + ' ' + c.referencia + ' grabada en AmbarX como ' + ac);
      } catch (e) {
        log('Compras nacionales: no se pudo grabar ' + id + ': ' + e.message);
        await fb('PATCH', 'buscaflor/comprasNacionales/' + id, { estado: 'error', error: e.message.slice(0, 300), intentos: (c.intentos || 0) + 1 }).catch(() => {});
      }
    }
  } finally { await page.close().catch(() => {}); }
}

// ---------------- Facturas de compra de los vuelos (AMBARX_<guía>.xlsx) → AmbarX ----------------
// La tarea de Claude de las 18:00 prepara y comprueba el Excel y lo deja en buscaflor/importacionesPendientes/<guía>
// {guia, archivo, driveId, sha256, b64, docs:[{doc, proveedor, referencia, total, lineas}], llegadaPrevista, estado:'listo'}.
// El robot lo graba el día que llega la flor (Javier, 25-11-2026: nunca antes, porque AmbarX sube el stock al grabar):
// hoy >= vuelos/<guía>/llegada.fecha (o llegada.confirmada) o, si no hay, >= llegadaPrevista. De lunes a sábado, de 6:00 a 21:00.
let vuOcupado = false, vuUltimo = 0;
async function grabarVuelos(browser) {
  const h = new Date(), min = h.getHours() * 60 + h.getMinutes();
  if (vuOcupado || h.getDay() === 0 || min < 6 * 60 || min > 21 * 60 || Date.now() - vuUltimo < 10 * 60000) return;
  vuUltimo = Date.now();
  const pend = (await fbVivo('buscaflor/importacionesPendientes').catch(() => null)) || {};
  const lista = Object.values(pend).filter(p => p && p.b64 && (p.estado === 'listo' || (p.estado === 'error' && (p.intentos || 0) < 3)));
  if (!lista.length) return;
  log('Vuelos: ' + lista.length + ' pendiente(s) de grabar: ' + lista.map(p => p.guia).join(', '));
  vuOcupado = true;
  const hoy = ahoraLocal().slice(0, 10);
  let page = null;
  try {
    for (const p of lista) {
      const g = String(p.guia).replace(/[.#$\/\[\]]/g, '-');
      let subido = false;
      try {
        const vuelo = (await fb('GET', 'buscaflor/vuelos/' + g)) || {};
        const lleg = vuelo.llegada || {};
        const fechaLlegada = lleg.fecha || p.llegadaPrevista || '';
        if (!(lleg.confirmada === true || (fechaLlegada && hoy >= fechaLlegada))) continue;   // aún no ha llegado la flor
        // ¿Ya grabada? (por otra vía o en una pasada anterior)
        const imps = (await fb('GET', 'buscaflor/importaciones').catch(() => null)) || {};
        const ya = Object.entries(imps).find(([, x]) => x && String(x.guia) === String(p.guia) && /^importado|^parcial/.test(x.estado || ''));
        if (ya) { await fb('PATCH', 'buscaflor/importacionesPendientes/' + g, { estado: 'yaGrabado', nota: 'importaciones/' + ya[0] + ' ya está ' + ya[1].estado, revisado: ahoraLocal() }); continue; }
        const bytes = Buffer.from(p.b64, 'base64');
        const sha = require('crypto').createHash('sha256').update(bytes).digest('hex');
        if (p.sha256 && sha !== p.sha256) throw new Error('el Excel guardado en Firebase no coincide con el de Drive (sha256)');
        const dirTmp = path.join(DIR, 'tmp'); fs.mkdirSync(dirTmp, { recursive: true });
        const nombre = 'AMBARX_' + g + '_' + ahoraLocal().replace(/[-:]/g, '').replace('T', '-').slice(0, 13) + '.xlsx';   // nombre nuevo cada vez: AmbarX descarta en silencio un nombre ya leído
        const ruta = path.join(dirTmp, nombre); fs.writeFileSync(ruta, bytes);
        await fb('PATCH', 'buscaflor/importacionesPendientes/' + g, { estado: 'grabando', empezado: ahoraLocal() });
        if (!page) page = await browser.newPage();
        log('Vuelos: grabando en AmbarX ' + nombre + ' (' + (p.docs || []).length + ' facturas)');
        subido = true;
        const res = await importarPlantilla(page, ruta);
        const n = +(((/(\d+)\s+documento/i.exec(res)) || [])[1] || 0);
        const fcs = (res.match(/FC\s+[A-Z]-\d+/g) || []).map(x => x.replace(/\s+/, ' '));
        const docs = p.docs || [];
        const facturas = docs.map((d, i) => ({ referencia: d.referencia, proveedor: d.proveedor, total: d.total, estado: fcs[i] || 'sin número en la respuesta de AmbarX' }));
        const estado = n === docs.length && fcs.length === docs.length ? 'importado' : (n > 0 ? 'parcial' : 'error');
        await fb('PATCH', 'buscaflor/importaciones/' + (p.driveId || ('robot-' + g)), { archivo: p.archivo || nombre, guia: p.guia, fecha: new Date().toISOString(), estado, facturas, por: 'robot', respuesta: res.slice(0, 500), nota: estado === 'importado' ? null : 'AmbarX grabó ' + n + ' de ' + docs.length + ' documentos' });
        // Vuelo en la app: nº FC de cada factura y estado de AmbarX
        const fv = Array.isArray(vuelo.facturas) ? vuelo.facturas : Object.values(vuelo.facturas || {});
        const porRef = {}; facturas.forEach(f => { porRef[String(f.referencia).trim().toUpperCase()] = f.estado; });
        const fv2 = fv.map(f => { const k = String(f.num || '').trim().toUpperCase(); return porRef[k] && /^FC /.test(porRef[k]) ? Object.assign({}, f, { ambarx: porRef[k] }) : f; });
        const avisos = (Array.isArray(vuelo.avisos) ? vuelo.avisos : Object.values(vuelo.avisos || {})).filter(a => !/Excel.*(listo|pendiente)|pendiente de subir|se sube a AmbarX/i.test((a && a.texto) || ''));
        await fb('PATCH', 'buscaflor/vuelos/' + g, { facturas: fv2.length ? fv2 : null, ambarx: estado === 'importado' ? 'completo' : 'incompleto', avisos: avisos.length ? avisos : null, actualizado: new Date().toISOString() });
        await fb('PATCH', 'buscaflor/importacionesPendientes/' + g, { estado: estado === 'importado' ? 'grabado' : 'error', grabado: ahoraLocal(), ambarx: fcs, error: estado === 'importado' ? null : 'AmbarX grabó ' + n + ' de ' + docs.length, intentos: estado === 'importado' ? 0 : 3 });
        await fb('POST', 'buscaflor/robotAvisos', { fecha: ahoraLocal(), tipo: 'vuelo', guia: p.guia, estado, texto: 'Guía ' + p.guia + ': ' + n + ' facturas grabadas en AmbarX (' + fcs.join(', ') + ')', visto: false }).catch(() => {});
        log('Vuelos: guía ' + p.guia + ' ' + estado + ' · ' + fcs.join(', '));
      } catch (e) {
        log('Vuelos: no se pudo grabar la guía ' + p.guia + ': ' + e.message);
        // Si el error es antes de llegar a AmbarX se puede reintentar; si AmbarX pudo grabar algo, no se reintenta (evita duplicar)
        const antesDeAmbarx = !subido;
        await fb('PATCH', 'buscaflor/importacionesPendientes/' + g, { estado: 'error', error: e.message.slice(0, 300), intentos: antesDeAmbarx ? (p.intentos || 0) + 1 : 3 }).catch(() => {});
      }
    }
  } finally { vuOcupado = false; if (page) await page.close().catch(() => {}); }
}

// ---------------- Cobros pendientes de clientes (informe de AmbarX, formato detallado por cliente) ----------------
// Cada mañana (7:00, lunes a sábado) y cuando se pide desde la app: informe de todos los clientes -> buscaflor/cobros/resumen (+ PDF).
// Por cliente: buscaflor/cobros/envios/<id> {cliente, para, estado:'pedido'} -> el robot genera el PDF de ese cliente (estado 'pdfListo')
// y el buzón (Apps Script) lo envía por email. buscaflor/cobros/pdf/<cliente> {estado:'pedido'} -> solo genera el PDF para verlo.
async function informeCobros(page, cliente) {
  await irAmbarx(page, 'articulos'); await irAmbarx(page, 'informe/cobrospendientesclientes');
  if (cliente !== undefined && cliente !== null && cliente !== '') {
    const ok = await page.evaluate(new Function(HONDO + "const y=t=>{const e=hondo(document,'label,span').find(e=>vis(e)&&(e.textContent||'').trim()===t); return e?e.getBoundingClientRect().y:null}; const y1=y('Cliente'), y2=y('Comercial'); if(y1===null||y2===null) return 0; window.__bfCf=hondo(document,'vaadin-text-field').filter(f=>vis(f)&&f.getBoundingClientRect().y>y1&&f.getBoundingClientRect().y<y2); return window.__bfCf.length;"));
    if (ok < 2) throw new Error('no encuentro los campos de cliente del informe');
    for (const i of [0, 1]) {
      await page.evaluate(i => { window.__bfCf[i].inputElement.focus(); }, i);
      await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace');
      await page.evaluate(i => { const f = window.__bfCf[i]; f.value = ''; f.inputElement.value = ''; }, i);
      await page.keyboard.type(String(cliente)); await espera(700);
    }
    await page.evaluate(() => window.__bfCf[1].inputElement.blur()); await espera(1000);
  }
  let src0 = 'NOSEL';
  for (let i = 0; i < 20 && src0 === 'NOSEL'; i++) {   // espera hasta ~30 s a que cargue la pantalla (desde el 28-11 tardaba más de 4 s y fallaba)
    if (i) await espera(1500);
    src0 = await page.evaluate(new Function(HONDO + "const s=hondo(document,'vaadin-select').find(x=>x.label==='Formato'); if(!s) return 'NOSEL'; s.value='3'; const v=hondo(document,'vcf-pdf-viewer')[0]; return v?v.src||'':'';")).catch(() => 'NOSEL');
    if (src0 === 'NOSEL' && i === 10) await irAmbarx(page, 'informe/cobrospendientesclientes');
  }
  if (src0 === 'NOSEL') { const diag = await page.evaluate(() => location.href + ' | ' + document.body.innerText.slice(0, 120).replace(/\s+/g, ' ')).catch(() => ''); throw new Error('no encuentro el formato del informe. Pantalla: ' + diag); }
  await espera(800);
  // Javier, 26-11-2026: en cobros pendientes solo FACTURAS (sin albaranes, pedidos, etc.)
  const tipos = await page.evaluate(new Function(HONDO + `const out=[]; hondo(document,'vaadin-checkbox').filter(vis).forEach(c=>{ const t=(c.label||c.innerText||'').trim(); if(!t) return;
      const quiero = /factura/i.test(t) ? true : (/albar|pedido|presupuesto|efecto|recibo|abono|dep[oó]sito|ticket/i.test(t) ? false : null);
      if (quiero!==null && !!c.checked!==quiero){ const i=c.inputElement||c.querySelector('input'); if(i) i.click(); else c.checked=quiero; }
      out.push(t+'='+(!!c.checked)); }); return out.join(', ');`));
  log('Cobros: casillas del informe -> ' + tipos);
  if (!/factura[^,]*=true/i.test(tipos)) log('Cobros: AVISO, no encuentro la casilla de facturas marcada; el informe sale con lo que haya marcado');
  await espera(800);
  await page.evaluate(new Function(HONDO + "hondo(document,'vaadin-button').find(b=>/Generar informe/.test(b.innerText||'')).click();"));
  for (let i = 0; i < 60; i++) {
    await espera(1000);
    const r = await page.evaluate(new Function('src0', HONDO + `const v=hondo(document,'vcf-pdf-viewer')[0];
      if(!v||!v.src||v.src===src0||!v.__viewer||!v.__viewer.pdfDocument) return null;
      return (async()=>{ const doc=v.__viewer.pdfDocument; const pags=[]; for(let p=1;p<=doc.numPages;p++){ const pg=await doc.getPage(p); const tc=await pg.getTextContent(); pags.push(tc.items.map(i=>i.str).filter(s=>s.trim()).join('|')); }
        const b=new Uint8Array(await (await fetch(v.src,{credentials:'include'})).arrayBuffer()); let s=''; for(let i=0;i<b.length;i+=8192) s+=String.fromCharCode.apply(null,b.subarray(i,i+8192));
        return {texto:pags.join('|'), pdf64:btoa(s), bytes:b.length}; })();`), src0).catch(() => null);
    if (r) return r;
  }
  throw new Error('AmbarX no generó el informe de cobros pendientes');
}
function leerCobros(texto) {
  const n = s => parseFloat(String(s).replace(/\./g, '').replace(',', '.')) || 0;
  const tk = texto.split('|'), clientes = {}; let cli = null;
  const esDoc = x => /^(Factura|Albarán|Albaran|Pedido|Efecto|Recibo|Abono|Talón|Pagaré|Letra)/.test(x);
  for (let i = 0; i < tk.length; i++) {
    if (tk[i] === 'Cliente:' && tk[i + 1]) { const m = /^(\S+)\s*\/\s*(.+)$/.exec(tk[i + 1].trim()); if (m) { cli = m[1]; clientes[cli] = clientes[cli] || { codigo: cli, nombre: m[2].trim(), docs: [], pendiente: 0, total: 0, pagado: 0, masAntiguo: 0 }; } continue; }
    if (cli && esDoc(tk[i])) {
      const seq = []; let j = i + 1;
      while (j < tk.length && !esDoc(tk[j]) && !/^(TOTALES|Cliente:|AmbarX)/.test(tk[j])) { seq.push(tk[j]); j++; }
      if (seq.length < 4) continue;
      const m = /^(.*?)\s+(\S+)$/.exec(tk[i].trim());
      const d = { tipo: /^Albar/.test(tk[i]) ? 'albaran' : /^Factura/.test(tk[i]) ? 'factura' : (m ? m[1] : tk[i]).toLowerCase(), numero: m ? m[2] : tk[i], fecha: seq[0], total: n(seq[seq.length - 1]), dias: parseInt(seq[seq.length - 2], 10) || 0 };
      if (seq.length === 4) { d.pagado = 0; d.pendiente = n(seq[1]); } else { d.pagado = n(seq[1]); d.pendiente = n(seq[2]); if (/\d+\/\d+\/\d+/.test(seq[3])) d.ultimoCobro = seq[3]; }
      const c = clientes[cli]; c.docs.push(d); c.pendiente += d.pendiente; c.total += d.total; c.pagado += d.pagado; c.masAntiguo = Math.max(c.masAntiguo, d.dias);
    }
  }
  const lista = Object.values(clientes).map(c => ({ ...c, pendiente: Math.round(c.pendiente * 100) / 100, total: Math.round(c.total * 100) / 100, pagado: Math.round(c.pagado * 100) / 100 }));
  const res = { clientes: {}, pendiente: 0, total: 0, documentos: 0 };
  for (const c of lista) { res.clientes[c.codigo.replace(/[.#$\/\[\]]/g, '-')] = c; res.pendiente += c.pendiente; res.total += c.total; res.documentos += c.docs.length; }
  res.pendiente = Math.round(res.pendiente * 100) / 100; res.total = Math.round(res.total * 100) / 100;
  const tot = /PENDIENTE\|([\d.,]+)\s*€/.exec(texto); res.pendienteInforme = tot ? n(tot[1]) : null;
  return res;
}
let cobUltimoDia = '', cobOcupado = false;
async function vigilarCobros(browser) {
  if (cobOcupado) return; cobOcupado = true;
  let page = null;
  try {
    const h = new Date(), hoy = ahoraLocal().slice(0, 10);
    const pet = await fb('GET', 'buscaflor/peticiones/cobros').catch(() => null);
    const general = (h.getDay() !== 0 && h.getHours() >= 7 && h.getHours() < 10 && cobUltimoDia !== hoy /* 09-12-2026: si a las 7 no pudo, lo intenta hasta las 10 */) || (pet && pet.estado === 'pedida');
    const envios = (await fbVivo('buscaflor/cobros/envios').catch(() => null)) || {};
    const pdfs = (await fbVivo('buscaflor/cobros/pdf').catch(() => null)) || {};
    const pendEnv = Object.entries(envios).filter(([, e]) => e && e.estado === 'pedido');
    const pendPdf = Object.entries(pdfs).filter(([, e]) => e && e.estado === 'pedido');
    if (!general && !pendEnv.length && !pendPdf.length) return;
    page = await browser.newPage();
    await abrirAmbarx(page);
    if (general) {
      cobUltimoDia = hoy;
      if (pet && pet.estado === 'pedida') await fb('PATCH', 'buscaflor/peticiones/cobros', { estado: 'enCurso' }).catch(() => {});
      try {
        // 09-12-2026: AmbarX se quedó en «Cargando escritorio…» y el informe no terminaba nunca (bloqueaba los cobros todo el día).
        const r = await Promise.race([informeCobros(page, null), new Promise((_, no) => setTimeout(() => no(new Error('el informe lleva más de 15 min sin terminar; lo dejo')), 900000))]);
        const res = leerCobros(r.texto);
        await fb('PUT', 'buscaflor/cobros/resumen', { ...res, leido: ahoraLocal() });
        await fb('PUT', 'buscaflor/cobros/pdfGeneral', { fecha: ahoraLocal(), pdf64: r.pdf64, bytes: r.bytes });
        log('Cobros pendientes: ' + Object.keys(res.clientes).length + ' clientes, ' + res.documentos + ' documentos, ' + res.pendiente + ' € pendientes' + (res.pendienteInforme !== null && Math.abs(res.pendienteInforme - res.pendiente) > 0.05 ? ' (OJO: el informe dice ' + res.pendienteInforme + ')' : ''));
        if (pet && pet.estado === 'pedida') await fb('PATCH', 'buscaflor/peticiones/cobros', { estado: 'hecha', hecho: ahoraLocal(), error: null }).catch(() => {});
      } catch (e) { log('Cobros pendientes: error', e.message); if (pet && pet.estado === 'pedida') await fb('PATCH', 'buscaflor/peticiones/cobros', { estado: 'error', error: e.message }).catch(() => {}); }
    }
    for (const [id, e] of pendEnv.concat(pendPdf.map(([c, e]) => ['pdf:' + c, { ...e, cliente: c }]))) {
      const esPdf = id.startsWith('pdf:'), ruta = esPdf ? 'buscaflor/cobros/pdf/' + id.slice(4) : 'buscaflor/cobros/envios/' + id;
      try {
        await fb('PATCH', ruta, { estado: 'generando' });
        const r = await informeCobros(page, e.cliente);
        const res = leerCobros(r.texto);
        const cs = Object.values(res.clientes).filter(Boolean);
        const c = cs.find(x => String(x.codigo) === String(e.cliente)) || null;
        if (cs.length > 1 || (cs.length === 1 && !c)) throw new Error('el informe salió de otro cliente (' + cs.map(x => x.codigo + ' ' + x.nombre).join(', ') + '); no se envía');
        if (!new RegExp('Cliente igual a ' + String(e.cliente) + '\\b').test(r.texto)) throw new Error('el filtro del informe no es el cliente ' + e.cliente + '; no se envía');
        await fb('PATCH', ruta, { estado: esPdf ? 'listo' : 'pdfListo', pdf64: r.pdf64, bytes: r.bytes, generado: ahoraLocal(), pendiente: c ? c.pendiente : 0, documentos: c ? c.docs.length : 0, nombre: c ? c.nombre : (e.nombre || '') });
        log('Cobros pendientes: PDF del cliente ' + e.cliente + (esPdf ? ' para ver' : ' para enviar a ' + (e.para || '?')) + ' (' + (c ? c.pendiente : 0) + ' €)');
      } catch (err) { log('Cobros pendientes: error con el cliente ' + e.cliente + ': ' + err.message); await fb('PATCH', ruta, { estado: 'error', error: err.message }).catch(() => {}); }
    }
  } finally { cobOcupado = false; if (page) await page.close().catch(() => {}); }
}

// UNA VEZ (26-11-2026): mira qué campos tiene la ventana «Enviar email» de AmbarX (¿CC / CCO?) para que el buzón
// reciba copia de los albaranes enviados. Abre el A-12240, pulsa el sobre y «Siguiente», apunta los campos, hace
// una captura (ventana-email.png) y CIERRA SIN ENVIAR. Deja ventana-email.txt para no repetirse.
async function explorarVentanaEmail(browser) {
  const marca = path.join(DIR, 'ventana-email.txt');
  if (fs.existsSync(marca)) return;
  fs.writeFileSync(marca, 'en curso ' + ahoraLocal() + '\r\n');
  let page = null;
  try {
    page = await browser.newPage();
    await abrirAmbarx(page);
    await irAmbarx(page, 'ventas/albaranes'); await irAmbarx(page, 'ventas/albaranes/editar/A-12240'); await espera(4000);
    const sobre = await page.evaluate(new Function(HONDO + "const b=hondo(document,'vaadin-button').find(b=>{const i=b.querySelector('vaadin-icon');return vis(b)&&i&&i.getAttribute('icon')==='vaadin:envelope'}); if(!b) return false; b.click(); return true;"));
    if (!sobre) throw new Error('no encuentro el botón de email en el A-12240');
    let paso = false;
    for (let i = 0; i < 20 && !paso; i++) { await espera(1000); paso = await page.evaluate(new Function(HONDO + "const b=hondo(document,'vaadin-button').find(b=>vis(b)&&/^Siguiente$/.test((b.textContent||'').trim())); if(!b) return false; b.click(); return true;")); }
    if (!paso) throw new Error('no sale la ventana de formato');
    let ok = false;
    for (let i = 0; i < 30 && !ok; i++) { await espera(1000); ok = await page.evaluate(() => /Enviar email/.test(document.body.innerText || '') || true); }
    await espera(4000);
    const info = await page.evaluate(new Function(HONDO + `const campos=hondo(document,'vaadin-text-field,vaadin-email-field,vaadin-text-area,vaadin-combo-box,vaadin-multi-select-combo-box,vaadin-checkbox,vaadin-select,input').filter(vis)
        .map(c=>(c.tagName.toLowerCase())+' | '+(c.label||c.getAttribute('placeholder')||c.getAttribute('aria-label')||c.name||'')+' | '+String(c.value||'').slice(0,80));
      const botones=hondo(document,'vaadin-button').filter(vis).map(b=>(b.textContent||'').trim()||((b.querySelector('vaadin-icon')||{}).getAttribute?b.querySelector('vaadin-icon').getAttribute('icon'):'')).filter(Boolean);
      const textos=hondo(document,'label,span,div').filter(e=>vis(e)&&e.childElementCount===0).map(e=>(e.textContent||'').trim()).filter(t=>t&&t.length<60);
      return {campos, botones, textos:[...new Set(textos)].slice(0,120)};`));
    await page.screenshot({ path: path.join(DIR, 'ventana-email.png') }).catch(() => {});
    // CERRAR SIN ENVIAR: Escape y, si sigue abierta, el botón Cancelar/Cerrar (nunca «Enviar»)
    await page.keyboard.press('Escape'); await espera(1500);
    await page.evaluate(new Function(HONDO + "const b=hondo(document,'vaadin-button').find(b=>vis(b)&&/^(Cancelar|Cerrar|Salir)$/.test((b.textContent||'').trim())); if(b) b.click();"));
    fs.writeFileSync(marca, 'hecho ' + ahoraLocal() + '\r\nCAMPOS:\r\n' + info.campos.join('\r\n') + '\r\nBOTONES: ' + info.botones.join(' · ') + '\r\nTEXTOS: ' + info.textos.join(' · ') + '\r\n');
    log('Ventana email: ' + info.campos.length + ' campos (' + info.campos.map(c => c.split(' | ')[1]).join(', ') + ') · captura en ventana-email.png · cerrada sin enviar');
  } catch (e) { log('Ventana email: error', e.message); fs.appendFileSync(marca, 'error ' + e.message + '\r\n'); }
  finally { if (page) await page.close().catch(() => {}); }
}

// UNA VEZ (26-11-2026): prueba EN SECO de la copia oculta. Abre «Enviar email» del A-12240, pulsa «CCO», escribe
// facturasbuscaflor@gmail.com, hace captura (ventana-cco.png), apunta lo que ve y CIERRA SIN ENVIAR. Marca: ventana-cco.txt
async function probarCcoEmail(browser) {
  const marca = path.join(DIR, 'ventana-cco.txt');
  if (fs.existsSync(marca)) return;
  fs.writeFileSync(marca, 'en curso ' + ahoraLocal() + '\r\n');
  let page = null;
  try {
    page = await browser.newPage();
    await abrirAmbarx(page);
    await irAmbarx(page, 'ventas/albaranes'); await irAmbarx(page, 'ventas/albaranes/editar/A-12240'); await espera(4000);
    const clic = re => page.evaluate(new Function('re', HONDO + "const r=new RegExp(re); const b=hondo(document,'vaadin-button').find(b=>vis(b)&&r.test((b.textContent||'').trim())); if(!b) return false; b.click(); return true;"), re);
    if (!await page.evaluate(new Function(HONDO + "const b=hondo(document,'vaadin-button').find(b=>{const i=b.querySelector('vaadin-icon');return vis(b)&&i&&i.getAttribute('icon')==='vaadin:envelope'}); if(!b) return false; b.click(); return true;"))) throw new Error('no encuentro el sobre');
    let ok = false; for (let i = 0; i < 20 && !ok; i++) { await espera(1000); ok = await clic('^Siguiente$'); }
    if (!ok) throw new Error('no sale «Siguiente»');
    ok = false; for (let i = 0; i < 30 && !ok; i++) { await espera(1000); ok = await page.evaluate(() => /Enviar email/.test(document.body.innerText || '')); }
    await espera(2500);
    const antes = await page.evaluate(new Function(HONDO + "return hondo(document,'input').filter(vis).length;"));
    if (!await clic('^CCO')) throw new Error('no encuentro el botón CCO');
    await espera(1500);
    // el campo nuevo que aparece tras pulsar CCO (el último input visible que esté junto a la etiqueta CCO o, si no, el que haya aparecido)
    const campo = await page.evaluate(new Function(HONDO + `const ins=hondo(document,'input').filter(vis);
      const lab=hondo(document,'label,span,div').filter(e=>vis(e)&&e.childElementCount===0&&/^CCO$/i.test((e.textContent||'').trim())).map(e=>e.getBoundingClientRect().y);
      const host=e=>{let n=e; while(n&&n.getRootNode&&n.getRootNode().host) n=n.getRootNode().host; return n};
      let c=null; if(lab.length){ const y=Math.max(...lab); c=ins.map(i=>[i,Math.abs(i.getBoundingClientRect().y-y)]).sort((a,b)=>a[1]-b[1])[0]; c=c&&c[1]<40?c[0]:null; }
      window.__bfCco=c; return {inputs:ins.length, etiquetaCco:lab.length, encontrado:!!c, info:c?((host(c).tagName||'')+' '+(host(c).label||'')):''};`));
    if (campo.encontrado) { await page.evaluate(() => window.__bfCco.focus()); await page.keyboard.type('facturasbuscaflor@gmail.com'); await espera(800); await page.keyboard.press('Enter'); await espera(1500); }
    const texto = await page.evaluate(new Function(HONDO + "return [...new Set(hondo(document,'*').filter(e=>vis(e)&&e.childElementCount===0).map(e=>(e.textContent||'').trim()).filter(t=>/@|CC/.test(t)))].join(' · ');"));
    await page.screenshot({ path: path.join(DIR, 'ventana-cco.png') }).catch(() => {});
    await page.keyboard.press('Escape'); await espera(1500);
    await clic('^(Cancelar|Cerrar|Salir)$');
    fs.writeFileSync(marca, 'hecho ' + ahoraLocal() + '\r\ninputs antes ' + antes + ' · ' + JSON.stringify(campo) + '\r\nTEXTOS: ' + texto + '\r\n');
    log('Prueba CCO: ' + JSON.stringify(campo) + ' · ' + texto.slice(0, 200) + ' · cerrada sin enviar');
  } catch (e) { log('Prueba CCO: error', e.message); fs.appendFileSync(marca, 'error ' + e.message + '\r\n'); }
  finally { if (page) await page.close().catch(() => {}); }
}

// UNA VEZ (26-11-2026): (1) ventana de FORMATO previa a «Siguiente» (¿nº de copias? el PDF sale con el albarán 2 veces)
// y (2) segunda prueba de CCO escribiendo con el ratón en el campo. Capturas ventana-formato.png / ventana-cco2.png.
// CIERRA SIN ENVIAR. Marca: ventana-formato.txt
async function probarFormatoEmail(browser) {
  const marca = path.join(DIR, 'ventana-formato.txt');
  if (fs.existsSync(marca)) return;
  fs.writeFileSync(marca, 'en curso ' + ahoraLocal() + '\r\n');
  let page = null;
  const visibles = () => page.evaluate(new Function(HONDO + `const host=e=>{let n=e; while(n&&n.getRootNode&&n.getRootNode().host) n=n.getRootNode().host; return n};
      const c=hondo(document,'vaadin-text-field,vaadin-integer-field,vaadin-number-field,vaadin-select,vaadin-combo-box,vaadin-checkbox,vaadin-radio-button,vaadin-radio-group').filter(vis).map(x=>x.tagName.toLowerCase()+' | '+(x.label||(x.textContent||'').trim().slice(0,40))+' | '+String(x.value==null?'':x.value).slice(0,60)+(x.checked!==undefined?' | checked='+x.checked:''));
      const t=[...new Set(hondo(document,'*').filter(e=>vis(e)&&e.childElementCount===0).map(e=>(e.textContent||'').trim()).filter(x=>x&&x.length<60))].slice(-80);
      return 'CAMPOS:\\r\\n'+c.join('\\r\\n')+'\\r\\nTEXTOS: '+t.join(' · ');`));
  try {
    page = await browser.newPage();
    await abrirAmbarx(page);
    await irAmbarx(page, 'ventas/albaranes'); await irAmbarx(page, 'ventas/albaranes/editar/A-12240'); await espera(4000);
    const clic = re => page.evaluate(new Function('re', HONDO + "const r=new RegExp(re); const b=hondo(document,'vaadin-button').find(b=>vis(b)&&r.test((b.textContent||'').trim())); if(!b) return false; b.click(); return true;"), re);
    if (!await page.evaluate(new Function(HONDO + "const b=hondo(document,'vaadin-button').find(b=>{const i=b.querySelector('vaadin-icon');return vis(b)&&i&&i.getAttribute('icon')==='vaadin:envelope'}); if(!b) return false; b.click(); return true;"))) throw new Error('no encuentro el sobre');
    let hay = false; for (let i = 0; i < 20 && !hay; i++) { await espera(1000); hay = await page.evaluate(new Function(HONDO + "return hondo(document,'vaadin-button').some(b=>vis(b)&&/^Siguiente$/.test((b.textContent||'').trim()));")); }
    if (!hay) throw new Error('no sale la ventana de formato');
    await espera(1500);
    const formato = await visibles();
    await page.screenshot({ path: path.join(DIR, 'ventana-formato.png') }).catch(() => {});
    await clic('^Siguiente$');
    let ok = false; for (let i = 0; i < 30 && !ok; i++) { await espera(1000); ok = await page.evaluate(() => /Enviar email/.test(document.body.innerText || '')); }
    await espera(2500);
    await clic('^CCO'); await espera(1500);
    const pos = await page.evaluate(new Function(HONDO + `const lab=hondo(document,'label,span,div').filter(e=>vis(e)&&e.childElementCount===0&&/^CCO$/i.test((e.textContent||'').trim()))[0]; if(!lab) return null;
      const y=lab.getBoundingClientRect().bottom; const c=hondo(document,'input').filter(vis).map(i=>i.getBoundingClientRect()).filter(r=>r.top>=y-5&&r.top<y+60).sort((a,b)=>a.top-b.top)[0];
      return c?{x:c.x+20,y:c.y+c.height/2}:null;`));
    let cco = 'sin campo';
    if (pos) {
      await page.mouse.click(pos.x, pos.y); await espera(600);
      await page.keyboard.type('facturasbuscaflor@gmail.com', { delay: 40 }); await espera(800);
      await page.keyboard.press('Enter'); await espera(800);
      await page.keyboard.press('Tab'); await espera(1200);
      cco = await page.evaluate(new Function(HONDO + "return [...new Set(hondo(document,'*').filter(e=>vis(e)&&e.childElementCount===0&&/facturasbuscaflor/.test(e.textContent||'')).map(e=>e.tagName+':'+(e.textContent||'').trim()))].join(' · ') + ' | inputs: ' + hondo(document,'input').filter(i=>vis(i)&&/facturasbuscaflor/.test(i.value||'')).length;"));
    }
    await page.screenshot({ path: path.join(DIR, 'ventana-cco2.png') }).catch(() => {});
    await page.keyboard.press('Escape'); await espera(1500);
    await clic('^(Cancelar|Cerrar|Salir)$');
    fs.writeFileSync(marca, 'hecho ' + ahoraLocal() + '\r\nFORMATO ' + formato + '\r\n\r\nCCO: ' + cco + '\r\n');
    log('Prueba formato/CCO: hecha (ventana-formato.txt) · cerrada sin enviar');
  } catch (e) { log('Prueba formato/CCO: error', e.message); fs.appendFileSync(marca, 'error ' + e.message + '\r\n'); }
  finally { if (page) await page.close().catch(() => {}); }
}

// UNA VEZ (02-12-2026): alta de cliente M PILAR RODRIGUEZ TOAJAS, fase 1 SOLO LECTURA. Busca el NIF en la lista de clientes
// y mira la ficha de cliente nuevo (campos de cada sección + capturas). No pulsa Guardar. Marca: alta-cliente.txt
async function altaClienteMirar(browser) {
  const marca = path.join(DIR, 'alta-cliente.txt');
  if (fs.existsSync(marca)) return;
  fs.writeFileSync(marca, 'en curso ' + ahoraLocal() + '\r\n');
  const NIF = '28741578L';
  const volcar = new Function(HONDO + `const sel='vaadin-text-field,vaadin-text-area,vaadin-email-field,vaadin-integer-field,vaadin-number-field,vaadin-combo-box,vaadin-select,vaadin-checkbox,vaadin-date-picker';
    return hondo(document,sel).filter(vis).map(c=>c.localName.replace('vaadin-','')+' | '+(c.label||c.getAttribute('aria-label')||c.getAttribute('placeholder')||'')+' | '+(typeof c.value==='object'?'':String(c.value==null?'':c.value).slice(0,60))+(c.required?' | OBLIGATORIO':''));`);
  let page = null, out = [];
  try {
    page = await browser.newPage();
    await abrirAmbarx(page);
    // 1) lista de clientes: buscar el NIF
    await irAmbarx(page, 'clientes'); await espera(4000);
    const hay = await page.evaluate(new Function(HONDO + "const f=hondo(document,'vaadin-text-field').filter(vis)[0]; if(!f) return false; f.inputElement.focus(); f.inputElement.select(); return true;"));
    if (hay) { await page.keyboard.type(NIF); await page.keyboard.press('Enter'); await espera(5000); }
    const lista = await page.evaluate(() => (document.body.innerText || '').slice(0, 3000)).catch(() => '');
    const grid = await page.evaluate(new Function(HONDO + "return hondo(document,'vaadin-grid-cell-content').map(c=>(c.textContent||'').trim()).filter(Boolean).slice(0,200).join(' · ');")).catch(() => '');
    await page.screenshot({ path: path.join(DIR, 'alta-cliente-lista.png') }).catch(() => {});
    out.push('BUSQUEDA (campo encontrado: ' + hay + ')', 'GRID: ' + grid, 'TEXTO: ' + lista.replace(/\s+/g, ' ').slice(0, 1500));
    // 2) ficha de cliente nuevo (sin guardar)
    await irAmbarx(page, 'clientes/nuevo'); await espera(5000);
    out.push('', 'NUEVO - inicial:', ...(await page.evaluate(volcar)));
    await page.screenshot({ path: path.join(DIR, 'alta-cliente-nuevo-0.png') }).catch(() => {});
    const SECC = ['Información general', 'Datos comerciales', 'Datos fiscales', 'Configuración'];
    for (let i = 0; i < SECC.length; i++) {
      const ok = await page.evaluate(new Function('nom', HONDO + "const el=hondo(document,'*').filter(e=>vis(e)&&(e.textContent||'').trim()===nom&&![...e.children].some(c=>(c.textContent||'').trim()===nom)).pop(); if(!el) return false; (el.closest('vaadin-tab, vaadin-button, vaadin-details-summary, vaadin-side-nav-item, a, [role=tab], [role=button]')||el).click(); return true;"), SECC[i]);
      await espera(2000);
      out.push('', 'NUEVO - ' + SECC[i] + (ok ? '' : ' (no la encuentro)') + ':', ...(await page.evaluate(volcar)));
      await page.screenshot({ path: path.join(DIR, 'alta-cliente-nuevo-' + (i + 1) + '.png') }).catch(() => {});
    }
    const botones = await page.evaluate(new Function(HONDO + "return hondo(document,'vaadin-button').filter(vis).map(b=>(b.textContent||'').trim()||((b.querySelector('vaadin-icon')||{}).icon||'')).filter(Boolean).join(' · ');"));
    out.push('', 'BOTONES: ' + botones);
    fs.writeFileSync(marca, 'hecho ' + ahoraLocal() + '\r\n' + out.join('\r\n') + '\r\n');
    log('Alta cliente (mirar): hecho, sin guardar');
  } catch (e) { log('Alta cliente (mirar): error', e.message); fs.appendFileSync(marca, out.join('\r\n') + '\r\nerror ' + e.message + '\r\n'); }
  finally { if (page) await page.close().catch(() => {}); }
}

// Alta de artículos pedida desde Claude (09-12-2026): buscaflor/peticiones/altaArticulos =
// { estado: 'pedida', items: { <clave>: { codigo, descripcion } } }. Da de alta UN artículo por vuelta (AmbarX va lento)
// y marca cada uno: estado 'creado' | 'yaExiste' | 'error'. Al acabar, estado 'hecha'.
async function altaArticulosPedidos(browser) {
  const ruta = 'buscaflor/peticiones/altaArticulos';
  const p = await fb('GET', ruta).catch(() => null);
  if (!p || p.estado !== 'pedida' || !p.items) return;
  const k = Object.keys(p.items).find(x => !p.items[x].estado || p.items[x].estado === 'reintentar');
  if (!k) { await fb('PATCH', ruta, { estado: 'hecha', hecho: ahoraLocal() }).catch(() => {}); log('Alta de artículos: terminada'); return; }
  const it = p.items[k];
  let page;
  try {
    page = await browser.newPage();
    await abrirAmbarx(page, 'alta de artículos');
    await crearArticulo(page, it.codigo, it.descripcion);
    await fb('PATCH', ruta + '/items/' + k, { estado: 'creado', hora: ahoraLocal(), error: null });
    log('Alta de artículos: creado ' + it.codigo + ' ' + it.descripcion);
  } catch (e) {
    const ya = /existe/i.test(e.message), n = (it.intentos || 0) + 1;
    await fb('PATCH', ruta + '/items/' + k, { estado: ya ? 'yaExiste' : (n >= 3 ? 'error' : 'reintentar'), intentos: n, error: e.message.slice(0, 200), hora: ahoraLocal() }).catch(() => {});
    log('Alta de artículos: ' + it.codigo + ' → ' + e.message);
  } finally { if (page) await page.close().catch(() => {}); }
}

// Renombrar artículos y alta de proveedores pedidos desde Claude (19-12-2026, Javier: «haz todos»).
// buscaflor/peticiones/renombrarArticulos = { estado: 'pedida', items: { <clave>: { codigo, descripcion } } }
//   → cambia la Descripción del artículo <codigo> en AmbarX y lo comprueba volviendo a abrir la ficha.
// buscaflor/peticiones/altaProveedores = { estado: 'pedida', items: { <clave>: { nombre, denominacion, nif, direccion, cp,
//   poblacion, provincia, pais, email, telefono } } } (solo nombre es obligatorio) → crea el proveedor y apunta su código.
// Igual que el alta de artículos: UNO por vuelta; cada item queda 'hecho' (con codigo en proveedores) | 'reintentar' | 'error'.
// Si AmbarX no tiene los campos esperados, el error lleva la dirección y los campos que se ven, para ajustarlo.
const CAMPOS_VISIBLES = new Function(HONDO + "return location.pathname+' :: '+hondo(document,'vaadin-text-field,vaadin-text-area,vaadin-email-field,vaadin-combo-box,vaadin-integer-field').filter(vis).map(c=>(c.label||c.getAttribute('aria-label')||'?')+'='+String(c.value==null?'':c.value).slice(0,30)).join(' | ');");
async function leerCampo(page, re) {
  return page.evaluate(new Function('src', HONDO + "const re=new RegExp(src,'i'); const f=hondo(document,'vaadin-text-field,vaadin-text-area,vaadin-email-field,vaadin-integer-field').find(x=>vis(x)&&re.test(x.label||'')); return f?String(f.value==null?'':f.value):null;"), re.source);
}
async function escribirCampo(page, re, val) {
  const ok = await page.evaluate(new Function('src', HONDO + "const re=new RegExp(src,'i'); const f=hondo(document,'vaadin-text-field,vaadin-text-area,vaadin-email-field').find(x=>vis(x)&&re.test(x.label||'')); if(!f) return false; f.inputElement.focus(); f.inputElement.select(); return true;"), re.source);
  if (!ok) return false;
  await page.keyboard.press('Delete'); await page.keyboard.type(String(val)); await page.keyboard.press('Tab'); await espera(500);
  return true;
}
async function guardarFicha(page) {
  const ok = await page.evaluate(new Function(HONDO + "const b=hondo(document,'vaadin-button').find(b=>vis(b)&&(b.querySelector('vaadin-icon')||{}).icon==='vaadin:check'); if(!b) return false; b.click(); return true;"));
  if (!ok) throw new Error('no encuentro el botón de guardar (✓) en ' + await page.evaluate(CAMPOS_VISIBLES).catch(() => '?'));
  for (let i = 0; i < 15; i++) {
    await espera(1000);
    const t = await page.evaluate(new Function(HONDO + "return hondo(document,'vaadin-notification-card').map(n=>n.innerText).join(' | ');")).catch(() => '');
    if (/error|existe|no se puede|obligatori|inválid|invalid/i.test(t)) throw new Error('AmbarX: ' + t.slice(0, 150));
    if (/cread|guardad|actualizad|modificad|correctamente/i.test(t)) return t;
  }
  return '';
}
async function renombrarArticulo(page, codigo, descripcion) {
  const abrir = async () => {
    await irAmbarx(page, 'articulos/editar/' + encodeURIComponent(codigo));
    await espera(2000);
    const c = await leerCampo(page, /^c[oó]digo$/);
    if (String(c || '').trim() !== String(codigo)) throw new Error('no se abre la ficha del artículo ' + codigo + ' (veo: ' + (await page.evaluate(CAMPOS_VISIBLES).catch(() => '?')).slice(0, 300) + ')');
  };
  await abrir();
  if (!await escribirCampo(page, /^descripci[oó]n$/, descripcion)) throw new Error('no encuentro la Descripción en la ficha del artículo ' + codigo);
  await guardarFicha(page);
  await abrir(); // comprobación: se vuelve a abrir y se lee la descripción guardada
  const d = await leerCampo(page, /^descripci[oó]n$/);
  if (String(d || '').trim() !== String(descripcion).trim()) throw new Error('tras guardar, la descripción del ' + codigo + ' es «' + d + '»');
}
async function crearProveedor(page, p) {
  await irAmbarx(page, 'proveedores/nuevo');
  await espera(2000);
  if (!await escribirCampo(page, /^nombre( comercial)?$/, String(p.nombre).toUpperCase())) throw new Error('no encuentro el campo Nombre en el alta de proveedor (' + (await page.evaluate(CAMPOS_VISIBLES).catch(() => '?')).slice(0, 300) + ')');
  const resto = [[/denominaci[oó]n|raz[oó]n social/, (p.denominacion || p.nombre).toUpperCase()], [/^(nif|cif|nif\/cif|n\.?i\.?f\.?)$/, p.nif],
    [/^direcci[oó]n$|domicilio/, p.direccion], [/c[oó]digo postal|^c\.?p\.?$/, p.cp], [/^poblaci[oó]n$|localidad/, p.poblacion],
    [/^provincia$/, p.provincia], [/^pa[ií]s$/, p.pais], [/e-?mail|correo/, p.email], [/tel[eé]fono/, p.telefono]];
  const faltan = [];
  for (const [re, v] of resto) if (v && !await escribirCampo(page, re, v)) faltan.push(re.source);
  await guardarFicha(page);
  await espera(2000);
  let codigo = (decodeURIComponent(await page.evaluate(() => location.pathname).catch(() => '')).match(/proveedores\/editar\/([^/?#]+)/) || [])[1] || '';
  if (!codigo) codigo = String(await leerCampo(page, /^c[oó]digo$/) || '').trim();
  if (!codigo) throw new Error('el proveedor se ha guardado pero no veo su código (' + (await page.evaluate(CAMPOS_VISIBLES).catch(() => '?')).slice(0, 300) + ')');
  return { codigo, faltan: faltan.length ? faltan.join(', ') : null };
}
async function peticionUna(browser, ruta, nombre, hacer) {
  const p = await fb('GET', ruta).catch(() => null);
  if (!p || p.estado !== 'pedida' || !p.items) return;
  const k = Object.keys(p.items).find(x => !p.items[x].estado || p.items[x].estado === 'pendiente' || p.items[x].estado === 'reintentar');
  if (!k) { await fb('PATCH', ruta, { estado: 'hecha', hecho: ahoraLocal() }).catch(() => {}); log(nombre + ': terminada'); return; }
  const it = p.items[k];
  let page;
  try {
    page = await browser.newPage();
    await abrirAmbarx(page, nombre);
    const extra = (await hacer(page, it)) || {};
    await fb('PATCH', ruta + '/items/' + k, Object.assign({ estado: 'hecho', hora: ahoraLocal(), error: null }, extra));
    log(nombre + ': hecho ' + JSON.stringify(Object.assign({}, it, extra)).slice(0, 150));
  } catch (e) {
    const n = (it.intentos || 0) + 1;
    await fb('PATCH', ruta + '/items/' + k, { estado: n >= 3 ? 'error' : 'reintentar', intentos: n, error: e.message.slice(0, 400), hora: ahoraLocal() }).catch(() => {});
    log(nombre + ': ' + k + ' → ' + e.message);
  } finally { if (page) await page.close().catch(() => {}); }
}
const renombrarArticulosPedidos = browser => peticionUna(browser, 'buscaflor/peticiones/renombrarArticulos', 'Renombrar artículos',
  (page, it) => renombrarArticulo(page, it.codigo, it.descripcion));
// Cambiar el P.V.P. de la ficha de un artículo (01-01-2027, Javier: «Cámbialo en la ficha», Clavel Select blanco a 4 €/tallo).
// buscaflor/peticiones/cambiarPvp = { estado: 'pedida', items: { <clave>: { codigo, antes, pvp, campo?, guardar } } }
//   → sin guardar:true solo mira: deja en el item los campos de precio que ve. `campo` es la etiqueta exacta si hay varios.
//   Si el precio de la ficha no es `antes`, no toca nada. Tras guardar, vuelve a abrir la ficha y lo comprueba.
const CAMPOS_FICHA = HONDO + "const campos=()=>hondo(document,'vaadin-text-field,vaadin-number-field,vaadin-integer-field,vaadin-big-decimal-field').filter(vis).map(f=>({f,et:(f.label||f.getAttribute('aria-label')||'').replace(/\\s+/g,' ').trim(),v:String((f.inputElement&&f.inputElement.value)||(f.value==null?'':f.value))}));";
const numeroEs = t => { const s = String(t == null ? '' : t).replace(/[^\d,.-]/g, ''); if (!/\d/.test(s)) return null; const n = Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s); return isNaN(n) ? null : n; };
async function cambiarPvp(page, it) {
  const antes = Number(it.antes), pvp = Number(it.pvp);
  if (!it.codigo || it.antes == null || !isFinite(antes) || !(pvp > 0)) throw new Error('faltan codigo, antes o pvp');
  const abrir = async () => {
    await irAmbarx(page, 'articulos/editar/' + encodeURIComponent(it.codigo));
    await espera(2500);
    const c = await leerCampo(page, /^c[oó]digo$/);
    if (String(c || '').trim() !== String(it.codigo)) throw new Error('no se abre la ficha del artículo ' + it.codigo);
  };
  const leer = () => page.evaluate(new Function(CAMPOS_FICHA + 'return campos().map(c=>({et:c.et,v:c.v}));'));
  const elegir = cs => {
    const c = cs.filter(x => it.campo ? x.et === it.campo : /p\.?\s?v\.?\s?p/i.test(x.et));
    if (c.length !== 1) throw new Error((c.length ? 'hay varios campos de P.V.P.' : 'no encuentro el P.V.P.') + ' en la ficha: ' + cs.map(x => x.et + '=' + x.v).join(' | ').slice(0, 300));
    return c[0];
  };
  await abrir();
  const cs = await leer();
  if (it.guardar !== true) return { soloMirar: true, campos: cs.map(x => x.et + '=' + x.v).join(' | ').slice(0, 1500) };
  const c = elegir(cs), ahora = numeroEs(c.v);
  if (ahora === pvp) return { visto: c.v, yaEstaba: true };
  if (ahora !== antes) throw new Error('la ficha no tiene el precio esperado (' + it.antes + '): tiene «' + c.v + '». No se toca');
  await page.evaluate(new Function('et', CAMPOS_FICHA + 'const f=campos().find(c=>c.et===et).f; f.inputElement.focus(); f.inputElement.select();'), c.et);
  await page.keyboard.press('Delete'); await page.keyboard.type(String(pvp).replace('.', ',')); await page.keyboard.press('Tab'); await espera(1000);
  const puesto = elegir(await leer());
  if (numeroEs(puesto.v) !== pvp) throw new Error('al escribir, el campo queda en «' + puesto.v + '». No se guarda');
  await guardarFicha(page);
  await abrir();
  const fin = elegir(await leer());
  if (numeroEs(fin.v) !== pvp) throw new Error('tras guardar, el P.V.P. del ' + it.codigo + ' es «' + fin.v + '»');
  return { visto: fin.v, campo: c.et };
}
const cambiarPvpPedidos = browser => peticionUna(browser, 'buscaflor/peticiones/cambiarPvp', 'Cambiar P.V.P.', cambiarPvp);
const altaProveedoresPedidos = browser => peticionUna(browser, 'buscaflor/peticiones/altaProveedores', 'Alta de proveedores',
  (page, it) => crearProveedor(page, it));

// Revisión de albaranes de compra de Verdnatura (10-12-2026, Javier): vuelca la lista de compras y el detalle de unos
// albaranes a buscaflor/revision/compras para comprobarlos desde el chat. Solo lee; no guarda nada en AmbarX.
async function revisarComprasMirar(browser) {
  const pet = await fb('GET', 'buscaflor/peticiones/revisarCompras').catch(() => null);
  if (!pet || pet.estado !== 'pedida') return;
  await fb('PATCH', 'buscaflor/peticiones/revisarCompras', { estado: 'enCurso', empezado: ahoraLocal() }).catch(() => {});
  const celdas = new Function(HONDO + "return hondo(document,'vaadin-grid-cell-content').map(c=>(c.textContent||'').trim()).slice(0,1500);");
  const texto = () => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 6000);
  const campos = new Function(HONDO + "return hondo(document,'vaadin-text-field,vaadin-text-area,vaadin-number-field,vaadin-combo-box,vaadin-date-picker,vaadin-select').filter(vis).map(c=>(c.label||c.getAttribute('aria-label')||'')+'='+(typeof c.value==='object'?'':String(c.value==null?'':c.value).slice(0,80)));");
  let page = null; const res = { hora: ahoraLocal(), rutas: {}, docs: {} };
  try {
    page = await browser.newPage();
    await abrirAmbarx(page, 'revisión de compras');
    for (const r of (pet.rutas || ['compras/albaranes'])) {
      await irAmbarx(page, r); await espera(6000);
      res.rutas[r.replace(/[.#$\/\[\]]/g, '-')] = { url: page.url(), celdas: await page.evaluate(celdas).catch(() => []), texto: await page.evaluate(texto).catch(() => '') };
    }
    for (const d of (pet.docs || [])) {
      await irAmbarx(page, (pet.base || 'compras/albaranes') + '/editar/' + encodeURIComponent(d)); await espera(6000);
      res.docs[d.replace(/[.#$\/\[\]]/g, '-')] = { url: page.url(), campos: await page.evaluate(campos).catch(() => []), celdas: await page.evaluate(celdas).catch(() => []), texto: await page.evaluate(texto).catch(() => '') };
    }
    await fb('PUT', 'buscaflor/revision/compras', res);
    await fb('PATCH', 'buscaflor/peticiones/revisarCompras', { estado: 'hecha', hecho: ahoraLocal() }).catch(() => {});
    log('Revisión de compras: hecha');
  } catch (e) { log('Revisión de compras: error', e.message); await fb('PATCH', 'buscaflor/peticiones/revisarCompras', { estado: 'error', error: e.message }).catch(() => {}); }
  finally { if (page) await page.close().catch(() => {}); }
}

// ---------------- Factura de venta pedida desde Claude (22-12-2026, Javier: «la factura de César hazla desde el servidor») ----------------
// buscaflor/peticiones/facturaVenta = { estado:'pedida', id, cliente:'215', serie:'C', fechaOperacion:'dd/mm/aaaa',
//   lineas:[{codigo, uds, precio (sin IVA, 3 decimales)}], total (con IVA, como lo calcula AmbarX), guardar: true|false }.
// La plantilla Excel de AmbarX no admite ventas, así que rellena ventas/facturas/nuevo. Con guardar:false solo rellena y enseña el resultado.
// Antes de guardar comprueba en pantalla cliente, serie, fecha de operación, todas las líneas y el Total; si algo no cuadra, no guarda.
// Guardar no se reintenta nunca (evita duplicar): si algo falla después de pulsar, queda en estado 'revisar'.
// Lo que ve (con captura) queda en buscaflor/exploraciones/facturaVenta/<id>.
let fvOcupado = false;
const numFV = t => Number(String(t == null ? '' : t).replace(/[^\d,-]/g, '').replace(',', '.'));
const LIB_FV = HONDO + `
  const txt=e=>(e.textContent||'').trim();
  const campos=()=>hondo(document,'vaadin-text-field').filter(vis);
  const porLabel=l=>campos().find(f=>(f.label||'')===l);
  const fecha=l=>hondo(document,'vaadin-date-picker').find(f=>vis(f)&&f.label===l);
  const campoCliente=()=>{const lista=campos().filter(f=>!f.label); const izq=lista.map(f=>f.getBoundingClientRect()); let m=null,mx=-1; lista.forEach((f,i)=>{ if(izq[i].left>mx&&izq[i].width>300&&!editor()){mx=izq[i].left;m=f;} }); return m;};
  const editor=()=>!!porLabel('Uds');
  const campoArticulo=()=>{const c=campos(),i=c.findIndex(f=>f.label==='Descripción'); return i>0?c[i-1]:null;};
  const serieVista=()=>{const s=hondo(document,'vaadin-select').find(x=>vis(x)&&x.label==='Serie'),b=s&&s.querySelector('vaadin-select-value-button'); return b?txt(b):'';};
  const boton=t=>hondo(document,'vaadin-button').find(b=>vis(b)&&!b.disabled&&!/btn-guardar/.test(b.className)&&txt(b)===t);
  const lineas=()=>{const g=hondo(document,'vaadin-grid').find(g=>g.shadowRoot&&[...g.querySelectorAll('vaadin-button')].some(b=>/geditor-menu-fila/.test(b.className))); if(!g) return [];
    return [...g.shadowRoot.querySelectorAll('tbody#items tr')].filter(tr=>!tr.hidden).map(tr=>[...tr.querySelectorAll('td')].map(td=>{const s=td.querySelector('slot'),e=s&&s.assignedElements()[0]; return e?(e.innerText||'').trim():'';})).filter(c=>c[1]).map(c=>({codigo:c[1],desc:c[2],uds:c[3],precio:c[4],total:c[8]}));};
`;
const enFV = (page, cuerpo, ...a) => page.evaluate(new Function(...a.map((_, i) => 'a' + i), LIB_FV + cuerpo), ...a);
async function hastaFV(page, que, ms, cuerpo, ...a) {
  for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (await enFV(page, cuerpo, ...a).catch(() => false)) return; await espera(400); }
  throw new Error('no se cumple: ' + que);
}
// Escribe con teclado real en el campo que devuelve la expresión `campo` y comprueba cómo queda; hasta 3 intentos
async function escribirFV(page, que, campo, valor, comprobar) {
  for (let i = 0; i < 3; i++) {
    if (!await enFV(page, 'const f=' + campo + '; if(!f) return false; f.scrollIntoView({block:"center"}); const n=f.inputElement||f.focusElement; n.focus(); if(n.select) n.select(); return true;')) throw new Error('no encuentro el campo ' + que);
    await espera(500);
    await page.keyboard.type(String(valor), { delay: 60 }); await page.keyboard.press('Tab');
    try { await hastaFV(page, que, 5000, 'const f=' + campo + '; const v=f?String(f.value==null?"":f.value):""; ' + comprobar, valor); return; } catch (e) { /* otro intento */ }
  }
  throw new Error('no consigo poner ' + que + ' = ' + valor);
}
async function facturaVentaPedida(browser) {
  const ruta = 'buscaflor/peticiones/facturaVenta';
  if (fvOcupado) return;
  const pet = await fb('GET', ruta).catch(() => null);
  if (!pet || pet.estado !== 'pedida' || !/^[\w-]+$/.test(String(pet.id || '')) || (!pet.soloLista && !Array.isArray(pet.verDocumentos) && ((!pet.cliente && !(pet.corregir && pet.contiene)) || !Array.isArray(pet.lineas) || !pet.lineas.length))) return;
  fvOcupado = true;
  let page = null, n = 0, pulsado = false;
  const base = { albaran: 'ventas/albaranes', compra: 'compras/facturas', albaranCompra: 'compras/albaranes' }[pet.documento] || 'ventas/facturas';   // 'compra' y 'albaranCompra' solo valen para corregir o mirar
  const ver = async nombre => {
    const v = await enFV(page, `return { url: location.pathname, cliente: (campoCliente()||{}).value||'', serie: serieVista(), codigo: hondo(document,'vaadin-text-field,vaadin-integer-field,vaadin-number-field,vaadin-big-decimal-field').filter(f=>vis(f)&&/^\\d{4,6}$/.test(String(f.value))).map(f=>f.value).join(','),
      fecha: (fecha('Fecha')||{}).value||'', fechaOperacion: (fecha('Fecha operación')||{}).value||'', bases: (porLabel('Bases')||{}).value||'', total: (porLabel('Total')||{}).value||'', lineas: lineas(),
      avisos: hondo(document,'vaadin-notification-card').map(x=>x.innerText).join(' | ').slice(0,500), texto: (document.body.innerText||'').replace(/\\s+/g,' ').slice(0,2500) };`);
    const jpg = await page.screenshot({ type: 'jpeg', quality: 45, encoding: 'base64' }).catch(() => null);
    await fb('PUT', 'buscaflor/exploraciones/facturaVenta/' + pet.id + '/' + String(++n).padStart(2, '0'), Object.assign({ nombre, hora: ahoraLocal(), jpg }, v)); return v;
  };
  try {
    await fb('PATCH', ruta, { estado: 'enCurso', empezado: ahoraLocal(), error: null });
    page = await browser.newPage();
    page.on('dialog', d => (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => {}));
    await abrirAmbarx(page, 'factura de venta');
    // Lista de facturas de venta tal como la enseña AmbarX: sirve para comprobar si una factura se grabó, sin tocar nada
    const verLista = async () => { await irAmbarx(page, base); await espera(6000);
      const jpg = await page.screenshot({ type: 'jpeg', quality: 45, encoding: 'base64' }).catch(() => null);
      const filas = await enFV(page, "return hondo(document,'vaadin-grid').filter(g=>g.shadowRoot).flatMap(g=>[...g.shadowRoot.querySelectorAll('tbody#items tr')].filter(tr=>!tr.hidden).map(tr=>[...tr.querySelectorAll('td')].map(td=>{const s=td.querySelector('slot'),e=s&&s.assignedElements()[0]; return e?(e.innerText||'').trim():'';}).filter(x=>x).join(' | '))).slice(0,60);");
      await fb('PUT', 'buscaflor/exploraciones/facturaVenta/' + pet.id + '/' + String(++n).padStart(2, '0'), { nombre: 'lista', hora: ahoraLocal(), jpg, url: page.url(), filas }); };
    if (pet.soloLista) { await verLista(); await fb('PATCH', ruta, { estado: 'mirado', hecho: ahoraLocal() }); return; }
    // Ver documentos ya hechos (tipo, serie, avisos) sin tocar nada: se buscan en la lista y se abren con su lápiz
    if (Array.isArray(pet.verDocumentos)) {
      for (const num of pet.verDocumentos.slice(0, 4)) {
        await irAmbarx(page, base); await espera(3000);
        // Se recorre la lista bajando hasta que aparece el número (las filas que no se ven no existen en la página)
        let ab = false;
        for (let i = 0; i < 1000 && !ab; i += 25) {
          await enFV(page, "const g=hondo(document,'vaadin-grid').find(g=>g.shadowRoot); if(g) g.scrollToIndex(a0);", i); await espera(900);
          ab = await enFV(page, "const g=hondo(document,'vaadin-grid').find(g=>g.shadowRoot); const tr=g&&[...g.shadowRoot.querySelectorAll('tbody#items tr')].filter(t=>!t.hidden).find(t=>[...t.querySelectorAll('slot')].some(s=>s.assignedElements().some(e=>(e.innerText||'').trim()===a0))); if(!tr) return false; const c=[...tr.querySelectorAll('slot')].flatMap(s=>s.assignedElements()).map(e=>e.querySelector('a,vaadin-button,button,vaadin-icon')).find(Boolean); if(!c) return false; c.click(); return true;", num);
        }
        await espera(6000); await ver(num + (ab ? '' : ' (no lo encuentro)'));
      }
      await fb('PATCH', ruta, { estado: 'mirado', hecho: ahoraLocal() }); return;
    }
    // Corregir un documento que ya existe: `antes` son sus líneas actuales y `lineas` cómo deben quedar, en el mismo orden.
    // Si lo que hay en AmbarX no es exactamente `antes`, no toca nada. Guarda una vez, y después lo vuelve a abrir y lo comprueba
    if (pet.corregir) {
      const abrir = async () => { await irAmbarx(page, base); await irAmbarx(page, base + '/editar/' + pet.corregir); await hastaFV(page, 'se abre ' + pet.corregir, 30000, 'return location.pathname.endsWith(a0)&&lineas().length>0;', '/' + pet.corregir); await espera(3000); };
      const clave = ls => JSON.stringify(ls.map(l => [String(l.codigo), typeof l.uds === 'string' ? numFV(l.uds) : Number(l.uds), typeof l.precio === 'string' ? numFV(l.precio) : Number(l.precio)]));
      if (!Array.isArray(pet.antes) || pet.antes.length !== pet.lineas.length) throw new Error('corregir: faltan las líneas de antes o no casan con las nuevas');
      await abrir();
      const v0 = await ver('antes');
      if (pet.cliente && !(v0.cliente === String(pet.cliente) || v0.cliente.startsWith(pet.cliente + ' - '))) throw new Error('el cliente es ' + v0.cliente);
      if (pet.contiene && !v0.texto.toUpperCase().includes(String(pet.contiene).toUpperCase())) throw new Error('en ' + pet.corregir + ' no pone «' + pet.contiene + '»');   // compras: nombre del proveedor
      if (pet.totalAntes != null && Math.abs(numFV(v0.total) - Number(pet.totalAntes)) > 0.001) throw new Error('el total era ' + v0.total + ' y no ' + pet.totalAntes + '; no toco nada');
      if (clave(v0.lineas) !== clave(pet.antes)) throw new Error('las líneas de ' + pet.corregir + ' no son las esperadas; no toco nada');
      // Las facturas hechas desde albaranes llevan filas sin artículo («Albarán nº…»): se cuentan solo las filas con código, igual que en lineas()
      for (let i = 0; i < pet.lineas.length; i++) {
        const l = pet.lineas[i], o = pet.antes[i]; if (clave([l]) === clave([o])) continue;
        const que = ' de la línea ' + (i + 1);
        if (!await enFV(page, "const g=hondo(document,'vaadin-grid').find(g=>g.shadowRoot&&[...g.querySelectorAll('vaadin-button')].some(b=>/geditor-menu-fila/.test(b.className))); const cod=t=>{const s=(t.querySelectorAll('td')[1]||t).querySelector('slot'),e=s&&s.assignedElements()[0]; return e?(e.innerText||'').trim():'';}; const tr=g&&[...g.shadowRoot.querySelectorAll('tbody#items tr')].filter(t=>!t.hidden&&cod(t))[a0]; const m=tr&&[...tr.querySelectorAll('slot')].flatMap(s=>s.assignedElements()).map(e=>e.querySelector('vaadin-button.geditor-menu-fila')).find(Boolean); if(!m) return false; m.scrollIntoView({block:'center'}); m.click(); return true;", i)) throw new Error('no encuentro el menú' + que);
        await espera(2000);
        if (!await enFV(page, "const e=hondo(document,'vaadin-context-menu-item,vaadin-menu-bar-item,vaadin-item').find(i=>vis(i)&&/(^|\\s|:\\S+)Editar$/.test(txt(i))); if(!e) return false; e.click(); return true;")) throw new Error('no sale «Editar»' + que);
        await hastaFV(page, 'se abre la edición' + que, 15000, 'return editor()&&(campoArticulo()||{}).value!=null&&String(campoArticulo().value).split(" ")[0]===a0;', String(o.codigo));
        await espera(700);
        if (String(l.codigo) !== String(o.codigo)) { await escribirFV(page, 'el artículo' + que, 'campoArticulo()', l.codigo, "const d=porLabel('Descripción'); return !!(d&&d.value)&&v.split(' ')[0]===String(a0);"); await espera(1500); }
        await escribirFV(page, 'las unidades' + que, "porLabel('Uds')", String(l.uds).replace('.', ','), "return Number(v.replace(/\\./g,'').replace(',','.'))===" + Number(l.uds) + ';');
        await escribirFV(page, 'el precio' + que, "porLabel('Precio')", String(l.precio).replace('.', ','), "return Number(v.replace(/\\./g,'').replace(',','.'))===" + Number(l.precio) + ';');
        await enFV(page, "const b=boton('Aceptar'); if(b) b.click();");
        // Tras «Aceptar» AmbarX abre sola la línea siguiente: se espera a ver el cambio en la tabla y se cierra esa edición con «Cancelar»
        let puesta = false;
        for (let t = 0; t < 20 && !puesta; t++) { await espera(500); const ls = await enFV(page, 'return lineas();'); puesta = !!ls[i] && clave([ls[i]]) === clave([l]); }
        if (!puesta) throw new Error('no se ve el cambio' + que);
        await espera(900);
        if (await enFV(page, 'return editor();')) { await enFV(page, "const b=boton('Cancelar'); if(b) b.click();"); await hastaFV(page, 'se cierra la edición' + que, 10000, 'return !editor();'); await espera(900); }
      }
      const comprobar = v => { const mal = []; if (clave(v.lineas) !== clave(pet.lineas)) mal.push('las líneas no son las pedidas'); if (Math.abs(numFV(v.total) - Number(pet.total)) > 0.001) mal.push('total ' + v.total + ' en vez de ' + pet.total); return mal.join(' · '); };
      const mal = comprobar(await ver('corregido sin guardar'));
      if (pet.guardar !== true) { await fb('PATCH', ruta, { estado: 'mirado', hecho: ahoraLocal(), diferencias: mal || null }); return; }
      if (mal) throw new Error('no guardo: ' + mal);
      await fb('PATCH', ruta, { estado: 'guardando' });
      pulsado = true;
      if (!await enFV(page, "const b=hondo(document,'vaadin-button').find(b=>vis(b)&&!b.disabled&&/btn-guardar__btn-activo/.test(b.className)); if(!b) return false; b.click(); return true;")) { pulsado = false; throw new Error('no encuentro el botón de guardar'); }
      await espera(8000); await ver('tras guardar');
      await abrir();
      const mal2 = comprobar(await ver('releído'));
      await fb('PATCH', ruta, { estado: mal2 ? 'revisar' : 'guardado', hecho: ahoraLocal(), diferencias: mal2 || null });
      log('Corregir ' + pet.corregir + ': ' + (mal2 || 'guardado y comprobado')); return;
    }
    if (pet.documento === 'compra' || pet.documento === 'albaranCompra') throw new Error('las compras nuevas no se hacen por aquí');
    await irAmbarx(page, base + '/nuevo'); await espera(4000);
    if (pet.fecha) await escribirFV(page, 'la fecha', "fecha('Fecha')", pet.fecha, 'return v===' + JSON.stringify(pet.fecha.split('/').reverse().join('-')) + ';');
    if (pet.fechaOperacion) {
      const iso = pet.fechaOperacion.split('/').reverse().join('-');
      await escribirFV(page, 'la fecha de operación', "fecha('Fecha operación')", pet.fechaOperacion, 'return v===' + JSON.stringify(iso) + ';');
    }
    const ponerCliente = async cod => { await escribirFV(page, 'el cliente', 'campoCliente()', cod, "return v.startsWith(a0+' - ');"); await espera(1500); };
    // Serie: se elige por su texto en el desplegable, DESPUÉS del cliente (al poner el cliente AmbarX vuelve a su serie por defecto;
    // en la A, un cliente sin NIF como VENTA CONTADO MADRID CESAR no deja añadir líneas; en la C es factura simplificada)
    // Los desplegables se eligen con el ratón de verdad: puestos por código se ven bien, pero AmbarX por dentro sigue con el valor anterior
    const codigoVisto = () => enFV(page, "return hondo(document,'vaadin-text-field,vaadin-integer-field,vaadin-number-field,vaadin-big-decimal-field').filter(f=>vis(f)&&/^\\d{1,6}$/.test(String(f.value))&&f.getBoundingClientRect().left<300&&f.getBoundingClientRect().top<250).map(f=>f.value).join(',');");
    const elegirConRaton = async (etiqueta, patron) => {
      const abierto = () => enFV(page, "const e=hondo(document,'vaadin-select').find(x=>vis(x)&&x.label===a0); return !!(e&&e.opened);", etiqueta);
      const BUSCA = "const e=hondo(document,'vaadin-select-item').find(i=>vis(i)&&!i.closest('vaadin-select-value-button')&&new RegExp(a0).test(txt(i))); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};";
      for (let i = 0; i < 3; i++) {
        // Abrir: primero con el teclado y, si no, por código; lo que cuenta para AmbarX es elegir la opción con un clic real
        if (!await abierto()) { await enFV(page, "const e=hondo(document,'vaadin-select').find(x=>vis(x)&&x.label===a0); if(e){e.scrollIntoView({block:'center'}); e.focus();}", etiqueta); await espera(400); await page.keyboard.press('Enter'); await espera(1500); }
        if (!await abierto()) { await enFV(page, "const e=hondo(document,'vaadin-select').find(x=>vis(x)&&x.label===a0); if(e) e.opened=true;", etiqueta); await espera(1500); }
        for (let t = 0; t < 8; t++) { let q = await enFV(page, BUSCA, patron); if (q) { await espera(400); q = await enFV(page, BUSCA, patron) || q; await page.mouse.click(q.x, q.y); await espera(1500); return; } await espera(500); }
      }
      await ver('desplegable ' + etiqueta).catch(() => {});
      throw new Error('en «' + etiqueta + '» no sale la opción ' + patron + ' (abierto: ' + await abierto() + ')');
    };
    const ponerSerie = async () => { if (pet.serie && await enFV(page, 'return serieVista();') !== pet.serie) {
      const cod = await codigoVisto();
      await elegirConRaton('Serie', '^' + pet.serie + '$');
      await hastaFV(page, 'la serie ' + pet.serie, 8000, 'return serieVista()===a0;', pet.serie);
      await espera(2000);
      log('Factura de venta: serie ' + pet.serie + ', código ' + cod + ' → ' + await codigoVisto());
    } };
    // tipoFactura: 'F2' = simplificada, para clientes sin NIF (al poner el cliente queda en F1)
    const tipoVisto = () => enFV(page, "const s=hondo(document,'vaadin-select').find(x=>vis(x)&&x.label==='Tipo factura'),b=s&&s.querySelector('vaadin-select-value-button'); return b?txt(b):'';");
    const ponerTipo = async () => { if (!pet.tipoFactura || (await tipoVisto()).startsWith(pet.tipoFactura + ' ')) return;
      await elegirConRaton('Tipo factura', '^' + pet.tipoFactura + ' ');
      await espera(2000);
      if (!(await tipoVisto()).startsWith(pet.tipoFactura + ' ')) throw new Error('no consigo poner el tipo de factura ' + pet.tipoFactura); };
    // clienteLineas: cliente con el que se abren las líneas cuando con el definitivo AmbarX no las deja abrir; el definitivo se pone al final
    await ponerCliente(pet.clienteLineas || pet.cliente);
    await ponerSerie();
    for (const l of pet.lineas) {
      const antes = await enFV(page, 'return lineas().length;');
      // «Añadir» se pulsa UNA vez y se espera: se queda gris mientras AmbarX prepara la línea. Si no se abre, menú de la fila vacía › Editar
      const abierto = async ms => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (await enFV(page, 'return editor();')) return true; await espera(400); } return false; };
      if (!await abierto(500)) {
        const estadoFV = () => enFV(page, "const b=hondo(document,'vaadin-button').filter(x=>vis(x)&&txt(x)==='Añadir').map(x=>x.disabled?'gris':'activo').join(','); const c=(window.Vaadin&&window.Vaadin.connectionState)||{}; return 'Añadir '+b+', conexión '+c.state+', '+hondo(document,'vaadin-dialog-overlay,vaadin-confirm-dialog-overlay,vaadin-notification-card').map(x=>(x.innerText||'').trim()).join(' | ').slice(0,300);");
        const pasosFV = ['antes: ' + await estadoFV()];
        for (let t = 0; t < 10 && !await enFV(page, "return !!boton('Añadir');"); t++) await espera(1000);
        await enFV(page, "const b=boton('Añadir'); if(b) b.click();");
        if (!await abierto(8000)) {
          pasosFV.push('a los 8 s: ' + await estadoFV()); await ver('línea sin abrir').catch(() => {});
          await enFV(page, "const m=hondo(document,'vaadin-button').filter(b=>vis(b)&&/geditor-menu-fila/.test(b.className)).pop(); if(m) m.click();"); await espera(2500);
          pasosFV.push('menú: ' + await enFV(page, "const o=hondo(document,'vaadin-context-menu-item,vaadin-menu-bar-item,vaadin-item').filter(i=>vis(i)&&txt(i)); const e=o.find(i=>/(^|\\s|:\\S+)Editar$/.test(txt(i))); if(e) e.click(); return o.map(txt).join(',').slice(0,200);"));
          if (!await abierto(15000)) { pasosFV.push('final: ' + await estadoFV()); throw new Error('AmbarX no abre la línea nueva. ' + pasosFV.join(' · ')); }
        }
      }
      await escribirFV(page, 'el artículo ' + l.codigo, 'campoArticulo()', l.codigo, "const d=porLabel('Descripción'); return !!(d&&d.value)&&v.split(' ')[0]===String(a0);");
      await escribirFV(page, 'las unidades de ' + l.codigo, "porLabel('Uds')", String(l.uds).replace('.', ','), "return Number(v.replace(/\\./g,'').replace(',','.'))===" + Number(l.uds) + ';');
      await escribirFV(page, 'el precio de ' + l.codigo, "porLabel('Precio')", String(l.precio).replace('.', ','), "return Number(v.replace(/\\./g,'').replace(',','.'))===" + Number(l.precio) + ';');
      await enFV(page, "const b=boton('Aceptar'); if(b) b.click();");
      await hastaFV(page, 'la línea ' + l.codigo + ' aparece en la factura', 10000, 'return lineas().length>a0;', antes);
      await espera(700);
    }
    if (await enFV(page, 'return editor();')) { await enFV(page, "const b=boton('Cancelar'); if(b) b.click();"); await espera(1500); }
    if (pet.clienteLineas && String(pet.clienteLineas) !== String(pet.cliente)) { await ver('líneas puestas'); await ponerCliente(pet.cliente); await espera(2500); await ponerSerie(); }
    await ponerTipo();
    const v = await ver('rellena');
    const mal = [];
    if (pet.tipoFactura && !(await tipoVisto()).startsWith(pet.tipoFactura + ' ')) mal.push('tipo de factura ' + await tipoVisto());
    if (!v.cliente.startsWith(pet.cliente + ' - ')) mal.push('cliente ' + v.cliente);
    if (pet.serie && v.serie !== pet.serie) mal.push('serie ' + v.serie);
    if (pet.fecha && v.fecha !== pet.fecha.split('/').reverse().join('-')) mal.push('fecha ' + v.fecha);
    if (pet.fechaOperacion && v.fechaOperacion !== pet.fechaOperacion.split('/').reverse().join('-')) mal.push('fecha de operación ' + v.fechaOperacion);
    if (JSON.stringify(v.lineas.map(l => [l.codigo, numFV(l.uds), numFV(l.precio)])) !== JSON.stringify(pet.lineas.map(l => [String(l.codigo), Number(l.uds), Number(l.precio)]))) mal.push('las líneas no son las pedidas');
    if (Math.abs(numFV(v.total) - Number(pet.total)) > 0.001) mal.push('total ' + v.total + ' en vez de ' + pet.total);
    if (pet.guardar !== true) { await fb('PATCH', ruta, { estado: 'mirado', hecho: ahoraLocal(), diferencias: mal.join(' · ') || null }); log('Factura de venta: rellenada sin guardar ' + (mal.join(' · ') || 'y todo cuadra')); return; }
    if (mal.length) throw new Error('no guardo: ' + mal.join(' · '));
    await fb('PATCH', ruta, { estado: 'guardando' });
    pulsado = true;
    const ok = await enFV(page, "const b=hondo(document,'vaadin-button').find(b=>vis(b)&&!b.disabled&&/btn-guardar__btn-activo/.test(b.className)); if(!b) return false; b.click(); return true;");
    if (!ok) { pulsado = false; throw new Error('no encuentro el botón de guardar'); }
    await espera(6000);
    // Cliente sin NIF: AmbarX pregunta «Nif vacío… ¿Desea asignar la serie C a la factura?». Solo se acepta si ofrece la serie pedida. No se vuelve a pulsar guardar
    if (pet.serie && await enFV(page, "return (document.body.innerText||'').replace(/\\s+/g,' ').includes('asignar la serie '+a0+' a la factura');", pet.serie)) {
      await ver('aviso de NIF vacío'); await enFV(page, "const b=boton('Aceptar'); if(b) b.click();"); await espera(12000);
    }
    // Aviso del límite de la factura simplificada (400 €): solo tiene «Aceptar». Se cierra y se mira qué hace AmbarX
    if (await enFV(page, "return /debe ser inferior o igual a/.test(document.body.innerText||'');")) { await ver('aviso de límite'); await enFV(page, "const b=boton('Aceptar'); if(b) b.click();"); await espera(8000); }
    const g = await ver('tras guardar');
    await fb('PATCH', ruta, { estado: /\/nuevo$/.test(g.url) ? 'revisar' : 'guardado', hecho: ahoraLocal(), url: g.url, avisos: g.avisos || null });
    log('Factura de venta: tras guardar ' + g.url + ' ' + g.avisos);
    await verLista().catch(e => log('Factura de venta, lista: ' + e.message));
  } catch (e) {
    log('Factura de venta: ' + e.message);
    if (page) await ver('error').catch(() => {});
    await fb('PATCH', ruta, { estado: pulsado ? 'revisar' : 'error', error: e.message.slice(0, 400), hora: ahoraLocal() }).catch(() => {});
  } finally { if (page) await page.close().catch(() => {}); fvOcupado = false; }
}

// Exploración de un informe de ventas (10-12-2026): genera el informe pedido igual que el script y guarda opciones y filas
async function explorarInformeVentas(browser) {
  const pet = await fb('GET', 'buscaflor/peticiones/explorarInforme').catch(() => null);
  if (!pet || pet.estado !== 'pedida') return;
  await fb('PATCH', 'buscaflor/peticiones/explorarInforme', { estado: 'enCurso', empezado: ahoraLocal() }).catch(() => {});
  let page = null;
  try {
    page = await browser.newPage();
    await abrirAmbarx(page, 'explorar informe');
    await irAmbarx(page, pet.ruta); await espera(5000);
    const r = await page.evaluate(new Function('pet', HONDO + `return (async () => {
      const espera = ms => new Promise(r => setTimeout(r, ms));
      const hasta = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = null; try { v = fn(); } catch (e) {} if (v) return v; await espera(500); } return null; };
      const sel = await hasta(() => hondo(document, 'vaadin-select').find(s => s.label === 'Formato'), 30000);
      if (!sel) return { error: 'sin select' };
      sel.opened = true; await espera(1500);
      const opciones = hondo(document, 'vaadin-select-item').map(i => (i.value + '=' + (i.textContent || '').trim()));
      sel.opened = false; await espera(500);
      if (pet.soloOpciones) return { opciones, antesValor: sel.value };
      const antesValor = sel.value;
      sel.value = pet.formato; sel.dispatchEvent(new CustomEvent('value-changed', { detail: { value: pet.formato } })); sel.dispatchEvent(new Event('change', { bubbles: true }));
      await espera(700);
      const dps = hondo(document, 'vaadin-date-picker').filter(d => /^(Desde|Hasta)$/.test(d.label || ''));
      for (const d of dps) { d.value = d.label === 'Desde' ? pet.desde : pet.hasta; d.dispatchEvent(new CustomEvent('change', { bubbles: true })); await espera(400); }
      await espera(600);
      const gen = hondo(document, 'vaadin-button').find(b => /Generar informe/i.test(b.textContent));
      const antes = new Set(hondo(document, 'a[href*="dynamic/resource"]').map(a => a.href));
      gen.click();
      const pdf = await hasta(() => hondo(document, 'a[href*="dynamic/resource"]').find(a => !antes.has(a.href)) || (hondo(document,'*').some(e => e.childElementCount === 0 && /Ha ocurrido un error/i.test(e.textContent || '')) ? 'error' : null), 150000);
      if (!pdf || pdf === 'error') return { opciones, antesValor, error: 'no genera: ' + pdf };
      if (pet.pdf) {   // 10-12-2026: el PDF del informe tal cual, para mandarlo a la gestoría
        const buf = await fetch(pdf.href, { credentials: 'include' }).then(r => r.arrayBuffer());
        let bin = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 32768) bin += String.fromCharCode.apply(null, u.subarray(i, i + 32768));
        return { opciones, pdf64: btoa(bin), bytes: u.length };
      }
      const tt = hondo(document, 'vaadin-tooltip').find(t => /Descargar como HTML/i.test(t.text || t.textContent || ''));
      const bH = tt && (tt.target || (tt.getAttribute('for') && document.getElementById(tt.getAttribute('for'))));
      if (!bH) return { opciones, error: 'sin boton html' };
      const antesH = new Set(hondo(document, 'a[href*="dynamic/resource"]').map(a => a.href));
      bH.click();
      const h = await hasta(() => hondo(document, 'a[href*="dynamic/resource"]').find(a => /\\.html?/i.test(a.href) && !antesH.has(a.href)), 90000);
      if (!h) return { opciones, error: 'sin html' };
      const txt = await fetch(h.href, { credentials: 'include' }).then(r => r.text());
      const d = new DOMParser().parseFromString(txt, 'text/html');
      const filas = [...d.querySelectorAll('tr')].filter(tr => !tr.querySelector('tr')).map(tr => [...tr.children].map(td => (td.textContent || '').replace(/\\s+/g, ' ').trim()).filter(x => x !== '')).filter(r => r.length);
      return { opciones, antesValor, n: filas.length, filas: filas.slice(0, pet.todas ? 8000 : 40).map(r => (pet.todas ? '' : r.length + ': ') + r.join(' | ').slice(0, 300)), largo: txt.length, inicio: txt.replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').slice(0, 1500) };
    })();`), pet);
    await fb('PUT', 'buscaflor/exploraciones/informe', { hora: ahoraLocal(), pet, ...r });
    await fb('PATCH', 'buscaflor/peticiones/explorarInforme', { estado: 'hecha', hecho: ahoraLocal() }).catch(() => {});
    log('Explorar informe: hecho');
  } catch (e) { log('Explorar informe: error', e.message); await fb('PATCH', 'buscaflor/peticiones/explorarInforme', { estado: 'error', error: e.message }).catch(() => {}); }
  finally { if (page) await page.close().catch(() => {}); }
}
// Lectura del histórico de ventas (30-12-2026, Javier: «Añade lo de los albaranes»). SOLO LEE: genera en AmbarX los informes
// detallados de albaranes y de facturas de venta, mes a mes desde enero de 2025, y guarda las filas en la carpeta
// lecturas-ventas de este PC (nada en Firebase). Sirve para contar cada albarán en su fecha y no en la factura de fin de mes.
// Despacio: 2 minutos de descanso entre informes. 30-12 (Javier: «Puedes ponerte a trabajar ahora con él. Que ahora mismo hay poco
// trabajo»): también por la mañana. Si AmbarX va lento o falla, descansa 15 minutos para no estorbar al reparto, al stock ni a las etiquetas.
// Orden: primero los meses de campaña, los dos años juntos.
// Si un mes falla dos veces se parte en dos quincenas; si falla la quincena tres veces, se deja apuntado y se sigue.
// Cuando está todo leído no hace nada más. Para repetir un mes: borrar su fichero y su línea de estado.json.
const HV_DIR = path.join(DIR, 'lecturas-ventas'), HV_DESDE = '2025-01-01', HV_HASTA = '2026-12-29';
let hvOcupado = false, hvUltimo = 0, hvFin = false, hvDescanso = 2 * 60000;
const HV_MESES = [2, 3, 4, 10, 5, 6, 9, 11, 12, 1, 7, 8];
function hvTareas(fallos) {
  const out = [];
  for (const m of HV_MESES) for (let a = +HV_DESDE.slice(0, 4); a <= +HV_HASTA.slice(0, 4); a++) {
    const mes = a + '-' + String(m).padStart(2, '0');
    const fin = mes + '-' + String(new Date(a, m, 0).getDate()).padStart(2, '0'), hasta = fin < HV_HASTA ? fin : HV_HASTA;
    for (const [tipo, ruta, formato] of [['alb', 'informe/albaranesventa', '2'], ['fac', 'informe/facturasventa', '5']]) {
      const id = tipo + '_' + mes, t = { tipo, ruta, formato };
      if ((fallos[id] || 0) < 2) out.push({ id, desde: mes + '-01', hasta, max: 2, ...t });
      else out.push({ id: id + '_a', desde: mes + '-01', hasta: mes + '-15', max: 3, ...t }, { id: id + '_b', desde: mes + '-16', hasta, max: 3, ...t });
    }
  }
  return out;
}
function hvHoraLibre() {
  const d = new Date(), t = d.getHours() * 60 + d.getMinutes(), man = new Date(d.getTime() + 864e5);
  if (man.getDate() === 1 && t >= 19 * 60) return false;   // último día del mes: facturación automática de albaranes
  const ocupada = [[14 * 60 + 58, 15 * 60 + 20], [18 * 60 + 58, 19 * 60 + 40], [20 * 60 + 58, 21 * 60 + 40]];   // Verdnatura, compras nacionales y cierre del día
  return !ocupada.some(([a, b]) => t >= a && t < b);
}
async function leerHistoricoVentas(browser) {
  if (hvFin || hvOcupado || cobOcupado || fvOcupado || Date.now() - hvUltimo < hvDescanso) return;
  hvOcupado = true;
  let page = null, tarea = null, fallos = {};
  const fEstado = path.join(HV_DIR, 'estado.json');
  try {
    fs.mkdirSync(HV_DIR, { recursive: true });
    try { fallos = JSON.parse(fs.readFileSync(fEstado, 'utf8')).fallos || {}; } catch (e) {}
    const todas = hvTareas(fallos), hecha = t => fs.existsSync(path.join(HV_DIR, t.id + '.json'));
    const pendientes = todas.filter(t => !hecha(t) && (fallos[t.id] || 0) < t.max);
    if (!pendientes.length) { hvFin = true; log('Histórico de ventas: todo leído'); return; }
    if (!hvHoraLibre()) return;
    tarea = pendientes[0]; hvUltimo = Date.now(); hvDescanso = 2 * 60000;
    page = await browser.newPage();
    page.on('dialog', d => (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => {}));
    await abrirAmbarx(page, 'histórico de ventas');
    const abrir = Date.now() - hvUltimo;
    if (abrir > 45000) { hvDescanso = 15 * 60000; log('Histórico de ventas: AmbarX tarda ' + Math.round(abrir / 1000) + ' s en abrir; descanso 15 min'); return; }
    await irAmbarx(page, tarea.ruta); await espera(5000);
    const r = await page.evaluate(new Function('pet', HONDO + `return (async () => {
      const espera = ms => new Promise(r => setTimeout(r, ms));
      const hasta = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = null; try { v = fn(); } catch (e) {} if (v) return v; await espera(700); } return null; };
      const sel = await hasta(() => hondo(document, 'vaadin-select').find(s => s.label === 'Formato'), 30000);
      if (!sel) return { error: 'no se abre el informe' };
      sel.value = pet.formato; sel.dispatchEvent(new CustomEvent('value-changed', { detail: { value: pet.formato } })); sel.dispatchEvent(new Event('change', { bubbles: true }));
      await espera(700);
      const dps = hondo(document, 'vaadin-date-picker').filter(d => /^(Desde|Hasta)$/.test(d.label || ''));
      if (dps.length < 2) return { error: 'no encuentro las fechas' };
      for (const d of dps) { d.value = d.label === 'Desde' ? pet.desde : pet.hasta; d.dispatchEvent(new CustomEvent('change', { bubbles: true })); await espera(500); }
      await espera(600);
      if (sel.value !== pet.formato || dps.some(d => d.value !== (d.label === 'Desde' ? pet.desde : pet.hasta))) return { error: 'no se han podido poner formato y fechas' };
      const enlaces = () => hondo(document, 'a[href*="dynamic/resource"]');
      const gen = hondo(document, 'vaadin-button').find(b => /Generar informe/i.test(b.textContent));
      if (!gen) return { error: 'no encuentro «Generar informe»' };
      const antes = new Set(enlaces().map(a => a.href));
      gen.click();
      const pdf = await hasta(() => hondo(document, '*').some(e => e.childElementCount === 0 && /Ha ocurrido un error/i.test(e.textContent || '')) ? 'error' : enlaces().find(a => /[.]pdf/i.test(a.href) && !antes.has(a.href)), 240000);
      if (!pdf || pdf === 'error') return { error: pdf ? 'AmbarX dice «Ha ocurrido un error»' : 'AmbarX no lo genera en 4 min' };
      const tt = hondo(document, 'vaadin-tooltip').find(t => /Descargar como HTML/i.test(t.text || t.textContent || ''));
      const bH = tt && (tt.target || (tt.getAttribute('for') && document.getElementById(tt.getAttribute('for'))));
      if (!bH) return { error: 'no encuentro «Descargar como HTML»' };
      const antesH = new Set(enlaces().map(a => a.href));
      bH.click();
      const h = await hasta(() => enlaces().find(a => /[.]html?/i.test(a.href) && !antesH.has(a.href)), 120000);
      if (!h) return { error: 'AmbarX no lo da en HTML' };
      const txt = await fetch(h.href, { credentials: 'include' }).then(r => r.text());
      const filtro = (txt.replace(/<[^>]+>/g, ' ').match(/Se muestran los registros[^.]*/) || [''])[0].replace(/[ \\n\\r\\t]+/g, ' ').trim();
      const fES = f => f.slice(8) + '/' + f.slice(5, 7) + '/' + f.slice(0, 4);
      if (!filtro.includes(fES(pet.desde)) || !filtro.includes(fES(pet.hasta))) return { error: 'no trae las fechas pedidas (' + filtro.slice(0, 150) + ')' };
      const d = new DOMParser().parseFromString(txt, 'text/html');
      const filas = [...d.querySelectorAll('tr')].filter(tr => !tr.querySelector('tr')).map(tr => [...tr.children].map(td => (td.textContent || '').replace(/[ \\n\\r\\t\\u00a0]+/g, ' ').trim()).filter(x => x !== '')).filter(r => r.length);
      return { filtro, filas };
    })();`), tarea);
    if (r.error) throw new Error(r.error);
    if (!r.filas.length) throw new Error('informe sin filas');
    const f = path.join(HV_DIR, tarea.id + '.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify({ leido: ahoraLocal(), ...tarea, filtro: r.filtro, filas: r.filas })); fs.renameSync(f + '.tmp', f);
    if (Date.now() - hvUltimo > 200000) hvDescanso = 15 * 60000;
    log('Histórico de ventas: ' + tarea.id + ', ' + r.filas.length + ' filas (' + Math.round((Date.now() - hvUltimo) / 1000) + ' s); quedan ' + (pendientes.length - 1));
  } catch (e) {
    hvDescanso = 15 * 60000;
    log('Histórico de ventas: ' + (tarea ? tarea.id + ': ' : '') + e.message);
    if (tarea) { fallos[tarea.id] = (fallos[tarea.id] || 0) + 1; try { fs.writeFileSync(fEstado, JSON.stringify({ fallos, ultimo: { id: tarea.id, hora: ahoraLocal(), error: String(e.message).slice(0, 300) } })); } catch (e2) {} }
  } finally { if (page) await page.close().catch(() => {}); if (tarea) hvUltimo = Date.now(); hvOcupado = false; }
}

async function vigilarVerdnatura(browser) {
  const h = new Date(), hoy = ahoraLocal().slice(0, 10);
  for (const hv of [15, 21]) if (h.getDay() !== 0 && h.getHours() === hv && vnUltimoDia !== hoy + '_' + hv) { vnUltimoDia = hoy + '_' + hv; await leerVerdnatura(browser, hv + ':00'); await grabarVerdnatura(browser); return; }   // 15:00 y 21:00 (Javier, 01-12-2026)
  const p = await fb('GET', 'buscaflor/peticiones/verdnatura', undefined).catch(() => null);
  if (p && p.estado === 'pedida') { log('Verdnatura: petición desde la app'); await fb('PATCH', 'buscaflor/peticiones/verdnatura', { estado: 'enCurso' }).catch(() => {}); await leerVerdnatura(browser, 'pedido desde la app'); await grabarVerdnatura(browser); await fb('PATCH', 'buscaflor/peticiones/verdnatura', { estado: 'hecha', hecho: ahoraLocal() }).catch(() => {}); }
}

// Limpieza de Chrome huérfano (08-12-2026): si un Chrome anterior del robot se queda vivo, tiene bloqueado el perfil
// y el nuevo no arranca («Failed to launch the browser process»), en bucle hasta que alguien abre reiniciar.cmd.
// Antes de cada arranque se cierran los Chrome que usan el perfil del robot (lo mismo que hace reiniciar.cmd).
function limpiarChromeHuerfano() {
  try {
    const { execFileSync } = require('child_process');
    const perfil = PERFIL.replace(/'/g, "''");
    const ps = "$n=0; Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains('" + perfil.toLowerCase() + "') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $n++ }; $n";
    const n = parseInt(String(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 30000 })).trim(), 10) || 0;
    if (n) {
      log('Cerrados ' + n + ' procesos de Chrome huérfano que bloqueaban el perfil del robot');
      fb('POST', 'buscaflor/robotAvisos', { fecha: ahoraLocal(), tipo: 'reinicio', texto: 'El robot cerró un Chrome colgado y volvió a arrancar solo', visto: false }).catch(() => {});
    }
    for (const f of ['lockfile', 'SingletonLock']) { try { fs.unlinkSync(path.join(PERFIL, f)); } catch (e) {} }
  } catch (e) { log('Limpieza de Chrome huérfano: error', e.message); }
}

let fallosArranque = 0;
async function sesion() {
  await bajarScript();
  if (!VISIBLE) limpiarChromeHuerfano(); // antes de arrancar, ningún Chrome con este perfil es nuestro
  log('Arrancando Chrome' + (VISIBLE ? ' visible' : ' invisible') + ' con el script ' + version);
  let browser;
  try {
    browser = await puppeteer.launch({
    executablePath: CFG.chrome || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: VISIBLE ? false : 'new',
    userDataDir: PERFIL,
    defaultViewport: VISIBLE ? null : { width: 1400, height: 900 },
    args: ['--no-sandbox', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--no-first-run', '--no-default-browser-check', '--window-size=1400,900'],
    });
  } catch (e) {
    fallosArranque++;
    if (fallosArranque === 1 || fallosArranque % 20 === 0) log('No arranca Chrome (' + fallosArranque + ' intentos): ' + e.message.split('\n')[0] + '; limpio y reintento');
    throw e;
  }
  fallosArranque = 0;
  NAVEGADOR = browser; ultimaVuelta = Date.now();
  const page = (await browser.pages())[0] || await browser.newPage();
  // Teclado real para el script (p. ej. la CCO de «Enviar email», que no admite texto puesto por código)
  await page.exposeFunction('bfTeclear', async (texto, teclas) => { await page.keyboard.type(String(texto), { delay: 40 }); for (const t of (teclas || [])) { await espera(600); await page.keyboard.press(t); } await espera(600); return true; }).catch(e => log('bfTeclear:', e.message));
  // La clave de Firebase del robot se la pasa al script de su propio Chrome (solo en la página principal), para que no dependa de un inicio de sesión que caduca
  { const kf = claveFb(); if (kf) await page.evaluateOnNewDocument(k => { if (window.top === window.self) window.__bfClave = k; }, kf); }
  await page.evaluateOnNewDocument(c => { if (window.top === window.self) { try { (0, eval)(c); } catch (e) { console.error('[bf-robot] script', e); } } }, codigo);
  page.on('console', m => { const t = m.text(); if (/\[bf-|Error/i.test(t)) log('página:', t.slice(0, 300)); });
  page.on('dialog', d => { if (d.type() === 'beforeunload') { d.accept().catch(() => {}); return; } log('Diálogo (' + d.type() + '):', d.message().slice(0, 200)); d.dismiss().catch(() => {}); });
  await page.goto(URL_AMBARX, { waitUntil: 'domcontentloaded', timeout: 240000 }).catch(e => log('goto:', e.message));
  let ultimaRevisionScript = Date.now(), fallos = 0, sinConexionVueltas = 0;
  let primera = true, vueltas = 0;
  while (browser.isConnected()) {
    await espera(primera ? 8000 : 30000); primera = false; ultimaVuelta = Date.now();
    // Pausa pedida (buscaflor/peticiones/robotPausa {hasta:'AAAA-MM-DDTHH:MM'}): deja AmbarX en paz hasta esa hora
    { const pz = await fb('GET', 'buscaflor/peticiones/robotPausa').catch(() => null);
      if (pz && pz.hasta && ahoraLocal() < pz.hasta) {
        if (page.url() !== 'about:blank') { log('Robot en pausa hasta ' + pz.hasta + (pz.motivo ? ' (' + pz.motivo + ')' : '')); await page.goto('about:blank').catch(() => {}); }
        fb('PUT', 'buscaflor/peticiones/robot', { visto: ahoraLocal(), version, equipo: require('os').hostname(), pausaHasta: pz.hasta }).catch(() => {});
        continue;
      }
      if (page.url() === 'about:blank') { log('Fin de la pausa: vuelvo a AmbarX'); await page.goto(URL_AMBARX, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {}); continue; } }
    if (++vueltas % 20 === 0) log('Sigo en marcha (' + page.url().slice(0, 80) + ')');
    try {
      await Promise.race([vuelta(), espera(180000).then(() => { throw new Error('una vuelta tarda más de 3 min'); })]);
    } catch (e) { log('Error vigilando:', e.message); if (/3 min/.test(e.message)) await page.goto(URL_AMBARX, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {}); }
    if (reiniciarYa) { log('robot.js ha cambiado: reinicio para coger la versión nueva'); await browser.close().catch(() => {}); process.exit(1); }
  }
  log('Chrome se ha cerrado');
  async function vuelta() {
      if (await elegirEmpresaSiHaceFalta(page)) return;
      if (await entrarSiHaceFalta(page)) { await elegirEmpresaSiHaceFalta(page, true); return; }
      // 21-12-2026: si AmbarX se cae mientras el robot arranca, la página se queda en «Sin conexión» con el script vivo
      // (el latido sigue llegando) y ya no lee nada. Si se ve ese aviso dos vueltas seguidas, se recarga AmbarX.
      const sinConexion = await page.evaluate(() => {
        const t = document.body ? document.body.innerText.slice(0, 5000) : '';
        if (/sin conexi[oó]n|server connection lost|connection lost|servidor no disponible/i.test(t)) return true;
        const ci = document.querySelector('vaadin-connection-indicator');
        return !!(ci && (ci.hasAttribute('offline') || ci.hasAttribute('reconnecting')));
      }).catch(() => false);
      if (sinConexion) { if (++sinConexionVueltas >= 2) { log('AmbarX muestra «Sin conexión»: recargando'); sinConexionVueltas = 0; await page.goto(URL_AMBARX, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {}); return; } }
      else sinConexionVueltas = 0;
      const vivo = await page.evaluate(() => !!window.__bfRobot && !/sesión ha caducado|session expired/i.test(document.body ? document.body.innerText.slice(0, 3000) : '')).catch(() => false);
      if (!vivo) { if (++fallos >= 3) { log('La página no responde: recargando'); fallos = 0; await page.goto(URL_AMBARX, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {}); } }
      else fallos = 0;
      await vigilarLatido(page, browser).catch(e => log('Latido:', e.message));
      if (!VISIBLE) await vigilarVerdnatura(browser).catch(e => log('Verdnatura:', e.message));
      if (!VISIBLE && !cobOcupado) await altaArticulosPedidos(browser).catch(e => log('Alta de artículos:', e.message));
      if (!VISIBLE && !cobOcupado) await renombrarArticulosPedidos(browser).catch(e => log('Renombrar artículos:', e.message));
      if (!VISIBLE && !cobOcupado) await cambiarPvpPedidos(browser).catch(e => log('Cambiar P.V.P.:', e.message));
      if (!VISIBLE && !cobOcupado) await altaProveedoresPedidos(browser).catch(e => log('Alta de proveedores:', e.message));
      if (!VISIBLE && !cobOcupado) await altaClienteMirar(browser).catch(e => log('Alta cliente:', e.message));
      if (!VISIBLE && !cobOcupado) await explorarVentanaEmail(browser).catch(e => log('Ventana email:', e.message));
      if (!VISIBLE && !cobOcupado) await probarCcoEmail(browser).catch(e => log('Prueba CCO:', e.message));
      if (!VISIBLE && !cobOcupado) await probarFormatoEmail(browser).catch(e => log('Prueba formato:', e.message));
      // 10-12-2026: los vuelos ANTES de lanzar cobros. vigilarCobros pone cobOcupado=true al instante (no se espera), así que
      // con el orden anterior grabarVuelos no llegaba a ejecutarse nunca.
      if (!VISIBLE && !cobOcupado) await grabarVuelos(browser).catch(e => log('Vuelos:', e.message));
      if (!VISIBLE && !cobOcupado) await grabarComprasNacionales(browser).catch(e => log('Compras nacionales:', e.message));
      if (!VISIBLE && !cobOcupado) await revisarComprasMirar(browser).catch(e => log('Revisión compras:', e.message));
      if (!VISIBLE && !cobOcupado) await explorarInformeVentas(browser).catch(e => log('Explorar informe:', e.message));
      if (!VISIBLE && !cobOcupado) facturaVentaPedida(browser).catch(e => log('Factura de venta:', e.message));   // sin await: puede tardar más de 3 min
      if (!VISIBLE) leerHistoricoVentas(browser).catch(e => log('Histórico de ventas:', e.message));   // sin await: puede tardar más de 3 min
      if (!VISIBLE) vigilarCobros(browser).catch(e => log('Cobros:', e.message));
      if (Date.now() - ultimaRevisionScript > 30 * 60000) {
        ultimaRevisionScript = Date.now();
        await actualizarRobot(); // si cambia, el vigilante de mtime reinicia el robot en ≤1 min
        if (await bajarScript()) { log('Hay versión nueva del script (' + version + '): reiniciando'); await browser.close().catch(() => {}); return; }
      }
  }
}


// Vigilante del latido (26-11-2026): el script de la página escribe cada poco buscaflor/peticiones/agenteStock/visto.
// Si lleva más de 4 min sin hacerlo aunque la página «viva», se recarga; si tras recargar sigue mudo 4 min más, se reinicia Chrome.
// El robot escribe además su propio latido en buscaflor/peticiones/robot para que la app distinga «robot caído» de «página colgada».
let latidoRecargado = 0, latidoEscrito = 0;
async function vigilarLatido(page, browser) {
  const ahora = Date.now();
  if (ahora - latidoEscrito > 55000) { latidoEscrito = ahora; fb('PUT', 'buscaflor/peticiones/robot', { visto: ahoraLocal(), version, equipo: require('os').hostname() }).catch(() => {}); }
  const a = await fb('GET', 'buscaflor/peticiones/agenteStock');
  if (!a || !a.visto) return;
  const visto = new Date(a.visto + 'Z').getTime() + new Date().getTimezoneOffset() * 60000;
  const edad = ahora - visto;
  if (edad < 4 * 60000) { latidoRecargado = 0; return; }
  if (!latidoRecargado) { latidoRecargado = ahora; log('El script lleva ' + Math.round(edad / 60000) + ' min sin latido: recargo la página'); await page.goto(URL_AMBARX, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {}); return; }
  if (ahora - latidoRecargado > 4 * 60000) { latidoRecargado = 0; log('Sigue sin latido tras recargar: reinicio Chrome'); await browser.close().catch(() => {}); }
}

// Autoactualización de robot.js desde GitHub (21-12-2026, Javier: «SI, HAZLO»). Cada 30 min baja robot/robot.js de main;
// si es distinto, pasa `node --check`, trae las funciones clave y no es mucho más corto, guarda el actual como
// robot.js.anterior y lo sustituye. El vigilante de mtime (abajo) reinicia el robot con la versión nueva.
// Para volver atrás: copiar robot.js.anterior encima de robot.js (y revertir el cambio en GitHub, o volvería a bajarlo).
const URL_ROBOT = 'https://raw.githubusercontent.com/diazjavierme-art/buscaflor-agente/main/robot/robot.js';
async function actualizarRobot() {
  try {
    const r = await fetch(URL_ROBOT + '?t=' + Date.now());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const nuevo = await r.text();
    const actual = fs.readFileSync(__filename, 'utf8');
    if (nuevo === actual) return false;
    if (nuevo.length < actual.length * 0.7) throw new Error('la versión de GitHub es mucho más corta (' + nuevo.length + ' frente a ' + actual.length + '): no la pongo');
    for (const m of ['async function sesion(', 'function actualizarRobot(', 'grabarComprasNacionales', 'altaArticulosPedidos'])
      if (nuevo.indexOf(m) < 0) throw new Error('a la versión de GitHub le falta «' + m + '»: no la pongo');
    const tmp = path.join(DIR, 'robot.nuevo.js');
    fs.writeFileSync(tmp, nuevo);
    require('child_process').execFileSync(process.execPath, ['--check', tmp], { timeout: 30000 });
    fs.copyFileSync(__filename, path.join(DIR, 'robot.js.anterior'));
    fs.renameSync(tmp, __filename);
    log('robot.js actualizado desde GitHub (' + actual.length + ' → ' + nuevo.length + ' bytes); copia en robot.js.anterior');
    return true;
  } catch (e) { log('Autoactualización de robot.js:', e.message); return false; }
}

let reiniciarYa = false, NAVEGADOR = null, ultimaVuelta = Date.now();
function salir(motivo) {
  log(motivo);
  try { const p = NAVEGADOR && NAVEGADOR.process(); if (p) p.kill('SIGKILL'); } catch (e) {}
  setTimeout(() => process.exit(1), 1500);
}
try {
  const m0 = fs.statSync(__filename).mtimeMs;
  setInterval(() => {
    try { if (fs.statSync(__filename).mtimeMs !== m0) { salir('robot.js ha cambiado: reinicio para coger la versión nueva'); return; } } catch (e) {}
    if (!VISIBLE && Date.now() - ultimaVuelta > 6 * 60000) salir('El robot lleva más de 6 minutos parado: reinicio');
  }, 60000);
} catch (e) {}
(async () => {
  log('Robot de Buscaflor iniciado');
  for (;;) {
    try { await sesion(); } catch (e) { log('Error:', e.message); }
    if (VISIBLE) break;
    await espera(15000);
  }
})();
