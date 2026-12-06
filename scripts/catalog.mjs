// Catálogo neutro de operaciones: lee un contrato OpenAPI (openapi.json) y escribe en stdout un JSON, independiente
// del lenguaje, con lo que un generador de SDK necesita saber de cada operación, de los enums y de los esquemas. El
// formato está en el README («El catálogo»). Lo consumen los generadores de los SDK que no son el de Node.
//
// Uso: node scripts/catalog.mjs <openapi.json> > catalog.json
//
// La lectura de las operaciones es la de scripts/generate.mjs del SDK de Node (v0.6.1), que es la referencia: para
// los campos de su `Operacion` (src/request.ts), el catálogo da lo mismo que su `OPERACIONES`. La salida es
// determinista: el mismo contrato produce los mismos bytes, en cualquier orden que traiga sus rutas y esquemas.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OVERRIDES } from './catalog-overrides.mjs';

/** @typedef {import('./catalog-overrides.mjs').Override} Override */

/** Versión del formato del catálogo. Sube si cambia la forma del JSON, con una etiqueta nueva (`catalog-v2`, …). */
export const FORMATO = 1;

const METODOS = ['get', 'post', 'put', 'delete'];
/** Un identificador que sirve en todos los lenguajes de los SDK (sin `$`, que es solo de JavaScript). */
const IDENTIFICADOR = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ESQUEMAS = '#/components/schemas/';
/**
 * Las claves que pueden ir junto a un `$ref`, un `anyOf`, un `oneOf` o un `allOf` de un esquema: no cambian el tipo.
 * Cualquier otra (`type`, `nullable`, `enum`, …) el catálogo la ignoraría, así que es un error (`clavesAlLado`).
 */
const JUNTO_A_REF = new Set(['description', 'default', 'example', 'examples']);

/**
 * @typedef {{ t: 'texto', valores?: string[], anulable?: true }
 *   | { t: 'entero' | 'numero' | 'booleano' | 'cualquiera', anulable?: true }
 *   | { t: 'ref' | 'enum', nombre: string, anulable?: true }
 *   | { t: 'lista', de: Tipo, anulable?: true }
 *   | { t: 'mapa', de: Tipo, claves?: string[], anulable?: true }
 *   | { t: 'objeto', propiedades: Record<string, Propiedad>, anulable?: true }} Tipo
 */

/**
 * @typedef {object} Propiedad
 * @property {Tipo} tipo
 * @property {boolean} requerido
 * @property {string | null} descripcion
 */

/**
 * @typedef {object} Operacion
 * @property {string} id
 * @property {string[]} grupo
 * @property {string} nombre
 * @property {string} resumen
 * @property {'GET' | 'POST' | 'PUT' | 'DELETE'} metodo
 * @property {string} ruta
 * @property {string[]} enRuta
 * @property {string[]} enQuery
 * @property {Record<string, string>} enCabecera
 * @property {string[]} enCuerpo
 * @property {'ninguno' | 'plano'} cuerpo
 * @property {boolean} idempotente
 * @property {boolean} irreversible
 * @property {'no' | 'query' | 'ruta'} ambiente
 * @property {boolean} ambienteObligatorio
 * @property {Readonly<Record<string, string>>} queryFija
 * @property {{ automatico: string[], manual: string[], nunca: string[] }} reintentable
 * @property {Record<string, Propiedad>} parametros
 * @property {Tipo | null} respuesta
 */

/**
 * @typedef {object} Enum
 * @property {string} nombre
 * @property {string | null} descripcion la del esquema del enum, o `null`
 * @property {'entero' | 'texto'} tipo el tipo base de sus valores: todos enteros o todos textos
 * @property {{ nombre: string, valor: number | string, descripcion: string | null }[]} valores
 */

/**
 * @typedef {object} Esquema
 * @property {string | null} descripcion la del esquema, o `null`
 * @property {Record<string, Propiedad>} propiedades
 */

/**
 * @typedef {object} Catalogo
 * @property {number} formato
 * @property {string} versionDelContrato
 * @property {Operacion[]} operaciones
 * @property {Enum[]} enums
 * @property {Record<string, Esquema>} esquemas
 */

/**
 * El catálogo del contrato. Lanza un `Error` que lista todo lo que el contrato tiene y el catálogo no sabe traducir,
 * con la operación o el esquema de cada problema.
 * @param {any} contrato el contrato OpenAPI ya parseado
 * @param {Readonly<Record<string, Override>>} [overrides]
 * @returns {Catalogo}
 */
export function catalogo(contrato, overrides = OVERRIDES) {
  /** @type {string[]} */
  const errores = [];
  const version = contrato?.info?.version;
  if (typeof version !== 'string' || version === '') errores.push('info.version no es un texto');
  const operaciones = leerOperaciones(contrato, overrides, errores);
  const ids = new Set(operaciones.map((op) => op.id));
  for (const id of Object.keys(overrides).sort()) {
    if (!ids.has(id)) errores.push(`${id}: el override nombra una operación que no existe en el contrato (o es un alias)`);
  }
  const enums = leerEnums(contrato, errores);
  const esquemas = leerEsquemas(contrato, errores);
  armarArbol(operaciones, errores);
  if (errores.length > 0) {
    throw new Error(`El contrato no se puede catalogar:\n- ${errores.join('\n- ')}`);
  }
  return { formato: FORMATO, versionDelContrato: String(version), operaciones, enums, esquemas };
}

/**
 * El catálogo como texto: JSON con dos espacios, las claves de todo objeto ordenadas y `\n` al final.
 * @param {Catalogo} valor
 * @returns {string}
 */
export function serializar(valor) {
  return `${JSON.stringify(ordenarClaves(valor), null, 2)}\n`;
}

/**
 * @param {unknown} valor
 * @returns {unknown}
 */
function ordenarClaves(valor) {
  if (Array.isArray(valor)) return valor.map(ordenarClaves);
  if (valor === null || typeof valor !== 'object') return valor;
  const objeto = /** @type {Record<string, unknown>} */ (valor);
  return Object.fromEntries(
    Object.keys(objeto)
      .sort()
      .map((clave) => [clave, ordenarClaves(objeto[clave])]),
  );
}

/**
 * Sigue un `$ref` local (`#/...`) hasta el objeto que nombra. Devuelve `undefined` y anota el error si no existe.
 * `revisar`, si viene, mira cada objeto con `$ref` antes de seguirlo: si devuelve `false`, se detiene ahí y devuelve
 * `undefined` (el error lo anota `revisar`).
 * @param {any} contrato
 * @param {any} valor
 * @param {string} contexto para el mensaje de error
 * @param {string[]} errores
 * @param {(valor: any) => boolean} [revisar]
 * @returns {any}
 */
