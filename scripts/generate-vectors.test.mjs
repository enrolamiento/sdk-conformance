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

const HTML_CON_MENSAJE = 'El mensaje del error viene en HTML y no se muestra aquí; la respuesta completa está en el error.';
const HTML_DE_INTERMEDIARIO =
  'La API respondió con una página HTML y no con un error de la API; puede venir de un intermediario, como un firewall o un proxy.';
const DOSXX_NO_JSON =
  'La API respondió con éxito (status 2xx), pero con un cuerpo que no es JSON. La operación pudo realizarse: verifique su ' +
  'resultado antes de repetirla, porque repetirla podría hacerla dos veces (por ejemplo, timbrar folios otra vez). El SDK ' +
  'no la reintenta. La respuesta completa está en el error.';

async function casoDeErrores(nombre) {
  const { casos } = JSON.parse(await leerGuardado('errores.json'));
  const caso = casos.find((c) => c.nombre === nombre);
  assert.ok(caso, `falta el caso «${nombre}»`);
  return caso;
}

test('errores.json: un 2xx que no es JSON es un ErrorDeApi de la clase base, con el texto fijo', async () => {
  for (const nombre of ['200 con una página HTML: no es éxito', '200 con un JSON cortado']) {
    const { entrada, esperado } = await casoDeErrores(nombre);
    assert.equal(entrada.respuesta.status, 200, nombre);
    assert.equal(esperado.clase, 'ErrorDeApi', nombre);
    assert.deepEqual(esperado.jerarquia, ['ErrorDeApi', 'EnrolamientoError'], nombre);
    assert.equal(esperado.status, 200, nombre);
    assert.equal(esperado.codigo, null, nombre);
    assert.equal(esperado.subcodigo, null, nombre);
    assert.equal(esperado.reintentable, null, nombre);
    assert.equal(esperado.mensaje, DOSXX_NO_JSON, nombre);
  }
});

test('errores.json: el HTML nunca queda en mensaje, en ninguna familia', async () => {
  const esperados = [
    ['409 sin código con una página HTML', 'ErrorDeLimite', 'Se excedió el número de pedidos permitido.'],
    ['401 con una página HTML', 'ErrorDeAutenticacion', 'La API rechazó las credenciales.'],
    ['401 con Message HTML: el texto por omisión del 401', 'ErrorDeAutenticacion', 'La API rechazó las credenciales.'],
    ['código en cabecera con mensaje HTML', 'ErrorDeNegocio', HTML_CON_MENSAJE],
    ['código en cabecera y una página HTML sin el código', 'ErrorDeNegocio', HTML_CON_MENSAJE],
    ['código y subcódigo en el cuerpo con mensaje HTML', 'ErrorDeNegocio', HTML_CON_MENSAJE],
    ['error del framework con Message HTML', 'ErrorDeFramework', HTML_CON_MENSAJE],
    ['página HTML sin código: intermediario', 'ErrorDeNegocio', HTML_DE_INTERMEDIARIO],
  ];
  for (const [nombre, clase, mensaje] of esperados) {
    const { esperado } = await casoDeErrores(nombre);
    assert.equal(esperado.clase, clase, nombre);
    assert.equal(esperado.mensaje, mensaje, nombre);
  }
});

test('errores.json: un caso por cada borde de la detección de HTML, con un 500 sin código', async () => {
  const bordes = [
    ['borde: <header> no es HTML', false],
    ['borde: <bodyguard> no es HTML', false],
    ['borde: <html cortado al final es HTML', true],
    ['borde: <HTML> en mayúsculas es HTML', true],
    ['borde: BOM antes de <!doctype es HTML', true],
    ['borde: U+00A0 antes de <!doctype es HTML', true],
    ['borde: U+2003 antes de <html> es HTML', true],
    ['borde: U+2003 antes de <head> no es HTML', false],
  ];
  for (const [nombre, esHtml] of bordes) {
    const { entrada, esperado } = await casoDeErrores(nombre);
    assert.equal(entrada.respuesta.status, 500, nombre);
    assert.equal(entrada.respuesta.cabeceras['X-Codigo-Error'], undefined, nombre);
    assert.equal(esperado.clase, 'ErrorDeNegocio', nombre);
    assert.equal(esperado.codigo, null, nombre);
    assert.equal(esperado.mensaje, esHtml ? HTML_DE_INTERMEDIARIO : entrada.respuesta.cuerpo, nombre);
  }
});

