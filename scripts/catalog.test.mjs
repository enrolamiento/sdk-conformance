// Pruebas del catálogo neutro (scripts/catalog.mjs) sobre el contrato 1.19.0, contra el SDK de Node de referencia.
// Correr con `node --test "scripts/*.test.mjs"`.
//
// scripts/fixtures/openapi-1.19.0.json es el contract/openapi.json de enrolamiento-dotnet (1.19.0, el mismo de
// enrolamiento-node v0.6.1). scripts/fixtures/node-0.6.1-operaciones.json es el `OPERACIONES` compilado de
// enrolamiento-node v0.6.1, con las claves ordenadas. Se generó así, desde la raíz de este repositorio y con un
// checkout de enrolamiento-node al lado (S es un directorio temporal):
//
//   git -C ../enrolamiento-node worktree add "$S/node-0.6.1" v0.6.1
//   (cd "$S/node-0.6.1" && npm ci --ignore-scripts && npm run build)
//   node -e '
//     const ordenar = (v) => Array.isArray(v) ? v.map(ordenar) : v && typeof v === "object"
//       ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordenar(v[k])])) : v;
//     import(process.argv[1]).then(({ OPERACIONES }) =>
//       process.stdout.write(JSON.stringify(ordenar(OPERACIONES), null, 2) + "\n"));
//   ' "$S/node-0.6.1/dist/generated/operations.js" > scripts/fixtures/node-0.6.1-operaciones.json
//   git -C ../enrolamiento-node worktree remove "$S/node-0.6.1"

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { catalogo, serializar } from './catalog.mjs';

const CONTRATO_ARCHIVO = fileURLToPath(new URL('fixtures/openapi-1.19.0.json', import.meta.url));
const SCRIPT = fileURLToPath(new URL('catalog.mjs', import.meta.url));
const CONTRATO = JSON.parse(await readFile(CONTRATO_ARCHIVO, 'utf8'));
const NODE = JSON.parse(await readFile(new URL('fixtures/node-0.6.1-operaciones.json', import.meta.url), 'utf8'));

/** Los campos del `Operacion` de Node (src/request.ts), que el catálogo tiene que reproducir tal cual. */
const CAMPOS_DE_NODE = [
  'id',
  'metodo',
  'ruta',
  'enRuta',
  'enQuery',
  'enCabecera',
  'enCuerpo',
  'cuerpo',
  'idempotente',
  'ambiente',
  'ambienteObligatorio',
  'queryFija',
  'reintentable',
];

const ENUMS = [
  'Ambiente',
  'ClasificacionError',
  'EstadoCertificacion',
  'EtapaCertificacion',
  'PasoCertificacion',
  'ReiniciarProceso',
  'Set',
];

const CATALOGO = catalogo(CONTRATO);
const porId = (id) => {
  const op = CATALOGO.operaciones.find((o) => o.id === id);
  assert.ok(op, `falta la operación ${id}`);
  return op;
};

test('el catálogo de 1.19.0 tiene formato 1, la versión del contrato y 34 operaciones sin alias', () => {
  assert.equal(CATALOGO.formato, 1);
  assert.equal(CATALOGO.versionDelContrato, '1.19.0');
  assert.equal(CATALOGO.operaciones.length, 34);
  const alias = [];
  for (const item of Object.values(CONTRATO.paths)) {
    for (const op of Object.values(item)) if (op?.['x-alias-de'] !== undefined) alias.push(op.operationId);
  }
  assert.ok(alias.length > 0, 'el contrato de prueba tiene que traer algún alias');
  for (const id of alias) assert.ok(!CATALOGO.operaciones.some((op) => op.id === id), `${id} es un alias`);
  const ids = CATALOGO.operaciones.map((op) => op.id);
  assert.deepEqual(ids, [...ids].sort(), 'las operaciones van ordenadas por id');
});

test('cada operación coincide con el OPERACIONES de Node 0.6.1 en los campos de su Operacion', () => {
  assert.deepEqual(Object.keys(NODE).sort(), CATALOGO.operaciones.map((op) => op.id));
  for (const [id, deNode] of Object.entries(NODE)) {
    assert.deepEqual(Object.keys(deNode).sort(), [...CAMPOS_DE_NODE].sort(), `${id}: campos de Node`);
    const op = porId(id);
    const proyectada = Object.fromEntries(CAMPOS_DE_NODE.map((campo) => [campo, op[campo]]));
    assert.deepStrictEqual(proyectada, deNode, id);
  }
});

test('cada operación trae exactamente los campos del formato', () => {
  const campos = [
    ...CAMPOS_DE_NODE,
    'grupo',
    'nombre',
    'resumen',
    'irreversible',
    'parametros',
    'respuesta',
  ].sort();
  for (const op of CATALOGO.operaciones) assert.deepEqual(Object.keys(op).sort(), campos, op.id);
});

test('grupo, nombre e irreversible salen de x-sdk-group, x-sdk-name y x-irreversible', () => {
  const anular = porId('caf_v1_anulacion_masiva_anular');
  assert.deepEqual(anular.grupo, ['caf']);
  assert.equal(anular.nombre, 'anulacion_masiva.anular');
  assert.equal(anular.irreversible, true);
  assert.equal(porId('caf_v1_anular').irreversible, true);
  assert.equal(porId('caf_v1_descargar').irreversible, false);
  assert.deepEqual(porId('certificaciones_v1_consultar').grupo, ['certificaciones', 'v1']);
  assert.equal(typeof porId('certificaciones_v1_consultar').resumen, 'string');
  assert.notEqual(porId('certificaciones_v1_consultar').resumen, '');
});

test('respaldos_v1_descargar envía formato=json fijo y no ofrece formato', () => {
  const op = porId('respaldos_v1_descargar');
  assert.deepEqual(op.queryFija, { formato: 'json' });
  assert.ok(!op.enQuery.includes('formato'));
  assert.ok(!Object.hasOwn(op.parametros, 'formato'));
  assert.deepEqual(op.respuesta, { t: 'ref', nombre: 'DescargaDeRespaldo' });
});