function resolver(contrato, valor, contexto, errores, revisar) {
  for (let saltos = 0; valor && typeof valor.$ref === 'string'; saltos++) {
    if (revisar && !revisar(valor)) return undefined;
    const ref = valor.$ref;
    if (!ref.startsWith('#/') || saltos > 20) {
      errores.push(`${contexto}: no se puede resolver ${ref}`);
      return undefined;
    }
    valor = ref
      .slice(2)
      .split('/')
      .map((/** @type {string} */ parte) => parte.replaceAll('~1', '/').replaceAll('~0', '~'))
      .reduce(
        (/** @type {any} */ objeto, /** @type {string} */ clave) => (objeto == null ? undefined : objeto[clave]),
        contrato,
      );
    if (valor === undefined) {
      errores.push(`${contexto}: ${ref} no existe`);
      return undefined;
    }
  }
  return valor;
}

/**
 * Anota un error si el esquema trae, junto a `propia` (`$ref`, `anyOf`, `oneOf` o `allOf`), claves que el catálogo
 * ignoraría: todas menos las de `JUNTO_A_REF`. Devuelve si el esquema está bien.
 * @param {any} esquema
 * @param {string} propia
 * @param {string} contexto
 * @param {string[]} errores
 * @returns {boolean}
 */
function clavesAlLado(esquema, propia, contexto, errores) {
  const ignoradas = Object.keys(esquema)
    .filter((clave) => clave !== propia && !JUNTO_A_REF.has(clave))
    .sort();
  if (ignoradas.length === 0) return true;
  errores.push(`${contexto}: ${propia} con claves al lado que el catálogo ignoraría: ${ignoradas.join(', ')}`);
  return false;
}

/**
 * Las reglas de un esquema que no dependen de su tipo: un `anyOf`, `oneOf` o `allOf` sin claves al lado que el
 * catálogo ignoraría (`clavesAlLado`), y sin `const`, que el catálogo no traduce. Las cumplen `leerTipo` (y por él los
 * modelos) y el esquema en línea del cuerpo. Anota el error y devuelve `false` si no se cumplen.
 * @param {any} esquema
 * @param {string} contexto
 * @param {string[]} errores
 * @returns {boolean}
 */
function composicionSoportada(esquema, contexto, errores) {
  for (const combinacion of ['anyOf', 'oneOf', 'allOf']) {
    if (esquema[combinacion] !== undefined) return clavesAlLado(esquema, combinacion, contexto, errores);
  }
  if (esquema.const !== undefined) {
    errores.push(`${contexto}: const no soportado: el catálogo no lo traduce`);
    return false;
  }
  return true;
}

/**
 * Resuelve un esquema que el catálogo lee sin pasar por `leerTipo` (el del cuerpo, un `propertyNames`) con las mismas
 * reglas: ningún `$ref` del camino con claves al lado que el catálogo ignoraría (`clavesAlLado`), y, si el esquema
 * está en línea, no `properties` junto a claves adicionales (`conAdicionales`; el de un modelo con nombre lo revisa
 * `leerEsquemas`). Devuelve `undefined` y anota el error si no se cumplen.
 * @param {any} contrato
 * @param {any} valor
 * @param {string} contexto
 * @param {string[]} errores
 * @returns {any}
 */
function resolverEsquema(contrato, valor, contexto, errores) {
  const esquema = resolver(contrato, valor, contexto, errores, (v) => clavesAlLado(v, '$ref', contexto, errores));
  if (typeof valor?.$ref !== 'string') {
    const problema = conAdicionales(esquema);
    if (problema) {
      errores.push(`${contexto}: ${problema}`);
      return undefined;
    }
  }
  return esquema;
}

/**
 * Las operaciones del contrato sin alias, ordenadas por `operationId`.
 * @param {any} contrato
 * @param {Readonly<Record<string, Override>>} overrides
 * @param {string[]} errores
 * @returns {Operacion[]}
 */
