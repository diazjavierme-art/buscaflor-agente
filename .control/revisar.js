#!/usr/bin/env node
// Control de datos: busca claves y datos personales en las líneas que se AÑADEN.
// Uso: node .control/revisar.js            → lo preparado para guardar (git add)
//      node .control/revisar.js <desde>    → lo añadido desde ese commit hasta HEAD
// Nunca enseña el valor encontrado: los registros de GitHub son públicos.
// Falso positivo: añadir el comentario  dato-ok  en esa misma línea.
'use strict';
const { execFileSync } = require('child_process');

const LETRAS = 'TRWAGMYFPDXBNJZSQVHLCKE';
const nifValido = s => {
  const t = s.toUpperCase().replace(/[\s.-]/g, '');
  const n = t.slice(0, -1).replace(/^X/, '0').replace(/^Y/, '1').replace(/^Z/, '2');
  return LETRAS[Number(n) % 23] === t.slice(-1);
};
const ibanValido = s => {
  const t = s.toUpperCase().replace(/[\s-]/g, '');
  const n = (t.slice(4) + t.slice(0, 4)).replace(/[A-Z]/g, c => c.charCodeAt(0) - 55);
  let r = 0; for (const c of n) r = (r * 10 + Number(c)) % 97;
  return r === 1;
};
const EJEMPLOS = ['600123456', '612345678', '600000000', '666666666'];

const REGLAS = [
  ['clave de Anthropic', /sk-ant-[\w-]{20,}/g],
  ['clave de OpenAI', /\bsk-(?:proj-)?[A-Za-z0-9]{32,}/g],
  ['token de GitHub', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,})/g],
  ['clave de Google', /\b(?:GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,}|1\/\/0[\w-]{30,})/g],
  ['clave de AWS', /\bAKIA[0-9A-Z]{16}\b/g],
  ['clave de Stripe', /\b[sr]k_live_\w{16,}/g],
  ['clave de Supabase o token JWT', /\beyJ[\w-]{15,}\.eyJ[\w-]{15,}\.[\w-]+|\bsb_secret_\w{16,}/g],
  ['clave privada', /-----BEGIN [A-Z ]*PRIVATE KEY/g],
  ['NIF o NIE', /(?<![\w])(?:[XYZ][ -]?\d{7}|\d{8}|\d{2}\.\d{3}\.\d{3})[ -]?[A-HJ-NP-TV-Z](?![\w])/gi, nifValido],
  ['cuenta bancaria (IBAN)', /\bES\d{2}(?:[ -]?\d{4}){5}\b/gi, ibanValido],
  ['teléfono móvil', /(?<![\w./-])(?:(?:\+|00)34[ -]?)?[67]\d{2}(?:[ -]?\d{3}){2}(?![\w./-]*\d)/g,
    s => !EJEMPLOS.includes(s.replace(/\D/g, '').slice(-9))],
  ['PIN escrito en el código', /\bpin["']?\s*[:=]\s*["']\d{4,8}["']/gi],
];

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });

function revisarLinea(l) {
  if (/\bdato-ok\b/.test(l)) return [];
  const r = [];
  for (const [nombre, re, valida] of REGLAS)
    for (const m of l.matchAll(re)) if (!valida || valida(m[0])) { r.push(nombre); break; }
  return r;
}

function revisarDiff(diff) {
  const fallos = []; let f = '', n = 0, cabecera = true;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) { cabecera = true; continue; }
    if (l.startsWith('@@')) { cabecera = false; n = Number(/\+(\d+)/.exec(l)[1]); continue; }
    if (cabecera) { if (l.startsWith('+++ ')) f = l.slice(4).replace(/^"?b\//, '').replace(/"$/, ''); continue; }
    if (l[0] === '+') { for (const q of revisarLinea(l.slice(1))) fallos.push({ f, n, q }); n++; }
    else if (l[0] === ' ') n++;
  }
  return fallos;
}

module.exports = { revisarLinea, revisarDiff };

if (require.main === module) {
  const desde = process.argv[2];
  const comun = ['--no-color', '--no-ext-diff', '-U0'];
  const rutas = ['--', '.', ':(exclude,glob)**/*.min.js'];
  // Con <desde> se mira commit a commit: un dato añadido y quitado después también queda en el historial.
  const diff = desde
    ? git('log', '-p', '-m', '--first-parent', '--format=', ...comun, desde + '..HEAD', ...rutas)
    : git('diff', '--cached', ...comun, ...rutas);
  const fallos = revisarDiff(diff);
  if (!fallos.length) { console.log('Control de datos: todo bien.'); process.exit(0); }
  console.error('Control de datos: hay ' + fallos.length + ' posible(s) dato(s) que no deben estar en el código:');
  for (const x of fallos) console.error('  ' + x.f + ':' + x.n + '  ' + x.q);
  console.error('\nQuítalo del código. Si es un falso positivo, añade el comentario dato-ok en esa línea.');
  if (desde) console.error('Si ya se ha subido, dalo por público: cambia la clave o avisa a Javier.');
  process.exit(1);
}