test('los parámetros de una operación: ruta, query, cabeceras por su nombre en el SDK y cuerpo', () => {
  const op = porId('caf_v1_descargar');
  assert.deepEqual(Object.keys(op.parametros).sort(), [
    ...op.enRuta,
    ...op.enQuery,
    ...Object.keys(op.enCabecera),
    ...op.enCuerpo,
  ].sort());
  assert.deepEqual(op.parametros.rut, { tipo: { t: 'texto' }, requerido: true, descripcion: 'RUT de la empresa.' });
  assert.deepEqual(op.parametros.cantidad.tipo, { t: 'entero' });
  assert.deepEqual(op.parametros.ambiente.tipo, { t: 'enum', nombre: 'Ambiente' });
  assert.equal(op.parametros.ambiente.requerido, false);
  assert.deepEqual(op.parametros.descargarCafAntiguos.tipo, { t: 'booleano' });
  assert.deepEqual(op.parametros.consultarSii.tipo, { t: 'texto' });
  assert.equal(op.parametros.consultarSii.requerido, false);
  // El cuerpo no es obligatorio (requestBody.required es false): sus propiedades tampoco.
  assert.deepEqual(op.parametros.Data, {
    tipo: { t: 'texto' },
    requerido: false,
    descripcion: CONTRATO.components.schemas.Certificado.properties.Data.description,
  });
  const sesion = porId('portabilidad_v1_sesiones');
  for (const nombre of CONTRATO.components.schemas.NuevaSesionDePortabilidad.required) {
    assert.equal(sesion.parametros[nombre].requerido, true, nombre);
  }
});

test('tipos: anulables, listas, mapas, objetos en línea y respuestas que no son JSON de objeto', () => {
  const { esquemas } = CATALOGO;
  assert.deepEqual(esquemas.Estadisticas.propiedades.Total.tipo, { t: 'entero' });
  assert.deepEqual(esquemas.Estadisticas.propiedades.PorEstado.tipo, {
    t: 'mapa',
    de: { t: 'entero' },
    claves: ['Creada', 'EnProgreso', 'Completada', 'Error'],
    anulable: true,
  });
  assert.deepEqual(esquemas.DetalleDeCaf.propiedades.Rangos.tipo, {
    t: 'ref',
    nombre: 'RangosPorEstado',
    anulable: true,
  });
  assert.equal(
    esquemas.DetalleDeCaf.propiedades.Rangos.descripcion,
    CONTRATO.components.schemas.DetalleDeCaf.properties.Rangos.description,
  );
  assert.equal(esquemas.DatosReiniciar.propiedades.Paso.descripcion, null);
  assert.deepEqual(esquemas.DatosReiniciar.propiedades.Paso.tipo, { t: 'enum', nombre: 'ReiniciarProceso' });
  const documentos = esquemas.Respaldo.propiedades.documentos.tipo;
  assert.equal(documentos.t, 'objeto');
  assert.deepEqual(documentos.propiedades.emitidos.tipo, { t: 'entero', anulable: true });
  assert.equal(documentos.propiedades.emitidos.requerido, true);
  assert.deepEqual(porId('certificaciones_v1_buscar').respuesta, {
    t: 'lista',
    de: { t: 'ref', nombre: 'Certificacion' },
  });
  assert.deepEqual(porId('certificaciones_v1_iniciar').respuesta, { t: 'booleano' });
  assert.ok(!Object.hasOwn(esquemas, 'Ambiente'), 'los enums no van en esquemas');
});

test('los enums de texto en línea dan texto con sus valores, en el orden del contrato y sin null', () => {
  const { Respaldo, NuevaSesionDePortabilidad } = CATALOGO.esquemas;
  assert.deepEqual(Respaldo.propiedades.estado.tipo, {
    t: 'texto',
    valores: ['en_proceso', 'listo', 'fallido', 'vencido'],
  });
  assert.deepEqual(Respaldo.propiedades.catalogo.tipo, {
    t: 'texto',
    valores: ['normalizado', 'sin_normalizar'],
    anulable: true,
  });
  assert.deepEqual(
    NuevaSesionDePortabilidad.propiedades.escenario.tipo.valores,
    CONTRATO.components.schemas.NuevaSesionDePortabilidad.properties.escenario.enum.filter((v) => v !== null),
  );
  assert.deepEqual(porId('portabilidad_v1_sesiones').parametros.escenario.tipo.valores, [
    'camino_feliz',
    'certificado_no_administrador',
    'conflicto',
    'respaldo_en_curso',
    'resolucion_emitida',
  ]);
});

test('cada enum y cada esquema trae la descripción del contrato, o null', () => {
  assert.equal(
    CATALOGO.enums.find((e) => e.nombre === 'Ambiente').descripcion,
    CONTRATO.components.schemas.Ambiente.description,
  );
  assert.equal(CATALOGO.esquemas.Estadisticas.descripcion, 'Estadisticas de las certificaciones.');
  for (const e of CATALOGO.enums) {
    assert.deepEqual(Object.keys(e).sort(), ['descripcion', 'nombre', 'tipo', 'valores'], e.nombre);
    assert.equal(e.descripcion, CONTRATO.components.schemas[e.nombre].description ?? null, e.nombre);
  }
  for (const [nombre, esquema] of Object.entries(CATALOGO.esquemas)) {
    assert.deepEqual(Object.keys(esquema).sort(), ['descripcion', 'propiedades'], nombre);
    assert.equal(esquema.descripcion, CONTRATO.components.schemas[nombre].description ?? null, nombre);
  }
  const sinDescripcion = structuredClone(CONTRATO);
  delete sinDescripcion.components.schemas.Estadisticas.description;
  delete sinDescripcion.components.schemas.Ambiente.description;
  const catalogoSin = catalogo(sinDescripcion);
  assert.equal(catalogoSin.esquemas.Estadisticas.descripcion, null);
  assert.equal(catalogoSin.enums.find((e) => e.nombre === 'Ambiente').descripcion, null);
});

test('los 7 enums enteros, con los nombres de x-enum-varnames y tipo "entero"', () => {
  assert.deepEqual(CATALOGO.enums.map((e) => e.nombre), ENUMS);
  for (const e of CATALOGO.enums) {
    assert.equal(e.tipo, 'entero', e.nombre);
    const esquema = CONTRATO.components.schemas[e.nombre];
    assert.deepEqual(e.valores.map((v) => v.nombre), esquema['x-enum-varnames'], e.nombre);
    assert.deepEqual(e.valores.map((v) => v.valor), esquema.enum, e.nombre);
    for (const v of e.valores) {
      assert.ok(Number.isInteger(v.valor), `${e.nombre}.${v.nombre}`);
      assert.ok(v.descripcion === null || typeof v.descripcion === 'string', `${e.nombre}.${v.nombre}`);
    }
  }
  const completada = CATALOGO.enums
    .find((e) => e.nombre === 'EstadoCertificacion')
    .valores.find((v) => v.nombre === 'Completada');
  assert.equal(completada.valor, 2);
});

