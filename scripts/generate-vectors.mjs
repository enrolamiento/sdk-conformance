#!/usr/bin/env node
// Genera vectors/*.json con el SDK de Node como referencia.
//
//   node scripts/generate-vectors.mjs           escribe los vectores
//   node scripts/generate-vectors.mjs --check   falla si los guardados no coinciden
//
// El SDK se carga desde la ruta de ENROLAMIENTO_SDK (un checkout con `dist/` compilado) o, si no está definida,
// desde node_modules/enrolamiento. La generación es determinista: secretos, fechas y relojes fijos, sin azar ni red.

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

/** Los vectores como texto: JSON con dos espacios y salto de línea final. */
export function serializar(vectores) {
  return `${JSON.stringify(vectores, null, 2)}\n`;
}

/** Carga el SDK de Node de referencia: el punto de entrada público y el armado de métodos por operación. */
async function cargarSdk() {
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
async function ejecutar(contexto, { operacion, params, ambienteDelCliente = null, opcionesDelCliente = {}, respuestas = [] }) {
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
    return new Response(respuesta.cuerpo ?? '', { status: respuesta.status, headers: respuesta.cabeceras ?? {} });
  };
  const opciones = { usuario: USUARIO, apikey: APIKEY, fetch: fetchSimulado, ...opcionesDelCliente };
  if (ambienteDelCliente !== null) opciones.ambiente = ambienteDelCliente;
  const cliente = new sdk.Enrolamiento(opciones);
  const metodo = ruta.split('.').reduce((objeto, nombre) => objeto[nombre], cliente);
  let error = null;
  await conEsperasInstantaneas(async () => {
    try {
      await metodo(params);
    } catch (e) {
      error = e;
    }
  });
  if (agotada) throw new Error(`${operacion}: el SDK pidió más respuestas que las simuladas`);
  if (error !== null && !(error instanceof sdk.EnrolamientoError)) throw error;
  return { pedidos, error, metodo: ruta };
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

/** Lo que el SDK envió en un pedido, sin las cabeceras propias (Accept, User-Agent, Authorization, Content-Type). */
function describirPedido(pedido) {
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
  return esperado;
}

const RESPUESTA_OK = { status: 200, cabeceras: { 'Content-Type': 'application/json' }, cuerpo: '{}' };

/** Casos de envío: ¿el SDK llama a la API con estos parámetros? Si llama, qué envía; si no, qué lanza. */
async function casosDeEnvio(contexto, definiciones) {
  const casos = [];
  for (const { nombre, operacion, params, ambienteDelCliente = null } of definiciones) {
    const { pedidos, error, metodo } = await ejecutar(contexto, { operacion, params, ambienteDelCliente, respuestas: [RESPUESTA_OK] });
    const entrada = { operacion, metodo, params, ambienteDelCliente };
    let esperado;
    if (error === null) {
      esperado = describirPedido(pedidos[0]);
    } else {
      if (pedidos.length > 0) throw new Error(`${nombre}: lanzó después de enviar`);
      comprobarMensaje(operacion, params, error);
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
  ];
}

function definicionesDeParametros() {
  const listar = (extra) => ({ ...CAF, ambiente: 0, ...extra });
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
  ];
}

const ERROR_SIN_REINTENTO = { maxReintentos: 0 };
const CONTENT_HTML = { 'Content-Type': 'text/html' };
const CONTENT_JSON = { 'Content-Type': 'application/json' };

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
  ];
}

async function casosDeErrores(contexto) {
  const casos = [];
  const operacion = 'certificaciones_v1_consultar';
  const params = { rut: RUT };
  for (const { nombre, respuesta } of definicionesDeErrores()) {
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
  ];
}

async function casosDeReintentos(contexto) {
  const casos = [];
  for (const { nombre, operacion, params, opcionesDelCliente, respuestas } of definicionesDeReintentos()) {
    const { pedidos, error, metodo } = await ejecutar(contexto, { operacion, params, opcionesDelCliente, respuestas });
    const entrada = { operacion, metodo, params };
    if (opcionesDelCliente !== undefined) entrada.opcionesDelCliente = opcionesDelCliente;
    entrada.respuestas = respuestas;
    const esperado = { intentos: pedidos.length };
    if (error !== null) esperado.lanza = error.name;
    casos.push({ nombre, entrada, esperado });
  }
  return casos;
}

/** `ahora` de los webhooks: 2026-11-30T12:00:00Z, en milisegundos desde 1970. */
const AHORA = Date.parse('2026-11-30T12:00:00Z');

function base64(texto) {
  return Buffer.from(texto, 'utf8').toString('base64');
}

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
  ];

  return definiciones.map(({ nombre, cuerpo, cabeceras, toleranciaMs }) => {
    const entrada = { cuerpoBase64: base64(cuerpo), cabeceras, secreto: SECRETO, ahora: AHORA };
    if (toleranciaMs !== undefined) entrada.toleranciaMs = toleranciaMs;
    const opciones = { secreto: SECRETO, ahora: AHORA };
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
  const vectores = (casos) => ({ version: 1, casos });
  return {
    'webhooks.json': vectores(await casosDeWebhooks(contexto)),
    'ambiente.json': vectores(await casosDeEnvio(contexto, definicionesDeAmbiente())),
    'parametros.json': vectores(await casosDeEnvio(contexto, definicionesDeParametros())),
    'errores.json': vectores(await casosDeErrores(contexto)),
    'reintentos.json': vectores(await casosDeReintentos(contexto)),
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