test('reintentos.json: un 200 HTML en caf.descargar envía un solo pedido y lanza ErrorDeApi', async () => {
  const { casos } = JSON.parse(await leerGuardado('reintentos.json'));
  const caso = casos.find((c) => c.nombre === '200 HTML en caf_v1_descargar: un solo pedido');
  assert.ok(caso, 'falta el 200 HTML en caf_v1_descargar');
  assert.equal(caso.entrada.operacion, 'caf_v1_descargar');
  assert.equal(caso.entrada.opcionesDelCliente, undefined, 'con los reintentos por omisión');
  assert.equal(caso.entrada.respuestas[0].status, 200);
  assert.deepEqual(caso.esperado, { intentos: 1, lanza: 'ErrorDeApi' });
});

test('reintentos.json: un 200 HTML en una operación idempotente tampoco se reintenta, aun con código y X-Reintentable', async () => {
  const { casos } = JSON.parse(await leerGuardado('reintentos.json'));
  for (const nombre of [
    'idempotente: 200 HTML no se reintenta',
    'idempotente: 200 HTML con X-Codigo-Error y X-Reintentable si no se reintenta',
  ]) {
    const caso = casos.find((c) => c.nombre === nombre);
    assert.ok(caso, `falta «${nombre}»`);
    assert.equal(caso.entrada.operacion, 'certificaciones_v1_consultar', nombre);
    assert.equal(caso.entrada.opcionesDelCliente, undefined, `${nombre}: con los reintentos por omisión`);
    assert.equal(caso.entrada.respuestas[0].status, 200, nombre);
    assert.equal(caso.entrada.respuestas.length, 2, `${nombre}: un 200 válido después`);
    assert.deepEqual(caso.esperado, { intentos: 1, lanza: 'ErrorDeApi' }, nombre);
  }
});

test('reintentos.json: un JSON escalar, solo blancos o solo un BOM en un 200 son éxito', async () => {
  const { casos } = JSON.parse(await leerGuardado('reintentos.json'));
  const cuerpos = {
    '200 con el JSON escalar 42 es éxito': '42',
    '200 con el JSON escalar "texto" es éxito': '"texto"',
    '200 con el JSON escalar true es éxito': 'true',
    '200 con el JSON escalar null es éxito': 'null',
    '200 con solo blancos es «sin datos»': '  \n',
    '200 con solo un BOM es «sin datos»': '\uFEFF',
    '200 con un BOM y blancos es «sin datos»': '\uFEFF  \n',
  };
  for (const [nombre, cuerpo] of Object.entries(cuerpos)) {
    const caso = casos.find((c) => c.nombre === nombre);
    assert.ok(caso, `falta «${nombre}»`);
    assert.equal(caso.entrada.respuestas.length, 1, nombre);
    assert.equal(caso.entrada.respuestas[0].status, 200, nombre);
    assert.equal(caso.entrada.respuestas[0].cuerpo, cuerpo, nombre);
    assert.deepEqual(caso.esperado, { intentos: 1 }, nombre);
  }
});

test('errores.json: la regla del 2xx va antes de clasificar, y U+00A0 no es blanco de JSON', async () => {
  for (const nombre of [
    '200 HTML con X-Codigo-Error y X-Reintentable: la regla del 2xx va antes',
    '200 con U+00A0 antes de {}: no es JSON',
  ]) {
    const { entrada, esperado } = await casoDeErrores(nombre);
    assert.equal(entrada.respuesta.status, 200, nombre);
    assert.equal(esperado.clase, 'ErrorDeApi', nombre);
    assert.equal(esperado.codigo, null, nombre);
    assert.equal(esperado.subcodigo, null, nombre);
    assert.equal(esperado.reintentable, null, nombre);
    assert.equal(esperado.mensaje, DOSXX_NO_JSON, nombre);
  }
  const { entrada } = await casoDeErrores('200 HTML con X-Codigo-Error y X-Reintentable: la regla del 2xx va antes');
  assert.equal(entrada.respuesta.cabeceras['X-Codigo-Error'], 'SII_ERROR_CXN');
  assert.equal(entrada.respuesta.cabeceras['X-Reintentable'], 'si');
});