test('toda respuesta y todo ref o enum de los tipos apunta a algo que existe en el catálogo', () => {
  const enums = new Set(CATALOGO.enums.map((e) => e.nombre));
  let refs = 0;
  /** @param {any} tipo @param {string} donde */
  const revisar = (tipo, donde) => {
    assert.ok(tipo && typeof tipo.t === 'string', donde);
    if (tipo.t === 'ref') {
      refs++;
      assert.ok(Object.hasOwn(CATALOGO.esquemas, tipo.nombre), `${donde}: ${tipo.nombre} no está en esquemas`);
    }
    if (tipo.t === 'enum') assert.ok(enums.has(tipo.nombre), `${donde}: ${tipo.nombre} no está en enums`);
    if (tipo.t === 'lista' || tipo.t === 'mapa') revisar(tipo.de, `${donde}[]`);
    if (tipo.t === 'objeto') {
      for (const [n, p] of Object.entries(tipo.propiedades)) revisar(p.tipo, `${donde}.${n}`);
    }
  };
  for (const op of CATALOGO.operaciones) {
    if (op.respuesta !== null) revisar(op.respuesta, `${op.id} respuesta`);
    for (const [n, p] of Object.entries(op.parametros)) revisar(p.tipo, `${op.id} ${n}`);
  }
  for (const [nombre, esquema] of Object.entries(CATALOGO.esquemas)) {
    for (const [n, p] of Object.entries(esquema.propiedades)) revisar(p.tipo, `${nombre}.${n}`);
  }
  assert.ok(refs > 0);
});

test('una operación sin x-sdk-name hace fallar el catálogo con un error que la nombra', () => {
  const contrato = structuredClone(CONTRATO);
  delete contrato.paths['/v1/caf/{rut}/descargar/{tipoDocumento}/{cantidad}'].post['x-sdk-name'];
  assert.throws(() => catalogo(contrato), /caf_v1_descargar: x-sdk-name/);
});

test('un $ref a un esquema que no existe hace fallar el catálogo con un error que lo nombra', () => {
  const contrato = structuredClone(CONTRATO);
  delete contrato.components.schemas.RangosPorEstado;
  assert.throws(() => catalogo(contrato), /#\/components\/schemas\/RangosPorEstado no existe/);
});

test('un $ref con claves al lado que no son description, default, example ni examples hace fallar el catálogo', () => {
  const ref = '#/components/schemas/RangosPorEstado';
  for (const [extra, claves] of [
    [{ nullable: true }, 'nullable'],
    [{ type: ['object', 'null'] }, 'type'],
    [{ enum: ['a'], nullable: true, description: 'd' }, 'enum, nullable'],
  ]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.ConRef = { type: 'object', properties: { r: { $ref: ref, ...extra } } };
    assert.throws(
      () => catalogo(contrato),
      new RegExp(`esquema ConRef\\.r: \\$ref con claves al lado que el catálogo ignoraría: ${claves}(?:\n|$)`),
      JSON.stringify(extra),
    );
  }
  const permitidas = structuredClone(CONTRATO);
  permitidas.components.schemas.ConRef = {
    type: 'object',
    properties: { r: { $ref: ref, description: 'd', default: null, example: {}, examples: [{}] } },
  };
  assert.deepEqual(catalogo(permitidas).esquemas.ConRef.propiedades.r, {
    tipo: { t: 'ref', nombre: 'RangosPorEstado' },
    requerido: false,
    descripcion: 'd',
  });
});

const RUTA_DESCARGAR = '/v1/caf/{rut}/descargar/{tipoDocumento}/{cantidad}';

/** El contrato con otro esquema de cuerpo en caf_v1_descargar. @param {any} esquema */
const conCuerpo = (esquema) => {
  const contrato = structuredClone(CONTRATO);
  contrato.paths[RUTA_DESCARGAR].post.requestBody.content['application/json'].schema = esquema;
  return contrato;
};

test('el esquema del cuerpo cumple las reglas de additionalProperties y de las claves junto a un $ref', () => {
  const propiedades = { Contrasenna: { type: 'string' }, Data: { type: 'string' } };
  for (const [adicionales, cuales] of [
    [true, 'additionalProperties: true'],
    [{ type: 'string' }, 'un esquema en additionalProperties'],
  ]) {
    assert.throws(
      () => catalogo(conCuerpo({ type: 'object', properties: propiedades, additionalProperties: adicionales })),
      new RegExp(`caf_v1_descargar cuerpo: tiene properties y ${cuales}`),
      JSON.stringify(adicionales),
    );
  }
  for (const [extra, claves] of [
    [{ nullable: true }, 'nullable'],
    [{ required: ['Data'] }, 'required'],
  ]) {
    assert.throws(
      () => catalogo(conCuerpo({ $ref: '#/components/schemas/Certificado', ...extra })),
      new RegExp(`caf_v1_descargar cuerpo: \\$ref con claves al lado que el catálogo ignoraría: ${claves}(?:\n|$)`),
      JSON.stringify(extra),
    );
  }
  // Un cuerpo en línea sin claves adicionales sigue igual que con el $ref.
  const enLinea = catalogo(conCuerpo({ type: 'object', properties: propiedades, additionalProperties: false }));
  const op = enLinea.operaciones.find((o) => o.id === 'caf_v1_descargar');
  assert.deepEqual(op.enCuerpo, ['Contrasenna', 'Data']);
});

test('propertyNames cumple la regla de las claves junto a un $ref', () => {
  const contrato = structuredClone(CONTRATO);
  contrato.components.schemas.Claves = { type: 'string', enum: ['a', 'b'] };
  contrato.components.schemas.ConMapa = {
    type: 'object',
    properties: {
      m: {
        type: 'object',
        additionalProperties: { type: 'integer' },
        propertyNames: { $ref: '#/components/schemas/Claves', enum: ['a'] },
      },
    },
  };
  assert.throws(
    () => catalogo(contrato),
    /esquema ConMapa\.m propertyNames: \$ref con claves al lado que el catálogo ignoraría: enum(?:\n|$)/,
  );
});

test('un esquema que admite null con un enum sin null hace fallar el catálogo', () => {
  for (const a of [
    { type: ['string', 'null'], enum: ['x'] },
    { type: 'string', nullable: true, enum: ['x'] },
    { type: ['string', 'null'], enum: [] },
  ]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.NuloSinEnum = { type: 'object', properties: { a } };
    assert.throws(
      () => catalogo(contrato),
      /esquema NuloSinEnum\.a: el esquema admite null, pero su enum no trae null/,
      JSON.stringify(a),
    );
  }
});

test('un enum con x-enum-varnames que admite null hace fallar el catálogo', () => {
  for (const extra of [{ type: ['integer', 'null'] }, { type: 'integer', nullable: true }]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.EnumAnulable = { ...extra, enum: [1, 2], 'x-enum-varnames': ['Uno', 'Dos'] };
    assert.throws(
      () => catalogo(contrato),
      /esquema EnumAnulable: un enum con x-enum-varnames no admite null/,
      JSON.stringify(extra),
    );
  }
});

test('anyOf, oneOf y allOf solo aceptan al lado description, default, example y examples', () => {
  for (const [a, combinacion, claves] of [
    [{ anyOf: [{ type: 'string' }, { type: 'null' }], nullable: true }, 'anyOf', 'nullable'],
    [{ oneOf: [{ type: 'string' }], type: ['string', 'null'] }, 'oneOf', 'type'],
    [{ allOf: [{ type: 'string' }], nullable: true, enum: ['x', null] }, 'allOf', 'enum, nullable'],
    [{ anyOf: [{ type: 'string' }], oneOf: [{ type: 'string' }] }, 'anyOf', 'oneOf'],
  ]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.ConCombinacion = { type: 'object', properties: { a } };
    assert.throws(
      () => catalogo(contrato),
      new RegExp(`ConCombinacion\\.a: ${combinacion} con claves al lado que el catálogo ignoraría: ${claves}(?:\n|$)`),
      JSON.stringify(a),
    );
  }
  const permitidas = structuredClone(CONTRATO);
  permitidas.components.schemas.ConCombinacion = {
    type: 'object',
    properties: {
      a: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
        description: 'd',
        default: null,
        example: 'x',
        examples: ['x'],
      },
    },
  };
  assert.deepEqual(catalogo(permitidas).esquemas.ConCombinacion.propiedades.a.tipo, { t: 'texto', anulable: true });
});

