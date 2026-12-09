// El corpus de UTF-8 (vectors/utf8-corpus.json, del oráculo scripts/utf8_oracle.py) contra el TextDecoder de Node:
// los dos leen cada subparte maximal inválida como un U+FFFD (GUIDELINES §5, U1). El corpus no quita el BOM (eso es
// U2): por eso `ignoreBOM: true`.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const corpus = JSON.parse(await readFile(new URL('../vectors/utf8-corpus.json', import.meta.url), 'utf8'));

test('el corpus trae 5000 casos numerados, de los tres tipos', () => {
  assert.equal(corpus.version, 1);
  assert.equal(corpus.casos.length, 5000);
  corpus.casos.forEach((caso, i) => assert.equal(caso.id, i + 1));
  const tipos = {};
  for (const { tipo } of corpus.casos) tipos[tipo] = (tipos[tipo] ?? 0) + 1;
  assert.deepEqual(Object.keys(tipos).sort(), ['aleatorio', 'fijo', 'json']);
  assert.equal(tipos.json, 2000);
});

test('el primer caso es la tabla 3-8 de Unicode', () => {
  const [primero] = corpus.casos;
  assert.deepEqual([...Buffer.from(primero.bytesBase64, 'base64')], [0x61, 0xf1, 0x80, 0x80, 0xe1, 0x80, 0xc2, 0x62, 0x80, 0x63, 0x80, 0xbf, 0x64]);
  assert.deepEqual(primero.esperado, [0x61, 0xfffd, 0xfffd, 0xfffd, 0x62, 0xfffd, 0x63, 0xfffd, 0xfffd, 0x64]);
});

test('el oráculo y el TextDecoder de Node dan lo mismo en todo el corpus', () => {
  const decodificador = new TextDecoder('utf-8', { ignoreBOM: true });
  const distintos = [];
  for (const caso of corpus.casos) {
    const texto = decodificador.decode(Buffer.from(caso.bytesBase64, 'base64'));
    const puntos = Array.from(texto, (c) => c.codePointAt(0));
    if (JSON.stringify(puntos) !== JSON.stringify(caso.esperado)) distintos.push({ id: caso.id, node: puntos, oraculo: caso.esperado });
  }
  assert.deepEqual(distintos.slice(0, 10), [], `${distintos.length} casos distintos`);
});

test('el corpus cubre bytes inválidos y válidos de más de un byte', () => {
  const conReemplazo = corpus.casos.filter((c) => c.esperado.includes(0xfffd)).length;
  const conMultibyte = corpus.casos.filter((c) => c.esperado.some((p) => p >= 0x80 && p !== 0xfffd)).length;
  assert.ok(conReemplazo > 4000, `${conReemplazo} casos con U+FFFD`);
  assert.ok(conMultibyte > 1000, `${conMultibyte} casos con caracteres válidos de más de un byte`);
});