function leerOperaciones(contrato, overrides, errores) {
  /** @type {Operacion[]} */
  const operaciones = [];
  for (const [ruta, item] of Object.entries(contrato?.paths ?? {})) {
    for (const [clave, op] of Object.entries(item ?? {})) {
      if (!op || typeof op !== 'object' || typeof op.operationId !== 'string') continue;
      if (op['x-alias-de'] !== undefined) continue;
      const id = op.operationId;
      if (!METODOS.includes(clave)) {
        errores.push(`${id}: método ${clave.toUpperCase()} no soportado`);
        continue;
      }
      const metodo = /** @type {Operacion['metodo']} */ (clave.toUpperCase());
      const leida = leerOperacion(contrato, id, metodo, ruta, item, op, overrides[id], errores);
      if (leida) operaciones.push(leida);
    }
  }
  return operaciones.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * @param {any} contrato
 * @param {string} id
 * @param {Operacion['metodo']} metodo
 * @param {string} ruta
 * @param {any} item el path item, por sus parámetros comunes
 * @param {any} op
 * @param {Override | undefined} override
 * @param {string[]} errores
 * @returns {Operacion | undefined}
 */
function leerOperacion(contrato, id, metodo, ruta, item, op, override, errores) {
  const cantidadDeErrores = errores.length;

  // Los parámetros de la operación pisan a los del path item con el mismo nombre y lugar.
  /** @type {Map<string, any>} */
  const parametros = new Map();
  for (const crudo of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
    const p = resolver(contrato, crudo, id, errores);
    if (p && typeof p.name === 'string' && typeof p.in === 'string') parametros.set(`${p.in}:${p.name}`, p);
  }
  const deRuta = new Set([...parametros.values()].filter((p) => p.in === 'path').map((p) => String(p.name)));
  const deQuery = [...parametros.values()].filter((p) => p.in === 'query').map((p) => String(p.name));

  const enRuta = [...ruta.matchAll(/\{([^}]+)\}/g)].map((m) => String(m[1]));
  for (const nombre of enRuta) {
    if (!deRuta.has(nombre)) errores.push(`${id}: {${nombre}} está en la ruta pero no es un parámetro de ruta`);
  }
  for (const nombre of deRuta) {
    if (!enRuta.includes(nombre)) errores.push(`${id}: el parámetro de ruta \`${nombre}\` no está en ${ruta}`);
  }

  const quitar = override?.quitarDeQuery ?? [];
  for (const nombre of quitar) {
    if (!deQuery.includes(nombre)) {
      errores.push(`${id}: el override quita \`${nombre}\` de la query, pero no es un parámetro de query`);
    }
  }
  const enQuery = deQuery.filter((nombre) => !quitar.includes(nombre)).sort();

  const ambienteEnRuta = deRuta.has('ambiente');
  const ambienteEnQuery = deQuery.includes('ambiente');
  if (ambienteEnRuta && ambienteEnQuery) errores.push(`${id}: \`ambiente\` está en la ruta y en la query`);
  /** @type {Operacion['ambiente']} */
  const ambiente = ambienteEnRuta ? 'ruta' : ambienteEnQuery ? 'query' : 'no';
  if (op['x-sdk-ambiente-obligatorio'] === true && ambiente === 'no') {
    errores.push(`${id}: x-sdk-ambiente-obligatorio sin un parámetro \`ambiente\``);
  }
  // Toda operación que recibe `ambiente` lo exige, la marque el contrato o no: sin él la API opera en producción.
  const ambienteObligatorio = ambiente !== 'no';

  /** @type {Operacion['cuerpo']} */
  let cuerpo = 'ninguno';
  /** @type {string[]} */
  let delCuerpo = [];
  if (op.requestBody !== undefined) {
    cuerpo = 'plano';
    // Una entrada en los overrides dispensa las reglas de catalog-v1 sobre el cuerpo (ver catalog-overrides.mjs), no
    // las que impiden perder algo en silencio: ningún campo de un override reemplaza el cuerpo.
    const dispensables = override === undefined ? errores : [];
    delCuerpo = revisarCuerpo(contrato, id, op.requestBody, [...deRuta, ...deQuery], errores, dispensables);
    // Esto falla aun con override: una propiedad `Ambiente` haría pasar una errata de `ambiente` por el cuerpo.
    for (const nombre of delCuerpo) {
      if (nombre.toLowerCase() === 'ambiente') {
        errores.push(`${id}: la propiedad del cuerpo \`${nombre}\` se llama como \`ambiente\` (sin distinguir mayúsculas)`);
      }
    }
  }

  const cabeceras = [...parametros.values()].filter((p) => p.in === 'header').map((p) => String(p.name));
  const enCabecera = leerCabeceras(id, cabeceras, [...deRuta, ...deQuery, ...delCuerpo], errores);

  const reintentable = leerReintentable(id, op['x-reintentable'], errores);
  const metodoDelSdk = leerMetodo(id, op, errores);
  const params = leerParametros(contrato, id, parametros, quitar, enCabecera, op.requestBody, delCuerpo, errores);
  const respuesta = leerRespuesta(contrato, id, op.responses, errores);
  if (errores.length > cantidadDeErrores || !reintentable || !metodoDelSdk) return undefined;
  return {
    id,
    ...metodoDelSdk,
    metodo,
    ruta,
    enRuta,
    enQuery,
    enCabecera,
    enCuerpo: delCuerpo,
    cuerpo,
    idempotente: op['x-idempotente'] === true,
    irreversible: op['x-irreversible'] === true,
    ambiente,
    ambienteObligatorio,
    queryFija: override?.queryFija ?? {},
    reintentable,
    parametros: params,
    respuesta,
  };
}

/**
 * Dónde queda el método en el cliente: `x-sdk-group` partido en sus puntos y `x-sdk-name` tal cual (cada SDK le
 * aplica su convención de nombres), y el `summary` del contrato, que documenta el método.
 * @param {string} id
 * @param {any} op
 * @param {string[]} errores
 * @returns {{ grupo: string[], nombre: string, resumen: string } | undefined}
 */
function leerMetodo(id, op, errores) {
  const cantidadDeErrores = errores.length;
  const grupoCrudo = op['x-sdk-group'];
  const grupo = typeof grupoCrudo === 'string' ? grupoCrudo.split('.') : [];
  if (grupo.length === 0 || !grupo.every((parte) => IDENTIFICADOR.test(parte))) {
    errores.push(`${id}: x-sdk-group ${JSON.stringify(grupoCrudo)} no da un grupo válido en el SDK`);
  }
  const nombre = op['x-sdk-name'];
  if (typeof nombre !== 'string' || !nombre.split('.').every((parte) => IDENTIFICADOR.test(parte))) {
    errores.push(`${id}: x-sdk-name ${JSON.stringify(nombre)} no da un nombre de método válido en el SDK`);
  }
  const resumen = typeof op.summary === 'string' ? op.summary.trim() : '';
  if (resumen === '') errores.push(`${id}: falta el summary, que es la documentación del método`);
  if (errores.length > cantidadDeErrores) return undefined;
  return { grupo, nombre: String(nombre), resumen };
}

/** El lugar de un parámetro (`in`), como lo nombran los errores. */
const LUGARES = /** @type {Readonly<Record<string, string>>} */ ({ path: 'ruta', query: 'query', header: 'cabecera' });

/**
 * Los parámetros que recibe el método, por su nombre en el SDK: los de ruta, los de query (menos los que el override
 * quita), los de cabecera (por su nombre en `enCabecera`) y las propiedades del cuerpo. `requerido` es el del
 * contrato: todo parámetro de ruta; uno de query o de cabecera con `required: true`; una propiedad del cuerpo si el
 * cuerpo tiene `required: true` y su esquema la lista en `required`. `ambiente` no tiene trato especial aquí: lo
 * dicen `ambiente` y `ambienteObligatorio` de la operación.
 *
 * Son errores, porque el catálogo los perdería: un parámetro que no va en la ruta, la query ni una cabecera (una
 * cookie); uno descrito con `content` en vez de `schema`; y uno de ruta, de query o de cabecera que es una lista o un
 * objeto, porque el catálogo no da cómo serializarlo (`style`, `explode`).
 * @param {any} contrato
 * @param {string} id
 * @param {Map<string, any>} parametros ya resueltos, por `lugar:nombre`
 * @param {readonly string[]} quitados de la query por el override
 * @param {Record<string, string>} enCabecera cabecera HTTP, por nombre en el SDK
 * @param {any} requestBody
 * @param {string[]} delCuerpo los nombres de las propiedades del cuerpo
 * @param {string[]} errores
 * @returns {Record<string, Propiedad>}
 */