test('type null solo, como texto o como lista, hace fallar el catálogo antes que su enum', () => {
  for (const a of [
    { type: 'null' },
    { type: ['null'] },
    { type: 'null', enum: [null] },
    { type: ['null'], enum: [null] },
  ]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.SoloNull = { type: 'object', properties: { a } };
    assert.throws(
      () => catalogo(contrato),
      /esquema SoloNull\.a: type null solo, fuera de un anyOf(?:\n|$)/,
      JSON.stringify(a),
    );
  }
});

test('const hace fallar el catálogo', () => {
  for (const a of [{ type: 'string', const: 'x' }, { const: 1 }]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.ConConst = { type: 'object', properties: { a } };
    assert.throws(
      () => catalogo(contrato),
      /esquema ConConst\.a: const no soportado/,
      JSON.stringify(a),
    );
  }
});

test('un enum junto a properties y sin type dice que falta type, no type "object"', () => {
  const contrato = structuredClone(CONTRATO);
  contrato.components.schemas.ConEnumYPropiedades = {
    type: 'object',
    properties: { a: { properties: { b: { type: 'string' } }, enum: [{ b: 'x' }] } },
  };
  assert.throws(() => catalogo(contrato), (error) => {
    assert.match(error.message, /esquema ConEnumYPropiedades\.a: enum sin type/);
    assert.doesNotMatch(error.message, /type "object"/);
    return true;
  });
});

const CERTIFICADO = '#/components/schemas/Certificado';
const AL_LADO = 'con claves al lado que el catálogo ignoraría: properties, type';

test('un modelo con allOf, anyOf, oneOf, enum o const hace fallar el catálogo, también por el cuerpo', () => {
  const base = { type: 'object', properties: { a: { type: 'string' } } };
  for (const [extra, mensaje] of [
    [{ allOf: [{ $ref: CERTIFICADO }] }, `allOf ${AL_LADO}`],
    [{ anyOf: [{ $ref: CERTIFICADO }] }, `anyOf ${AL_LADO}`],
    [{ oneOf: [{ $ref: CERTIFICADO }] }, `oneOf ${AL_LADO}`],
    [{ enum: [{ a: 'x' }] }, 'enum en línea con type "object"'],
    [{ const: { a: 'x' } }, 'const no soportado'],
  ]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.Modelo = { ...base, ...extra };
    const esperado = new RegExp(`esquema Modelo: ${mensaje}`);
    assert.throws(() => catalogo(contrato), esperado, JSON.stringify(extra));
    const porCuerpo = conCuerpo({ $ref: '#/components/schemas/Modelo' });
    porCuerpo.components.schemas.Modelo = { ...base, ...extra };
    assert.throws(() => catalogo(porCuerpo), esperado, `cuerpo con ${JSON.stringify(extra)}`);
  }
});

test('un cuerpo en línea con allOf, anyOf, oneOf, enum o const hace fallar el catálogo', () => {
  const base = { type: 'object', properties: { Contrasenna: { type: 'string' }, Data: { type: 'string' } } };
  for (const [extra, mensaje] of [
    [{ allOf: [{ $ref: CERTIFICADO }] }, `allOf ${AL_LADO}`],
    [{ anyOf: [{ $ref: CERTIFICADO }] }, `anyOf ${AL_LADO}`],
    [{ oneOf: [{ $ref: CERTIFICADO }] }, `oneOf ${AL_LADO}`],
    [{ enum: [{ Data: 'x' }] }, 'enum en línea con type "object"'],
    [{ const: { Data: 'x' } }, 'const no soportado'],
  ]) {
    assert.throws(
      () => catalogo(conCuerpo({ ...base, ...extra })),
      new RegExp(`caf_v1_descargar cuerpo: ${mensaje}`),
      JSON.stringify(extra),
    );
  }
});

test('propertyNames con const, anyOf, oneOf o allOf hace fallar el catálogo', () => {
  for (const [nombres, clave] of [
    [{ const: 'a' }, 'const'],
    [{ anyOf: [{ enum: ['a'] }] }, 'anyOf'],
    [{ oneOf: [{ enum: ['a'] }] }, 'oneOf'],
    [{ allOf: [{ enum: ['a'] }] }, 'allOf'],
  ]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.ConMapa = {
      type: 'object',
      properties: { m: { type: 'object', additionalProperties: { type: 'integer' }, propertyNames: nombres } },
    };
    assert.throws(
      () => catalogo(contrato),
      new RegExp(`esquema ConMapa\\.m propertyNames: ${clave} no soportado`),
      JSON.stringify(nombres),
    );
  }
});

