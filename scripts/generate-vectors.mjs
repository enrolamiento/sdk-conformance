#!/usr/bin/env node
// Genera vectors/*.json con el SDK de Node como referencia.
//
//   node scripts/generate-vectors.mjs           escribe los vectores
//   node scripts/generate-vectors.mjs --check   falla si los guardados no coinciden
//
// El SDK se carga desde la ruta de ENROLAMIENTO_SDK (un checkout con `dist/` compilado) o, si no está definida,
// desde node_modules/enrolamiento. La generación es determinista: secretos, fechas y relojes fijos, sin azar ni red.

import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ARCHIVOS = ['webhooks.json', 'ambiente.json', 'parametros.json', 'errores.json', 'reintentos.json'];

const RAIZ = fileURLToPath(new URL('../', import.meta.url));
const USUARIO = '11111111-1';
const APIKEY = 'apikey-de-prueba';
const SECRETO = 'secreto-de-prueba';
const RUT = '11111111-1';
/** Un PFX de mentira en base64 ("pfx-de-prueba") y su contraseña: lo que piden las operaciones con certificado. */
const CERTIFICADO = { Data: 'cGZ4LWRlLXBydWViYQ==', Contrasenna: 'clave-de-prueba' };
/** El tiempo de espera de cada intento del SDK por omisión: el único temporizador que no se acorta al generar. */
const TIMEOUT_DEL_INTENTO_MS = 65000;

/** La versión del formato de cada archivo (README, «Cómo se leen los vectores»). */
export const VERSIONES = {
  'webhooks.json': 1,
  'ambiente.json': 1,
  'parametros.json': 2,
  'errores.json': 2,
  'reintentos.json': 3,
};

/**
 * Falla si una definición de caso trae una clave que el generador no conoce: una errata (`cuerpoBase46`) no puede
 * perderse en silencio y dejar un caso con el cuerpo vacío.
 */
export function comprobarClaves(contexto, objeto, permitidas) {
  const desconocidas = Object.keys(objeto).filter((clave) => !permitidas.includes(clave));
  if (desconocidas.length > 0) throw new Error(`${contexto}: claves desconocidas: ${desconocidas.join(', ')}`);
}

const CLAVES_DE_RESPUESTA = ['status', 'cabeceras', 'cuerpo', 'cuerpoBase64'];

/**
 * Comprueba una respuesta simulada de una definición: `{ red: true }`, o `status` con `cuerpo` (texto, que se envía
 * en UTF-8) o `cuerpoBase64` (los bytes exactos, para lo que no es UTF-8 válido), nunca los dos.
 */
export function comprobarRespuesta(contexto, respuesta) {
  if (respuesta.red !== undefined) {
    comprobarClaves(contexto, respuesta, ['red']);
    if (respuesta.red !== true) throw new Error(`${contexto}: red tiene que ser true`);
    return;
  }
  comprobarClaves(contexto, respuesta, CLAVES_DE_RESPUESTA);
  if (!Number.isInteger(respuesta.status)) throw new Error(`${contexto}: falta status`);
  if ((respuesta.cuerpo === undefined) === (respuesta.cuerpoBase64 === undefined)) {
    throw new Error(`${contexto}: una respuesta trae cuerpo o cuerpoBase64, uno de los dos`);
  }
  if (respuesta.cuerpoBase64 !== undefined && Buffer.from(respuesta.cuerpoBase64, 'base64').toString('base64') !== respuesta.cuerpoBase64) {
    throw new Error(`${contexto}: cuerpoBase64 no es base64 canónico`);
  }
}

/** El cuerpo que entrega el transporte simulado: los bytes de `cuerpoBase64` o el texto de `cuerpo`. */
export function cuerpoSimulado(respuesta) {
  return respuesta.cuerpoBase64 !== undefined ? Buffer.from(respuesta.cuerpoBase64, 'base64') : respuesta.cuerpo;
}

/** Los vectores como texto: JSON con dos espacios y salto de línea final. */
export function serializar(vectores) {
  return `${JSON.stringify(vectores, null, 2)}\n`;
}

/** Carga el SDK de Node de referencia: el punto de entrada público y el armado de métodos por operación. */
export async function cargarSdk() {
  const raiz = resolve(process.env.ENROLAMIENTO_SDK || join(RAIZ, 'node_modules', 'enrolamiento'));
  const entrada = join(raiz, 'dist', 'index.js');
  if (!existsSync(entrada)) {
    throw new Error(
      'No se encontró el SDK de Node compilado. Instale las dependencias (`npm ci --ignore-scripts`) o defina ' +
        'ENROLAMIENTO_SDK con la ruta de un checkout de enrolamiento-node con `dist/` compilado.',
    );
  }
  const sdk = await import(pathToFileURL(entrada).href);
  // Interno del SDK, pero va en el paquete: da el método del cliente que corresponde a cada operationId.
  const { recursos } = await import(pathToFileURL(join(raiz, 'dist', 'generated', 'resources.js')).href);
  return { sdk, metodos: metodosPorOperacion(recursos) };
}

/** operationId → ruta del método en el cliente (`caf.descargar`, `certificaciones.v1.consultar`). */
function metodosPorOperacion(recursos) {
  let ultima;
  const grupos = recursos((op) => {
    ultima = op.id;
    return null;
  });
  const mapa = {};
  const recorrer = (objeto, ruta) => {
    for (const [nombre, valor] of Object.entries(objeto)) {
      const aqui = [...ruta, nombre];
      if (typeof valor === 'function') {
        ultima = undefined;
        valor({});
        if (ultima === undefined) throw new Error(`${aqui.join('.')} no llamó a ninguna operación`);
        mapa[ultima] = aqui.join('.');
      } else {
        recorrer(valor, aqui);
      }
    }
  };
  recorrer(grupos, []);
  return mapa;
}

/** Corre `fn` con las esperas de reintento en 0 y `Math.random` fijo: sin demoras reales ni azar. */
async function conEsperasInstantaneas(fn) {
  const setTimeoutReal = globalThis.setTimeout;
  const azarReal = Math.random;
  globalThis.setTimeout = (callback, ms, ...args) => setTimeoutReal(callback, ms === TIMEOUT_DEL_INTENTO_MS ? ms : 0, ...args);
  Math.random = () => 0;
  try {
    return await fn();
  } finally {
    globalThis.setTimeout = setTimeoutReal;
    Math.random = azarReal;
  }
}

/** La cadena de clases de un error, de la propia a la raíz del SDK. */
function jerarquia(error) {
  const nombres = [];
  for (let proto = Object.getPrototypeOf(error); proto && proto !== Error.prototype; proto = Object.getPrototypeOf(proto)) {
    nombres.push(proto.constructor.name);
  }
  return nombres;
}

/**
 * Llama a `operacion` con un cliente cuyo `fetch` es una secuencia de respuestas simuladas. Devuelve los pedidos
 * que llegaron a la red y el error que lanzó el SDK, si lanzó.
 */
async function ejecutar(contexto, { operacion, params, ambienteDelCliente = null, opcionesDelCliente = {}, opcionesDeLlamada, respuestas = [] }) {
  const { sdk, metodos } = contexto;
  const ruta = metodos[operacion];
  if (ruta === undefined) throw new Error(`El SDK no tiene la operación ${operacion}`);
  const pedidos = [];
  let agotada = false;
  const fetchSimulado = async (url, init) => {
    pedidos.push({ url: String(url), metodo: init.method, cabeceras: new Headers(init.headers), cuerpo: init.body ?? null });
    const respuesta = respuestas[pedidos.length - 1];
    if (respuesta === undefined) {
      agotada = true;
      throw new Error('secuencia de respuestas agotada');
    }
    if (respuesta.red) throw new TypeError('fetch failed');
    return new Response(cuerpoSimulado(respuesta), { status: respuesta.status, headers: respuesta.cabeceras ?? {} });
  };
  const opciones = { usuario: USUARIO, apikey: APIKEY, fetch: fetchSimulado, ...opcionesDelCliente };
  if (ambienteDelCliente !== null) opciones.ambiente = ambienteDelCliente;
  const cliente = new sdk.Enrolamiento(opciones);
  const metodo = ruta.split('.').reduce((objeto, nombre) => objeto[nombre], cliente);
  let error = null;
  let resultado;
  await conEsperasInstantaneas(async () => {
    try {
      resultado = await (opcionesDeLlamada === undefined ? metodo(params) : metodo(params, opcionesDeLlamada));
    } catch (e) {
      error = e;
    }
  });
  if (agotada) throw new Error(`${operacion}: el SDK pidió más respuestas que las simuladas`);
  if (error !== null && !(error instanceof sdk.EnrolamientoError)) throw error;
  return { pedidos, error, resultado, metodo: ruta };
}

