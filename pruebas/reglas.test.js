// Pruebas de las normas de stock. Se lanzan con:  node --test pruebas/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../reglas.js');

const HOY = '2026-12-02';

test('familia y unidad de cada flor', () => {
  const casos = [
    ['FREEDOM 60CM/25T', 'Rosas', 'paq.'],
    ['WHITE OHARA 50CM/10T', 'Rosas', 'paq.'],
    ['EXPLORER 70 CM 25', 'Rosas', 'paq.'],
    ['CLAVEL FANCY BURGUNDY', 'Clavel', 'tallos'],
    ['ALSTRO SELECT BLANCA', 'Alstroemeria', 'paq.'],
    ['PANICULATA 750 GR', 'Paniculata', 'paq.'],
    ['HORTENSIA BLANCA PREMIUM', 'Hortensia', 'tallos'],
    ['NARDOS GRANDES', 'Nardos', 'paq.'],
    ['EUCALIPTO BABY BLUE', 'Eucalipto', 'paq.'],
    ['HELECHO CUERO BOLSA', 'Verde', 'mazos'],
    ['CAJA CARTON ROSAS', 'Material y otros', 'uds'],
    ['PORTES', 'Material y otros', 'uds'],
    ['GERBERA RAQUETA MIXTA', 'Otras flores', 'paq.'],
    ['ASSORTED CAJA CESAR', 'Rosas', 'paq.'],
    ['PETALOS CLAVEL', 'Clavel', 'tallos'],
  ];
  for (const [d, fam, u] of casos) {
    assert.equal(R.familia(d).nombre, fam, d);
    assert.equal(R.unidad(d), u, d);
  }
});

test('una ficha con medida y tallos por paquete es rosa aunque la descripción no lo diga', () => {
  assert.equal(R.familia('MONDIAL', { medida: 60, tallosPaquete: 25 }).nombre, 'Rosas');
});

test('la hortensia va en tallos (antes Pedidos decía paquetes)', () => {
  assert.equal(R.unidad('HORTENSIA AZUL'), 'tallos');
});

const cli = { codigo: '1001', nombre: 'FLORISTERIA LIRIO' };
const pedido = (extra) => Object.assign({ cliente: cli, estado: 'abierto', creado: '2026-12-02T07:00:00', fechaEntrega: HOY,
  lineas: [{ codigo: '10', cantidad: 20 }] }, extra || {});
const doc = (estado, cant, abierto) => ({ cliente: { codigo: '1001' }, abierto: abierto || '2026-12-02T08:00:00', estado,
  cajas: { 1: { lineas: [{ codigo: '10', cantidad: cant }] } } });

test('pedido sin cajas: reserva todo lo pedido', () => {
  const P = { A: pedido() };
  assert.deepEqual(R.reservas(P, {}, { hoy: HOY }), { 10: 20 });
});

test('cajas impresas con el documento abierto: sigue reservando todo (AmbarX aún no las ha descontado)', () => {
  const P = { A: pedido() }, D = { d1: doc('abierto', 8) };
  assert.deepEqual(R.reservas(P, D, { hoy: HOY }), { 10: 20 });
});

test('cajas en un albarán cerrado: reserva solo lo que falta (AmbarX ya lo descontó)', () => {
  const P = { A: pedido() }, D = { d1: doc('albaran', 8) };
  assert.deepEqual(R.reservas(P, D, { hoy: HOY }), { 10: 12 });
});

test('ejemplo: 20 pedidos, 8 en un albarán cerrado, AmbarX con 50 → libre 50 − 12 = 38', () => {
  const P = { A: pedido() }, D = { d1: doc('albaran', 8) };
  assert.deepEqual(R.libre({ 10: { d: 'FREEDOM 60CM/25T', q: 50 } }, P, D, { hoy: HOY }), { 10: 38 });
});