test('un modelo con properties y un esquema en additionalProperties hace fallar el catálogo', () => {
  const contrato = structuredClone(CONTRATO);
  contrato.components.schemas.ConExtras = {
    type: 'object',
    properties: { a: { type: 'string' } },
    additionalProperties: { type: 'integer' },
  };
  assert.throws(() => catalogo(contrato), /esquema ConExtras: tiene properties y un esquema en additionalProperties/);
});

test('un null en un enum solo se acepta si el esquema admite null, y entonces da el tipo anulable', () => {
  const contrato = structuredClone(CONTRATO);
  contrato.components.schemas.ConEnumNulo = {
    type: 'object',
    properties: {
      b: { type: ['string', 'null'], enum: ['x', null] },
      c: { type: 'string', enum: ['x'] },
      d: { type: 'string', nullable: true, enum: ['x', null] },
    },
  };
  const { propiedades } = catalogo(contrato).esquemas.ConEnumNulo;
  assert.deepEqual(propiedades.b.tipo, { t: 'texto', valores: ['x'], anulable: true });
  assert.deepEqual(propiedades.c.tipo, { t: 'texto', valores: ['x'] });
  assert.deepEqual(propiedades.d.tipo, { t: 'texto', valores: ['x'], anulable: true });

  // En OpenAPI 3.1 (JSON Schema 2020-12) se cumplen type y enum a la vez: con type sin null, ese null no es válido.
  for (const a of [
    { type: 'string', enum: ['x', null, 'y'] },
    { type: 'string', enum: [null] },
    { type: 'integer', enum: [1, null] },
  ]) {
    const malo = structuredClone(CONTRATO);
    malo.components.schemas.ConEnumNulo = { type: 'object', properties: { a } };
    assert.throws(
      () => catalogo(malo),
      /esquema ConEnumNulo\.a: el enum trae null, pero el esquema no admite null/,
      JSON.stringify(a),
    );
  }
});

test('properties con additionalProperties: true hace fallar el catálogo, en un modelo y en línea', () => {
  const modelo = structuredClone(CONTRATO);
  modelo.components.schemas.ConExtras = {
    type: 'object',
    properties: { a: { type: 'string' } },
    additionalProperties: true,
  };
  assert.throws(() => catalogo(modelo), /esquema ConExtras: tiene properties y additionalProperties: true/);

  const enLinea = structuredClone(CONTRATO);
  enLinea.components.schemas.ConObjeto = {
    type: 'object',
    properties: { o: { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true } },
  };
  assert.throws(() => catalogo(enLinea), /esquema ConObjeto\.o: tiene properties y additionalProperties: true/);

  const sinExtras = structuredClone(CONTRATO);
  sinExtras.components.schemas.SinExtras = {
    type: 'object',
    properties: { a: { type: 'string' } },
    additionalProperties: false,
  };
  assert.deepEqual(Object.keys(catalogo(sinExtras).esquemas.SinExtras.propiedades), ['a']);
});

test('un enum en línea sin ningún texto (vacío, o solo null en un esquema anulable) hace fallar el catálogo', () => {
  for (const [type, enumerado] of [
    ['string', []],
    [['string', 'null'], [null]],
  ]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.SoloNulo = { type: 'object', properties: { a: { type, enum: enumerado } } };
    assert.throws(
      () => catalogo(contrato),
      /esquema SoloNulo\.a: el enum en línea no tiene ningún valor de texto/,
      `${JSON.stringify(type)} con enum ${JSON.stringify(enumerado)}`,
    );
  }
  const claves = structuredClone(CONTRATO);
  claves.components.schemas.MapaSinClaves = {
    type: 'object',
    properties: { m: { type: 'object', additionalProperties: { type: 'integer' }, propertyNames: { enum: [null] } } },
  };
  assert.throws(
    () => catalogo(claves),
    /esquema MapaSinClaves\.m propertyNames: el enum en línea no tiene ningún valor de texto/,
  );
});

test('un enum en línea que no es de texto hace fallar el catálogo', () => {
  for (const a of [
    { type: 'integer', enum: [1, 2] },
    { type: 'number', enum: [1.5] },
    { type: 'boolean', enum: [true] },
    { type: ['integer', 'null'], enum: [1, null] },
  ]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.EnumNoTexto = { type: 'object', properties: { a } };
    assert.throws(
      () => catalogo(contrato),
      /esquema EnumNoTexto\.a: enum en línea con type "(integer|number|boolean)": el catálogo solo traduce enums/,
      JSON.stringify(a),
    );
  }
});

test('un enum sin type hace fallar el catálogo', () => {
  for (const a of [{ enum: ['a', null] }, { enum: ['a'] }, { enum: [1] }]) {
    const contrato = structuredClone(CONTRATO);
    contrato.components.schemas.EnumSinType = { type: 'object', properties: { a } };
    assert.throws(
      () => catalogo(contrato),
      /esquema EnumSinType\.a: enum sin type: el catálogo no sabe de qué tipo son sus valores/,
      JSON.stringify(a),
    );
  }
});

test('un enum con x-enum-varnames y sin valores hace fallar el catálogo', () => {
  const contrato = structuredClone(CONTRATO);
  contrato.components.schemas.EnumVacio = { type: 'integer', enum: [], 'x-enum-varnames': [] };
  assert.throws(() => catalogo(contrato), /esquema EnumVacio: enum no tiene valores/);
});

test('dos métodos que solo difieren en la convención de nombres chocan', () => {
  const contrato = structuredClone(CONTRATO);
  const ruta = '/v1/caf/{rut}/detalle-folios/{tipoDocumento}/{folioInicial}/{folioFinal}';
  const otra = structuredClone(contrato.paths[ruta].post);
  otra.operationId = 'caf_v1_detalle_folios_camel';
  otra['x-sdk-name'] = 'detalleFolios';
  contrato.paths[`${ruta}/camel`] = { post: otra };
  assert.throws(
    () => catalogo(contrato),
    /caf_v1_detalle_folios_camel: el método caf › detalleFolios ya es de caf_v1_detalle_folios/,
  );
});

test('un override que nombra una operación que no existe hace fallar el catálogo', () => {
  assert.throws(() => catalogo(CONTRATO, { no_existe: { motivo: 'prueba' } }), /no_existe/);
});