/** Decisión 6: un mensaje de error no repite el valor de un parámetro de texto. */
function comprobarMensaje(operacion, params, error) {
  for (const valor of Object.values(params)) {
    if (typeof valor !== 'string' || valor.length < 4) continue;
    // Como palabra entera: "prod" no se repite en "producción".
    const escapado = valor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?<![\\p{L}\\p{N}_-])${escapado}(?![\\p{L}\\p{N}_-])`, 'u').test(error.message)) {
      throw new Error(`${operacion}: el mensaje de ${error.name} repite el valor de un parámetro: ${error.message}`);
    }
  }
}

/**
 * La query tal como va en la URL, sin decodificar: nombre → valor codificado (desde `vectors-v4`, GUIDELINES §3,
 * «Cómo viajan los parámetros»). Los nombres de la query del contrato son ASCII sin nada que codificar.
 */
export function queryCodificada(url) {
  const pares = url.search === '' ? [] : url.search.slice(1).split('&');
  const resultado = {};
  for (const par of pares) {
    const igual = par.indexOf('=');
    const nombre = igual === -1 ? par : par.slice(0, igual);
    if (Object.hasOwn(resultado, nombre)) throw new Error(`la query repite ${nombre}`);
    resultado[nombre] = igual === -1 ? '' : par.slice(igual + 1);
  }
  return resultado;
}

/**
 * Lo que el SDK envió en un pedido, sin las cabeceras propias (Accept, User-Agent, Authorization, Content-Type).
 * `codificada` agrega la query sin decodificar; `version`, lo que va detrás del User-Agent del SDK.
 */
function describirPedido(pedido, { codificada = false, version } = {}) {
  const url = new URL(pedido.url);
  const esperado = {
    envia: true,
    metodoHttp: pedido.metodo,
    ruta: url.pathname,
    query: Object.fromEntries(url.searchParams),
    cuerpo: pedido.cuerpo === null ? null : JSON.parse(pedido.cuerpo),
  };
  const cabeceras = {};
  for (const [nombre, valor] of pedido.cabeceras) if (nombre.startsWith('x-')) cabeceras[nombre] = valor;
  if (Object.keys(cabeceras).length > 0) esperado.cabeceras = cabeceras;
  if (codificada) esperado.queryCodificada = queryCodificada(url);
  if (version !== undefined) {
    const userAgent = pedido.cabeceras.get('user-agent');
    const propio = `enrolamiento-node/${version}`;
    if (userAgent === propio) esperado.userAgentDelIntegrador = null;
    else if (userAgent.startsWith(`${propio} `)) esperado.userAgentDelIntegrador = userAgent.slice(propio.length + 1);
    else throw new Error(`el User-Agent no empieza con el del SDK: ${userAgent}`);
  }
  return esperado;
}

const RESPUESTA_OK = { status: 200, cabeceras: { 'Content-Type': 'application/json' }, cuerpo: '{}' };

/** Casos de envío: ¿el SDK llama a la API con estos parámetros? Si llama, qué envía; si no, qué lanza. */
async function casosDeEnvio(contexto, definiciones) {
  const casos = [];
  for (const definicion of definiciones) {
    comprobarClaves(definicion.nombre, definicion, [
      'nombre',
      'operacion',
      'params',
      'ambienteDelCliente',
      'opcionesDelCliente',
      'opcionesDeLlamada',
      'codificada',
    ]);
    const { nombre, operacion, params, ambienteDelCliente = null, opcionesDelCliente, opcionesDeLlamada, codificada = false } = definicion;
    // Desde vectors-v4 (formato 2 de parametros.json): `cabeceras` del cliente y de la llamada, y nada más.
    for (const [donde, opciones] of [['opcionesDelCliente', opcionesDelCliente], ['opcionesDeLlamada', opcionesDeLlamada]]) {
      if (opciones !== undefined) comprobarClaves(`${nombre}, ${donde}`, opciones, ['cabeceras']);
    }
    const { pedidos, error, metodo } = await ejecutar(contexto, {
      operacion,
      params,
      ambienteDelCliente,
      opcionesDelCliente,
      opcionesDeLlamada,
      respuestas: [RESPUESTA_OK],
    });
    const entrada = { operacion, metodo, params, ambienteDelCliente };
    if (opcionesDelCliente !== undefined) entrada.opcionesDelCliente = opcionesDelCliente;
    if (opcionesDeLlamada !== undefined) entrada.opcionesDeLlamada = opcionesDeLlamada;
    const conCabeceras = opcionesDelCliente !== undefined || opcionesDeLlamada !== undefined;
    let esperado;
    if (error === null) {
      esperado = describirPedido(pedidos[0], { codificada, version: conCabeceras ? contexto.sdk.VERSION : undefined });
    } else {
      if (pedidos.length > 0) throw new Error(`${nombre}: lanzó después de enviar`);
      comprobarMensaje(operacion, params, error);
      // Desde vectors-v4: tampoco repite el valor de una de las `cabeceras` (un token de un proxy, por ejemplo).
      for (const opciones of [opcionesDelCliente, opcionesDeLlamada]) comprobarMensaje(operacion, opciones?.cabeceras ?? {}, error);
      esperado = { envia: false, error: error.name };
      // En una clave desconocida, `sugerencia` siempre va: la clave propuesta, o null si el mensaje no propone ninguna.
      if (/la operación no recibe /.test(error.message)) {
        const sugerencias = [...error.message.matchAll(/¿quiso decir `([^`]+)`\?/g)];
        if (sugerencias.length > 1) throw new Error(`${nombre}: un caso con varias sugerencias no cabe en el formato`);
        esperado.sugerencia = sugerencias.length === 1 ? sugerencias[0][1] : null;
      }
    }
    casos.push({ nombre, entrada, esperado });
  }
  return casos;
}

const CAF = { rut: RUT, tipoDocumento: 33, ...CERTIFICADO };

function definicionesDeAmbiente() {
  return [
    { nombre: 'ambiente en la llamada', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: 0 } },
    { nombre: 'ambiente del cliente', operacion: 'caf_v1_listar', params: CAF, ambienteDelCliente: 1 },
    { nombre: 'el de la llamada gana al del cliente', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: 0 }, ambienteDelCliente: 1 },
    { nombre: 'sin ambiente en la llamada ni en el cliente', operacion: 'caf_v1_listar', params: CAF },
    { nombre: 'ambiente 2', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: 2 } },
    { nombre: 'ambiente como texto "0"', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: '0' } },
    { nombre: 'ambiente como texto "prod"', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: 'prod' } },
    { nombre: 'ambiente booleano', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: true } },
    { nombre: 'ambiente 2 en el cliente', operacion: 'caf_v1_listar', params: CAF, ambienteDelCliente: 2 },
    {
      nombre: 'caf.descargar sin ambiente',
      operacion: 'caf_v1_descargar',
      params: { ...CAF, cantidad: 10 },
    },
    {
      nombre: 'caf.descargar con ambiente 0',
      operacion: 'caf_v1_descargar',
      params: { ...CAF, cantidad: 10, ambiente: 0 },
    },
    {
      nombre: 'ambiente en la ruta, de la llamada',
      operacion: 'empresas_v1_permisos',
      params: { rutEmpresa: RUT, rutUsuario: RUT, ...CERTIFICADO, ambiente: 0 },
    },
    {
      nombre: 'ambiente en la ruta, del cliente',
      operacion: 'empresas_v1_permisos',
      params: { rutEmpresa: RUT, rutUsuario: RUT, ...CERTIFICADO },
      ambienteDelCliente: 1,
    },
    {
      nombre: 'ambiente en la ruta, sin ambiente',
      operacion: 'empresas_v1_permisos',
      params: { rutEmpresa: RUT, rutUsuario: RUT, ...CERTIFICADO },
    },
    {
      nombre: 'operación sin ambiente ignora el del cliente',
      operacion: 'certificaciones_v1_consultar',
      params: { rut: RUT },
      ambienteDelCliente: 0,
    },
    {
      nombre: 'operación sin ambiente rechaza el de la llamada',
      operacion: 'certificaciones_v1_consultar',
      params: { rut: RUT, ambiente: 0 },
    },
    // Desde vectors-v4 (GUIDELINES §3, «Ausente y nulo»): un `ambiente` nulo es un ambiente ausente, no un valor
    // inválido. Toma el del cliente o, sin él, falta. Nunca sale un pedido sin ambiente.
    { nombre: 'ambiente null en la llamada toma el del cliente', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: null }, ambienteDelCliente: 1 },
    { nombre: 'ambiente null en la llamada, sin ambiente en el cliente', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: null } },
    {
      nombre: 'ambiente null en la ruta toma el del cliente',
      operacion: 'empresas_v1_permisos',
      params: { rutEmpresa: RUT, rutUsuario: RUT, ...CERTIFICADO, ambiente: null },
      ambienteDelCliente: 0,
    },
    {
      nombre: 'caf.descargar con ambiente null y sin ambiente en el cliente',
      operacion: 'caf_v1_descargar',
      params: { ...CAF, cantidad: 10, ambiente: null },
    },
    { nombre: 'operación sin ambiente rechaza un ambiente null', operacion: 'certificaciones_v1_consultar', params: { rut: RUT, ambiente: null } },
  ];
}