test('pedidos cerrados, cancelados o terminados no reservan', () => {
  for (const estado of ['cerrado', 'cancelado', 'terminado']) {
    assert.deepEqual(R.reservas({ A: pedido({ estado }) }, {}, { hoy: HOY }), {}, estado);
  }
});

test('San Valentín solo reserva en su última semana', () => {
  const lejos = pedido({ campana: 'SV27', fechaEntrega: '2027-02-13' });
  assert.deepEqual(R.reservas({ A: lejos }, {}, { hoy: HOY }), {});
  assert.deepEqual(R.reservas({ A: lejos }, {}, { hoy: '2027-02-07' }), { 10: 20 });
});

test('pedido web (cliente WEB sin cajas en AmbarX): reserva todo hasta cerrarse', () => {
  const web = pedido({ cliente: { codigo: 'WEB77', nombre: 'WEB · FLORES ANA' }, origen: 'web' });
  assert.deepEqual(R.reservas({ W1: web }, { d1: doc('albaran', 8) }, { hoy: HOY }), { 10: 20 });
});

test('lo servido con una alternativa descuenta la línea', () => {
  const P = { A: pedido({ lineas: [{ codigo: '10', cantidad: 20, alternativas: ['11'] }] }) };
  const D = { d1: { cliente: { codigo: '1001' }, abierto: '2026-12-02T08:00:00', estado: 'factura', cajas: { 1: { lineas: [{ codigo: '11', cantidad: 5 }] } } } };
  assert.deepEqual(R.reservas(P, D, { hoy: HOY }), { 10: 15 });
});

test('dos pedidos del mismo cliente: las cajas van al de entrega más próxima', () => {
  const P = { hoy: pedido(), manana: pedido({ fechaEntrega: '2026-12-03' }) };
  const asig = R.asignarDocs(P, { d1: doc('albaran', 20) });
  assert.deepEqual(asig, { hoy: ['d1'], manana: [] });
  assert.deepEqual(R.reservas(P, { d1: doc('albaran', 20) }, { hoy: HOY }), { 10: 20 });
});

test('cajas impresas antes de crear el pedido no cuentan', () => {
  const P = { A: pedido() }, D = { d1: doc('albaran', 8, '2026-12-01T18:00:00') };
  assert.deepEqual(R.reservas(P, D, { hoy: HOY }), { 10: 20 });
});

test('contado genérico: solo cuentan las cajas vinculadas a mano', () => {
  const contado = { codigo: '9999', nombre: 'VENTA CONTADO' };
  const D = { d1: { cliente: contado, abierto: '2026-12-02T08:00:00', estado: 'albaran', cajas: { 1: { lineas: [{ codigo: '10', cantidad: 5 }] } } } };
  assert.deepEqual(R.reservas({ A: pedido({ cliente: contado }) }, D, { hoy: HOY }), { 10: 20 });
  assert.deepEqual(R.reservas({ A: pedido({ cliente: contado, docsVinculados: { d1: true } }) }, D, { hoy: HOY }), { 10: 15 });
});

test('excluirId: al editar un pedido no se cuenta su propia reserva', () => {
  const P = { A: pedido(), B: pedido({ cliente: { codigo: '2002', nombre: 'OTRO' } }) };
  assert.deepEqual(R.reservas(P, {}, { hoy: HOY, excluirId: 'A' }), { 10: 20 });
});

test('artículo reservado sin stock sale en negativo', () => {
  assert.deepEqual(R.libre({}, { A: pedido() }, {}, { hoy: HOY }), { 10: -20 });
});

test('estadoPedido: para el almacén cuentan todas las cajas, abiertas o cerradas', () => {
  const D = { d1: doc('abierto', 8) };
  const e = R.estadoPedido(pedido(), ['d1'], D);
  assert.equal(e.lineas[0].servido, 8);
  assert.equal(e.lineas[0].pendiente, 12);
  assert.equal(e.cajas, 1);
  assert.equal(e.completo, false);
});
