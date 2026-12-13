# sdk-conformance

La base común de los SDK oficiales de la API de [Enrolamiento](https://developers.enrolamiento.cl): una guía de
diseño y los vectores de conformidad que cada SDK corre en su integración continua.

- [`GUIDELINES.md`](GUIDELINES.md): las doce decisiones que comparten todos los SDK (nombres, `ambiente`, claves
  desconocidas, reintentos, errores, mensajes, webhooks, credenciales, sandbox, publicación, versión del contrato y
  conformidad).
- [`vectors/`](vectors/): casos de entrada y resultado esperado, en JSON, independientes del lenguaje, y el JSON
  Schema de cada archivo en [`vectors/schema/`](vectors/schema/).
- [`scripts/generate-vectors.mjs`](scripts/generate-vectors.mjs): genera los vectores con el SDK de Node
  ([`enrolamiento`](https://www.npmjs.com/package/enrolamiento)), que es la referencia.
- [`scripts/utf8_oracle.py`](scripts/utf8_oracle.py): el oráculo de UTF-8, que genera el corpus
  [`vectors/utf8-corpus.json`](vectors/utf8-corpus.json) sin pasar por ningún SDK. Ver
  [`utf8-corpus.json`](#utf8-corpusjson).
- [`scripts/catalog.mjs`](scripts/catalog.mjs): escribe el catálogo neutro de las operaciones del contrato
  (`catalog.json`), del que generan su código los SDK que no son el de Node. Ver [El catálogo](#el-catálogo).
- [`snippets/webhooks/`](snippets/webhooks/): `verificar` de los webhooks en PHP, Python y Java, sin dependencias,
  para quien integra sin SDK. La CI los corre contra `vectors/webhooks.json` con PHP 8.1, Python 3.10 y Java 17
  (`run_vectors.php`, `run_vectors.py` y `RunVectors.java`), y pasan todos sus casos. El de Java devuelve el cuerpo
  verificado como texto y deja el JSON a Jackson o Gson.

Si usted integra la API, use el SDK de su lenguaje; si no hay uno, le sirven los snippets de los webhooks. El resto
del repositorio es para quien escribe o mantiene un SDK.

## Cómo lo usa un SDK

1. Fije los vectores a una etiqueta de este repositorio, nunca a `main`. Por ejemplo, como submódulo:

   ```sh
   git submodule add https://github.com/enrolamiento/sdk-conformance conformance
   git -C conformance checkout vectors-v4
   ```

   o descargándolos en la CI:

   ```sh
   curl -sSL https://github.com/enrolamiento/sdk-conformance/archive/refs/tags/vectors-v4.tar.gz | tar -xz
   ```

2. Escriba en las pruebas del SDK un ejecutor que lea cada `vectors/*.json` y corra cada caso como se explica abajo.
3. Corra ese ejecutor en la CI del SDK. Subir de etiqueta es un cambio del SDK, con su entrada en el CHANGELOG.

Qué etiqueta elegir y qué pasa cada SDK publicado: [Versiones y etiquetas](#versiones-y-etiquetas) y
[Compatibilidad](#compatibilidad).

## Cómo se leen los vectores

Cada archivo es `{ "version": N, "casos": [ { "nombre", "entrada", "esperado" } ] }`, salvo el corpus de UTF-8, que
tiene su propia forma ([`utf8-corpus.json`](#utf8-corpusjson)). `version` es la del formato del archivo; cambia solo
si cambia la forma de los casos.

| Archivo | `version` |
|---|---|
| `webhooks.json`, `ambiente.json` | 1 |
| `errores.json` | 2 (desde `vectors-v3`) |
| `parametros.json` | 2 (desde `vectors-v4`) |
| `reintentos.json` | 3 (desde `vectors-v4`; 2 en `vectors-v3`) |

**El formato 2** agrega dos claves, y nada más cambia:

- `cuerpoBase64`, en lugar de `cuerpo`, en una respuesta simulada (`respuesta` en `errores.json`, cada elemento de
  `respuestas` en `reintentos.json`): los bytes exactos del cuerpo, en base64. Sirve para lo que no es UTF-8 válido,
  que un texto JSON no puede llevar. Una respuesta trae `cuerpo` o `cuerpoBase64`, nunca las dos ni ninguna. `cuerpo`
  es un texto: el transporte simulado lo entrega codificado en UTF-8.
- `esperado.datos`, en `reintentos.json`: el valor JSON que devolvió la llamada, si terminó bien (ver abajo).

**El formato 3 de `reintentos.json`** (desde `vectors-v4`) agrega `esperado.sinDatos`: `true` si la llamada terminó
bien sin datos. Trae `datos`, `sinDatos` o ninguno, nunca dos, y ninguno de los dos junto a `lanza`.

**El formato 2 de `parametros.json`** (desde `vectors-v4`) agrega, todas opcionales:

- `entrada.opcionesDelCliente` y `entrada.opcionesDeLlamada`: `{ "cabeceras": { nombre: texto o null } }`, las
  `cabeceras` del cliente y de la llamada, y nada más;
- `esperado.queryCodificada` y `esperado.userAgentDelIntegrador` (ver [abajo](#ambientejson-y-parametrosjson)).

**Su ejecutor rechaza lo que no conoce.** Antes de correr un archivo, el ejecutor de un SDK comprueba su `version`, y
falla si no la conoce. Y en cada caso falla ante cualquier clave que no conoce, en `entrada`, en `esperado` y en cada
respuesta simulada. Un ejecutor del formato 1 que ignorara `cuerpoBase64` correría el caso con el cuerpo vacío, y
podría pasar en verde sin probar nada. [`vectors/schema/`](vectors/schema/) trae un JSON Schema (draft 2020-12) por
archivo, con esas reglas (`additionalProperties: false` en todo objeto de un caso, salvo los que son datos:
`params`, `cabeceras`, `evento`, `datos` y otros así); la CI de este repositorio valida cada archivo con él. Un SDK
puede validar con el esquema o comprobar las claves por su cuenta.

En todos los archivos:

- `entrada.operacion` es el `operationId` del contrato. `entrada.metodo` es el método en el SDK de Node
  (`caf.descargar`); el de su SDK sale de `x-sdk-group` y `x-sdk-name` (decisión 1 de la guía).
- `entrada.params` son los parámetros de la llamada, con los nombres del contrato.
- Los nombres son los del catálogo y los de Node: `params` con los nombres del contrato, un parámetro de cabecera
  por su clave de `enCabecera` (`consultarSii`). Si su SDK nombra algo de otra forma, su ejecutor lo traduce (decisión
  12 de la guía).
- Un `null` en `params` o en `cabeceras` es el `null` del JSON; en un lenguaje sin `undefined`, es su nulo (`None` en
  Python). Qué significa: [«Ausente y nulo»](GUIDELINES.md#ausente-y-nulo).
- Las credenciales del cliente dan lo mismo: use cualquier par fijo (por ejemplo `11111111-1` y
  `apikey-de-prueba`), nunca el entorno.
- Los nombres de clase de `error` y `lanza` son los de la decisión 5 de la guía.
- Los vectores no usan datos reales: el RUT es `11111111-1`, el certificado es un texto de prueba y el secreto de
  los webhooks es `secreto-de-prueba`.

### `webhooks.json`

- **Entrada**: `cuerpoBase64` (los bytes exactos del cuerpo), `cabeceras`, `secreto`, `ahora` (el reloj, en
  milisegundos desde 1970) y, a veces, `toleranciaMs`; si no viene, use la de omisión (300000).
- **Qué hacer**: llame a `verificar` con los bytes de `cuerpoBase64` (no los convierta a texto antes: un caso trae
  bytes que no son UTF-8 válido), las cabeceras y esas opciones. `ahora` cambia de un caso a otro.
- **Esperado**: con `valido: true`, `verificar` devuelve un evento igual a `evento`. Con `valido: false`, lanza
  `ErrorDeFirma` (`error`).
- En los casos válidos, `firmar(cuerpo, secreto, X-Enrolamiento-Fecha)` reproduce las mismas cabeceras (compare
  los nombres sin distinguir mayúsculas).

### `ambiente.json` y `parametros.json`

- **Entrada**: `operacion`, `params` y `ambienteDelCliente` (`null`: el cliente se crea sin `ambiente`). En
  `parametros.json` (formato 2), a veces `opcionesDelCliente` y `opcionesDeLlamada`, con `cabeceras`.
- **Qué hacer**: cree el cliente con ese `ambiente` (y esas `cabeceras`, si vienen) y un transporte simulado que
  responda `200` con `{}`; llame al método con `params` (y las `cabeceras` de la llamada, si vienen).
- **Esperado con `envia: true`**: hubo exactamente un pedido, con:
  - `metodoHttp`;
  - `ruta`, ya codificada;
  - `query`, como mapa de textos (el orden no importa);
  - `cuerpo`, el JSON enviado, o `null` si no hubo cuerpo;
  - `cabeceras`, si viene: las cabeceras `X-` del pedido, con el nombre en minúsculas. Si no viene, el pedido no
    lleva ninguna. Las demás cabeceras del pedido no se comparan, salvo el `User-Agent` (abajo);
  - `queryCodificada`, si viene (formato 2): la query tal como va en la URL, sin decodificar, de nombre a valor
    (`{"mensaje": "a+b%2B"}`); el orden no importa. Parta la query en `&` y cada par en el primer `=`;
  - `userAgentDelIntegrador`, si viene (formato 2): lo que va detrás del `User-Agent` del SDK. El `User-Agent` del
    pedido tiene que ser `enrolamiento-<lenguaje>/<VERSION>`, un espacio y ese texto; con `null`, exactamente
    `enrolamiento-<lenguaje>/<VERSION>`.
- **Esperado con `envia: false`**: no hubo ningún pedido y el SDK lanzó `error`.
- **`sugerencia`** viene en todo caso de clave desconocida (decisión 3):
  - un texto: el mensaje propone esa clave como la que se quiso escribir;
  - `null`: el mensaje no propone ninguna clave.
- **Mensajes**: en todo caso con error, el mensaje no contiene como palabra ningún valor de texto de `params` de 4
  caracteres o más (decisión 6), ni, desde `vectors-v4`, de las `cabeceras` de las opciones.

### `errores.json`

- **Entrada**: `operacion`, `params` y `respuesta` (`status`, `cabeceras`, y `cuerpo` o `cuerpoBase64`).
- **Qué hacer**: el transporte simulado devuelve esa respuesta; llame con `maxReintentos: 0`.
- **Esperado**:
  - `clase`: la clase del error;
  - `jerarquia`: sus clases de la propia a `EnrolamientoError`;
  - los campos `status`, `codigo`, `subcodigo`, `mensaje`, `reintentable`, `operacion` y `urlDeAyuda`.
- **El cuerpo del error no se compara**, en ningún caso: `esperado` no lo trae. Con bytes que no son UTF-8 válido, el
  cuerpo es el texto decodificado en todo SDK salvo PHP, que guarda los bytes tal como llegaron (regla U4 de la
  [decisión 5](GUIDELINES.md#unicode-mal-formado)). `mensaje`, `codigo` y `subcodigo` sí se comparan siempre, con
  sus U+FFFD.
- **Un 2xx también es un caso de error** si su cuerpo no es JSON: el SDK lanza un `ErrorDeApi` de la clase base, con
  ese `status` (decisión 5 de la guía, desde `vectors-v2`). El ejecutor no puede suponer que `status` no es 2xx.

### `reintentos.json`

- **Entrada**: `operacion`, `params`, `opcionesDelCliente` (si viene) y `respuestas`, la secuencia que devuelve el
  transporte simulado, una por intento. `{ "red": true }` es una falla de red, sin respuesta; las demás traen
  `status`, `cabeceras` (si vienen), y `cuerpo` o `cuerpoBase64`. La secuencia puede traer más respuestas que las que
  el SDK pide: las que sobran no se usan, y no es un error.
- **Esperado**:
  - `intentos`: cuántos pedidos hizo el SDK;
  - `lanza`: la clase del error final; si no viene, la llamada terminó bien;
  - `datos` (formato 2, solo en algunos casos que terminan bien): el valor que devolvió la llamada, comparado como
    JSON: el orden de las claves no importa. Si no viene, los datos no se comparan. Puede traer U+FFFD y U+FEFF
    escritos tal cual en el archivo;
  - `sinDatos` (formato 3): la llamada devolvió el «sin datos» del lenguaje (`undefined` en Node, `None` en Python,
    `null` en PHP y .NET), no un error, aunque la operación declare un tipo de respuesta.
- **Esperas**: no son parte de lo esperado. Corra estos casos con el reloj o la espera del SDK sustituidos, para que
  no esperen de verdad. El generador lo hace en Node con las esperas en 0 y el azar fijo.

### `utf8-corpus.json`

El corpus de la regla U1 de la [decisión 5](GUIDELINES.md#unicode-mal-formado): `{ "version": 1, "semilla",
"casos": [ { "id", "tipo", "bytesBase64", "esperado" } ] }`, con 5000 casos.

- **`bytesBase64`**: de 1 a 16 bytes al azar (`tipo` `aleatorio`), un JSON válido con secuencias inválidas dentro de
  sus textos (`json`), o un caso escrito a mano (`fijo`; el primero es la tabla 3-8 de Unicode).
- **`esperado`**: los code points del texto, como números (`65533` es U+FFFD). Nunca trae un surrogate.
- **Qué hacer**: decodifique los bytes con el decodificador del SDK (U1) y compare los code points del resultado.
  Solo U1: el BOM del comienzo se conserva (quitarlo es U2), y los bytes no se leen como JSON.
- **De dónde sale**: lo genera [`scripts/utf8_oracle.py`](scripts/utf8_oracle.py), con semilla fija y sin
  dependencias (Python 3.10 o posterior). El esperado lo dan una máquina de estados escrita desde la tabla 3-7 de
  Unicode y `bytes.decode('utf-8', 'replace')`, que tienen que coincidir. No usa el SDK de Node: la CI compara el
  corpus con `TextDecoder` aparte.

## Regenerar los vectores

Los vectores se generan; no se editan a mano. Con Node 22.12 o posterior:

```sh
npm ci --ignore-scripts
npm run generate    # escribe vectors/*.json con el SDK de node_modules
npm test            # comprueba que lo guardado es lo que genera el SDK, los esquemas, el corpus y las etiquetas
```

`npm test` corre además:

- la validación de cada archivo con su esquema de [`vectors/schema/`](vectors/schema/), con Ajv (fijado en
  `package.json`);
- el corpus de UTF-8 contra `TextDecoder` de Node;
- que todo caso de `vectors-v1`, `vectors-v2` y `vectors-v3` sigue idéntico, con el mismo nombre (lee las etiquetas
  con `git show`: el checkout necesita las etiquetas).

El corpus no lo escribe el SDK de Node, sino el oráculo, con Python 3.10 o posterior:

```sh
python3 scripts/utf8_oracle.py           # escribe vectors/utf8-corpus.json
python3 scripts/utf8_oracle.py --check   # falla si el guardado difiere
```

Para generarlos con un checkout del SDK de Node (con `dist/` compilado) en vez del paquete instalado:

```sh
ENROLAMIENTO_SDK=../enrolamiento-node npm run generate
```

La generación es determinista: fechas, secretos y relojes fijos, sin azar ni red. Si un cambio del SDK de Node
cambia un vector, el cambio va primero a [`GUIDELINES.md`](GUIDELINES.md) y sale con una etiqueta nueva (ver
[Versiones y etiquetas](#versiones-y-etiquetas)): los SDK suben de etiqueta cuando lo implementan. Un caso existente
nunca cambia lo que espera: una regla nueva llega con casos nuevos.

## El catálogo

`scripts/catalog.mjs` lee el contrato (`openapi.json`) y escribe `catalog.json`: lo que un generador de SDK necesita
saber de cada operación, de los enums y de los esquemas, en un JSON que no depende del lenguaje. Un SDK que no es el
de Node genera su código desde el catálogo, sin leer el contrato por su cuenta ni necesitar Node para usarse.

```sh
node scripts/catalog.mjs contract/openapi.json > contract/catalog.json
```

Como los vectores, se fija a una etiqueta de este repositorio (`catalog-v1.1`, …), nunca a `main`: el SDK corre el
script de esa etiqueta sobre su `contract/openapi.json`, commitea el `catalog.json` y su CI lo regenera y falla si hay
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
  "enums": [{"nombre": "EstadoCertificacion", "descripcion": "…", "tipo": "entero",
             "valores": [{"nombre": "Completada", "valor": 2, "descripcion": "…"}]}],
  "esquemas": {"Estadisticas": {"descripcion": "Estadisticas de las certificaciones.",
                                "propiedades": {"Total": {"tipo": {"t": "entero"}, "requerido": false, "descripcion": "…"}}}}
}
```

(El ejemplo está abreviado y sin ordenar las claves, para leerlo.)

- **`formato`**: la versión del formato del catálogo. Cambiar la forma del JSON sube `formato` y sale con una etiqueta
  nueva (`catalog-v2`, …); los SDK suben de etiqueta cuando lo implementan.
- **Claves desconocidas**: un generador ignora toda clave que no conoce, en cualquier objeto del catálogo. Una clave
  opcional nueva (como `tipo` en `enums`, desde `catalog-v1.1`) no sube `formato`: sale con una etiqueta `catalog-vN.M`.
  Un generador de `catalog-v1` lee igual el catálogo de `catalog-v1.1`.
- **`versionDelContrato`**: el `info.version` del contrato.
- **`operaciones`**: una por operación del contrato, ordenadas por `id`. Las que son alias (`x-alias-de`) no están.
  - `id`: el `operationId`.
  - `grupo`: `x-sdk-group` partido en sus puntos (`["certificaciones", "v1"]`). `nombre`: `x-sdk-name` tal cual
    (`anulacion_masiva.anular`); cada SDK le aplica su convención de nombres (decisión 1 de la guía). El catálogo
    falla si dos operaciones dan el mismo método, o un método se llama como un grupo del mismo nivel, en cualquier
    convención: compara los nombres partidos en `.`, `_` y cada paso de minúscula a mayúscula, sin distinguir
    mayúsculas (`detalle_folios` y `detalleFolios` chocan).
  - `resumen`: el `summary`, que documenta el método.
  - `metodo`: el método HTTP (`GET`, `POST`, `PUT` o `DELETE`). `ruta`: la plantilla del contrato, con sus
    `{parametro}`.
  - `enRuta`: los parámetros de ruta, en el orden de la plantilla. `enQuery`: los de query que ofrece el método,
    ordenados. `enCuerpo`: las propiedades del cuerpo, ordenadas. Lo que el llamador pasa por uno de esos nombres va
    a ese lugar.
  - `enCabecera`: del nombre del parámetro en el SDK (la cabecera sin `X-`, en camelCase: `consultarSii`) a la
    cabecera HTTP que se envía (`X-Consultar-Sii`).
  - `cuerpo`: `plano` si la operación recibe un cuerpo JSON, armado con las propiedades de `enCuerpo`; `ninguno` si
    no recibe cuerpo.
  - `idempotente`: `true` solo si el contrato marca la operación con `x-idempotente: true`; cualquier otro valor
    (`false`, `"desconocido"`, ninguno) es `false`. Lo usan las reglas 1 y 5 de la
    [decisión 4](GUIDELINES.md#4-reintentos-solo-según-el-contrato).
  - `ambiente`: dónde va `ambiente`: `query`, `ruta` o `no` (la operación no lo recibe).
  - `ambienteObligatorio`: es redundante. Vale siempre lo mismo que `ambiente != "no"`: toda operación que recibe
    `ambiente` lo exige, lo marque el contrato con `x-sdk-ambiente-obligatorio` o no, porque sin él la API opera en
    producción. Un SDK puede decidir con `ambiente` solo, como manda la
    [decisión 2](GUIDELINES.md#2-ambiente); el campo queda por compatibilidad con `catalog-v1`.
  - `reintentable`: las tres listas de `x-reintentable` tal cual, `automatico`, `manual` y `nunca`, vacías si el
    contrato no trae una. Cada entrada es un texto, y es una de dos cosas:
    - un status HTTP escrito como texto, tres dígitos (`"409"`, `"429"`): calza con una respuesta de ese status. En
      el contrato 1.19.0 solo aparecen en `automatico`;
    - un código de error (`"CAF_REQUEST_IN_PROGRESS"`): calza con el `codigo` del error.

    El `"409"` de `automatico` es el límite de pedidos, que no trae código: un 409 **con** código lo decide su
    código, no el status. Un código en `manual` o en `nunca` gana sobre su status en `automatico`. Cómo se usan las
    listas y en qué orden: [decisión 4](GUIDELINES.md#4-reintentos-solo-según-el-contrato).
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

    Un parámetro que el catálogo no podría expresar es un error, en vez de perderse:
    - uno en una cookie (`in: cookie`): ningún SDK lo envía;
    - uno descrito con `content` en vez de `schema`, o sin ninguno de los dos: el catálogo no sabe cómo serializarlo
      ni de qué tipo es;
    - uno de ruta, de query o de cabecera que es una lista o un objeto (también un `$ref` a un modelo o un mapa): el
      catálogo no da cómo serializarlo (`style`, `explode`). En el cuerpo sí puede serlo.
  - `respuesta`: el tipo del cuerpo JSON de la única respuesta 2xx que declara cuerpo, o `null` si ninguna lo
    declara (un SDK da entonces «sin datos»). Solo se leen los códigos 2xx exactos (`200`, `201`, …). Cuenta como
    JSON todo media type `application/json`, con parámetros o sin ellos (`application/json; charset=utf-8`), y todo
    `application/*+json` (`application/problem+json`), sin distinguir mayúsculas. Son errores, porque el catálogo
    perdería algo:
    - una 2xx que declara un cuerpo que no es JSON (`text/html`, `application/pdf`, …), sola o como alternativa a un
      JSON: un SDK trata todo 2xx que no es JSON como un error ([decisión 5](GUIDELINES.md#un-2xx-que-no-es-json)),
      así que nunca lo devolvería;
    - una 2xx con dos media types JSON, o más de una 2xx con cuerpo: el catálogo da un solo tipo de respuesta;
    - un rango `2XX` con cuerpo: el catálogo no sabe de qué código es. Sin cuerpo no cambia nada;
    - un `default` con cuerpo en una operación sin ningún código 2xx exacto: `default` sería la respuesta de éxito.
      Junto a un 2xx exacto, `default` se ignora: es la respuesta de error, y los SDK clasifican los errores por su
      status.
- **`enums`**: los esquemas con `x-enum-varnames`, ordenados por nombre. `descripcion` es la del esquema, o `null`.
  `tipo` es el tipo base de sus valores: `"entero"` si todos son enteros, `"texto"` si todos son textos (desde
  `catalog-v1.1`; en 1.19.0 todos son `"entero"`). `valores` va en el orden del contrato, con el nombre de
  `x-enum-varnames`, el valor de `enum` y la descripción de `x-enum-descriptions`, o `null`. Son errores un enum sin
  valores (`enum: []`), uno que mezcla enteros y textos (un enum tiene un solo tipo base) y uno cuyo `type`
  contradice sus valores: con textos, `type` tiene que ser `string`; con enteros, `integer` o `number`; sin `type`,
  decide `tipo`. Un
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
pero cumple las mismas reglas: tiene que ser `"type": "object"` bajo `application/json`; si es un `$ref`, a un
modelo, que cumple las reglas de los modelos; si está en línea, las de un objeto en línea (las claves junto a una
combinación, `enum`, `const` y `additionalProperties`), y ninguna de sus propiedades se llama como un parámetro de
ruta o de query. Sus propiedades son tipos como los demás.

Además, el cuerpo no puede perder nada en silencio. Son errores:

- un cuerpo que admite `null` (`nullable: true`, o `"null"` en `type`): el SDK siempre manda un objeto;
- un cuerpo que es un mapa (`additionalProperties` sin `properties`) o que solo trae `propertyNames`: el SDK solo
  manda al cuerpo propiedades con nombre, y `enCuerpo` quedaría vacío;
- `propertyNames` junto a `properties`, en el cuerpo o en cualquier objeto: el tipo `objeto` del catálogo no limita
  los nombres de sus claves. Un modelo que solo trae `propertyNames` también es un error: saldría como un modelo
  vacío.

Una entrada de [`scripts/catalog-overrides.mjs`](scripts/catalog-overrides.mjs) dispensa, en el cuerpo de su
operación, solo estas reglas de `catalog-v1`:

- que su `$ref` se pueda resolver, sin claves al lado que el catálogo ignoraría;
- que venga bajo `application/json`;
- que sea `"type": "object"`;
- en un cuerpo en línea, las de un objeto en línea: nada junto a una combinación (`allOf`, `anyOf`, `oneOf`), ni
  `const`, ni `enum`, ni `properties` junto a claves adicionales;
- que ninguna de sus propiedades se llame como un parámetro de ruta o de query.

Todo lo demás se revisa siempre, con override o sin él. Las reglas de «el cuerpo no puede perder nada en silencio»,
nuevas en `catalog-v1.1`, porque ningún campo de una entrada reemplaza el cuerpo. Las de los modelos, porque un cuerpo
que es un `$ref` a un modelo lo revisa `esquemas` como a cualquier modelo. Y la regla que prohíbe una propiedad del
cuerpo que se llama como `ambiente` sin distinguir mayúsculas (`Ambiente`), que haría pasar una errata de `ambiente`
por el cuerpo.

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

## Versiones y etiquetas

Los vectores y el catálogo se versionan por separado, cada uno con sus etiquetas. Un SDK fija la de cada pieza que
usa, nunca `main`:

| Etiqueta | Cuándo sale |
|---|---|
| `catalog-vN.M` | Errores nuevos o claves opcionales nuevas, sin cambiar la forma: un generador de `catalog-vN` la lee igual. |
| `catalog-vN+1` | Con un `formato` nuevo. |
| `vectors-vN.M` | Casos nuevos que todo SDK que pasa `vectors-vN` ya pasa. |
| `vectors-vN+1` | Casos que un SDK de `vectors-vN` no pasaría: una regla nueva o distinta de la guía. |

Las etiquetas no se mueven ni se borran, ni siquiera para «arreglarlas»: un SDK que ayer pasaba en verde contra una
etiqueta sigue pasando mañana. Un arreglo sale con una etiqueta nueva, y cada SDK sube su pin cuando lo adopta.

- **Quién las crea:** `enrolabot`, a mano, con `git tag -a` y un mensaje que dice qué agrega la etiqueta. No hay
  workflow que las cree: no publican ningún paquete. `catalog-v1` y `vectors-v1` son livianas, de antes de esta regla.
- **Qué lo impide:** un ruleset del repositorio sobre todas las etiquetas bloquea moverlas (`update`) y borrarlas
  (`deletion`), sin ninguna excepción, ni para los admins: saltárselo exige editar el ruleset a propósito. Otro
  ruleset deja crear etiquetas solo a los admins de la organización.

Las publicadas:

| Etiqueta | Qué trae |
|---|---|
| `vectors-v1` | Los primeros vectores, generados con el SDK de Node 0.5.0. |
| `catalog-v1` | El catálogo con `formato` 1. |
| `vectors-v2` | Generados con Node 0.7.0. Agrega los casos de la [decisión 5](GUIDELINES.md#5-errores): un 2xx que no es JSON es un error y nunca se reintenta, y el HTML nunca queda en `mensaje`. Ningún caso de `vectors-v1` cambia. |
| `catalog-v1.1` | `tipo` en cada enum, y errores para lo que el catálogo perdería en silencio. Con el contrato 1.19.0, el catálogo es el de `catalog-v1` más `tipo`. |
| `vectors-v4` | Generados con Node 0.9.0. Fija las seis conductas en que los SDK publicados diferían: en los webhooks, la firma sobre los bytes crudos con BOM, lo mal formado rechazado (U1 y U3 no se aplican) y la fecha del calendario ([decisión 7](GUIDELINES.md#7-webhooks)); el `User-Agent` del integrador detrás del del SDK ([decisión 11](GUIDELINES.md#11-versión-del-contrato)); la query y la ruta comparadas codificadas, y `null` como ausente en la query y en las cabeceras ([decisión 3](GUIDELINES.md#ausente-y-nulo)); los nombres de los vectores, que traduce cada ejecutor ([decisión 12](GUIDELINES.md#12-conformidad)); y «sin datos» en toda operación ([decisión 5](GUIDELINES.md#un-2xx-que-no-es-json)). Trae el formato 2 de `parametros.json` y el 3 de `reintentos.json`. Ningún caso de `vectors-v3` cambia. |
| `vectors-v3` | Generados con Node 0.8.0. Agrega las reglas U1 a U5 de [«Unicode mal formado»](GUIDELINES.md#unicode-mal-formado): un U+FFFD por subparte maximal de UTF-8 inválido, un surrogate escapado sin pareja leído como U+FFFD, `NaN` que no es JSON y la clave repetida en la que gana la última. Trae el formato 2 de `errores.json` y `reintentos.json` (`cuerpoBase64`, `datos`), los esquemas de `vectors/schema/` y el corpus `vectors/utf8-corpus.json`. Ningún caso de `vectors-v2` cambia. |

## Compatibilidad

Qué etiquetas pasa cada SDK publicado, en su CI. Se actualiza con cada publicación de un SDK.

| SDK | Versión | Vectores | Catálogo |
|---|---|---|---|
| Node | 0.6.1 | `vectors-v1` | — |
| Node | 0.7.0 | `vectors-v2` | — |
| Node | 0.8.0 | `vectors-v3` | — |
| Node | 0.9.0 | `vectors-v4` | — |
| Node | 0.10.0 | `vectors-v4` | — |
| Node | 0.11.0 | `vectors-v4` | — |
| Node | 0.11.1 | `vectors-v4` | — |
| .NET | 0.1.0 | `vectors-v1` | — |
| .NET | 0.1.1 | `vectors-v2` | — |
| .NET | 0.2.0 | `vectors-v3` | — |
| .NET | 0.3.0 | `vectors-v4` | — |
| .NET | 0.4.0 | `vectors-v4` | — |
| .NET | 0.5.0 | `vectors-v4` | — |
| .NET | 0.5.1 | `vectors-v4` | — |
| PHP | 0.1.0 | `vectors-v1` | `catalog-v1` |
| PHP | 0.1.1 | `vectors-v2` | `catalog-v1.1` |
| PHP | 0.1.2 | `vectors-v2` | `catalog-v1.1` |
| PHP | 0.2.0 | `vectors-v3` | `catalog-v1.1` |
| PHP | 0.3.0 | `vectors-v4` | `catalog-v1.1` |
| PHP | 0.4.0 | `vectors-v4` | `catalog-v1.1` |
| PHP | 0.5.0 | `vectors-v4` | `catalog-v1.1` |
| PHP | 0.5.1 | `vectors-v4` | `catalog-v1.1` |
| Python | 0.1.0 | `vectors-v4` | `catalog-v1.1` |
| Python | 0.2.0 | `vectors-v4` | `catalog-v1.1` |
| Python | 0.3.0 | `vectors-v4` | `catalog-v1.1` |
| Python | 0.3.1 | `vectors-v4` | `catalog-v1.1` |

El SDK de Node es la referencia: genera los vectores, y no usa el catálogo. .NET genera su código desde el contrato.
PHP y Python generan el suyo desde el catálogo.

## Licencia

[MIT](LICENSE).