function leerParametros(contrato, id, parametros, quitados, enCabecera, requestBody, delCuerpo, errores) {
  const porCabecera = new Map(Object.entries(enCabecera).map(([sdk, http]) => [http, sdk]));
  /** @type {Record<string, Propiedad>} */
  const params = {};
  /** @param {string} nombre @param {Propiedad} propiedad */
  const agregar = (nombre, propiedad) => {
    if (Object.hasOwn(params, nombre)) errores.push(`${id}: el parámetro \`${nombre}\` llega por dos lugares`);
    else params[nombre] = propiedad;
  };
  for (const p of parametros.values()) {
    if (p.in === 'query' && quitados.includes(p.name)) continue;
    const lugar = LUGARES[p.in];
    if (lugar === undefined) {
      const donde = p.in === 'cookie' ? 'una cookie' : `in: ${p.in}`;
      errores.push(
        `${id}: el parámetro \`${p.name}\` va en ${donde}, y ningún SDK lo envía: páselo a la ruta, la query o una cabecera`,
      );
      continue;
    }
    /** @type {string | undefined} */
    let nombre;
    if (p.in === 'path' || p.in === 'query') nombre = String(p.name);
    else nombre = porCabecera.get(String(p.name));
    // Una cabecera sin nombre en el SDK ya anotó su error en leerCabeceras.
    if (nombre === undefined) continue;
    const elParametro = `${id}: el parámetro de ${lugar} \`${p.name}\``;
    if (p.content !== undefined) {
      errores.push(
        `${elParametro} se describe con content y no con schema, y el catálogo no sabe cómo serializarlo: ` +
          'descríbalo con schema',
      );
      continue;
    }
    if (p.schema === undefined) {
      errores.push(`${elParametro} no tiene schema, y el catálogo no sabe de qué tipo es: descríbalo con schema`);
      continue;
    }
    const tipo = leerTipo(contrato, p.schema, `${id} ${nombre}`, errores);
    const compuesto =
      tipo.t === 'lista' ? 'una lista' : tipo.t === 'mapa' || tipo.t === 'objeto' || tipo.t === 'ref' ? 'un objeto' : undefined;
    if (compuesto !== undefined) {
      errores.push(
        `${elParametro} es ${compuesto}, y el catálogo no da cómo serializarlo (style, explode): use un texto, un ` +
          'número, un booleano o un enum',
      );
      continue;
    }
    agregar(nombre, {
      tipo,
      requerido: p.in === 'path' || p.required === true,
      descripcion: descripcionDe(p) ?? descripcionDe(p.schema),
    });
  }
  if (requestBody !== undefined && delCuerpo.length > 0) {
    const cuerpo = resolver(contrato, requestBody, id, []);
    const esquema = resolverEsquema(contrato, cuerpo?.content?.['application/json']?.schema, `${id} cuerpo`, []);
    const obligatorio = cuerpo?.required === true;
    const requeridas = Array.isArray(esquema?.required) ? esquema.required : [];
    for (const nombre of delCuerpo) {
      const propiedad = esquema.properties[nombre];
      agregar(nombre, {
        tipo: leerTipo(contrato, propiedad, `${id} ${nombre}`, errores),
        requerido: obligatorio && requeridas.includes(nombre),
        descripcion: descripcionDe(propiedad),
      });
    }
  }
  return params;
}

/**
 * Si un media type es JSON: `application/json` o `application/*+json` (como `application/problem+json`), en
 * cualquier combinación de mayúsculas y con parámetros o sin ellos (`application/json; charset=utf-8`).
 * @param {string} tipo
 * @returns {boolean}
 */
function esJson(tipo) {
  const base = (tipo.split(';')[0] ?? '').trim().toLowerCase();
  return base === 'application/json' || /^application\/[^/\s]+\+json$/.test(base);
}

/**
 * El tipo del cuerpo JSON de la respuesta 2xx que lo declara, o `null` si ninguna declara cuerpo. Son errores, porque
 * el catálogo los perdería: una 2xx que declara un cuerpo que no es JSON (un SDK trata todo 2xx que no es JSON como un
 * error, GUIDELINES §5), una 2xx con más de un media type JSON, más de una 2xx con cuerpo, un rango `2XX` con cuerpo,
 * y un `default` con cuerpo en una operación sin ningún código 2xx exacto.
 * @param {any} contrato
 * @param {string} id
 * @param {any} respuestas
 * @param {string[]} errores
 * @returns {Tipo | null}
 */
function leerRespuesta(contrato, id, respuestas, errores) {
  /** @type {{ codigo: string, contexto: string, contenido: any }[]} */
  const conCuerpo = [];
  const codigos = Object.keys(respuestas ?? {}).sort();
  const hayExacto = codigos.some((codigo) => /^2\d\d$/.test(codigo));
  for (const codigo of codigos) {
    const contexto = `${id} respuesta ${codigo}`;
    // Un `default` junto a un código 2xx exacto es la respuesta de error de siempre: los SDK clasifican lo que no es
    // 2xx por su status, como en catalog-v1. Sin ningún 2xx exacto, `default` sería la respuesta de éxito, y su cuerpo
    // se perdería.
    if (codigo === 'default' && hayExacto) continue;
    // Un rango (`2XX`), o ese `default`, con cuerpo: el catálogo no sabe de qué código es. Sin cuerpo no cambian
    // `respuesta`: un SDK da «sin datos» para un 2xx sin cuerpo, como si no estuvieran.
    const rango = /^2XX$/i.test(codigo);
    if (rango || codigo === 'default') {
      const declarada = resolver(contrato, respuestas[codigo], contexto, errores);
      if (Object.keys(declarada?.content ?? {}).length > 0) {
        errores.push(
          rango
            ? `${contexto}: el rango ${codigo} declara un cuerpo, y el catálogo solo lee el cuerpo de un código 2xx ` +
                'exacto: declárelo bajo su código (200, 201, …) o quite el content'
            : `${contexto}: default declara un cuerpo y la operación no declara ningún código 2xx exacto, así que ` +
                'default sería la respuesta de éxito: declare el éxito bajo su código (200, 201, …)',
        );
      }
      continue;
    }
    if (!/^2\d\d$/.test(codigo)) continue;
    const respuesta = resolver(contrato, respuestas[codigo], contexto, errores);
    const tipos = Object.keys(respuesta?.content ?? {});
    if (tipos.length === 0) continue;
    const otros = tipos.filter((tipo) => !esJson(tipo));
    if (otros.length > 0) {
      errores.push(
        `${contexto}: declara un cuerpo que no es JSON (${otros.join(', ')}); un SDK trata todo 2xx que no es JSON ` +
          'como un error (GUIDELINES §5), así que nunca lo devolvería: declárelo como application/json o quítelo',
      );
    }
    const json = tipos.filter(esJson);
    if (json.length > 1) {
      errores.push(`${contexto}: más de un media type JSON (${json.join(', ')}), y el catálogo da un solo tipo: deje uno`);
    }
    if (json.length > 0) conCuerpo.push({ codigo, contexto, contenido: respuesta.content[String(json[0])] });
  }
  if (conCuerpo.length > 1) {
    errores.push(
      `${id}: más de una respuesta 2xx con cuerpo (${conCuerpo.map((r) => r.codigo).join(', ')}), y el catálogo da un ` +
        'solo tipo de respuesta: deje el cuerpo en una sola',
    );
  }
  const [primera] = conCuerpo;
  if (primera === undefined) return null;
  return leerTipo(contrato, primera.contenido?.schema, primera.contexto, errores);
}