test('la salida es la misma byte a byte en dos corridas y no depende del orden del contrato', () => {
  const primera = execFileSync(process.execPath, [SCRIPT, CONTRATO_ARCHIVO], { encoding: 'utf8' });
  const segunda = execFileSync(process.execPath, [SCRIPT, CONTRATO_ARCHIVO], { encoding: 'utf8' });
  assert.equal(primera, segunda);
  assert.ok(primera.endsWith('}\n'));
  assert.equal(primera, serializar(CATALOGO));

  /** @param {any} v */
  const ordenar = (v) =>
    Array.isArray(v)
      ? v.map(ordenar)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordenar(v[k])]))
        : v;
  assert.equal(primera, `${JSON.stringify(ordenar(JSON.parse(primera)), null, 2)}\n`, 'claves ordenadas');

  /** @param {Record<string, unknown>} objeto */
  const alReves = (objeto) => Object.fromEntries(Object.entries(objeto).reverse());
  const desordenado = structuredClone(CONTRATO);
  desordenado.paths = alReves(desordenado.paths);
  desordenado.components.schemas = alReves(desordenado.components.schemas);
  assert.equal(serializar(catalogo(desordenado)), primera);
});

// Lo que el catálogo perdería en silencio es un error. Cada prueba arma un contrato mínimo, con una sola operación
// (`prueba_v1_leer`), y lo cataloga sin overrides.

const OP = 'prueba_v1_leer';

/**
 * Un contrato mínimo con la operación `prueba_v1_leer` (POST /v1/prueba/{id}), que se cataloga sin errores. `op` pisa
 * claves de la operación y `esquemas` va en `components.schemas`.
 * @param {Record<string, unknown>} [op]
 * @param {Record<string, unknown>} [esquemas]
 */
const minimo = (op = {}, esquemas = {}) => ({
  openapi: '3.1.0',
  info: { title: 'Prueba', version: '0.0.1' },
  paths: {
    '/v1/prueba/{id}': {
      post: {
        operationId: OP,
        summary: 'Lee una prueba.',
        'x-sdk-group': 'prueba',
        'x-sdk-name': 'leer',
        'x-reintentable': { automatico: [], manual: [], nunca: [] },
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'string' } } } } },
        ...op,
      },
    },
  },
  components: { schemas: esquemas },
});

/** El catálogo del contrato mínimo, sin overrides. @param {any} contrato */
const catalogar = (contrato) => catalogo(contrato, {});

/** El contrato mínimo con un parámetro más. @param {Record<string, unknown>} parametro */
const conParametro = (parametro) =>
  minimo({ parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, parametro] });

/** El contrato mínimo con estas respuestas. @param {Record<string, unknown>} respuestas */
const conRespuestas = (respuestas) => minimo({ responses: respuestas });

/** El contrato mínimo con este esquema de cuerpo. @param {unknown} esquema @param {Record<string, unknown>} [esquemas] */
const conCuerpoMinimo = (esquema, esquemas = {}) =>
  minimo({ requestBody: { content: { 'application/json': { schema: esquema } } } }, esquemas);

test('el contrato mínimo de las pruebas se cataloga sin errores', () => {
  const op = catalogar(minimo()).operaciones[0];
  assert.equal(op.id, OP);
  assert.deepEqual(op.respuesta, { t: 'texto' });
  assert.deepEqual(op.parametros.id.tipo, { t: 'texto' });
});

test('un parámetro in: cookie hace fallar el catálogo', () => {
  assert.throws(
    () => catalogar(conParametro({ name: 'sesion', in: 'cookie', schema: { type: 'string' } })),
    /prueba_v1_leer: el parámetro `sesion` va en una cookie/,
  );
});

test('un parámetro con content en vez de schema hace fallar el catálogo', () => {
  assert.throws(
    () =>
      catalogar(
        conParametro({ name: 'filtro', in: 'query', content: { 'application/json': { schema: { type: 'object' } } } }),
      ),
    /prueba_v1_leer: el parámetro de query `filtro` se describe con content y no con schema/,
  );
});

test('un parámetro de query que es una lista hace fallar el catálogo', () => {
  assert.throws(
    () => catalogar(conParametro({ name: 'ruts', in: 'query', schema: { type: 'array', items: { type: 'string' } } })),
    /prueba_v1_leer: el parámetro de query `ruts` es una lista/,
  );
});

test('un parámetro de ruta que es un objeto hace fallar el catálogo', () => {
  const contrato = minimo({
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'object', properties: { a: { type: 'string' } } } }],
  });
  assert.throws(() => catalogar(contrato), /prueba_v1_leer: el parámetro de ruta `id` es un objeto/);
  // También por un $ref a un modelo, y un mapa.
  const porRef = minimo(
    { parameters: [{ name: 'id', in: 'path', required: true, schema: { $ref: '#/components/schemas/Modelo' } }] },
    { Modelo: { type: 'object', properties: { a: { type: 'string' } } } },
  );
  assert.throws(() => catalogar(porRef), /prueba_v1_leer: el parámetro de ruta `id` es un objeto/);
  const esquema = { type: 'object', additionalProperties: { type: 'string' } };
  const mapa = minimo({ parameters: [{ name: 'id', in: 'path', required: true, schema: esquema }] });
  assert.throws(() => catalogar(mapa), /prueba_v1_leer: el parámetro de ruta `id` es un objeto/);
});

test('una cabecera que es una lista hace fallar el catálogo', () => {
  assert.throws(
    () =>
      catalogar(conParametro({ name: 'X-Etiquetas', in: 'header', schema: { type: 'array', items: { type: 'string' } } })),
    /prueba_v1_leer: el parámetro de cabecera `X-Etiquetas` es una lista/,
  );
});

test('una respuesta 2xx con un cuerpo que no es JSON hace fallar el catálogo', () => {
  assert.throws(
    () => catalogar(conRespuestas({ 200: { description: 'OK', content: { 'text/html': { schema: { type: 'string' } } } } })),
    /prueba_v1_leer respuesta 200: declara un cuerpo que no es JSON \(text\/html\)/,
  );
  // También si lo declara junto a uno JSON: el SDK nunca devolvería ese otro cuerpo.
  assert.throws(
    () =>
      catalogar(
        conRespuestas({
          200: { description: 'OK', content: { 'application/json': { schema: { type: 'string' } }, 'text/plain': {} } },
        }),
      ),
    /prueba_v1_leer respuesta 200: declara un cuerpo que no es JSON \(text\/plain\)/,
  );
});

