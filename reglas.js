/* ══ REGLAS DE BUSCAFLOR ══════════════════════════════════════════════════════════════════════
   El único sitio donde están las normas del stock. Lo usan la app de pedidos, el cuadro de mando y
   el script de AmbarX (que deja el libre en Firebase para la web). Si cambia una norma, se cambia aquí.

   Normas (decididas por Javier el 01-12-2026):
   - El stock real es el de AmbarX (buscaflor/stockAmbarx). Lo que viene en camino no cuenta.
   - LIBRE = stock de AmbarX − reservas de los pedidos abiertos (los de la app y los de la web).
   - Un pedido abierto reserva lo pedido menos lo que ya salió en albaranes/facturas CERRADOS. Las cajas
     impresas de un documento todavía abierto siguen reservadas: AmbarX aún no las ha descontado.
   - Los pedidos de San Valentín (campana SV27) solo reservan en su última semana antes de la entrega.
   - Lo apuntado en papel no reserva nada.
   - Unidades (la de venta de AmbarX): clavel y hortensia por tallo; rosa, garden rose, alstroemeria,
     nardo, paniculata y eucalipto por paquete; verdes por mazo; material por unidad.

   Funciona igual en el navegador (window.Reglas) y en Node (require('./reglas.js')).
   ES5 a propósito: las páginas de la app están escritas así.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.Reglas = fabrica();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '1.0.0';

  /* ── Familias y unidades ──
     Se mira la descripción de AmbarX en este orden; gana la primera que encaja. */
  var MATERIAL = /TARRINA|BOLSA|CUBO|PALET|CAJA|PAPEL|CINTA|CELOFAN|BLONDA|ESPONJA|PORTE|TRANSPORTE|ALQUILER|COMUNIDAD|TIPSA/;
  var FAMILIAS = [
    { nombre: 'Clavel',           unidad: 'tallos',   corta: 'tallos', re: /CLAVEL/ },
    { nombre: 'Alstroemeria',     unidad: 'paquetes', corta: 'paq.',   re: /ALSTRO/ },
    { nombre: 'Paniculata',       unidad: 'paquetes', corta: 'paq.',   re: /PANICUL|GYPSO/ },
    { nombre: 'Hortensia',        unidad: 'tallos',   corta: 'tallos', re: /HORTENS/ },
    { nombre: 'Nardos',           unidad: 'paquetes', corta: 'paq.',   re: /NARDO/ },
    { nombre: 'Eucalipto',        unidad: 'paquetes', corta: 'paq.',   re: /EUCALIP/ },
    { nombre: 'Verde',            unidad: 'mazos',    corta: 'mazos',  re: /HELECHO|LENTISCO|TUYA|ESPARRAGUERA|RUSCUS|PITTOSPORUM/ },
    { nombre: 'Material y otros', unidad: 'uds',      corta: 'uds',    re: MATERIAL },
    // Rosa y garden rose: «FREEDOM 60CM/25T», «WHITE OHARA 50CM/10T», «… 25 TALLOS»
    { nombre: 'Rosas',            unidad: 'paquetes', corta: 'paq.',   re: /CM\s*\/?\s*\d+\s*T\b|\d+\s*CM\b.*\b25\b|\d+\s*TALLOS/ },
    { nombre: 'Otras flores',     unidad: 'paquetes', corta: 'paq.',   re: /.*/ }
  ];
  var ORDEN_FAMILIAS = FAMILIAS.map(function (f) { return f.nombre; });

  // articulo (opcional): ficha de buscaflor/articulos/items; si trae medida y tallos por paquete es rosa.
  function familia(descripcion, articulo) {
    var d = String(descripcion || (articulo && articulo.descripcion) || '').toUpperCase();
    // «ASSORTED …» es rosa sin dar de alta, aunque diga «CAJA»
    if (/\bASSORTED\b/.test(d)) return FAMILIAS.filter(function (f) { return f.nombre === 'Rosas'; })[0];
    for (var i = 0; i < FAMILIAS.length; i++) {
      var f = FAMILIAS[i];
      if (f.nombre === 'Rosas' && articulo && articulo.medida && articulo.tallosPaquete && !MATERIAL.test(d)) return f;
      if (f.re.test(d)) return f;
    }
    return FAMILIAS[FAMILIAS.length - 1];
  }
  function unidad(descripcion, articulo) { return familia(descripcion, articulo).corta; }

  /* ── Utilidades ── */
  function lista(x) { return Array.isArray(x) ? x.filter(Boolean) : (x ? Object.keys(x).map(function (k) { return x[k]; }).filter(Boolean) : []); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hoyISO(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function sumarDias(iso, n) { var d = new Date(iso.slice(0, 10) + 'T12:00:00'); d.setDate(d.getDate() + n); return hoyISO(d); }
  function docCerrado(doc) { return !!(doc && doc.estado && doc.estado !== 'abierto'); }

  /* ── Pedidos y cajas ── */
  // Cliente «contado» genérico o sin código: sus cajas se vinculan a mano.
  function esContado(cli) { return !cli || !cli.codigo || /^\s*VENTA\s+CONTADO\s*$/i.test(cli.nombre || ''); }
  function esSV(p) { return !!(p && p.campana === 'SV27'); }
  // ¿Este pedido reserva stock hoy? Solo los abiertos; San Valentín, solo en su última semana.
  function reserva(p, hoy) {
    if (!p || p.estado !== 'abierto') return false;
    if (!esSV(p)) return true;
    return (p.fechaEntrega || '') <= sumarDias(hoy || hoyISO(), 7);
  }
  // ¿Puede este documento de cajas ser de este pedido? (mismo cliente, impreso mientras el pedido estaba vigente)
  function pedidoValeParaDoc(p, d) {
    if (!p || !p.cliente || p.estado === 'cancelado' || !d || !d.cliente) return false;
    if (String(d.cliente.codigo) !== String(p.cliente.codigo)) return false;
    if ((d.abierto || '') < (p.creado || '')) return false;
    if (p.estado !== 'abierto' && p.cerrado && (d.abierto || '') > p.cerrado) return false;
    return true;
  }
  // Reparte los documentos de cajas entre los pedidos: {idPedido: [idDoc…]}.
  // Si un cliente tiene varios pedidos, cada documento cuenta para el de entrega más próxima
  // entre los vigentes al imprimir. Los vinculados a mano cuentan siempre.
  function asignarDocs(pedidos, docs) {
    pedidos = pedidos || {}; docs = docs || {};
    var ids = Object.keys(pedidos), porPedido = {};
    ids.forEach(function (id) { porPedido[id] = {}; });
    Object.keys(docs).forEach(function (did) {
      var d = docs[did]; if (!d || !d.cliente) return;
      var mejor = null;
      ids.forEach(function (id) {
        var p = pedidos[id]; if (!p || esContado(p.cliente) || !pedidoValeParaDoc(p, d)) return;
        if (!mejor) { mejor = id; return; }
        var m = pedidos[mejor], fa = p.fechaEntrega || '', fb = m.fechaEntrega || '';
        if (fa < fb || (fa === fb && (p.creado || '') < (m.creado || ''))) mejor = id;
      });
      if (mejor) porPedido[mejor][did] = true;
    });
    ids.forEach(function (id) {
      var p = pedidos[id]; if (!p) return;
      Object.keys(p.docsVinculados || {}).forEach(function (did) { if (docs[did]) porPedido[id][did] = true; });
    });
    var out = {};
    ids.forEach(function (id) { out[id] = Object.keys(porPedido[id]); });
    return out;
  }
  // Reparte lo servido entre las líneas del pedido: primero el artículo exacto, luego sus alternativas;
  // lo que sobra de un artículo del pedido cuenta como servido de más en su línea.
  function repartirServido(lineasPedido, servido) {
    var resto = {}; Object.keys(servido || {}).forEach(function (c) { resto[c] = servido[c]; });
    var lineas = lista(lineasPedido).map(function (l) {
      return { codigo: l.codigo, alternativas: lista(l.alternativas).map(String), cantidad: +l.cantidad || 0, servido: 0, pedir: !!l.pedir, nota: l.nota || '' };
    });
    lineas.forEach(function (l) { var t = Math.min(resto[l.codigo] || 0, l.cantidad); l.servido += t; resto[l.codigo] = (resto[l.codigo] || 0) - t; });
    lineas.forEach(function (l) { l.alternativas.forEach(function (a) { var t = Math.min(resto[a] || 0, l.cantidad - l.servido); if (t > 0) { l.servido += t; resto[a] -= t; } }); });
    lineas.forEach(function (l) { if (resto[l.codigo] > 0) { l.servido += resto[l.codigo]; resto[l.codigo] = 0; } l.pendiente = Math.max(0, l.cantidad - l.servido); });
    var fuera = Object.keys(resto).filter(function (c) { return resto[c] > 0; }).map(function (c) { return { codigo: c, servido: resto[c] }; });
    return { lineas: lineas, fuera: fuera };
  }
  function sumarCajas(idsDocs, docs, soloCerrados) {
    var servido = {}, cajas = 0;
    idsDocs.forEach(function (id) {
      var d = docs[id]; if (!d || (soloCerrados && !docCerrado(d))) return;
      lista(d.cajas).forEach(function (caja) {
        cajas++;
        lista(caja.lineas).forEach(function (l) { servido[l.codigo] = (servido[l.codigo] || 0) + (+l.cantidad || 0); });
      });
    });
    return { servido: servido, cajas: cajas };
  }
  // Cómo va un pedido para el almacén (todas sus cajas, abiertas o no).
  function estadoPedido(p, idsDocs, docs) {
    docs = docs || {}; idsDocs = idsDocs || [];
    var s = sumarCajas(idsDocs, docs, false), cierres = [];
    idsDocs.forEach(function (id) { var d = docs[id]; if (docCerrado(d)) cierres.push(d.estado + (d.alerta ? ' ⚠' : '')); });
    var r = repartirServido(p && p.lineas, s.servido);
    var totP = r.lineas.reduce(function (a, l) { return a + l.cantidad; }, 0);
    var totS = r.lineas.reduce(function (a, l) { return a + Math.min(l.servido, l.cantidad); }, 0);
    return { docs: idsDocs, lineas: r.lineas, fuera: r.fuera, cajas: s.cajas, cierres: cierres,
             avance: totP ? totS / totP : 0, completo: r.lineas.length > 0 && r.lineas.every(function (l) { return l.pendiente === 0; }) };
  }
  // Lo que reserva un pedido, por artículo: lo pedido menos lo que ya salió en documentos cerrados.
  function reservaPedido(p, idsDocs, docs, hoy) {
    var r = {};
    if (!reserva(p, hoy)) return r;
    var s = sumarCajas(idsDocs || [], docs || {}, true);
    repartirServido(p.lineas, s.servido).lineas.forEach(function (l) { if (l.pendiente > 0) r[l.codigo] = (r[l.codigo] || 0) + l.pendiente; });
    return r;
  }
  // Reservas de todos los pedidos abiertos: {codigo: cantidad}. excluirId: para no contarse a sí mismo al editar.
  function reservas(pedidos, docs, opciones) {
    opciones = opciones || {};
    var asig = opciones.asignacion || asignarDocs(pedidos, docs), r = {};
    Object.keys(pedidos || {}).forEach(function (id) {
      if (id === opciones.excluirId) return;
      var rp = reservaPedido(pedidos[id], asig[id], docs, opciones.hoy);
      Object.keys(rp).forEach(function (c) { r[c] = (r[c] || 0) + rp[c]; });
    });
    return r;
  }
  // stock: {codigo: cantidad} o los items de stockAmbarx ({codigo: {d, q}}).
  function cantidadStock(it) { return it == null ? 0 : (typeof it === 'object' ? (+it.q || +it.cantidad || 0) : (+it || 0)); }
  // LIBRE por artículo = stock de AmbarX − reservas. Incluye artículos sin stock pero reservados (salen en negativo).
  function libre(stock, pedidos, docs, opciones) {
    stock = stock || {};
    var res = reservas(pedidos, docs, opciones), out = {};
    Object.keys(stock).forEach(function (c) { out[c] = cantidadStock(stock[c]) - (res[c] || 0); });
    Object.keys(res).forEach(function (c) { if (!(c in out)) out[c] = -res[c]; });
    return out;
  }

  return {
    VERSION: VERSION, FAMILIAS: FAMILIAS, ORDEN_FAMILIAS: ORDEN_FAMILIAS,
    familia: familia, unidad: unidad,
    esContado: esContado, esSV: esSV, reserva: reserva, docCerrado: docCerrado,
    asignarDocs: asignarDocs, repartirServido: repartirServido, estadoPedido: estadoPedido,
    reservaPedido: reservaPedido, reservas: reservas, cantidadStock: cantidadStock, libre: libre,
    hoyISO: hoyISO, lista: lista
  };
});
