// Pruebas del repo: los vectores guardados son los que produce el SDK de Node de referencia.
// Correr con `node --test "scripts/*.test.mjs"` (el SDK se toma de ENROLAMIENTO_SDK o de node_modules/enrolamiento).

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  ARCHIVOS,
  VERSIONES,
  cargarSdk,
  casosDeErrores,
  casosDeReintentos,
  comprobarClaves,
  comprobarRespuesta,
  cuerpoSimulado,
  generarVectores,
  queryCodificada,
  serializar,
} from './generate-vectors.mjs';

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

test('cada archivo de vectores tiene el formato { version, casos: [{ nombre, entrada, esperado }] }', async () => {
  assert.deepEqual(VERSIONES, {
    'webhooks.json': 1,
    'ambiente.json': 1,
    'parametros.json': 2,
    'errores.json': 2,
    'reintentos.json': 3,
  });
  for (const archivo of ARCHIVOS) {
    const vectores = JSON.parse(await leerGuardado(archivo));
    assert.deepEqual(Object.keys(vectores), ['version', 'casos'], archivo);
    assert.equal(vectores.version, VERSIONES[archivo], archivo);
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

// Formato 2: cuerpoBase64, datos y las definiciones que el generador rechaza.

test('el generador rechaza una clave desconocida en una definición de caso', async () => {
  const contexto = await cargarSdk();
  await assert.rejects(
    casosDeErrores(contexto, [{ nombre: 'errata', respuesta: { status: 500, cuerpo: 'x' }, esperado: {} }]),
    /errata: claves desconocidas: esperado/,
  );
  // Una errata en cuerpoBase64 no puede dejar una respuesta con el cuerpo vacío.
  await assert.rejects(
    casosDeErrores(contexto, [{ nombre: 'errata', respuesta: { status: 500, cuerpoBase46: 'gA==' } }]),
    /errata: claves desconocidas: cuerpoBase46/,
  );
  await assert.rejects(
    casosDeReintentos(contexto, [
      { nombre: 'errata', operacion: 'certificaciones_v1_consultar', params: { rut: '11111111-1' }, respuestas: [], condatos: true },
    ]),
    /errata: claves desconocidas: condatos/,
  );
  await assert.rejects(
    casosDeReintentos(contexto, [
      {
        nombre: 'errata',
        operacion: 'certificaciones_v1_consultar',
        params: { rut: '11111111-1' },
        respuestas: [{ red: true, status: 200 }],
      },
    ]),
    /errata: claves desconocidas: status/,
  );
  assert.throws(() => comprobarClaves('x', { a: 1, b: 2 }, ['a']), /x: claves desconocidas: b/);
  assert.doesNotThrow(() => comprobarClaves('x', { a: 1 }, ['a', 'b']));
});

test('una respuesta trae cuerpo o cuerpoBase64, uno de los dos, y el base64 es canónico', () => {
  assert.throws(() => comprobarRespuesta('x', { status: 200, cuerpo: '', cuerpoBase64: '' }), /uno de los dos/);
  assert.throws(() => comprobarRespuesta('x', { status: 200 }), /uno de los dos/);
  assert.throws(() => comprobarRespuesta('x', { status: 200, cuerpoBase64: 'gA' }), /no es base64 canónico/);
  assert.throws(() => comprobarRespuesta('x', { status: 200, cuerpoBase64: 'g A==' }), /no es base64 canónico/);
  assert.throws(() => comprobarRespuesta('x', { red: false }), /red tiene que ser true/);
  assert.throws(() => comprobarRespuesta('x', { cuerpo: '' }), /falta status/);
  assert.doesNotThrow(() => comprobarRespuesta('x', { status: 200, cuerpoBase64: 'gA==' }));
  assert.doesNotThrow(() => comprobarRespuesta('x', { red: true }));
});

test('cuerpoBase64 llega al SDK como los bytes exactos, también los que no son UTF-8', () => {
  const bytes = cuerpoSimulado({ status: 500, cuerpoBase64: Buffer.from([0x58, 0x80, 0xc2, 0xef, 0xbb]).toString('base64') });
  assert.deepEqual([...bytes], [0x58, 0x80, 0xc2, 0xef, 0xbb]);
  assert.equal(cuerpoSimulado({ status: 200, cuerpo: 'ñ' }), 'ñ');
});

test('ningún caso trae cuerpo y cuerpoBase64 a la vez, y ningún esperado de errores trae el cuerpo (U4)', async () => {
  for (const archivo of ['errores.json', 'reintentos.json']) {
    const { casos } = JSON.parse(await leerGuardado(archivo));
    for (const caso of casos) {
      const respuestas = caso.entrada.respuesta ? [caso.entrada.respuesta] : caso.entrada.respuestas;
      for (const respuesta of respuestas) {
        if (respuesta.red) continue;
        assert.equal('cuerpo' in respuesta, !('cuerpoBase64' in respuesta), `${archivo}: ${caso.nombre}`);
      }
      assert.ok(!('cuerpo' in caso.esperado), `${archivo}: ${caso.nombre}`);
    }
  }
});

test('reintentos.json: datos solo en una llamada que terminó bien', async () => {
  const { casos } = JSON.parse(await leerGuardado('reintentos.json'));
  const conDatos = casos.filter((c) => 'datos' in c.esperado);
  assert.ok(conDatos.length >= 10, 'faltan casos con datos');
  for (const caso of conDatos) assert.equal(caso.esperado.lanza, undefined, caso.nombre);
});

const U = '�';

test('errores.json: la subparte maximal, un U+FFFD por cada una (U1)', async () => {
  const esperados = {
    'subparte maximal: la tabla 3-8 de Unicode': `a${U}${U}${U}b${U}c${U}${U}d`,
    'subparte maximal: 80 suelto es un U+FFFD': `X${U}Y`,
    'subparte maximal: FF es un U+FFFD': `X${U}Y`,
    'subparte maximal: C0 AF (sobrelarga) son dos U+FFFD': `X${U}${U}Y`,
    'subparte maximal: E0 80 80 (sobrelarga) son tres U+FFFD': `X${U}${U}${U}Y`,
    'subparte maximal: ED A0 80 (surrogate codificado) son tres U+FFFD': `X${U}${U}${U}Y`,
    'subparte maximal: F4 90 80 80 (mayor que U+10FFFF) son cuatro U+FFFD': `X${U}${U}${U}${U}Y`,
    'subparte maximal: E2 82 (€ cortado) es un U+FFFD': `X${U}Y`,
    'subparte maximal: F0 9F 98 (😀 cortado) es un U+FFFD': `X${U}Y`,
    'subparte maximal: E2 82 41 es un U+FFFD y la A': `X${U}AY`,
    'UTF-8 inválido al comienzo de un error sin código': `${U}Ocurrió un error.`,
    'UTF-8 inválido al final de un error sin código': `Ocurrió un error.${U}`,
    'charset latin1 se ignora: E9 es un U+FFFD': `Caf${U} cerrado.`,
    'HTML: A0 suelto antes de <head> no es HTML': `${U}<head><title>x</title></head>`,
  };
  for (const [nombre, mensaje] of Object.entries(esperados)) {
    const { entrada, esperado } = await casoDeErrores(nombre);
    assert.ok(entrada.respuesta.cuerpoBase64, `${nombre}: con los bytes exactos`);
    assert.equal(esperado.clase, 'ErrorDeNegocio', nombre);
    assert.equal(esperado.codigo, null, nombre);
    assert.equal(esperado.mensaje, mensaje, nombre);
  }
});

test('errores.json: código, subcódigo y Message se leen del texto decodificado (U4)', async () => {
  const esperados = [
    ['UTF-8 inválido tras CODIGO:', 'ErrorDeNegocio', 'CERT_EN_PROCESO', null],
    ['UTF-8 inválido tras SUBCODIGO:', 'ErrorDeNegocio', 'CERT_ERROR', 'CERT_REVOCADO'],
    ['UTF-8 inválido con el código en la cabecera', 'ErrorDeNegocio', 'UKN', null],
    ['UTF-8 inválido en el Message del framework', 'ErrorDeFramework', null, null],
    ['401 con UTF-8 inválido en el cuerpo', 'ErrorDeAutenticacion', null, null],
  ];
  for (const [nombre, clase, codigo, subcodigo] of esperados) {
    const { esperado } = await casoDeErrores(nombre);
    assert.equal(esperado.clase, clase, nombre);
    assert.equal(esperado.codigo, codigo, nombre);
    assert.equal(esperado.subcodigo, subcodigo, nombre);
    assert.equal(esperado.mensaje, `X${U}Y`, nombre);
  }
});

test('errores.json: un 2xx con bytes inválidos fuera de un texto, un BOM mal puesto, NaN o Infinity no es JSON (U2, U5)', async () => {
  for (const nombre of [
    '200 con UTF-8 inválido fuera de un texto: no es JSON',
    '200 que empieza con un byte inválido: no es JSON',
    '200 que termina con un byte inválido: no es JSON',
    '200 con un BOM cortado (EF BB) antes de {}: no es JSON',
    '200 con blanco antes del BOM: no es JSON',
    '200 con dos BOM: no es JSON',
    '200 con NaN: no es JSON',
    '200 con Infinity: no es JSON',
    '200 con -Infinity: no es JSON',
    '200 con NaN dentro de un objeto: no es JSON',
  ]) {
    const { entrada, esperado } = await casoDeErrores(nombre);
    assert.equal(entrada.respuesta.status, 200, nombre);
    assert.equal(esperado.clase, 'ErrorDeApi', nombre);
    assert.equal(esperado.mensaje, DOSXX_NO_JSON, nombre);
  }
  for (const [nombre, html] of [
    ['HTML: C2 A0 antes de <head> es HTML', true],
    ['HTML: A0 suelto antes de <html> es HTML', true],
  ]) {
    const { esperado } = await casoDeErrores(nombre);
    assert.equal(esperado.mensaje === HTML_DE_INTERMEDIARIO, html, nombre);
  }
});

test('reintentos.json: los datos de un 2xx con Unicode mal formado, BOM y claves repetidas (U1, U2, U5)', async () => {
  const { casos } = JSON.parse(await leerGuardado('reintentos.json'));
  const esperados = {
    '200 con UTF-8 válido: los datos no cambian': { nombre: 'Compañía Ñandú — 20 € 😀' },
    '200 con UTF-8 inválido en un texto: un U+FFFD en los datos': { Comentario: `X${U}Y` },
    '200 con UTF-8 inválido en una clave: un U+FFFD en la clave': { [`X${U}`]: 1 },
    '200 con la tabla 3-8 de Unicode en un texto': `a${U}${U}${U}b${U}c${U}${U}d`,
    '200 con BOM y JSON: el BOM no va en los datos': { a: 1 },
    '200 con un BOM dentro de un texto: se conserva': { a: 'x﻿y' },
    '200 con charset latin1: se lee como UTF-8': { a: `Caf${U}` },
    'caf_v1_descargar: 200 con UTF-8 inválido en un texto es éxito, un solo pedido': { Comentario: `X${U}Y` },
    '200 con una clave repetida: gana la última': { a: 2 },
    '200 con un objeto repetido: gana el último entero': { a: { c: 2 } },
  };
  for (const [nombre, datos] of Object.entries(esperados)) {
    const caso = casos.find((c) => c.nombre === nombre);
    assert.ok(caso, `falta «${nombre}»`);
    assert.deepEqual(caso.esperado, { intentos: 1, datos }, nombre);
  }
  const fuera = casos.find((c) => c.nombre === 'caf_v1_descargar: 200 con un byte inválido fuera de un texto no es JSON, un solo pedido');
  assert.deepEqual(fuera.esperado, { intentos: 1, lanza: 'ErrorDeApi' });
  const automatico = casos.find((c) => c.nombre === 'código automático con UTF-8 inválido en el mensaje se reintenta igual');
  assert.deepEqual(automatico.esperado, { intentos: 2 });
});

// Desde vectors-v4: las seis reglas de GUIDELINES que antes ningún vector fijaba.

async function porNombre(archivo) {
  return new Map(JSON.parse(await leerGuardado(archivo)).casos.map((caso) => [caso.nombre, caso]));
}

test('queryCodificada da la query sin decodificar, de nombre a valor', () => {
  assert.deepEqual(queryCodificada(new URL('https://x.cl/a?b=1&c=a+b%2B&d=&e')), { b: '1', c: 'a+b%2B', d: '', e: '' });
  assert.deepEqual(queryCodificada(new URL('https://x.cl/a')), {});
  assert.throws(() => queryCodificada(new URL('https://x.cl/a?b=1&b=2')), /repite/);
});

test('parametros.json: la query y la ruta, codificadas como URLSearchParams y encodeURIComponent (GUIDELINES §3)', async () => {
  const casos = await porNombre('parametros.json');
  const qc = (nombre) => casos.get(nombre).esperado.queryCodificada;
  assert.deepEqual(qc('query: un booleano true y un entero'), { descargarCafAntiguos: 'true', ultimoFolio: '100', ambiente: '0' });
  assert.equal(qc('query: un booleano false').descargarCafAntiguos, 'false');
  assert.equal(qc('query: un texto con lo que se codifica').mensaje, 'a+b%2Bc%7E*%27%28%29%21%26%3D%2F%3F%23%25%C3%B1%E2%82%AC%F0%9F%98%80');
  assert.equal(qc('query: lo que no se codifica').mensaje, 'AZaz09-_.*');
  assert.equal(qc('query: un texto vacío va con el signo igual').mensaje, '');
  assert.equal(casos.get("ruta: lo que no se codifica, con !'()*~").esperado.ruta, "/v1/respaldos/AZaz09-_.!~*'()");
  assert.equal(casos.get('ruta: el espacio, +, %, ñ, € y 😀 se codifican').esperado.ruta, '/v1/respaldos/a%20b%2Bc%25%C3%B1%E2%82%AC%F0%9F%98%80');
});

test('parametros.json y ambiente.json: null es ausente en la query, en las cabeceras y en ambiente; null en el cuerpo (GUIDELINES §3)', async () => {
  const parametros = await porNombre('parametros.json');
  assert.deepEqual(parametros.get('null en la query es un parámetro ausente').esperado.queryCodificada, { ambiente: '0' });
  assert.equal(parametros.get('null en un parámetro de cabecera es ausente').esperado.cabeceras, undefined);
  assert.equal(parametros.get('null en las cabeceras de la llamada es una cabecera ausente').esperado.cabeceras, undefined);
  assert.equal(parametros.get('null en el cuerpo va como null').esperado.cuerpo.referencia_externa, null);
  assert.equal(parametros.get('null en un parámetro de ruta: falta').esperado.error, 'ErrorDeConfiguracion');
  assert.equal(parametros.get('clave desconocida con null').esperado.envia, false);
  const ambiente = await porNombre('ambiente.json');
  assert.deepEqual(ambiente.get('ambiente null en la llamada toma el del cliente').esperado.query, { ambiente: '1' });
  assert.equal(ambiente.get('ambiente null en la llamada, sin ambiente en el cliente').esperado.envia, false);
  assert.equal(ambiente.get('caf.descargar con ambiente null y sin ambiente en el cliente').esperado.envia, false);
});

test('parametros.json: el User-Agent del integrador va detrás del del SDK, y uno con controles no sale (GUIDELINES §11)', async () => {
  const casos = [...(await porNombre('parametros.json')).values()].filter((caso) => caso.nombre.startsWith('User-Agent'));
  assert.ok(casos.length >= 10);
  const ua = (caso) => caso.esperado.userAgentDelIntegrador;
  const porCaso = new Map(casos.map((caso) => [caso.nombre, caso]));
  assert.equal(ua(porCaso.get('User-Agent del cliente: va detrás del del SDK')), 'mi-erp/2.3');
  assert.equal(ua(porCaso.get('User-Agent de la llamada gana al del cliente')), 'llamada/2.0');
  assert.equal(ua(porCaso.get('User-Agent sin el blanco de los extremos')), 'mi-erp/2.3');
  assert.equal(ua(porCaso.get('User-Agent vacío no agrega nada')), null);
  for (const nombre of ['User-Agent con CR LF', 'User-Agent con NUL', 'User-Agent con DEL', 'User-Agent con un carácter sobre U+00FF']) {
    assert.deepEqual(porCaso.get(nombre).esperado, { envia: false, error: 'ErrorDeConfiguracion' }, nombre);
  }
});

test('webhooks.json: BOM firmado, lo mal formado rechazado y la fecha del calendario (GUIDELINES §7)', async () => {
  const casos = await porNombre('webhooks.json');
  const valido = (nombre) => casos.get(nombre).esperado.valido;
  assert.equal(valido('cuerpo con BOM, firmado con el BOM'), true);
  assert.equal(casos.get('cuerpo con BOM, firmado con el BOM').esperado.evento.evento, 'prueba');
  for (const nombre of ['cuerpo con BOM, firmado sin el BOM', 'cuerpo sin BOM, firmado con el BOM', 'cuerpo con dos BOM: no es JSON']) {
    assert.equal(valido(nombre), false, nombre);
  }
  const malFormados = [...casos.keys()].filter((n) => n.startsWith('mal formado:') || n.startsWith('cuerpo firmado con UTF-8 inválido'));
  assert.ok(malFormados.length >= 10);
  for (const nombre of malFormados) assert.equal(valido(nombre), false, nombre);
  assert.equal(casos.get('bien formado: un par de surrogates escapado es su carácter').esperado.evento.nota, '😀 😀');
  assert.equal(valido('U5: NaN en el cuerpo no es JSON'), false);
  assert.equal(casos.get('U5: con evento repetido gana el último').esperado.evento.evento, 'prueba');
  for (const nombre of ['fecha: el 30 de febrero', 'fecha: las 24:00', 'fecha: el segundo 60', 'fecha: un desfase de 24 horas']) {
    assert.equal(valido(nombre), false, nombre);
  }
  for (const nombre of ['fecha: el 29 de febrero de un año bisiesto', 'fecha: un desfase de +23:59', 'fecha: un desfase de -23:59']) {
    assert.equal(valido(nombre), true, nombre);
  }
});

test('reintentos.json: un 2xx sin datos es «sin datos» en toda operación, y el JSON null es un dato (GUIDELINES §5)', async () => {
  const casos = [...(await porNombre('reintentos.json')).values()];
  const sinDatos = casos.filter((caso) => caso.esperado.sinDatos);
  assert.ok(sinDatos.length >= 5);
  for (const caso of sinDatos) {
    assert.equal(caso.esperado.intentos, 1, caso.nombre);
    assert.equal(caso.esperado.lanza, undefined, caso.nombre);
  }
  assert.ok(sinDatos.some((caso) => caso.entrada.operacion === 'caf_v1_descargar'));
  assert.deepEqual(casos.find((caso) => caso.nombre === '200 con el JSON null: el dato null, no «sin datos»').esperado, { intentos: 1, datos: null });
});