/**
 * @param {any} objeto
 * @returns {string | null}
 */
function descripcionDe(objeto) {
  return typeof objeto?.description === 'string' ? objeto.description : null;
}

/**
 * Si un esquema de `components.schemas` es un modelo: un objeto con propiedades, o un objeto sin propiedades ni
 * `additionalProperties`. Un modelo va en `esquemas` y se nombra con `ref`; un esquema que no lo es (un texto, un
 * mapa) se escribe en línea donde se lo nombra. Un modelo con un esquema o `true` en `additionalProperties` es un
 * error (`conAdicionales`).
 * @param {any} esquema
 */
function esModelo(esquema) {
  if (!esquema || typeof esquema !== 'object' || esquema['x-enum-varnames'] !== undefined) return false;
  const tipos = Array.isArray(esquema.type) ? esquema.type : [esquema.type];
  if (!tipos.includes('object')) return false;
  const adicionales = esquema.additionalProperties;
  return esquema.properties !== undefined || adicionales === undefined || adicionales === false;
}

/**
 * Si un objeto trae `properties` y además admite claves adicionales (un esquema o `true` en `additionalProperties`):
 * el catálogo no tiene un tipo que dé las dos cosas, así que lo rechaza en vez de perder las claves adicionales.
 * Devuelve el error, sin el contexto, o `undefined` si el esquema no tiene ese problema.
 * @param {any} esquema
 * @returns {string | undefined}
 */
function conAdicionales(esquema) {
  if (esquema?.properties === undefined) return undefined;
  const adicionales = esquema.additionalProperties;
  const cuales =
    adicionales === true
      ? 'additionalProperties: true'
      : adicionales !== null && typeof adicionales === 'object'
        ? 'un esquema en additionalProperties'
        : undefined;
  return cuales && `tiene properties y ${cuales}, y el catálogo no sabe dar las dos`;
}

/**
 * Si un objeto trae `properties` y además `propertyNames`: el tipo `objeto` del catálogo no limita los nombres de sus
 * claves, así que lo rechaza en vez de perder `propertyNames`. Devuelve el error, sin el contexto, o `undefined`.
 * @param {any} esquema
 * @returns {string | undefined}
 */
function conNombresDeClaves(esquema) {
  if (esquema?.properties === undefined || esquema.propertyNames === undefined) return undefined;
  return 'tiene properties y propertyNames, y el catálogo no limita los nombres de las claves de un objeto: quite ' +
    'propertyNames, o quite properties para que sea un mapa';
}

/**
 * Los textos de un `enum` en línea, en el orden del contrato y sin `null`; `undefined` si el esquema no trae `enum`.
 * Anota un error si alguno no es un texto o si no queda ninguno (`enum: [null]` o `enum: []`).
 * @param {any} esquema
 * @param {string} contexto
 * @param {string[]} errores
 * @returns {string[] | undefined}
 */
function textosDelEnum(esquema, contexto, errores) {
  if (esquema?.enum === undefined) return undefined;
  const valores = Array.isArray(esquema.enum) ? esquema.enum.filter((v) => v !== null) : undefined;
  if (valores === undefined || !valores.every((v) => typeof v === 'string')) {
    errores.push(`${contexto}: el enum en línea tiene valores que no son textos`);
    return undefined;
  }
  if (valores.length === 0) {
    errores.push(`${contexto}: el enum en línea no tiene ningún valor de texto`);
    return undefined;
  }
  return valores;
}

/**
 * @param {any} esquema
 * @returns {boolean}
 */
function esAnulable(esquema) {
  return esquema?.nullable === true || (Array.isArray(esquema?.type) && esquema.type.includes('null'));
}

/**
 * El tipo de un esquema del contrato. `$ref` a un enum da `enum`; a un modelo, `ref`; a otro esquema, su tipo en
 * línea. `anyOf`/`oneOf` de un esquema y `null`, y `type` con `null`, dan el tipo con `anulable: true`.
 * @param {any} contrato
 * @param {any} esquema
 * @param {string} contexto para el mensaje de error
 * @param {string[]} errores
 * @param {number} [profundidad]
 * @returns {Tipo}
 */