function definicionesDeParametros() {
  const listar = (extra) => ({ ...CAF, ambiente: 0, ...extra });
  const anular = (extra) => ({ rut: RUT, tipoDocumento: 33, folioInicial: 1, folioFinal: 10, ambiente: 0, ...CERTIFICADO, ...extra });
  return [
    { nombre: 'todas las claves conocidas', operacion: 'caf_v1_listar', params: listar({}) },
    {
      nombre: 'ruta, query, cabecera y cuerpo',
      operacion: 'caf_v1_descargar',
      params: listar({ cantidad: 10, ultimoFolio: 100, consultarSii: 'true' }),
    },
    {
      nombre: 'nombres del contrato sin traducir',
      operacion: 'portabilidad_v1_sesiones',
      params: { rut: RUT, referencia_externa: 'pedido-123', url_retorno: 'https://ejemplo.cl/volver', prueba: true },
    },
    { nombre: 'query fija de la operación', operacion: 'respaldos_v1_descargar', params: { id: 'respaldo-de-prueba' } },
    {
      nombre: 'query fija no se recibe como parámetro',
      operacion: 'respaldos_v1_descargar',
      params: { id: 'respaldo-de-prueba', formato: 'zip' },
    },
    { nombre: 'clave desconocida sin parecida', operacion: 'caf_v1_listar', params: listar({ desconocida: 'valor-secreto' }) },
    { nombre: 'mayúsculas distintas (Ambiente)', operacion: 'caf_v1_listar', params: { ...CAF, Ambiente: 0 } },
    { nombre: 'una letra de menos (ambiete)', operacion: 'caf_v1_listar', params: { ...CAF, ambiete: 0 } },
    {
      nombre: 'una letra de menos (Contrasena)',
      operacion: 'caf_v1_listar',
      params: { rut: RUT, tipoDocumento: 33, ambiente: 0, Data: CERTIFICADO.Data, Contrasena: 'clave-de-prueba' },
    },
    {
      nombre: 'minúsculas distintas (contrasenna)',
      operacion: 'caf_v1_listar',
      params: { rut: RUT, tipoDocumento: 33, ambiente: 0, Data: CERTIFICADO.Data, contrasenna: 'clave-de-prueba' },
    },
    { nombre: 'una letra cambiada (tipoDocumenta)', operacion: 'caf_v1_listar', params: { rut: RUT, tipoDocumenta: 33, ambiente: 0, ...CERTIFICADO } },
    { nombre: 'una letra de más (ruts)', operacion: 'certificaciones_v1_consultar', params: { ruts: RUT } },
    { nombre: 'dos ediciones no sugieren (ambeinte)', operacion: 'caf_v1_listar', params: { ...CAF, ambeinte: 0 } },
    { nombre: 'falta un parámetro de ruta', operacion: 'certificaciones_v1_consultar', params: {} },
    { nombre: 'parámetro de ruta vacío', operacion: 'certificaciones_v1_consultar', params: { rut: '' } },
    { nombre: 'parámetro de ruta ".."', operacion: 'certificaciones_v1_consultar', params: { rut: '..' } },
    { nombre: 'parámetro de ruta con caracteres reservados', operacion: 'respaldos_v1_consultar', params: { id: 'a/b?c' } },
    { nombre: 'operación sin parámetros', operacion: 'certificaciones_v1_stats', params: {} },
    // Desde vectors-v4 (formato 2, GUIDELINES §3, «Cómo viajan los parámetros»): con `queryCodificada`, la query tal
    // como va en la URL, sin decodificar. La ruta ya se comparaba codificada.
    ...[
      {
        nombre: 'query: un booleano true y un entero',
        operacion: 'caf_v1_descargar',
        params: listar({ cantidad: 10, descargarCafAntiguos: true, ultimoFolio: 100 }),
      },
      { nombre: 'query: un booleano false', operacion: 'caf_v1_descargar', params: listar({ cantidad: 10, descargarCafAntiguos: false }) },
      { nombre: 'query: el entero 0', operacion: 'caf_v1_descargar', params: listar({ cantidad: 10, ultimoFolio: 0 }) },
      {
        nombre: 'query: un texto con lo que se codifica',
        operacion: 'caf_v1_anulacion_masiva_anular',
        params: anular({ mensaje: "a b+c~*'()!&=/?#%ñ€😀" }),
      },
      { nombre: 'query: lo que no se codifica', operacion: 'caf_v1_anulacion_masiva_anular', params: anular({ mensaje: 'AZaz09-_.*' }) },
      { nombre: 'query: un texto vacío va con el signo igual', operacion: 'caf_v1_anulacion_masiva_anular', params: anular({ mensaje: '' }) },
      {
        nombre: 'query: un correo con + y @',
        operacion: 'certificaciones_v1_actualizar_casillas_intercambio',
        params: { rut: RUT, ambiente: 0, ...CERTIFICADO, correoContactoEmpresa: 'dte+caf@ejemplo.cl', correoContactoSii: 'sii@ejemplo.cl' },
      },
      { nombre: 'query: la query fija, codificada', operacion: 'respaldos_v1_descargar', params: { id: 'respaldo-de-prueba' } },
      { nombre: "ruta: lo que no se codifica, con !'()*~", operacion: 'respaldos_v1_consultar', params: { id: "AZaz09-_.!~*'()" } },
      { nombre: 'ruta: el espacio, +, %, ñ, € y 😀 se codifican', operacion: 'respaldos_v1_consultar', params: { id: 'a b+c%ñ€😀' } },
      // Ausente y nulo: null en la query y en una cabecera es un parámetro ausente; en el cuerpo, un null de JSON.
      {
        nombre: 'null en la query es un parámetro ausente',
        operacion: 'caf_v1_descargar',
        params: listar({ cantidad: 10, descargarCafAntiguos: null, ultimoFolio: null }),
      },
      { nombre: 'null en un parámetro de cabecera es ausente', operacion: 'caf_v1_descargar', params: listar({ cantidad: 10, consultarSii: null }) },
      {
        nombre: 'null en el cuerpo va como null',
        operacion: 'portabilidad_v1_sesiones',
        params: { rut: RUT, referencia_externa: null, url_retorno: 'https://ejemplo.cl/volver' },
      },
      {
        nombre: 'null en las cabeceras de la llamada es una cabecera ausente',
        operacion: 'certificaciones_v1_consultar',
        params: { rut: RUT },
        opcionesDeLlamada: { cabeceras: { 'X-Traza': null } },
      },
    ].map((definicion) => ({ ...definicion, codificada: true })),
    { nombre: 'null en un parámetro de ruta: falta', operacion: 'certificaciones_v1_consultar', params: { rut: null } },
    { nombre: 'clave desconocida con null', operacion: 'caf_v1_listar', params: listar({ desconocida: null }) },
    { nombre: 'mayúsculas distintas con null (Ambiente)', operacion: 'caf_v1_listar', params: { ...CAF, ambiente: 0, Ambiente: null } },
    // Desde vectors-v4 (formato 2, GUIDELINES §11): el User-Agent de `cabeceras` va detrás del del SDK, separado por un
    // espacio (`userAgentDelIntegrador`); nunca lo reemplaza. Un valor que no va en una cabecera no sale.
    ...[
      { nombre: 'User-Agent del cliente: va detrás del del SDK', opcionesDelCliente: { cabeceras: { 'User-Agent': 'mi-erp/2.3' } } },
      {
        nombre: 'User-Agent de la llamada, con el nombre en minúsculas',
        opcionesDeLlamada: { cabeceras: { 'user-agent': 'mi-erp/2.3 (soporte@ejemplo.cl)' } },
      },
      {
        nombre: 'User-Agent de la llamada gana al del cliente',
        opcionesDelCliente: { cabeceras: { 'User-Agent': 'cliente/1.0' } },
        opcionesDeLlamada: { cabeceras: { 'USER-AGENT': 'llamada/2.0' } },
      },
      { nombre: 'User-Agent sin el blanco de los extremos', opcionesDelCliente: { cabeceras: { 'User-Agent': ' \t mi-erp/2.3 \t' } } },
      { nombre: 'User-Agent vacío no agrega nada', opcionesDelCliente: { cabeceras: { 'User-Agent': '' } } },
      { nombre: 'User-Agent de solo espacios no agrega nada', opcionesDeLlamada: { cabeceras: { 'User-Agent': '   ' } } },
      {
        nombre: 'User-Agent null en la llamada: queda el del cliente',
        opcionesDelCliente: { cabeceras: { 'User-Agent': 'mi-erp/2.3' } },
        opcionesDeLlamada: { cabeceras: { 'User-Agent': null } },
      },
      { nombre: 'User-Agent con CR LF', opcionesDelCliente: { cabeceras: { 'User-Agent': 'mi-erp/2.3\r\nX-Inyectada: 1' } } },
      { nombre: 'User-Agent con LF en la llamada', opcionesDeLlamada: { cabeceras: { 'User-Agent': 'mi-erp\n2.3' } } },
      { nombre: 'User-Agent con NUL', opcionesDelCliente: { cabeceras: { 'User-Agent': 'mi-erp\u00002.3' } } },
      { nombre: 'User-Agent con DEL', opcionesDelCliente: { cabeceras: { 'User-Agent': 'mi-erp\u007f2.3' } } },
      { nombre: 'User-Agent con un carácter sobre U+00FF', opcionesDeLlamada: { cabeceras: { 'User-Agent': 'mi-erp €' } } },
    ].map((definicion) => ({ operacion: 'certificaciones_v1_consultar', params: { rut: RUT }, ...definicion })),
  ];
}

const ERROR_SIN_REINTENTO = { maxReintentos: 0 };
const CONTENT_HTML = { 'Content-Type': 'text/html' };
const CONTENT_JSON = { 'Content-Type': 'application/json' };

/** Bytes en hexadecimal (`'E2 82'`). */
const hex = (texto) => Buffer.from(texto.replace(/ /g, ''), 'hex');
/** Una respuesta con un cuerpo de bytes exactos (`cuerpoBase64`): textos, que van en UTF-8, y bytes, en ese orden. */
const conBytes = (status, cabeceras, ...partes) => ({
  status,
  cabeceras,
  cuerpoBase64: Buffer.concat(partes.map((parte) => (typeof parte === 'string' ? Buffer.from(parte, 'utf8') : parte))).toString('base64'),
});
const CONTENT_TEXTO_LATIN1 = { 'Content-Type': 'text/plain; charset=iso-8859-1' };
const CONTENT_JSON_LATIN1 = { 'Content-Type': 'application/json; charset=iso-8859-1' };
/** La tabla 3-8 de Unicode: da a, tres U+FFFD, b, uno, c, dos y d. */
const TABLA_3_8 = hex('61 F1 80 80 E1 80 C2 62 80 63 80 BF 64');

