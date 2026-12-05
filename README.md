# sdk-conformance

La base común de los SDK oficiales de la API de [Enrolamiento](https://developers.enrolamiento.cl): una guía de
diseño y los vectores de conformidad que cada SDK corre en su integración continua.

- [`GUIDELINES.md`](GUIDELINES.md): las doce decisiones que comparten todos los SDK (nombres, `ambiente`, claves
  desconocidas, reintentos, errores, mensajes, webhooks, credenciales, sandbox, publicación, versión del contrato y
  conformidad).
- [`vectors/`](vectors/): casos de entrada y resultado esperado, en JSON, independientes del lenguaje.
- [`scripts/generate-vectors.mjs`](scripts/generate-vectors.mjs): genera los vectores con el SDK de Node
  ([`enrolamiento`](https://www.npmjs.com/package/enrolamiento)), que es la referencia.
- [`scripts/catalog.mjs`](scripts/catalog.mjs): escribe el catálogo neutro de las operaciones del contrato
  (`catalog.json`), del que generan su código los SDK que no son el de Node. Ver [El catálogo](#el-catálogo).
- [`snippets/webhooks/`](snippets/webhooks/): `verificar` de los webhooks en PHP, Python y Java, sin dependencias,
  para quien integra sin SDK. La CI los corre contra `vectors/webhooks.json` con PHP 8.1, Python 3.10 y Java 17
  (`run_vectors.php`, `run_vectors.py` y `RunVectors.java`). Difieren del SDK de Node solo en entregas bien firmadas
  que la API no envía: rechazan un cuerpo con BOM, Python y Java rechazan un «30 de febrero» y Python acepta `NaN`
  en el cuerpo.

Si usted integra la API, use el SDK de su lenguaje; si no hay uno, le sirven los snippets de los webhooks. El resto
del repositorio es para quien escribe o mantiene un SDK.

## Cómo lo usa un SDK

1. Fije los vectores a una etiqueta de este repositorio, nunca a `main`. Por ejemplo, como submódulo:

   ```sh
   git submodule add https://github.com/enrolamiento/sdk-conformance conformance
   git -C conformance checkout vectors-v1
   ```

   o descargándolos en la CI:

   ```sh
   curl -sSL https://github.com/enrolamiento/sdk-conformance/archive/refs/tags/vectors-v1.tar.gz | tar -xz
   ```

2. Escriba en las pruebas del SDK un ejecutor que lea cada `vectors/*.json` y corra cada caso como se explica abajo.
3. Corra ese ejecutor en la CI del SDK. Subir de etiqueta es un cambio del SDK, con su entrada en el CHANGELOG.

## Cómo se leen los vectores

Cada archivo es `{ "version": 1, "casos": [ { "nombre", "entrada", "esperado" } ] }`. `version` es la del formato
del archivo; cambia solo si cambia la forma de los casos.

En todos los archivos:

- `entrada.operacion` es el `operationId` del contrato. `entrada.metodo` es el método en el SDK de Node
  (`caf.descargar`); el de su SDK sale de `x-sdk-group` y `x-sdk-name` (decisión 1 de la guía).
- `entrada.params` son los parámetros de la llamada, con los nombres del contrato.
- Las credenciales del cliente dan lo mismo: use cualquier par fijo (por ejemplo `11111111-1` y
  `apikey-de-prueba`), nunca el entorno.
- Los nombres de clase de `error` y `lanza` son los de la decisión 5 de la guía.
- Los vectores no usan datos reales: el RUT es `11111111-1`, el certificado es un texto de prueba y el secreto de
  los webhooks es `secreto-de-prueba`.

### `webhooks.json`

- **Entrada**: `cuerpoBase64` (los bytes exactos del cuerpo), `cabeceras`, `secreto`, `ahora` (el reloj, en
  milisegundos desde 1970) y, a veces, `toleranciaMs`; si no viene, use la de omisión (300000).
- **Qué hacer**: llame a `verificar` con el cuerpo decodificado, las cabeceras y esas opciones.
- **Esperado**: con `valido: true`, `verificar` devuelve un evento igual a `evento`. Con `valido: false`, lanza
  `ErrorDeFirma` (`error`).
- En los casos válidos, `firmar(cuerpo, secreto, X-Enrolamiento-Fecha)` reproduce las mismas cabeceras (compare
  los nombres sin distinguir mayúsculas).

### `ambiente.json` y `parametros.json`

- **Entrada**: `operacion`, `params` y `ambienteDelCliente` (`null`: el cliente se crea sin `ambiente`).
- **Qué hacer**: cree el cliente con ese `ambiente` y un transporte simulado que responda `200` con `{}`; llame al
  método con `params`.
- **Esperado con `envia: true`**: hubo exactamente un pedido, con:
  - `metodoHttp`;
  - `ruta`, ya codificada;
  - `query`, como mapa de textos (el orden no importa);
  - `cuerpo`, el JSON enviado, o `null` si no hubo cuerpo;
  - `cabeceras`, si viene: las cabeceras `X-` que salen de los parámetros, con el nombre en minúsculas. Las demás
    cabeceras del pedido no se comparan.
- **Esperado con `envia: false`**: no hubo ningún pedido y el SDK lanzó `error`.
- **`sugerencia`** viene en todo caso de clave desconocida (decisión 3):
  - un texto: el mensaje propone esa clave como la que se quiso escribir;
  - `null`: el mensaje no propone ninguna clave.
- **Mensajes**: en todo caso con error, el mensaje no contiene como palabra ningún valor de texto de `params` de 4
  caracteres o más (decisión 6).

### `errores.json`

- **Entrada**: `operacion`, `params` y `respuesta` (`status`, `cabeceras`, `cuerpo`).
- **Qué hacer**: el transporte simulado devuelve esa respuesta; llame con `maxReintentos: 0`.
- **Esperado**:
  - `clase`: la clase del error;
  - `jerarquia`: sus clases de la propia a `EnrolamientoError`;
  - los campos `status`, `codigo`, `subcodigo`, `mensaje`, `reintentable`, `operacion` y `urlDeAyuda`.

### `reintentos.json`

- **Entrada**: `operacion`, `params`, `opcionesDelCliente` (si viene) y `respuestas`, la secuencia que devuelve el
  transporte simulado, una por intento. `{ "red": true }` es una falla de red, sin respuesta; las demás traen
  `status`, `cabeceras` y `cuerpo`.
- **Esperado**:
  - `intentos`: cuántos pedidos hizo el SDK;
  - `lanza`: la clase del error final; si no viene, la llamada terminó bien.
- **Esperas**: no son parte de lo esperado. Corra estos casos con el reloj o la espera del SDK sustituidos, para que
  no esperen de verdad. El generador lo hace en Node con las esperas en 0 y el azar fijo.

## Regenerar los vectores

Los vectores se generan; no se editan a mano. Con Node 22.12 o posterior:

```sh
npm ci --ignore-scripts
npm run generate    # escribe vectors/*.json con el SDK de node_modules
npm test            # comprueba que lo guardado es lo que genera el SDK
```

Para generarlos con un checkout del SDK de Node (con `dist/` compilado) en vez del paquete instalado:

```sh
ENROLAMIENTO_SDK=../enrolamiento-node npm run generate
```

La generación es determinista: fechas, secretos y relojes fijos, sin azar ni red. Si un cambio del SDK de Node
cambia un vector, el cambio va primero a [`GUIDELINES.md`](GUIDELINES.md) y sale con una etiqueta nueva
(`vectors-v2`, …): los SDK suben de etiqueta cuando lo implementan.

## El catálogo

`scripts/catalog.mjs` lee el contrato (`openapi.json`) y escribe `catalog.json`: lo que un generador de SDK necesita
saber de cada operación, de los enums y de los esquemas, en un JSON que no depende del lenguaje. Un SDK que no es el
de Node genera su código desde el catálogo, sin leer el contrato por su cuenta ni necesitar Node para usarse.

```sh
node scripts/catalog.mjs contract/openapi.json > contract/catalog.json
```

Como los vectores, se fija a una etiqueta de este repositorio (`catalog-v1`), nunca a `main`: el SDK corre el script
de esa etiqueta sobre su `contract/openapi.json`, commitea el `catalog.json` y su CI lo regenera y falla si hay
diferencias. La salida es determinista: JSON con dos espacios, las claves de todo objeto ordenadas, `\n` al final, y
los mismos bytes cualquiera sea el orden de las rutas y los esquemas del contrato. Si el contrato trae algo que el
catálogo no sabe traducir, el script falla con un error por problema, cada uno con su operación o su esquema.

Para el contrato 1.19.0, una prueba (`scripts/catalog.test.mjs`) compara cada operación del catálogo con el
`OPERACIONES` del SDK de Node 0.6.1, que es la referencia: los campos de su `Operacion` tienen que ser iguales.

### El formato

```json
{
  "formato": 1,
  "versionDelContrato": "1.19.0",
  "operaciones": [{
    "id": "caf_v1_descargar", "grupo": ["caf"], "nombre": "descargar", "resumen": "Descargar un CAF desde el SII.",
    "metodo": "POST", "ruta": "/v1/caf/{rut}/descargar/{tipoDocumento}/{cantidad}",
    "enRuta": ["rut", "tipoDocumento", "cantidad"], "enQuery": ["ambiente", "descargarCafAntiguos", "ultimoFolio"],
    "enCabecera": {"consultarSii": "X-Consultar-Sii"}, "enCuerpo": ["Contrasenna", "Data"],
    "cuerpo": "plano", "idempotente": false, "irreversible": false,
    "ambiente": "query", "ambienteObligatorio": true, "queryFija": {},
    "reintentable": {"automatico": ["409", "429"], "manual": ["…"], "nunca": ["…"]},
    "parametros": {"rut": {"tipo": {"t": "texto"}, "requerido": true, "descripcion": "RUT de la empresa."}},
    "respuesta": {"t": "texto"}
  }],
  "enums": [{"nombre": "EstadoCertificacion", "descripcion": "…",
             "valores": [{"nombre": "Completada", "valor": 2, "descripcion": "…"}]}],
  "esquemas": {"Estadisticas": {"descripcion": "Estadisticas de las certificaciones.",
                                "propiedades": {"Total": {"tipo": {"t": "entero"}, "requerido": false, "descripcion": "…"}}}}
}
```

(El ejemplo está abreviado y sin ordenar las claves, para leerlo.)

- **`formato`**: la versión del formato del catálogo. Cambiar la forma del JSON sube `formato` y sale con una etiqueta
  nueva (`catalog-v2`, …); los SDK suben de etiqueta cuando lo implementan.
- **`versionDelContrato`**: el `info.version` del contrato.
- **`operaciones`**: una por operación del contrato, ordenadas por `id`. Las que son alias (`x-alias-de`) no están.
  - `id`: el `operationId`.
  - `grupo`: `x-sdk-group` partido en sus puntos (`["certificaciones", "v1"]`). `nombre`: `x-sdk-name` tal cual
    (`anulacion_masiva.anular`); cada SDK le aplica su convención de nombres (decisión 1 de la guía). El catálogo
    falla si dos operaciones dan el mismo método, o un método se llama como un grupo del mismo nivel, en cualquier
    convención: compara los nombres partidos en `.`, `_` y cada paso de minúscula a mayúscula, sin distinguir
    mayúsculas (`detalle_folios` y `detalleFolios` chocan).
  - `resumen`: el `summary`, que documenta el método.
  - De `metodo` a `reintentable`, los campos significan lo mismo que en el `Operacion` del SDK de Node
    (`src/request.ts`): `enRuta` en el orden de la plantilla, `enQuery` y `enCuerpo` ordenados, `enCabecera` del
    nombre en el SDK (la cabecera sin `X-`, en camelCase) a la cabecera HTTP, `cuerpo` `plano` o `ninguno`,
    `idempotente` por `x-idempotente`, `ambiente` `no`, `query` o `ruta`, y `ambienteObligatorio` en toda operación
    que recibe `ambiente`.
  - `irreversible`: `true` solo si el contrato marca la operación con `x-irreversible: true`.
  - `queryFija`: parámetros de query que el SDK envía siempre, con ese valor; el método no los ofrece (no están en
    `enQuery` ni en `parametros`). Salen de [`scripts/catalog-overrides.mjs`](scripts/catalog-overrides.mjs), los
    ajustes comunes a todos los SDK: hoy, `formato=json` en `respaldos_v1_descargar`.
  - `parametros`: todo lo que recibe el método, por su nombre en el SDK: los de ruta, los de query, los de cabecera
    (por su clave en `enCabecera`) y las propiedades del cuerpo. `requerido` es el del contrato: todo parámetro de
    ruta; uno de query o de cabecera con `required: true`; una propiedad del cuerpo si el cuerpo es `required` y su
    esquema la lista en `required`. `ambiente` no tiene trato especial aquí: lo dicen `ambiente` y
    `ambienteObligatorio`. `descripcion` es la del contrato, o `null`. Los `default` del contrato no están, a
    propósito: un SDK nunca envía un valor por omisión que el llamador no dio (por ejemplo, nunca un `ambiente`;
    decisión 2 de la guía), y la API aplica los suyos.
  - `respuesta`: el tipo del cuerpo JSON de la primera respuesta 2xx, o `null` si ninguna trae JSON.
- **`enums`**: los esquemas con `x-enum-varnames`, ordenados por nombre. `descripcion` es la del esquema, o `null`.
  `valores` va en el orden del contrato, con el nombre de `x-enum-varnames`, el valor de `enum` (en 1.19.0 todos son
  enteros) y la descripción de `x-enum-descriptions`, o `null`. Un enum sin valores (`enum: []`) es un error. Un
  enum con `x-enum-varnames` nunca es anulable: un `null` en su `enum`, `"null"` en su `type` o `nullable: true` es
  un error. Un valor que puede ser `null` se escribe con `anyOf` del `$ref` al enum y `{"type": "null"}`.
- **`esquemas`**: los modelos de `components.schemas` (objetos con propiedades), por nombre. `descripcion` es la del
  esquema, o `null`. Cada propiedad trae su `tipo`, `requerido` (si el esquema la lista en `required`) y
  `descripcion`, o `null`. Los enums no van aquí; un esquema que no es un modelo (un texto, un mapa) se escribe en
  línea donde se lo nombra. Un objeto con `properties` que además admite otras claves (un esquema o `true` explícito
  en `additionalProperties`) es un error: el catálogo no tiene un tipo que dé las dos cosas, y no las pierde en
  silencio. `additionalProperties: false` sí se acepta; en un objeto con `properties`, no traer
  `additionalProperties` se trata como `false`: el objeto da solo sus propiedades. Un modelo se lee como un objeto
  en línea y cumple las mismas reglas (abajo): un `allOf`, `anyOf`, `oneOf`, `enum` o `const` junto a sus
  `properties` es un error. El catálogo no combina esquemas: la herencia con `allOf` de un modelo base no se
  traduce.

El esquema del cuerpo de una operación, del que salen `enCuerpo` y sus `parametros`, no es un tipo del catálogo,
pero cumple las mismas reglas: tiene que ser `"type": "object"`; si es un `$ref`, a un modelo, que cumple las
reglas de los modelos; si está en línea, las de un objeto en línea (las claves junto a una combinación, `enum`,
`const` y `additionalProperties`). Sus propiedades son tipos como los demás.

Del `propertyNames` de un mapa el catálogo solo lee el `enum` (ver `claves`, abajo). Cumple la regla de las claves
junto a un `$ref`, y un `const`, `anyOf`, `oneOf` o `allOf` en él es un error: el mapa aceptaría cualquier clave.

Toda `descripcion` del catálogo está siempre: es un texto o `null`, nunca falta.

Un **tipo** es uno de:

- `{"t": "texto"}`, `{"t": "entero"}`, `{"t": "numero"}`, `{"t": "booleano"}` o `{"t": "cualquiera"}`. Los `format`
  (`int64`, `byte`, `date`, …) no cambian el tipo.
- `{"t": "texto", "valores": [...]}`: un `enum` de texto en línea, sin `x-enum-varnames` (`Respaldo.estado`), con
  los valores permitidos en el orden del contrato. El contrato es OpenAPI 3.1 (JSON Schema 2020-12), donde `type` y
  `enum` se cumplen a la vez: el valor puede ser `null` solo si el esquema admite null (`"null"` en `type` o
  `nullable: true`) y además su `enum` trae `null`. Con los dos, el tipo es `anulable` y el `null` no va en
  `valores`. Con uno solo de los dos es un error: un `null` en `enum` que `type` no admite nunca es válido, y un
  esquema que admite null con un `enum` sin `null` nunca deja pasar `null`. También son errores:
  - un `enum` que no deja ningún texto (`[]`, o `[null]` en un esquema anulable): un texto sin `valores` aceptaría
    cualquier texto;
  - un `enum` en línea de otro `type` (`integer`, `number`, `boolean`, …): el catálogo solo traduce enums en línea
    de texto; los demás van como esquemas con `x-enum-varnames`;
  - un `enum` sin `type`, aunque traiga `properties`: el catálogo no sabe de qué tipo son sus valores.
- `{"t": "ref", "nombre"}`: un modelo de `esquemas`. `{"t": "enum", "nombre"}`: uno de `enums`.
- `{"t": "lista", "de": <tipo>}` o `{"t": "mapa", "de": <tipo>}` (un objeto con `additionalProperties`). Un mapa
  cuyo `propertyNames` enumera sus claves trae además `"claves": [...]`, en el orden del contrato
  (`Estadisticas.PorEstado`); como en `valores`, sin `null` y con al menos una. Sin `enum` en `propertyNames`, el
  mapa no trae `claves`.
- `{"t": "objeto", "propiedades": {…}}`: un objeto en línea, con propiedades como las de `esquemas`.

`const` no se traduce: un esquema con `const` es un error. `"type": "null"` o `"type": ["null"]`, solos, también:
un valor que solo puede ser `null` no es un tipo del catálogo (va como rama de un `anyOf`).

Todos llevan `"anulable": true` cuando el valor puede ser `null`. Un esquema es anulable si:

- su `type` es una lista con `"null"` y otro tipo (`["string", "null"]`), o trae `nullable: true`; si además trae
  `enum`, ese `enum` tiene que traer `null` (ver los enums de texto, arriba);
- trae `anyOf` u `oneOf` con un solo esquema que no es `{"type": "null"}` y además alguna rama `{"type": "null"}`;
  sin esa rama, el tipo es el del único esquema, con su `anulable`. Más de un esquema que no es `{"type": "null"}`
  es un error;
- trae `allOf` con un solo esquema (más de uno es un error): el tipo es el de ese esquema, con su `anulable`. Una
  rama `{"type": "null"}` en `allOf` no hace anulable nada: es el error de `type` null solo;
- es un `$ref` a un modelo anulable por la primera regla. Un `$ref` a un enum nunca es anulable (ver `enums`). Un
  `$ref` a otro esquema da el tipo de ese esquema, con su `anulable`.

Junto a un `$ref`, un `anyOf`, un `oneOf` o un `allOf` solo se aceptan `description`, `default`, `example` y
`examples`, que no cambian el tipo. Cualquier otra clave (`type`, `nullable`, `enum`, `required`, otra combinación,
…) es un error, porque el catálogo la ignoraría: un `nullable: true` junto a un `$ref` no hace anulable nada.

## Licencia

[MIT](LICENSE).