function leerTipo(contrato, esquema, contexto, errores, profundidad = 0) {
  /** @type {Tipo} */
  const cualquiera = { t: 'cualquiera' };
  if (profundidad > 20) {
    errores.push(`${contexto}: el esquema se nombra a sí mismo sin un modelo en el medio`);
    return cualquiera;
  }
  if (esquema === undefined || esquema === true) return cualquiera;
  if (esquema === null || typeof esquema !== 'object') {
    errores.push(`${contexto}: el esquema no es un objeto`);
    return cualquiera;
  }
  /** @param {Tipo} tipo @param {boolean} anulable @returns {Tipo} */
  const conNulo = (tipo, anulable) => (anulable ? { ...tipo, anulable: true } : tipo);

  if (typeof esquema.$ref === 'string') {
    if (!clavesAlLado(esquema, '$ref', contexto, errores)) return cualquiera;
    if (!esquema.$ref.startsWith(ESQUEMAS)) {
      const destino = resolverEsquema(contrato, esquema, contexto, errores);
      return destino === undefined ? cualquiera : leerTipo(contrato, destino, contexto, errores, profundidad + 1);
    }
    const nombre = esquema.$ref.slice(ESQUEMAS.length).replaceAll('~1', '/').replaceAll('~0', '~');
    const nombrado = contrato?.components?.schemas?.[nombre];
    if (nombrado === undefined) {
      errores.push(`${contexto}: ${esquema.$ref} no existe`);
      return cualquiera;
    }
    // Un enum con `x-enum-varnames` nunca es anulable (`leerEnums`); un modelo sí puede serlo.
    if (nombrado?.['x-enum-varnames'] !== undefined) return { t: 'enum', nombre };
    if (esModelo(nombrado)) return conNulo({ t: 'ref', nombre }, esAnulable(nombrado));
    return leerTipo(contrato, nombrado, `${contexto} (${nombre})`, errores, profundidad + 1);
  }
  if (!composicionSoportada(esquema, contexto, errores)) return cualquiera;

  for (const combinacion of ['anyOf', 'oneOf']) {
    const variantes = esquema[combinacion];
    if (variantes === undefined) continue;
    const nulas = Array.isArray(variantes) ? variantes.filter((v) => v?.type === 'null') : [];
    const resto = Array.isArray(variantes) ? variantes.filter((v) => v?.type !== 'null') : [];
    if (resto.length !== 1) {
      errores.push(`${contexto}: ${combinacion} solo se acepta con un esquema y \`null\``);
      return cualquiera;
    }
    const tipo = leerTipo(contrato, resto[0], contexto, errores, profundidad + 1);
    return conNulo(tipo, nulas.length > 0);
  }
  if (esquema.allOf !== undefined) {
    if (!Array.isArray(esquema.allOf) || esquema.allOf.length !== 1) {
      errores.push(`${contexto}: allOf solo se acepta con un esquema`);
      return cualquiera;
    }
    return leerTipo(contrato, esquema.allOf[0], contexto, errores, profundidad + 1);
  }
  const soloNull = Array.isArray(esquema.type)
    ? esquema.type.length > 0 && esquema.type.every((t) => t === 'null')
    : esquema.type === 'null';
  if (soloNull) {
    errores.push(`${contexto}: type null solo, fuera de un anyOf`);
    return cualquiera;
  }

  const anulable = esAnulable(esquema);
  const tipos = (Array.isArray(esquema.type) ? esquema.type : [esquema.type]).filter(
    (t) => t !== 'null' && t !== undefined,
  );
  if (tipos.length > 1) {
    errores.push(`${contexto}: type ${JSON.stringify(esquema.type)} tiene más de un tipo además de null`);
    return cualquiera;
  }
  // Sin `type`: un objeto si trae propiedades; si no, cualquier valor.
  const tipo = tipos[0] ?? (esquema.properties !== undefined ? 'object' : undefined);
  if (esquema.enum !== undefined) {
    // En OpenAPI 3.1 (JSON Schema 2020-12) se cumplen `type` y `enum` a la vez: el valor puede ser null solo si el
    // esquema admite null y el enum lo trae; con uno solo de los dos, es un error. Y el catálogo solo traduce enums
    // en línea de texto; los demás van con `x-enum-varnames`.
    if (esquema.type === undefined) {
      errores.push(`${contexto}: enum sin type: el catálogo no sabe de qué tipo son sus valores`);
      return cualquiera;
    }
    const nuloEnEnum = Array.isArray(esquema.enum) && esquema.enum.includes(null);
    if (nuloEnEnum && !anulable) {
      errores.push(
        `${contexto}: el enum trae null, pero el esquema no admite null (ni null en type ni nullable: true)`,
      );
      return cualquiera;
    }
    if (anulable && Array.isArray(esquema.enum) && !nuloEnEnum) {
      errores.push(`${contexto}: el esquema admite null, pero su enum no trae null, así que null nunca es válido`);
      return cualquiera;
    }
    if (tipo !== undefined && tipo !== 'string') {
      errores.push(
        `${contexto}: enum en línea con type ${JSON.stringify(tipo)}: el catálogo solo traduce enums en línea de texto`,
      );
      return cualquiera;
    }
  }
  switch (tipo) {
    case undefined:
      return cualquiera;
    case 'string': {
      // Un enum de texto sin `x-enum-varnames` sigue siendo un texto, con sus valores permitidos. El `null` de un
      // enum anulable (ver arriba) no va en `valores`: lo dice `anulable`.
      const valores = textosDelEnum(esquema, contexto, errores);
      return conNulo(valores === undefined ? { t: 'texto' } : { t: 'texto', valores }, anulable);
    }
    case 'integer':
      return conNulo({ t: 'entero' }, anulable);
    case 'number':
      return conNulo({ t: 'numero' }, anulable);
    case 'boolean':
      return conNulo({ t: 'booleano' }, anulable);
    case 'array':
      return conNulo({ t: 'lista', de: leerTipo(contrato, esquema.items, `${contexto}[]`, errores, profundidad + 1) }, anulable);
    case 'object': {
      const adicionales = esquema.additionalProperties;
      const problema = conAdicionales(esquema);
      if (problema) {
        errores.push(`${contexto}: ${problema}`);
        return cualquiera;
      }
      const sinNombres = conNombresDeClaves(esquema);
      if (sinNombres) {
        errores.push(`${contexto}: ${sinNombres}`);
        return cualquiera;
      }
      if (esquema.properties !== undefined) {
        const propiedades = leerPropiedades(contrato, esquema, contexto, errores, profundidad + 1);
        return conNulo({ t: 'objeto', propiedades }, anulable);
      }
      const de =
        adicionales !== null && typeof adicionales === 'object'
          ? leerTipo(contrato, adicionales, `${contexto}{}`, errores, profundidad + 1)
          : cualquiera;
      // Las claves permitidas, si `propertyNames` las enumera. De `propertyNames` el catálogo solo lee el `enum`:
      // un `const` o una combinación darían un mapa que acepta cualquier clave, así que son un error.
      const contextoDeClaves = `${contexto} propertyNames`;
      const nombres = resolverEsquema(contrato, esquema.propertyNames, contextoDeClaves, errores);
      for (const clave of ['const', 'anyOf', 'oneOf', 'allOf']) {
        if (nombres?.[clave] !== undefined) {
          errores.push(`${contextoDeClaves}: ${clave} no soportado: el catálogo solo lee el enum de propertyNames`);
        }
      }
      const claves = textosDelEnum(nombres, contextoDeClaves, errores);
      return conNulo(claves === undefined ? { t: 'mapa', de } : { t: 'mapa', de, claves }, anulable);
    }
    default:
      errores.push(`${contexto}: type ${JSON.stringify(tipo)} no soportado`);
      return cualquiera;
  }
}

/**
 * Las propiedades de un esquema de objeto, por nombre.
 * @param {any} contrato
 * @param {any} esquema
 * @param {string} contexto
 * @param {string[]} errores
 * @param {number} [profundidad]
 * @returns {Record<string, Propiedad>}
 */
function leerPropiedades(contrato, esquema, contexto, errores, profundidad = 0) {
  const requeridas = Array.isArray(esquema.required) ? esquema.required : [];
  /** @type {Record<string, Propiedad>} */
  const propiedades = {};
  for (const [nombre, propiedad] of Object.entries(esquema.properties ?? {})) {
    propiedades[nombre] = {
      tipo: leerTipo(contrato, propiedad, `${contexto}.${nombre}`, errores, profundidad),
      requerido: requeridas.includes(nombre),
      descripcion: descripcionDe(propiedad),
    };
  }
  return propiedades;
}