/**
 * Las filas de U3 en un texto (GUIDELINES §5): el caso y el texto tal como va entre comillas en el JSON, con los
 * escapes escritos (`\\ud800` en el código es `\ud800` en el cuerpo).
 */
const U3_EN_UN_TEXTO = [
  ['un alto suelto', 'a\\ud800b'],
  ['un bajo suelto', 'a\\udc00b'],
  ['un par invertido: dos sueltos', 'a\\udc00\\ud800b'],
  ['un alto al final', 'ab\\ud800'],
  ['un alto y una A', '\\ud800A'],
  ['un alto y el texto literal \\\\udc00', '\\ud800\\\\udc00'],
  ['un par válido: su carácter', '\\ud83d\\ude00'],
  ['un alto suelto en mayúsculas', 'a\\uD800b'],
  ['un par válido en mayúsculas', '\\uD83D\\uDE00'],
  ['la barra escapada: el texto literal \\\\ud800', '\\\\ud800'],
];

function definicionesDeErrores() {
  const r = (status, cabeceras, cuerpo) => ({ status, cabeceras, cuerpo });
  return [
    { nombre: '409 sin código: límite de pedidos', respuesta: r(409, {}, '') },
    { nombre: '409 con código: negocio', respuesta: r(409, { 'X-Codigo-Error': 'CERT_EN_PROCESO' }, 'CERT_EN_PROCESO:Hay un proceso en curso.') },
    { nombre: '401 con Message', respuesta: r(401, { 'Content-Type': 'application/json' }, '{"Message":"Authorization has been denied for this request."}') },
    { nombre: '401 sin cuerpo', respuesta: r(401, {}, '') },
    { nombre: '504 sin código: tiempo agotado', respuesta: r(504, {}, '<html>Gateway Timeout</html>') },
    { nombre: '504 con código: negocio', respuesta: r(504, { 'X-Codigo-Error': 'SII_ERROR_CXN' }, 'SII_ERROR_CXN:El SII no respondió.') },
    {
      nombre: 'código en cabecera y cuerpo con subcódigo',
      respuesta: r(500, { 'X-Codigo-Error': 'CERT_ERROR', 'X-Reintentable': 'no' }, 'CERT_ERROR:CERT_EXPIRADO:El certificado está vencido.'),
    },
    {
      nombre: 'código en cabecera y cuerpo sin el código',
      respuesta: r(500, { 'X-Codigo-Error': 'UKN', 'X-Reintentable': 'desconocido' }, 'Error desconocido del SII.'),
    },
    {
      nombre: 'X-Reintentable con mayúsculas y espacios',
      respuesta: r(500, { 'X-Codigo-Error': 'SII_ERROR_CXN', 'X-Reintentable': ' SI ' }, 'SII_ERROR_CXN:Sin conexión.'),
    },
    { nombre: 'X-Reintentable con un valor desconocido', respuesta: r(500, { 'X-Codigo-Error': 'UKN', 'X-Reintentable': 'tal-vez' }, 'UKN:x') },
    { nombre: 'código solo en el cuerpo', respuesta: r(500, {}, 'RUT_INVALIDO:El RUT no es válido.') },
    { nombre: 'código y subcódigo solo en el cuerpo', respuesta: r(500, {}, 'CERT_ERROR:CERT_REVOCADO:El certificado fue revocado.') },
    { nombre: 'error del framework (Message)', respuesta: r(404, { 'Content-Type': 'application/json' }, '{"Message":"No HTTP resource was found."}') },
    { nombre: 'JSON sin Message', respuesta: r(400, { 'Content-Type': 'application/json' }, '{"error":"x"}') },
    { nombre: 'texto plano sin código', respuesta: r(500, {}, 'Ocurrió un error.') },
    { nombre: 'cuerpo vacío', respuesta: r(500, {}, '') },
    { nombre: 'código con caracteres que se codifican en la URL de ayuda', respuesta: r(500, { 'X-Codigo-Error': 'COD#1' }, 'COD#1:x') },
    // Desde vectors-v2 (Node 0.7.0, GUIDELINES §5): el HTML nunca queda en `mensaje`, uno por familia. El 504 sin
    // código con HTML ya está arriba («504 sin código: tiempo agotado»): su texto fijo no cambia.
    { nombre: '409 sin código con una página HTML', respuesta: r(409, CONTENT_HTML, '<html><body>Too Many Requests</body></html>') },
    { nombre: '401 con una página HTML', respuesta: r(401, CONTENT_HTML, '<!DOCTYPE html><html><body>Unauthorized</body></html>') },
    {
      nombre: '401 con Message HTML: el texto por omisión del 401',
      respuesta: r(401, CONTENT_JSON, '{"Message":"<html><body>Authorization has been denied.</body></html>"}'),
    },
    {
      nombre: 'código en cabecera con mensaje HTML',
      respuesta: r(500, { 'X-Codigo-Error': 'SII_ERROR_CXN' }, 'SII_ERROR_CXN:<html><body>Error</body></html>'),
    },
    {
      nombre: 'código en cabecera y una página HTML sin el código',
      respuesta: r(500, { 'X-Codigo-Error': 'UKN' }, '<!DOCTYPE html><html><body>Error</body></html>'),
    },
    { nombre: 'código y subcódigo en el cuerpo con mensaje HTML', respuesta: r(500, {}, 'CERT_ERROR:CERT_REVOCADO:<body>Revocado</body>') },
    { nombre: 'error del framework con Message HTML', respuesta: r(404, CONTENT_JSON, '{"Message":"<html><body>Not Found</body></html>"}') },
    {
      nombre: 'página HTML sin código: intermediario',
      respuesta: r(403, CONTENT_HTML, '<html><head><title>403 Forbidden</title></head><body>Request blocked.</body></html>'),
    },
    // Un 2xx que no es JSON: la clase base ErrorDeApi, con el status recibido y el texto fijo «2xx no JSON».
    {
      nombre: '200 con una página HTML: no es éxito',
      respuesta: r(200, CONTENT_HTML, '<!DOCTYPE html><html><head><title>Aviso</title></head><body>Servicio no disponible</body></html>'),
    },
    { nombre: '200 con un JSON cortado', respuesta: r(200, CONTENT_JSON, '{"rut":"11111111-1","estado":') },
    // Los bordes de la detección de HTML, con un 500 sin código: si es HTML, el texto «HTML de intermediario»; si no,
    // el cuerpo tal como llega.
    { nombre: 'borde: <header> no es HTML', respuesta: r(500, {}, '<header>Aviso</header>') },
    { nombre: 'borde: <bodyguard> no es HTML', respuesta: r(500, {}, '<bodyguard>Aviso</bodyguard>') },
    { nombre: 'borde: <html cortado al final es HTML', respuesta: r(500, {}, 'Respuesta del proxy: <html') },
    { nombre: 'borde: <HTML> en mayúsculas es HTML', respuesta: r(500, {}, '<HTML><BODY>Forbidden</BODY></HTML>') },
    { nombre: 'borde: BOM antes de <!doctype es HTML', respuesta: r(500, {}, '\uFEFF<!doctype html><title>Bloqueado</title>') },
    { nombre: 'borde: U+00A0 antes de <!doctype es HTML', respuesta: r(500, {}, '\u00A0<!DOCTYPE html><title>Bloqueado</title>') },
    // U+2003 no es blanco: la condición del comienzo no se cumple y decide la de «html o body en cualquier parte».
    { nombre: 'borde: U+2003 antes de <html> es HTML', respuesta: r(500, {}, '\u2003<html><title>Bloqueado</title></html>') },
    { nombre: 'borde: U+2003 antes de <head> no es HTML', respuesta: r(500, {}, '\u2003<head><title>x</title></head>') },
    // La regla del 2xx va antes de clasificar: las cabeceras de un error no cuentan en un 2xx.
    {
      nombre: '200 HTML con X-Codigo-Error y X-Reintentable: la regla del 2xx va antes',
      respuesta: r(200, { ...CONTENT_HTML, 'X-Codigo-Error': 'SII_ERROR_CXN', 'X-Reintentable': 'si' }, '<html><body>Aviso</body></html>'),
    },
    // U+00A0 no es blanco de JSON (GUIDELINES §5, «Un 2xx que no es JSON»): lo que sigue no es un JSON completo.
    { nombre: '200 con U+00A0 antes de {}: no es JSON', respuesta: r(200, CONTENT_JSON, '\u00A0{}') },
    // Desde vectors-v3 (GUIDELINES §5, U1 a U5): Unicode mal formado. Un 500 sin código deja en `mensaje` el cuerpo
    // decodificado (U1), con un U+FFFD por subparte maximal; un 2xx con bytes inválidos fuera de un texto no es JSON.
    // El esperado no trae el cuerpo del error (U4).
    { nombre: 'UTF-8 válido: el mensaje no cambia', respuesta: r(500, {}, 'Compañía Ñandú — 20 € 😀') },
    { nombre: 'subparte maximal: la tabla 3-8 de Unicode', respuesta: conBytes(500, {}, TABLA_3_8) },
    { nombre: 'subparte maximal: 80 suelto es un U+FFFD', respuesta: conBytes(500, {}, 'X', hex('80'), 'Y') },
    { nombre: 'subparte maximal: FF es un U+FFFD', respuesta: conBytes(500, {}, 'X', hex('FF'), 'Y') },
    { nombre: 'subparte maximal: C0 AF (sobrelarga) son dos U+FFFD', respuesta: conBytes(500, {}, 'X', hex('C0 AF'), 'Y') },
    { nombre: 'subparte maximal: E0 80 80 (sobrelarga) son tres U+FFFD', respuesta: conBytes(500, {}, 'X', hex('E0 80 80'), 'Y') },
    { nombre: 'subparte maximal: ED A0 80 (surrogate codificado) son tres U+FFFD', respuesta: conBytes(500, {}, 'X', hex('ED A0 80'), 'Y') },
    { nombre: 'subparte maximal: F4 90 80 80 (mayor que U+10FFFF) son cuatro U+FFFD', respuesta: conBytes(500, {}, 'X', hex('F4 90 80 80'), 'Y') },
    { nombre: 'subparte maximal: E2 82 (€ cortado) es un U+FFFD', respuesta: conBytes(500, {}, 'X', hex('E2 82'), 'Y') },
    { nombre: 'subparte maximal: F0 9F 98 (😀 cortado) es un U+FFFD', respuesta: conBytes(500, {}, 'X', hex('F0 9F 98'), 'Y') },
    { nombre: 'subparte maximal: E2 82 41 es un U+FFFD y la A', respuesta: conBytes(500, {}, 'X', hex('E2 82 41'), 'Y') },
    // Dónde aparece el byte inválido.
    { nombre: 'UTF-8 inválido al comienzo de un error sin código', respuesta: conBytes(500, {}, hex('80'), 'Ocurrió un error.') },
    { nombre: 'UTF-8 inválido al final de un error sin código', respuesta: conBytes(500, {}, 'Ocurrió un error.', hex('C2')) },
    { nombre: 'UTF-8 inválido tras CODIGO:', respuesta: conBytes(400, {}, 'CERT_EN_PROCESO:X', hex('E2 82'), 'Y') },
    { nombre: 'UTF-8 inválido tras SUBCODIGO:', respuesta: conBytes(500, {}, 'CERT_ERROR:CERT_REVOCADO:X', hex('80'), 'Y') },
    { nombre: 'UTF-8 inválido con el código en la cabecera', respuesta: conBytes(500, { 'X-Codigo-Error': 'UKN' }, 'X', hex('80'), 'Y') },
    { nombre: 'UTF-8 inválido en el Message del framework', respuesta: conBytes(500, CONTENT_JSON, '{"Message":"X', hex('E2 82'), 'Y"}') },
    {
      nombre: 'UTF-8 inválido fuera de un texto en un JSON con Message: no es del framework',
      respuesta: conBytes(500, CONTENT_JSON, '{"Message":"x"}', hex('80')),
    },
    { nombre: '401 con UTF-8 inválido en el cuerpo', respuesta: conBytes(401, {}, 'X', hex('80'), 'Y') },
    { nombre: '200 con UTF-8 inválido fuera de un texto: no es JSON', respuesta: conBytes(200, CONTENT_JSON, '{"a":1', hex('80'), '}') },
    { nombre: '200 que empieza con un byte inválido: no es JSON', respuesta: conBytes(200, CONTENT_JSON, hex('80'), '{}') },
    { nombre: '200 que termina con un byte inválido: no es JSON', respuesta: conBytes(200, CONTENT_JSON, '{}', hex('C2')) },
    // BOM (U2): se quita uno solo, al comienzo; un BOM cortado es un U+FFFD.
    { nombre: '200 con un BOM cortado (EF BB) antes de {}: no es JSON', respuesta: conBytes(200, CONTENT_JSON, hex('EF BB'), '{}') },
    { nombre: '200 con blanco antes del BOM: no es JSON', respuesta: conBytes(200, CONTENT_JSON, ' ', hex('EF BB BF'), '{}') },
    { nombre: '200 con dos BOM: no es JSON', respuesta: conBytes(200, CONTENT_JSON, hex('EF BB BF EF BB BF'), '{}') },
    // HTML (U4): la detección lee el texto decodificado. U+FFFD no es blanco; U+00A0 sí.
    { nombre: 'HTML: A0 suelto antes de <head> no es HTML', respuesta: conBytes(500, {}, hex('A0'), '<head><title>x</title></head>') },
    { nombre: 'HTML: C2 A0 antes de <head> es HTML', respuesta: conBytes(500, {}, hex('C2 A0'), '<head><title>x</title></head>') },
    { nombre: 'HTML: A0 suelto antes de <html> es HTML', respuesta: conBytes(500, {}, hex('A0'), '<html><body>x</body></html>') },
    // El charset del Content-Type se ignora (U1): siempre UTF-8.
    { nombre: 'charset latin1 se ignora: E9 es un U+FFFD', respuesta: conBytes(500, CONTENT_TEXTO_LATIN1, 'Caf', hex('E9'), ' cerrado.') },
    // U5: NaN e Infinity no son JSON en ningún SDK.
    { nombre: '200 con NaN: no es JSON', respuesta: r(200, CONTENT_JSON, 'NaN') },
    { nombre: '200 con Infinity: no es JSON', respuesta: r(200, CONTENT_JSON, 'Infinity') },
    { nombre: '200 con -Infinity: no es JSON', respuesta: r(200, CONTENT_JSON, '-Infinity') },
    { nombre: '200 con NaN dentro de un objeto: no es JSON', respuesta: r(200, CONTENT_JSON, '{"a":NaN}') },
    // Desde vectors-v3 (GUIDELINES §5, U3, generados con Node 0.8.0): en el Message del framework, cada surrogate
    // escapado sin pareja es un U+FFFD, y la familia no cambia. Los cuerpos llevan el escape tal como llega: `\\ud800`
    // en el código es `\ud800`, seis caracteres, en el cuerpo.
    ...U3_EN_UN_TEXTO.map(([caso, texto]) => ({ nombre: `Message con ${caso}`, respuesta: r(404, CONTENT_JSON, `{"Message":"${texto}"}`) })),
    { nombre: 'Message con un surrogate suelto en otra clave', respuesta: r(404, CONTENT_JSON, '{"Message":"No encontrado.","\\ud800":1}') },
    {
      nombre: 'Message con surrogates sueltos anidados en otro campo',
      respuesta: r(404, CONTENT_JSON, '{"Message":"No encontrado.","Detalle":[{"a\\udc00":["\\ud800"]}]}'),
    },
    {
      nombre: 'Message con un surrogate suelto en un campo que no se lee',
      respuesta: r(500, CONTENT_JSON, '{"Message":"Error.","StackTrace":"en x\\ud800"}'),
    },
    { nombre: 'Message con __proto__ y un surrogate suelto en su clave', respuesta: r(404, CONTENT_JSON, '{"__proto__":{"\\ud800":1},"Message":"x\\ud800"}') },
    { nombre: '401 con Message con un surrogate suelto', respuesta: r(401, CONTENT_JSON, '{"Message":"Authorization has been denied\\ud800"}') },
    { nombre: 'Message de solo un surrogate suelto: no es un mensaje vacío', respuesta: r(404, CONTENT_JSON, '{"Message":"\\udc00"}') },
    { nombre: 'Message HTML con un surrogate suelto: sigue siendo HTML', respuesta: r(404, CONTENT_JSON, '{"Message":"<html>\\ud800</html>"}') },
    { nombre: '200 con un escape de surrogate cortado: no es JSON', respuesta: r(200, CONTENT_JSON, '{"a":"\\ud8"}') },
  ];
}

