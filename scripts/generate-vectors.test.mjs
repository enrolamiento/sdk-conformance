// Pruebas del repo: los vectores guardados son los que produce el SDK de Node de referencia.
// Correr con `node --test "scripts/*.test.mjs"` (el SDK se toma de ENROLAMIENTO_SDK o de node_modules/enrolamiento).

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { ARCHIVOS, generarVectores, serializar } from './generate-vectors.mjs';

const RAIZ = new URL('../', import.meta.url);

async function leerGuardado(archivo) {
  return readFile(new URL(`vectors/${archivo}`, RAIZ), 'utf8');
}

test('los vectores generados con el SDK de Node coinciden con los guardados', async () => {
  const generados = await generarVectores();
  assert.deepEqual(Object.keys(generados).sort(), [...ARCHIVOS].sort());
  for (const archivo of ARCHIVOS) {
    const guardado = await leerGuardado(archivo);
    assert.equal(serializar(generados[archivo]), guardado, `vectors/${archivo} no coincide: corra \`npm run generate\``);
  }
});

test('cada archivo de vectores tiene el formato { version: 1, casos: [{ nombre, entrada, esperado }] }', async () => {
  for (const archivo of ARCHIVOS) {
    const vectores = JSON.parse(await leerGuardado(archivo));
    assert.deepEqual(Object.keys(vectores), ['version', 'casos'], archivo);
    assert.equal(vectores.version, 1, archivo);
    assert.ok(vectores.casos.length > 0, archivo);
    const nombres = new Set();
    for (const caso of vectores.casos) {
      assert.deepEqual(Object.keys(caso), ['nombre', 'entrada', 'esperado'], `${archivo}: ${caso.nombre}`);
      assert.ok(!nombres.has(caso.nombre), `${archivo}: nombre repetido ${caso.nombre}`);
      nombres.add(caso.nombre);
    }
  }
});

test('webhooks.json trae los 6 casos', async () => {
  const { casos } = JSON.parse(await leerGuardado('webhooks.json'));
  const porNombre = new Map(casos.map((caso) => [caso.nombre, caso]));
  const requeridos = {
    'firma válida': true,
    'firmado con otro secreto': false,
    'cuerpo alterado': false,
    'fecha vencida': false,
    'sin firma': false,
    'aviso de prueba ("prueba": true)': true,
  };
  for (const [nombre, valido] of Object.entries(requeridos)) {
    const caso = porNombre.get(nombre);
    assert.ok(caso, `falta el caso «${nombre}»`);
    assert.equal(caso.esperado.valido, valido, nombre);
    for (const clave of ['cuerpoBase64', 'cabeceras', 'secreto', 'ahora']) assert.ok(clave in caso.entrada, `${nombre}: ${clave}`);
    if (valido) assert.equal(typeof caso.esperado.evento, 'object', nombre);
    else assert.equal(caso.esperado.evento, undefined, nombre);
  }
  assert.equal(porNombre.get('aviso de prueba ("prueba": true)').esperado.evento.prueba, true);
});

test('reintentos.json cubre caf.descargar sin repetición ante red caída', async () => {
  const { casos } = JSON.parse(await leerGuardado('reintentos.json'));
  const caso = casos.find(
    (c) => c.entrada.operacion === 'caf_v1_descargar' && c.entrada.respuestas.length >= 1 && c.entrada.respuestas[0].red === true,
  );
  assert.ok(caso, 'falta caf_v1_descargar con error de red');
  assert.equal(caso.entrada.metodo, 'caf.descargar');
  assert.deepEqual(caso.esperado, { intentos: 1, lanza: 'ErrorDeConexion' });
});

test('parametros.json dice sugerencia: null cuando el SDK no propone ninguna clave', async () => {
  const { casos } = JSON.parse(await leerGuardado('parametros.json'));
  const caso = casos.find((c) => c.nombre === 'dos ediciones no sugieren (ambeinte)');
  assert.ok(caso, 'falta el caso de dos ediciones');
  assert.deepEqual(caso.esperado, { envia: false, error: 'ErrorDeConfiguracion', sugerencia: null });
});

test('reintentos.json: solo la lista manual o nunca detiene el reintento', async () => {
  const { casos } = JSON.parse(await leerGuardado('reintentos.json'));
  for (const [nombre, codigo] of [
    ['código manual no se reintenta', 'CERT_ERROR'],
    ['código nunca no se reintenta', 'CERT_EXPIRADO'],
  ]) {
    const caso = casos.find((c) => c.nombre === nombre);
    assert.ok(caso, `falta «${nombre}»`);
    const [respuesta] = caso.entrada.respuestas;
    assert.equal(respuesta.cabeceras['X-Codigo-Error'], codigo, nombre);
    // Con X-Reintentable: si, sin la lista el SDK reintentaría (la operación es idempotente).
    assert.equal(respuesta.cabeceras['X-Reintentable'], 'si', nombre);
    assert.deepEqual(caso.esperado, { intentos: 1, lanza: 'ErrorDeNegocio' }, nombre);
  }
});

test('reintentos.json registra un 429 sin código en caf.descargar', async () => {
  const { casos } = JSON.parse(await leerGuardado('reintentos.json'));
  const caso = casos.find(
    (c) => c.entrada.operacion === 'caf_v1_descargar' && c.entrada.respuestas[0].status === 429 && !c.entrada.respuestas[0].cabeceras?.['X-Codigo-Error'],
  );
  assert.ok(caso, 'falta el 429 sin código en caf_v1_descargar');
});