/**
 * Los modelos de `components.schemas` (ver `esModelo`), por nombre.
 * @param {any} contrato
 * @param {string[]} errores
 * @returns {Record<string, Esquema>}
 */
function leerEsquemas(contrato, errores) {
  const esquemas = contrato?.components?.schemas ?? {};
  /** @type {Record<string, Esquema>} */
  const modelos = {};
  for (const nombre of Object.keys(esquemas).sort()) {
    const esquema = esquemas[nombre];
    if (!esModelo(esquema)) continue;
    // Un modelo sin properties no trae additionalProperties, o lo trae en false: eso lo garantiza `esModelo`. Ahí
    // propertyNames limita las claves de un objeto que el catálogo daría como un modelo vacío: las perdería.
    if (esquema.properties === undefined && esquema.propertyNames !== undefined) {
      errores.push(
        `esquema ${nombre}: tiene propertyNames sin properties, y el catálogo lo daría como un modelo vacío: declare ` +
          'sus claves en properties, o agréguele additionalProperties para que sea un mapa',
      );
      continue;
    }
    // Un modelo se lee con `leerTipo`, como un objeto en línea, para que cumpla las mismas reglas: nada junto a un
    // `allOf`, `anyOf` u `oneOf`, ni `enum`, ni `const`, ni `properties` con claves adicionales. Un modelo sin
    // propiedades da un mapa en `leerTipo`; aquí es un modelo vacío.
    const antes = errores.length;
    const tipo = leerTipo(contrato, esquema, `esquema ${nombre}`, errores);
    if (tipo.t !== 'objeto' && errores.length > antes) continue;
    modelos[nombre] = {
      descripcion: descripcionDe(esquema),
      propiedades: tipo.t === 'objeto' ? tipo.propiedades : {},
    };
  }
  return modelos;
}

/**
 * Anota un error si dos operaciones dan el mismo método o si un método se llama como un grupo del mismo nivel. Los
 * nombres se comparan partidos en sus `.`, sus `_` y sus cambios de minúscula a mayúscula, y en minúsculas, porque
 * así los ve cualquier convención de nombres de un SDK (`detalle_folios.todos`, `detalle_folios_todos` y
 * `detalleFoliosTodos` serían el mismo método).
 * @param {Operacion[]} operaciones
 * @param {string[]} errores
 */
function armarArbol(operaciones, errores) {
  /** @param {string} nombre */
  const normalizar = (nombre) =>
    nombre
      .split(/[._]|(?<=[a-z0-9])(?=[A-Z])/)
      .map((parte) => parte.toLowerCase())
      .join('_');
  /** @type {Map<string, Operacion>} método normalizado, con su grupo, por la operación que lo da */
  const metodos = new Map();
  /** @type {Set<string>} grupos normalizados, con su camino */
  const grupos = new Set();
  for (const op of operaciones) {
    for (let i = 1; i <= op.grupo.length; i++) grupos.add(op.grupo.slice(0, i).map(normalizar).join('/'));
  }
  for (const op of operaciones) {
    const clave = [...op.grupo.map(normalizar), normalizar(op.nombre)].join('/');
    const camino = [...op.grupo, op.nombre].join(' › ');
    const otra = metodos.get(clave);
    if (otra) errores.push(`${op.id}: el método ${camino} ya es de ${otra.id}`);
    else metodos.set(clave, op);
    if (grupos.has(clave)) errores.push(`${op.id}: el método ${camino} se llama como un grupo`);
  }
}

/**
 * El cuerpo tiene que ser un objeto JSON y ninguna de sus propiedades puede llamarse como un parámetro de ruta o
 * de query: el SDK recibe todo en un solo objeto y manda al cuerpo lo que no es de ruta ni de query. Estas reglas,
 * las de catalog-v1, van a `dispensables`, que una entrada en los overrides descarta.
 *
 * Las que impiden perder algo en silencio van siempre a `errores`: el cuerpo no admite null (`nullable: true` se
 * perdería), no es un mapa (additionalProperties o propertyNames sin properties darían un cuerpo sin propiedades) y,
 * en línea, no trae propertyNames junto a properties (como en `leerTipo`).
 * @param {any} contrato
 * @param {string} id
 * @param {any} requestBody
 * @param {string[]} parametros
 * @param {string[]} errores
 * @param {string[]} dispensables `errores`, o una lista que se descarta si la operación tiene override
 * @returns {string[]} los nombres de las propiedades del cuerpo, si es un objeto
 */
function revisarCuerpo(contrato, id, requestBody, parametros, errores, dispensables) {
  const cuerpo = resolver(contrato, requestBody, id, dispensables);
  const crudo = cuerpo?.content?.['application/json']?.schema;
  if (crudo === undefined) {
    if (cuerpo) dispensables.push(`${id}: el cuerpo no es application/json`);
    return [];
  }
  const esquema = resolverEsquema(contrato, crudo, `${id} cuerpo`, dispensables);
  if (!esquema) return [];
  if (esAnulable(esquema)) {
    errores.push(
      `${id} cuerpo: admite null (nullable: true o null en type), y el SDK siempre manda un objeto: quite null del ` +
        'esquema del cuerpo',
    );
  }
  if (esquema.type !== 'object') {
    dispensables.push(`${id}: el cuerpo no es un objeto (type: ${JSON.stringify(esquema.type)})`);
    return [];
  }
  const adicionales = esquema.additionalProperties;
  const admiteOtras = adicionales !== undefined && adicionales !== false;
  if (esquema.properties === undefined && (admiteOtras || esquema.propertyNames !== undefined)) {
    const cual = admiteOtras ? 'additionalProperties' : 'propertyNames';
    errores.push(
      `${id} cuerpo: es un mapa (${cual} sin properties), y el SDK solo manda al cuerpo propiedades con nombre: ` +
        'declare sus propiedades en properties',
    );
    return [];
  }
  // Un cuerpo en línea cumple las reglas de un objeto en línea; el de un `$ref` a un modelo lo revisa `leerEsquemas`.
  if (typeof crudo.$ref !== 'string') {
    const problema = conNombresDeClaves(esquema);
    if (problema) {
      errores.push(`${id} cuerpo: ${problema}`);
      return [];
    }
    if (!composicionSoportada(esquema, `${id} cuerpo`, dispensables)) return [];
    if (esquema.enum !== undefined) {
      dispensables.push(`${id} cuerpo: enum en línea con type "object": el catálogo solo traduce enums en línea de texto`);
      return [];
    }
  }
  const propiedades = Object.keys(esquema.properties ?? {}).sort();
  for (const nombre of propiedades) {
    if (parametros.includes(nombre)) {
      dispensables.push(`${id}: la propiedad del cuerpo \`${nombre}\` se llama como un parámetro de ruta o de query`);
    }
  }
  return propiedades;
}