/** Los casos de errores.json, de las definiciones dadas o de las del generador. */
export async function casosDeErrores(contexto, definiciones = definicionesDeErrores()) {
  const casos = [];
  const operacion = 'certificaciones_v1_consultar';
  const params = { rut: RUT };
  for (const definicion of definiciones) {
    comprobarClaves(definicion.nombre, definicion, ['nombre', 'respuesta']);
    const { nombre, respuesta } = definicion;
    comprobarRespuesta(nombre, respuesta);
    const { error, metodo } = await ejecutar(contexto, { operacion, params, opcionesDelCliente: ERROR_SIN_REINTENTO, respuestas: [respuesta] });
    if (!(error instanceof contexto.sdk.ErrorDeApi)) throw new Error(`${nombre}: no lanzó ErrorDeApi`);
    casos.push({
      nombre,
      entrada: { operacion, metodo, params, respuesta },
      esperado: {
        clase: error.name,
        jerarquia: jerarquia(error),
        status: error.status,
        codigo: error.codigo,
        subcodigo: error.subcodigo,
        mensaje: error.mensaje,
        reintentable: error.reintentable,
        operacion: error.operacion,
        urlDeAyuda: error.urlDeAyuda,
      },
    });
  }
  return casos;
}

function definicionesDeReintentos() {
  const red = { red: true };
  const ok = RESPUESTA_OK;
  const conCodigo = (status, codigo, extra = {}) => ({ status, cabeceras: { 'X-Codigo-Error': codigo, ...extra }, cuerpo: `${codigo}:x` });
  const listar = { operacion: 'caf_v1_listar', params: { ...CAF, ambiente: 0 } };
  const descargar = { operacion: 'caf_v1_descargar', params: { ...CAF, cantidad: 10, ambiente: 0 } };
  const consultar = { operacion: 'certificaciones_v1_consultar', params: { rut: RUT } };
  const anular = { operacion: 'caf_v1_anular', params: { ...CAF, inicio: 1, fin: 10, ambiente: 0 } };
  const html200 = { status: 200, cabeceras: CONTENT_HTML, cuerpo: '<html><body>Aviso</body></html>' };
  const json200 = (cuerpo) => ({ status: 200, cabeceras: CONTENT_JSON, cuerpo });
  const json200Bytes = (...partes) => conBytes(200, CONTENT_JSON, ...partes);
  return [
    { nombre: 'idempotente: red caída y luego 200', ...consultar, respuestas: [red, ok] },
    { nombre: 'idempotente: red caída tres veces agota los reintentos', ...consultar, respuestas: [red, red, red] },
    { nombre: 'caf.descargar no se repite ante red caída', ...descargar, respuestas: [red] },
    { nombre: 'idempotente: 504 sin código y luego 200', ...consultar, respuestas: [{ status: 504, cuerpo: '' }, ok] },
    { nombre: 'caf.descargar no se repite ante 504 sin código', ...descargar, respuestas: [{ status: 504, cuerpo: '' }] },
    {
      nombre: 'código automático con Retry-After',
      ...listar,
      respuestas: [conCodigo(500, 'SII_ERROR_CXN', { 'Retry-After': '0' }), ok],
    },
    { nombre: 'código automático sin Retry-After', ...listar, respuestas: [conCodigo(500, 'SII_ERROR_CXN'), ok] },
    {
      nombre: 'caf.descargar repite un 429 automático (no se ejecutó)',
      ...descargar,
      respuestas: [conCodigo(429, 'CAF_REQUEST_IN_PROGRESS', { 'Retry-After': '0' }), ok],
    },
    {
      nombre: 'Retry-After mayor que esperaMaximaMs no se reintenta',
      ...listar,
      respuestas: [conCodigo(500, 'SII_ERROR_CXN', { 'Retry-After': '31' })],
    },
    // Con X-Reintentable: si y una operación idempotente, la regla 5 reintentaría: solo la lista lo impide.
    {
      nombre: 'código manual no se reintenta',
      ...listar,
      respuestas: [conCodigo(500, 'CERT_ERROR', { 'X-Reintentable': 'si', 'Retry-After': '0' })],
    },
    {
      nombre: 'código nunca no se reintenta',
      ...listar,
      respuestas: [conCodigo(500, 'CERT_EXPIRADO', { 'X-Reintentable': 'si', 'Retry-After': '0' })],
    },
    {
      nombre: 'código no listado con X-Reintentable si, idempotente',
      ...listar,
      respuestas: [conCodigo(500, 'OTRO_CODIGO', { 'X-Reintentable': 'si', 'Retry-After': '0' }), ok],
    },
    {
      nombre: 'código no listado con X-Reintentable si, no idempotente',
      ...descargar,
      respuestas: [conCodigo(500, 'OTRO_CODIGO', { 'X-Reintentable': 'si', 'Retry-After': '0' })],
    },
    { nombre: 'código no listado sin X-Reintentable', ...listar, respuestas: [conCodigo(500, 'OTRO_CODIGO')] },
    {
      nombre: 'caf.descargar repite un 429 sin código (por status)',
      ...descargar,
      respuestas: [{ status: 429, cabeceras: { 'Retry-After': '0' }, cuerpo: '' }, ok],
    },
    { nombre: '409 sin código no se reintenta por omisión', ...listar, respuestas: [{ status: 409, cuerpo: '' }] },
    {
      nombre: '409 sin código se reintenta con esperaMaximaMs 70000, aun sin idempotencia',
      ...descargar,
      opcionesDelCliente: { esperaMaximaMs: 70000 },
      respuestas: [{ status: 409, cuerpo: '' }, ok],
    },
    { nombre: '409 con código lo decide su código', ...listar, respuestas: [conCodigo(409, 'UKN')] },
    { nombre: 'maxReintentos 0', ...consultar, opcionesDelCliente: { maxReintentos: 0 }, respuestas: [red] },
    { nombre: 'maxReintentos 1', ...consultar, opcionesDelCliente: { maxReintentos: 1 }, respuestas: [red, red] },
    { nombre: 'error de negocio sin código no se reintenta', ...consultar, respuestas: [{ status: 500, cuerpo: 'Ocurrió un error.' }] },
    { nombre: '401 no se reintenta', ...consultar, respuestas: [{ status: 401, cuerpo: '' }] },
    { nombre: 'x-irreversible e idempotente (caf.anular): red caída y luego 200', ...anular, respuestas: [red, ok] },
    // Desde vectors-v2: un 2xx que no es JSON nunca se reintenta. Viene un 200 válido después: un SDK que reintentara
    // lo usaría y no lanzaría.
    {
      nombre: '200 HTML en caf_v1_descargar: un solo pedido',
      ...descargar,
      respuestas: [html200, ok],
    },
    // Lo mismo en una operación idempotente, que sí repetiría una falla de red: el 2xx no se reintenta por la regla
    // del 2xx, no por la idempotencia. Con X-Codigo-Error y X-Reintentable: si, la regla 5 lo reintentaría si se
    // clasificara como un error.
    { nombre: 'idempotente: 200 HTML no se reintenta', ...consultar, respuestas: [html200, ok] },
    {
      nombre: 'idempotente: 200 HTML con X-Codigo-Error y X-Reintentable si no se reintenta',
      ...consultar,
      respuestas: [
        { ...html200, cabeceras: { ...CONTENT_HTML, 'X-Codigo-Error': 'SII_ERROR_CXN', 'X-Reintentable': 'si' } },
        ok,
      ],
    },
    // Un 2xx con un JSON escalar es éxito; uno con solo blancos de JSON, o solo un BOM, es «sin datos».
    { nombre: '200 con el JSON escalar 42 es éxito', ...consultar, respuestas: [json200('42')] },
    { nombre: '200 con el JSON escalar "texto" es éxito', ...consultar, respuestas: [json200('"texto"')] },
    { nombre: '200 con el JSON escalar true es éxito', ...consultar, respuestas: [json200('true')] },
    { nombre: '200 con el JSON escalar null es éxito', ...consultar, respuestas: [json200('null')] },
    { nombre: '200 con solo blancos es «sin datos»', ...consultar, respuestas: [json200('  \n')] },
    { nombre: '200 con solo un BOM es «sin datos»', ...consultar, respuestas: [json200('\uFEFF')] },
    { nombre: '200 con un BOM y blancos es «sin datos»', ...consultar, respuestas: [json200('\uFEFF  \n')] },
    // Desde vectors-v3 (GUIDELINES §5, U1, U2 y U5): con `datos`, el valor que devuelve la llamada.
    { nombre: '200 con UTF-8 válido: los datos no cambian', ...consultar, conDatos: true, respuestas: [json200('{"nombre":"Compañía Ñandú — 20 € 😀"}')] },
    {
      nombre: '200 con UTF-8 inválido en un texto: un U+FFFD en los datos',
      ...consultar,
      conDatos: true,
      respuestas: [json200Bytes('{"Comentario":"X', hex('E2 82'), 'Y"}')],
    },
    { nombre: '200 con UTF-8 inválido en una clave: un U+FFFD en la clave', ...consultar, conDatos: true, respuestas: [json200Bytes('{"X', hex('80'), '":1}')] },
    {
      nombre: '200 con la tabla 3-8 de Unicode en un texto',
      ...consultar,
      conDatos: true,
      respuestas: [json200Bytes('"', TABLA_3_8, '"')],
    },
    { nombre: '200 con BOM y JSON: el BOM no va en los datos', ...consultar, conDatos: true, respuestas: [json200Bytes(hex('EF BB BF'), '{"a":1}')] },
    {
      nombre: '200 con un BOM dentro de un texto: se conserva',
      ...consultar,
      conDatos: true,
      respuestas: [json200Bytes('{"a":"x', hex('EF BB BF'), 'y"}')],
    },
    {
      nombre: '200 con charset latin1: se lee como UTF-8',
      ...consultar,
      conDatos: true,
      respuestas: [conBytes(200, CONTENT_JSON_LATIN1, '{"a":"Caf', hex('E9'), '"}')],
    },
    // Un 2xx con UTF-8 inválido en un texto es éxito: en caf_v1_descargar, un solo pedido y los datos con U+FFFD.
    {
      nombre: 'caf_v1_descargar: 200 con UTF-8 inválido en un texto es éxito, un solo pedido',
      ...descargar,
      conDatos: true,
      respuestas: [json200Bytes('{"Comentario":"X', hex('E2 82'), 'Y"}'), ok],
    },
    {
      nombre: 'caf_v1_descargar: 200 con un byte inválido fuera de un texto no es JSON, un solo pedido',
      ...descargar,
      respuestas: [json200Bytes(hex('80'), '{}'), ok],
    },
    {
      nombre: 'código automático con UTF-8 inválido en el mensaje se reintenta igual',
      ...listar,
      respuestas: [conBytes(500, { 'X-Codigo-Error': 'SII_ERROR_CXN', 'Retry-After': '0' }, 'SII_ERROR_CXN:X', hex('80'), 'Y'), ok],
    },
    // U5: con una clave repetida gana la última, entera: no se mezclan los objetos.
    { nombre: '200 con una clave repetida: gana la última', ...consultar, conDatos: true, respuestas: [json200('{"a":1,"a":2}')] },
    {
      nombre: '200 con un objeto repetido: gana el último entero',
      ...consultar,
      conDatos: true,
      respuestas: [json200('{"a":{"b":1},"a":{"c":2}}')],
    },
    // Desde vectors-v3 (GUIDELINES §5, U3, generados con Node 0.8.0): en el JSON de un 2xx, cada surrogate escapado
    // sin pareja, en un texto o una clave, es un U+FFFD en los datos, y la respuesta sigue siendo éxito.
    ...U3_EN_UN_TEXTO.map(([caso, texto]) => ({ nombre: `200 con ${caso}`, ...consultar, conDatos: true, respuestas: [json200(`{"a":"${texto}"}`)] })),
    { nombre: '200 con un surrogate suelto en una clave', ...consultar, conDatos: true, respuestas: [json200('{"a\\ud800":1,"\\udc00":2}')] },
    {
      nombre: '200 con dos claves que quedan iguales: gana la última',
      ...consultar,
      conDatos: true,
      respuestas: [json200('{"\\ud800":1,"b":2,"\\udc00":3}')],
    },
    {
      nombre: '200 con surrogates sueltos anidados en arreglos y objetos',
      ...consultar,
      conDatos: true,
      respuestas: [json200('[{"a":["x\\udc00",{"b\\ud800":"\\ud800","c":[[["\\udfff"]]]}]},"\\ud800",1,null]')],
    },
    {
      nombre: '200 con un surrogate suelto en un campo que la operación no lee',
      ...consultar,
      conDatos: true,
      respuestas: [json200('{"Rut":"11111111-1","CampoNuevo":{"Nota":"x\\ud800"}}')],
    },
    { nombre: '200 con __proto__ como clave y un surrogate suelto', ...consultar, conDatos: true, respuestas: [json200('{"__proto__":{"x\\ud800":1},"\\udc00":2}')] },
    { nombre: '200 con BOM y un surrogate suelto', ...consultar, conDatos: true, respuestas: [json200Bytes(hex('EF BB BF'), '"\\ud800"')] },
    {
      nombre: 'caf_v1_descargar: 200 con un surrogate suelto es éxito, un solo pedido',
      ...descargar,
      conDatos: true,
      respuestas: [json200('{"Caf":"\\udfff"}'), ok],
    },
    // Desde vectors-v4 (formato 3, GUIDELINES §5): `sinDatos`, el «sin datos» del lenguaje, en toda operación, también
    // en las que declaran un tipo de respuesta: no es un error. El JSON `null` es un dato, no «sin datos».
    { nombre: '«sin datos»: 200 vacío, en una operación que declara respuesta', ...consultar, sinDatos: true, respuestas: [json200('')] },
    { nombre: '«sin datos»: 200 vacío sin Content-Type', ...consultar, sinDatos: true, respuestas: [{ status: 200, cuerpo: '' }] },
    { nombre: '«sin datos»: 201 vacío', ...consultar, sinDatos: true, respuestas: [{ status: 201, cuerpo: '' }] },
    { nombre: '«sin datos»: 200 con solo blanco de JSON', ...listar, sinDatos: true, respuestas: [json200(' \t\r\n')] },
    { nombre: '«sin datos»: 200 con solo un BOM', ...listar, sinDatos: true, respuestas: [json200Bytes(hex('EF BB BF'))] },
    {
      nombre: '«sin datos»: caf.descargar, 200 vacío, un solo pedido',
      ...descargar,
      sinDatos: true,
      respuestas: [json200(''), ok],
    },
    { nombre: '200 con el JSON null: el dato null, no «sin datos»', ...consultar, conDatos: true, respuestas: [json200('null')] },
  ];
}