test('dos respuestas 2xx con cuerpo hacen fallar el catálogo', () => {
  const json = { 'application/json': { schema: { type: 'string' } } };
  assert.throws(
    () => catalogar(conRespuestas({ 200: { description: 'OK', content: json }, 201: { description: 'Creada', content: json } })),
    /prueba_v1_leer: más de una respuesta 2xx con cuerpo \(200, 201\)/,
  );
  // Una 2xx sin cuerpo al lado de otra con cuerpo no es un problema.
  const op = catalogar(conRespuestas({ 200: { description: 'OK', content: json }, 204: { description: 'Nada' } }))
    .operaciones[0];
  assert.deepEqual(op.respuesta, { t: 'texto' });
});

test('una respuesta 2xx con dos media types JSON hace fallar el catálogo', () => {
  assert.throws(
    () =>
      catalogar(
        conRespuestas({
          200: {
            description: 'OK',
            content: {
              'application/json': { schema: { type: 'string' } },
              'application/problem+json': { schema: { type: 'integer' } },
            },
          },
        }),
      ),
    /prueba_v1_leer respuesta 200: más de un media type JSON \(application\/json, application\/problem\+json\)/,
  );
});

test('una respuesta 2xx con application/json y parámetros, o con un +json, es JSON', () => {
  const esquema = { type: 'array', items: { type: 'integer' } };
  /** @param {string} tipo */
  const respuesta = (tipo) =>
    catalogar(conRespuestas({ 200: { description: 'OK', content: { [tipo]: { schema: esquema } } } })).operaciones[0]
      .respuesta;
  const plano = respuesta('application/json');
  assert.deepEqual(plano, { t: 'lista', de: { t: 'entero' } });
  assert.deepEqual(respuesta('application/json; charset=utf-8'), plano);
  assert.deepEqual(respuesta('Application/JSON;charset=UTF-8'), plano);
  assert.deepEqual(respuesta('application/problem+json'), plano);
});

test('un cuerpo que es un mapa (additionalProperties sin properties) hace fallar el catálogo', () => {
  for (const adicionales of [{ type: 'string' }, true]) {
    assert.throws(
      () => catalogar(conCuerpoMinimo({ type: 'object', additionalProperties: adicionales })),
      /prueba_v1_leer cuerpo: es un mapa \(additionalProperties sin properties\)/,
      JSON.stringify(adicionales),
    );
  }
  // También por un $ref a un esquema que es un mapa, y uno en línea que solo limita sus claves.
  const mapa = { Mapa: { type: 'object', additionalProperties: { type: 'integer' } } };
  assert.throws(
    () => catalogar(conCuerpoMinimo({ $ref: '#/components/schemas/Mapa' }, mapa)),
    /prueba_v1_leer cuerpo: es un mapa \(additionalProperties sin properties\)/,
  );
  assert.throws(
    () => catalogar(conCuerpoMinimo({ type: 'object', propertyNames: { type: 'string', enum: ['a'] } })),
    /prueba_v1_leer cuerpo: es un mapa \(propertyNames sin properties\)/,
  );
});

test('un cuerpo con nullable: true hace fallar el catálogo', () => {
  const propiedades = { a: { type: 'string' } };
  assert.throws(
    () => catalogar(conCuerpoMinimo({ type: 'object', nullable: true, properties: propiedades })),
    /prueba_v1_leer cuerpo: admite null/,
  );
  // También el de un $ref a un modelo anulable.
  assert.throws(
    () =>
      catalogar(
        conCuerpoMinimo(
          { $ref: '#/components/schemas/Modelo' },
          { Modelo: { type: 'object', nullable: true, properties: propiedades } },
        ),
      ),
    /prueba_v1_leer cuerpo: admite null/,
  );
  const op = catalogar(conCuerpoMinimo({ type: 'object', properties: propiedades })).operaciones[0];
  assert.deepEqual(op.enCuerpo, ['a']);
});