/**
 * Los parámetros de cabecera, por su nombre en el SDK: la cabecera sin `X-` inicial, en camelCase
 * (`X-Consultar-Sii` → `consultarSii`). Ese nombre no puede chocar con uno de ruta, de query o del cuerpo.
 * @param {string} id
 * @param {string[]} cabeceras nombres de las cabeceras en el contrato
 * @param {string[]} otros nombres de ruta, de query y del cuerpo
 * @param {string[]} errores
 * @returns {Record<string, string>} cabecera HTTP, por nombre en el SDK, con las claves ordenadas
 */
function leerCabeceras(id, cabeceras, otros, errores) {
  /** @type {[string, string][]} */
  const pares = [];
  for (const cabecera of cabeceras) {
    const nombre = cabecera
      .replace(/^x-/i, '')
      .split(/[-_]+/)
      .filter((parte) => parte !== '')
      .map((parte, i) => {
        const minusculas = parte.toLowerCase();
        return i === 0 ? minusculas : minusculas.charAt(0).toUpperCase() + minusculas.slice(1);
      })
      .join('');
    if (!IDENTIFICADOR.test(nombre)) {
      errores.push(`${id}: la cabecera ${cabecera} no da un nombre válido en el SDK (${JSON.stringify(nombre)})`);
    } else if (otros.includes(nombre) || pares.some(([otro]) => otro === nombre)) {
      errores.push(`${id}: la cabecera ${cabecera} se llamaría \`${nombre}\`, como otro parámetro o propiedad del cuerpo`);
    } else {
      pares.push([nombre, cabecera]);
    }
  }
  return Object.fromEntries(pares.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * Copia las tres listas de `x-reintentable`.
 * @param {string} id
 * @param {any} valor
 * @param {string[]} errores
 * @returns {Operacion['reintentable'] | undefined}
 */
function leerReintentable(id, valor, errores) {
  /** @type {Record<string, string[]>} */
  const listas = {};
  for (const lista of ['automatico', 'manual', 'nunca']) {
    const codigos = valor?.[lista];
    if (!Array.isArray(codigos) || !codigos.every((codigo) => typeof codigo === 'string')) {
      errores.push(`${id}: x-reintentable.${lista} no es una lista de textos`);
      return undefined;
    }
    listas[lista] = [...codigos];
  }
  return { automatico: listas['automatico'] ?? [], manual: listas['manual'] ?? [], nunca: listas['nunca'] ?? [] };
}

/**
 * Los esquemas con `x-enum-varnames`, ordenados por nombre de esquema. Cada SDK decide cómo exportarlos (Node, por
 * ejemplo, renombra los que se llaman como un global de JavaScript).
 * @param {any} contrato
 * @param {string[]} errores
 * @returns {Enum[]}
 */
function leerEnums(contrato, errores) {
  /** @type {Enum[]} */
  const enums = [];
  const esquemas = contrato?.components?.schemas ?? {};
  for (const nombre of Object.keys(esquemas).sort()) {
    const esquema = esquemas[nombre];
    const nombres = esquema?.['x-enum-varnames'];
    if (nombres === undefined) continue;
    const valores = esquema.enum;
    const descripciones = esquema['x-enum-descriptions'];
    if (!IDENTIFICADOR.test(nombre)) {
      errores.push(`esquema ${nombre}: no sirve como identificador`);
      continue;
    }
    if (!Array.isArray(nombres) || !Array.isArray(valores) || nombres.length !== valores.length) {
      errores.push(`esquema ${nombre}: x-enum-varnames y enum no tienen el mismo largo`);
      continue;
    }
    if (valores.length === 0) {
      errores.push(`esquema ${nombre}: enum no tiene valores`);
      continue;
    }
    if (esAnulable(esquema)) {
      errores.push(
        `esquema ${nombre}: un enum con x-enum-varnames no admite null (ni null en type ni nullable: true); un valor ` +
          'que puede ser null se escribe con anyOf de su $ref y {"type": "null"}',
      );
      continue;
    }
    const malNombrados = nombres.filter((n, i) => typeof n !== 'string' || !IDENTIFICADOR.test(n) || nombres.indexOf(n) !== i);
    if (malNombrados.length > 0) {
      errores.push(
        `esquema ${nombre}: x-enum-varnames repetidos o que no sirven como identificador: ${malNombrados.join(', ')}`,
      );
      continue;
    }
    if (!valores.every((v) => Number.isInteger(v) || typeof v === 'string')) {
      errores.push(`esquema ${nombre}: enum tiene valores que no son enteros ni textos`);
      continue;
    }
    // El tipo base: todos enteros o todos textos. Uno que mezcla no tiene un tipo que lo exprese en cada SDK.
    const tipo = valores.every((v) => typeof v === 'string') ? 'texto' : valores.every(Number.isInteger) ? 'entero' : undefined;
    if (tipo === undefined) {
      errores.push(`esquema ${nombre}: el enum mezcla enteros y textos, y un enum tiene un solo tipo base: deje uno de los dos`);
      continue;
    }
    // El `type` del esquema, si viene, tiene que decir lo mismo que sus valores: `string` para textos, `integer` (o
    // `number`, que admite enteros) para enteros. Un `type` con null ya es un error (arriba); uno en lista sin null
    // (`["integer"]`) vale lo mismo que su tipo.
    const declarado = esquema.type;
    const permitidos = tipo === 'texto' ? ['string'] : ['integer', 'number'];
    const declarados = declarado === undefined ? [] : Array.isArray(declarado) ? declarado : [declarado];
    if (!declarados.every((t) => permitidos.includes(t))) {
      errores.push(
        `esquema ${nombre}: el enum declara type ${JSON.stringify(declarado)}, pero sus valores son ` +
          `${tipo === 'texto' ? 'textos' : 'enteros'}: corrija type o los valores`,
      );
      continue;
    }
    enums.push({
      nombre,
      descripcion: descripcionDe(esquema),
      tipo,
      valores: nombres.map((n, i) => ({
        nombre: n,
        valor: valores[i],
        descripcion: Array.isArray(descripciones) && typeof descripciones[i] === 'string' ? descripciones[i] : null,
      })),
    });
  }
  return enums;
}

async function main() {
  const [archivo, ...resto] = process.argv.slice(2);
  if (archivo === undefined || resto.length > 0) throw new Error('uso: node scripts/catalog.mjs <openapi.json>');
  const contrato = JSON.parse(await readFile(archivo, 'utf8'));
  process.stdout.write(serializar(catalogo(contrato)));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`catalog: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