/** Los casos de reintentos.json, de las definiciones dadas o de las del generador. */
export async function casosDeReintentos(contexto, definiciones = definicionesDeReintentos()) {
  const casos = [];
  for (const definicion of definiciones) {
    comprobarClaves(definicion.nombre, definicion, ['nombre', 'operacion', 'params', 'opcionesDelCliente', 'respuestas', 'conDatos', 'sinDatos']);
    const { nombre, operacion, params, opcionesDelCliente, respuestas, conDatos = false, sinDatos = false } = definicion;
    for (const respuesta of respuestas) comprobarRespuesta(nombre, respuesta);
    const { pedidos, error, resultado, metodo } = await ejecutar(contexto, { operacion, params, opcionesDelCliente, respuestas });
    const entrada = { operacion, metodo, params };
    if (opcionesDelCliente !== undefined) entrada.opcionesDelCliente = opcionesDelCliente;
    entrada.respuestas = respuestas;
    const esperado = { intentos: pedidos.length };
    if (error !== null) esperado.lanza = error.name;
    // `datos` (formato 2): el valor JSON que devolvió la llamada. Solo en los casos que lo piden, para que los de
    // vectors-v2 no cambien; un caso que lo pide tiene que terminar bien y con datos.
    if (conDatos) {
      if (error !== null || resultado === undefined) throw new Error(`${nombre}: pide datos, pero la llamada no los devolvió`);
      esperado.datos = resultado;
    }
    // `sinDatos` (formato 3, desde vectors-v4): la llamada terminó bien y no devolvió datos (GUIDELINES §5).
    if (sinDatos) {
      if (error !== null || resultado !== undefined) throw new Error(`${nombre}: pide «sin datos», pero la llamada no terminó así`);
      esperado.sinDatos = true;
    }
    casos.push({ nombre, entrada, esperado });
  }
  return casos;
}