test('un modelo que solo tiene propertyNames con enum hace fallar el catálogo', () => {
  assert.throws(
    () =>
      catalogar(minimo({}, { Claves: { type: 'object', propertyNames: { type: 'string', enum: ['a', 'b'] } } })),
    /esquema Claves: tiene propertyNames sin properties/,
  );
  // Con additionalProperties no es un modelo: es un mapa con sus claves, como antes.
  const mapa = minimo(
    {
      responses: {
        200: { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/Claves' } } } },
      },
    },
    {
      Claves: {
        type: 'object',
        additionalProperties: { type: 'integer' },
        propertyNames: { type: 'string', enum: ['a'] },
      },
    },
  );
  assert.deepEqual(catalogar(mapa).operaciones[0].respuesta, { t: 'mapa', de: { t: 'entero' }, claves: ['a'] });
});

test('cada enum trae su tipo base, y un enum que mezcla enteros y textos hace fallar el catálogo', () => {
  const enums = catalogar(
    minimo(
      {},
      {
        Enteros: { type: 'integer', enum: [1, 2], 'x-enum-varnames': ['Uno', 'Dos'] },
        Textos: { type: 'string', enum: ['a', 'b'], 'x-enum-varnames': ['A', 'B'] },
      },
    ),
  ).enums;
  assert.deepEqual(
    enums.map((e) => [e.nombre, e.tipo]),
    [
      ['Enteros', 'entero'],
      ['Textos', 'texto'],
    ],
  );
  assert.throws(
    () => catalogar(minimo({}, { Mezcla: { enum: [1, 'a'], 'x-enum-varnames': ['Uno', 'A'] } })),
    /esquema Mezcla: el enum mezcla enteros y textos/,
  );
});

test('propertyNames junto a properties hace fallar el catálogo: en un modelo, en línea, en el cuerpo y en la respuesta', () => {
  const objeto = { type: 'object', properties: { a: { type: 'string' } }, propertyNames: { enum: ['a'] } };
  assert.throws(
    () => catalogar(minimo({}, { Modelo: objeto })),
    /esquema Modelo: tiene properties y propertyNames, y el catálogo no limita los nombres/,
  );
  assert.throws(
    () => catalogar(minimo({}, { Contenedor: { type: 'object', properties: { o: objeto } } })),
    /esquema Contenedor\.o: tiene properties y propertyNames/,
  );
  assert.throws(() => catalogar(conCuerpoMinimo(objeto)), /prueba_v1_leer cuerpo: tiene properties y propertyNames/);
  assert.throws(
    () => catalogar(conRespuestas({ 200: { description: 'OK', content: { 'application/json': { schema: objeto } } } })),
    /prueba_v1_leer respuesta 200: tiene properties y propertyNames/,
  );
});

test('un rango 2XX con cuerpo hace fallar el catálogo; sin cuerpo no cambia la respuesta', () => {
  const json = { 'application/json': { schema: { type: 'string' } } };
  for (const codigo of ['2XX', '2xx']) {
    assert.throws(
      () =>
        catalogar(conRespuestas({ 200: { description: 'OK', content: json }, [codigo]: { description: 'Otra', content: json } })),
      new RegExp(`prueba_v1_leer respuesta ${codigo}: el rango ${codigo} declara un cuerpo`),
      codigo,
    );
    const otra = { description: 'Otra' };
    const sinCuerpo = catalogar(conRespuestas({ 200: { description: 'OK', content: json }, [codigo]: otra }));
    assert.deepEqual(sinCuerpo.operaciones[0].respuesta, { t: 'texto' }, codigo);
    const solo = catalogar(conRespuestas({ [codigo]: otra }));
    assert.equal(solo.operaciones[0].respuesta, null, codigo);
  }
});

test('un default con cuerpo junto a un 2xx exacto es la respuesta de error y no cambia la respuesta', () => {
  const json = { 'application/json': { schema: { type: 'string' } } };
  const error = { 'application/json': { schema: { type: 'object', properties: { Codigo: { type: 'string' } } } } };
  const op = catalogar(
    conRespuestas({ 200: { description: 'OK', content: json }, default: { description: 'Error', content: error } }),
  ).operaciones[0];
  assert.deepEqual(op.respuesta, { t: 'texto' });
  // También por un $ref a components.responses, el patrón de siempre.
  const contrato = conRespuestas({
    200: { description: 'OK', content: json },
    default: { $ref: '#/components/responses/Error' },
  });
  contrato.components.responses = { Error: { description: 'Error', content: error } };
  assert.deepEqual(catalogar(contrato).operaciones[0].respuesta, { t: 'texto' });
});

test('un default con cuerpo sin ningún 2xx exacto hace fallar el catálogo; sin cuerpo da respuesta null', () => {
  const json = { 'application/json': { schema: { type: 'string' } } };
  assert.throws(
    () => catalogar(conRespuestas({ default: { description: 'Otra', content: json } })),
    /prueba_v1_leer respuesta default: default declara un cuerpo y la operación no declara ningún código 2xx exacto/,
  );
  // Un rango 2XX no es un código exacto: no convierte a default en la respuesta de error.
  assert.throws(
    () => catalogar(conRespuestas({ '2XX': { description: 'OK' }, default: { description: 'Otra', content: json } })),
    /prueba_v1_leer respuesta default: default declara un cuerpo/,
  );
  assert.equal(catalogar(conRespuestas({ default: { description: 'Otra' } })).operaciones[0].respuesta, null);
});

test('un parámetro sin schema ni content hace fallar el catálogo', () => {
  assert.throws(
    () => catalogar(conParametro({ name: 'filtro', in: 'query' })),
    /prueba_v1_leer: el parámetro de query `filtro` no tiene schema/,
  );
});

test('un override no dispensa las reglas que impiden perder el cuerpo en silencio, y sí las de catalog-v1', () => {
  const override = { prueba_v1_leer: { queryFija: { formato: 'json' }, quitarDeQuery: ['formato'], motivo: 'prueba' } };
  /** @param {unknown} esquema */
  const conOverride = (esquema) => {
    const contrato = conCuerpoMinimo(esquema);
    contrato.paths['/v1/prueba/{id}'].post.parameters.push({ name: 'formato', in: 'query', schema: { type: 'string' } });
    return catalogo(contrato, override);
  };
  const propiedades = { a: { type: 'string' } };
  for (const [esquema, mensaje] of [
    [{ type: 'object', additionalProperties: { type: 'string' } }, 'es un mapa'],
    [{ type: 'object', propertyNames: { enum: ['a'] } }, 'es un mapa'],
    [{ type: 'object', nullable: true, properties: propiedades }, 'admite null'],
    [{ type: 'string', nullable: true }, 'admite null'],
    [{ type: ['object', 'null'], properties: propiedades }, 'admite null'],
    [{ type: 'object', properties: propiedades, propertyNames: { enum: ['a'] } }, 'tiene properties y propertyNames'],
  ]) {
    assert.throws(() => conOverride(esquema), new RegExp(`prueba_v1_leer cuerpo: ${mensaje}`), JSON.stringify(esquema));
  }
  // Las de catalog-v1 siguen dispensadas: un cuerpo que no es un objeto, o con una propiedad que se llama como un
  // parámetro de query (aquí, el que el override quita).
  assert.deepEqual(conOverride({ type: 'string' }).operaciones[0].enCuerpo, []);
  const choca = conOverride({ type: 'object', properties: { formato: { type: 'string' } } });
  assert.deepEqual(choca.operaciones[0].enCuerpo, ['formato']);
});

test('un enum cuyo type contradice sus valores hace fallar el catálogo', () => {
  for (const [esquema, mensaje] of [
    [{ type: 'string', enum: [1, 2] }, 'declara type "string", pero sus valores son enteros'],
    [{ type: 'integer', enum: ['a', 'b'] }, 'declara type "integer", pero sus valores son textos'],
    [{ type: 'boolean', enum: [1, 2] }, 'declara type "boolean", pero sus valores son enteros'],
    [{ type: ['integer', 'string'], enum: [1, 2] }, 'declara type \\["integer","string"\\], pero sus valores son enteros'],
  ]) {
    const varnames = esquema.enum.map((_, i) => `V${i}`);
    assert.throws(
      () => catalogar(minimo({}, { Contradice: { ...esquema, 'x-enum-varnames': varnames } })),
      new RegExp(`esquema Contradice: el enum ${mensaje}`),
      JSON.stringify(esquema),
    );
  }
  // Coinciden: number con enteros, y type en lista sin null.
  const bien = catalogar(
    minimo(
      {},
      {
        Numero: { type: 'number', enum: [1], 'x-enum-varnames': ['Uno'] },
        Lista: { type: ['string'], enum: ['a'], 'x-enum-varnames': ['A'] },
      },
    ),
  );
  assert.deepEqual(
    bien.enums.map((e) => [e.nombre, e.tipo]),
    [
      ['Lista', 'texto'],
      ['Numero', 'entero'],
    ],
  );
});