/** `ahora` de los webhooks: 2026-11-30T12:00:00Z, en milisegundos desde 1970. */
const AHORA = Date.parse('2026-11-30T12:00:00Z');

async function casosDeWebhooks({ sdk }) {
  const { webhooks } = sdk;
  const fecha = '2026-11-30T09:00:00-03:00';
  const finalizada = JSON.stringify({
    evento: 'certificacion.finalizada',
    id: 'entrega-de-prueba-1',
    fecha,
    rut: RUT,
    resolucion: { numero: 80, fecha: '2026-11-30' },
    respaldo: null,
  });
  const deAviso = JSON.stringify({
    evento: 'certificacion.finalizada',
    prueba: true,
    id: 'entrega-de-prueba-2',
    fecha,
    rut: RUT,
    resolucion: { numero: 80, fecha: '2026-11-30' },
    respaldo: null,
  });
  const conTildes = JSON.stringify({ evento: 'prueba', id: 'entrega-de-prueba-3', fecha, nota: 'Compañía Ñandú — ok' });
  const desconocido = JSON.stringify({ evento: 'evento.futuro', id: 'entrega-de-prueba-4', fecha });
  const desplazada = (segundos) => new Date(AHORA + segundos * 1000).toISOString();
  const firmadas = (cuerpo, secreto = SECRETO, f = fecha) => webhooks.firmar(cuerpo, secreto, f);
  /** Firmadas sobre bytes, sin pasar por `firmar` (que recibe un texto): el HMAC de `fecha.` y los bytes. */
  const firmadasBytes = (bytes, f = fecha) => ({
    'X-Enrolamiento-Fecha': f,
    'X-Enrolamiento-Firma': `sha256=${createHmac('sha256', Buffer.from(SECRETO, 'utf8')).update(`${f}.`, 'utf8').update(bytes).digest('hex')}`,
  });
  const prueba = (extra = '') => `{"evento":"prueba","id":"entrega-de-prueba-5","fecha":"${fecha}"${extra}}`;
  const deEvento = prueba();
  const conBom = `\uFEFF${deEvento}`;
  /**
   * Una fecha fuera del calendario, firmada, con el reloj en el instante al que la correría `Date.parse` (o uno
   * cercano): solo la regla del calendario la rechaza, no la ventana.
   */
  const conFecha = (nombre, f, ahora) => ({ nombre, cuerpo: deEvento, cabeceras: firmadas(deEvento, SECRETO, f), ahora: Date.parse(ahora) });

  const definiciones = [
    { nombre: 'firma válida', cuerpo: finalizada, cabeceras: firmadas(finalizada) },
    { nombre: 'firmado con otro secreto', cuerpo: finalizada, cabeceras: firmadas(finalizada, 'otro-secreto') },
    { nombre: 'cuerpo alterado', cuerpo: finalizada.replace('"numero":80', '"numero":81'), cabeceras: firmadas(finalizada) },
    { nombre: 'fecha vencida', cuerpo: finalizada, cabeceras: firmadas(finalizada, SECRETO, desplazada(-301)) },
    { nombre: 'sin firma', cuerpo: finalizada, cabeceras: { 'X-Enrolamiento-Fecha': fecha } },
    { nombre: 'aviso de prueba ("prueba": true)', cuerpo: deAviso, cabeceras: firmadas(deAviso) },
    { nombre: 'fecha dentro de la tolerancia', cuerpo: finalizada, cabeceras: firmadas(finalizada, SECRETO, desplazada(-299)) },
    { nombre: 'fecha futura fuera de la tolerancia', cuerpo: finalizada, cabeceras: firmadas(finalizada, SECRETO, desplazada(301)) },
    {
      nombre: 'tolerancia propia',
      cuerpo: finalizada,
      cabeceras: firmadas(finalizada, SECRETO, desplazada(-301)),
      toleranciaMs: 600000,
    },
    {
      nombre: 'cabeceras en minúsculas',
      cuerpo: finalizada,
      cabeceras: Object.fromEntries(Object.entries(firmadas(finalizada)).map(([k, v]) => [k.toLowerCase(), v])),
    },
    {
      nombre: 'firma sin el prefijo sha256=',
      cuerpo: finalizada,
      cabeceras: (() => {
        const c = firmadas(finalizada);
        return { ...c, 'X-Enrolamiento-Firma': c['X-Enrolamiento-Firma'].slice('sha256='.length) };
      })(),
    },
    { nombre: 'sin fecha', cuerpo: finalizada, cabeceras: { 'X-Enrolamiento-Firma': firmadas(finalizada)['X-Enrolamiento-Firma'] } },
    { nombre: 'fecha ilegible', cuerpo: finalizada, cabeceras: firmadas(finalizada, SECRETO, 'ayer') },
    { nombre: 'cuerpo con caracteres fuera de ASCII', cuerpo: conTildes, cabeceras: firmadas(conTildes) },
    { nombre: 'evento desconocido se devuelve igual', cuerpo: desconocido, cabeceras: firmadas(desconocido) },
    { nombre: 'firmado pero no es un evento', cuerpo: '[1,2,3]', cabeceras: firmadas('[1,2,3]') },
    // Desde vectors-v4 (GUIDELINES §7, «El cuerpo»): la firma cubre los bytes crudos, BOM incluido; verificada, el
    // cuerpo se lee en UTF-8 estricto, sin un BOM inicial, y con U5. Un byte inválido no es un evento.
    { nombre: 'cuerpo con BOM, firmado con el BOM', cuerpo: conBom, cabeceras: firmadas(conBom) },
    { nombre: 'cuerpo con BOM, firmado sin el BOM', cuerpo: conBom, cabeceras: firmadas(deEvento) },
    { nombre: 'cuerpo sin BOM, firmado con el BOM', cuerpo: deEvento, cabeceras: firmadas(conBom) },
    { nombre: 'cuerpo con dos BOM: no es JSON', cuerpo: `\uFEFF${conBom}`, cabeceras: firmadas(`\uFEFF${conBom}`) },
    { nombre: 'cuerpo con blanco antes del BOM: no es JSON', cuerpo: ` ${conBom}`, cabeceras: firmadas(` ${conBom}`) },
    ...[
      ['un byte 80 suelto', hex('80')],
      ['un € cortado (E2 82)', hex('E2 82')],
      ['un surrogate codificado (ED A0 80)', hex('ED A0 80')],
      ['un BOM cortado (EF BB)', hex('EF BB')],
    ].map(([caso, bytes]) => {
      const cuerpo = Buffer.concat([Buffer.from('{"evento":"prueba","nota":"x', 'utf8'), bytes, Buffer.from('y"}', 'utf8')]);
      return { nombre: `cuerpo firmado con UTF-8 inválido: ${caso}`, cuerpoBytes: cuerpo, cabeceras: firmadasBytes(cuerpo) };
    }),
    // U1 y U3 no se aplican a un webhook: lo mal formado se rechaza, no se repara. Un surrogate escapado sin pareja,
    // en cualquier parte del texto (también en una clave repetida que pierde), no es un evento.
    ...[
      ['un alto suelto en un texto', prueba(',"nota":"a\\ud800b"')],
      ['un bajo suelto en un texto', prueba(',"nota":"a\\udc00b"')],
      ['un par invertido', prueba(',"nota":"\\udc00\\ud800"')],
      ['un alto al final de un texto', prueba(',"nota":"ab\\ud800"')],
      ['un alto seguido de la barra escapada y udc00', prueba(',"nota":"\\ud800\\\\udc00"')],
      ['un surrogate suelto en una clave', prueba(',"\\ud800":1')],
      ['un surrogate suelto en evento', '{"evento":"prueba\\udfff"}'],
      ['un surrogate suelto en una clave repetida que pierde', prueba(',"a":"\\ud800","a":"x"')],
    ].map(([caso, cuerpo]) => ({ nombre: `mal formado: ${caso}`, cuerpo, cabeceras: firmadas(cuerpo) })),
    ...[
      ['un par de surrogates escapado es su carácter', prueba(',"nota":"\\ud83d\\ude00 \\uD83D\\uDE00"')],
      ['la barra escapada es el texto literal \\ud800', prueba(',"nota":"\\\\ud800","\\\\udc00":1')],
    ].map(([caso, cuerpo]) => ({ nombre: `bien formado: ${caso}`, cuerpo, cabeceras: firmadas(cuerpo) })),
    { nombre: 'U5: NaN en el cuerpo no es JSON', cuerpo: prueba(',"n":NaN'), cabeceras: firmadas(prueba(',"n":NaN')) },
    { nombre: 'U5: Infinity en el cuerpo no es JSON', cuerpo: prueba(',"n":Infinity'), cabeceras: firmadas(prueba(',"n":Infinity')) },
    {
      nombre: 'U5: con evento repetido gana el último',
      cuerpo: '{"evento":"certificacion.finalizada","evento":"prueba"}',
      cabeceras: firmadas('{"evento":"certificacion.finalizada","evento":"prueba"}'),
    },
    {
      nombre: 'U5: con una clave repetida gana la última, entera',
      cuerpo: prueba(',"a":{"b":1},"a":{"c":2}'),
      cabeceras: firmadas(prueba(',"a":{"b":1},"a":{"c":2}')),
    },
    // Desde vectors-v4 (GUIDELINES §7, «La fecha»): una fecha fuera del calendario es una firma mal formada, aunque
    // `Date.parse` de JavaScript la corra a otra que cae en la ventana.
    conFecha('fecha: el 30 de febrero', '2026-02-30T12:00:00Z', '2026-03-02T12:00:00Z'),
    conFecha('fecha: el 29 de febrero de un año que no es bisiesto', '2026-02-29T12:00:00Z', '2026-03-01T12:00:00Z'),
    conFecha('fecha: el 29 de febrero de 2100, que no es bisiesto', '2100-02-29T12:00:00Z', '2100-03-01T12:00:00Z'),
    conFecha('fecha: el 31 de noviembre', '2026-11-31T12:00:00Z', '2026-12-01T12:00:00Z'),
    conFecha('fecha: el día 0', '2026-12-00T12:00:00Z', '2026-11-30T12:00:00Z'),
    conFecha('fecha: el mes 0', '2026-00-10T12:00:00Z', '2026-11-30T12:00:00Z'),
    conFecha('fecha: el mes 13', '2026-13-01T12:00:00Z', '2026-11-30T12:00:00Z'),
    conFecha('fecha: las 24:00', '2026-11-30T24:00:00Z', '2026-12-01T00:00:00Z'),
    conFecha('fecha: el minuto 60', '2026-11-30T11:60:00Z', '2026-11-30T12:00:00Z'),
    conFecha('fecha: el segundo 60', '2026-11-30T11:59:60Z', '2026-11-30T12:00:00Z'),
    conFecha('fecha: un desfase de 24 horas', '2026-12-01T12:00:00+24:00', '2026-11-30T12:00:00Z'),
    conFecha('fecha: un desfase con el minuto 60', '2026-11-30T13:00:00+00:60', '2026-11-30T12:00:00Z'),
    conFecha('fecha: el 29 de febrero de un año bisiesto', '2028-02-29T12:00:00Z', '2028-02-29T12:00:00Z'),
    conFecha('fecha: el 29 de febrero de 2000, que es bisiesto', '2000-02-29T12:00:00Z', '2000-02-29T12:00:00Z'),
    conFecha('fecha: un desfase de +23:59', '2026-12-01T11:59:00+23:59', '2026-11-30T12:00:00Z'),
    conFecha('fecha: un desfase de -23:59', '2026-11-29T12:01:00-23:59', '2026-11-30T12:00:00Z'),
    conFecha('fecha: 23:59:59 con fracción', '2026-11-30T23:59:59.999Z', '2026-11-30T23:59:59.999Z'),
  ];

  return definiciones.map((definicion) => {
    comprobarClaves(definicion.nombre, definicion, ['nombre', 'cuerpo', 'cuerpoBytes', 'cabeceras', 'toleranciaMs', 'ahora']);
    const { nombre, cuerpo, cuerpoBytes, cabeceras, toleranciaMs, ahora = AHORA } = definicion;
    if ((cuerpo === undefined) === (cuerpoBytes === undefined)) throw new Error(`${nombre}: cuerpo o cuerpoBytes, uno de los dos`);
    const bytes = cuerpoBytes ?? Buffer.from(cuerpo, 'utf8');
    const entrada = { cuerpoBase64: bytes.toString('base64'), cabeceras, secreto: SECRETO, ahora };
    if (toleranciaMs !== undefined) entrada.toleranciaMs = toleranciaMs;
    const opciones = { secreto: SECRETO, ahora };
    if (toleranciaMs !== undefined) opciones.toleranciaMs = toleranciaMs;
    let esperado;
    try {
      const evento = webhooks.verificar(Buffer.from(entrada.cuerpoBase64, 'base64'), cabeceras, opciones);
      esperado = { valido: true, evento };
    } catch (error) {
      if (!(error instanceof sdk.ErrorDeFirma)) throw error;
      esperado = { valido: false, error: error.name };
    }
    return { nombre, entrada, esperado };
  });
}

/** Genera todos los vectores con el SDK de referencia: { 'webhooks.json': { version, casos }, … }. */
export async function generarVectores() {
  const contexto = await cargarSdk();
  const vectores = (archivo, casos) => ({ version: VERSIONES[archivo], casos });
  return {
    'webhooks.json': vectores('webhooks.json', await casosDeWebhooks(contexto)),
    'ambiente.json': vectores('ambiente.json', await casosDeEnvio(contexto, definicionesDeAmbiente())),
    'parametros.json': vectores('parametros.json', await casosDeEnvio(contexto, definicionesDeParametros())),
    'errores.json': vectores('errores.json', await casosDeErrores(contexto)),
    'reintentos.json': vectores('reintentos.json', await casosDeReintentos(contexto)),
  };
}

async function main() {
  const comprobar = process.argv.includes('--check');
  const generados = await generarVectores();
  let distintos = 0;
  for (const archivo of ARCHIVOS) {
    const destino = join(RAIZ, 'vectors', archivo);
    const texto = serializar(generados[archivo]);
    if (comprobar) {
      const guardado = existsSync(destino) ? await readFile(destino, 'utf8') : null;
      if (guardado !== texto) {
        distintos++;
        console.error(`vectors/${archivo} no coincide con lo que genera el SDK`);
      }
    } else {
      await writeFile(destino, texto);
      console.log(`vectors/${archivo}: ${generados[archivo].casos.length} casos`);
    }
  }
  if (distintos > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
