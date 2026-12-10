# Guía de diseño de los SDK de Enrolamiento

Las decisiones que comparten todos los SDK oficiales de la API de Enrolamiento. El SDK de Node
([`enrolamiento`](https://www.npmjs.com/package/enrolamiento)) es la referencia: esta guía describe lo que él hace, y
los vectores de [`vectors/`](vectors/) lo fijan caso por caso. Cada SDK nuevo (PHP, .NET, Python) cumple las doce
decisiones y las cita por su número en su propia documentación de mantenimiento.

Si un SDK necesita apartarse de una decisión, la decisión se cambia aquí primero, para todos, y se regeneran los
vectores. Un SDK no se aparta por su cuenta.

## 1. Nombres

- **Los parámetros y las propiedades conservan el nombre del contrato**: `Data`, `Contrasenna`,
  `referencia_externa`, `tipoDocumento`, también cuando el nombre tiene una errata (`Estapa` en la query de
  `certificaciones_v1_buscar`). Es la decisión de Node: no traducir evita dos documentaciones, la de la API y la del
  SDK. Los parámetros de ruta, de query y del cuerpo van juntos en un solo objeto (o el equivalente del lenguaje).
- **Un parámetro que va en una cabecera** se nombra por la cabecera, sin la `X-` inicial y en la convención de
  nombres de variables del lenguaje: `X-Consultar-Sii` es `consultarSii` en Node y PHP (la clave de `enCabecera` del
  [catálogo](README.md#el-catálogo)), `consultar_sii` en Python y `ConsultarSii` en las clases de parámetros de .NET.
- **Los grupos y los métodos salen de `x-sdk-group` y `x-sdk-name`** del contrato, en la convención del lenguaje.
  Un punto en `x-sdk-group` es un subgrupo (`certificaciones.v1`); un punto o un guion bajo en `x-sdk-name` se
  junta en un solo nombre (`anulacion_masiva.anular` es `anulacionMasivaAnular` en Node).

  | Operación | Node | PHP | .NET | Python |
  |---|---|---|---|---|
  | `caf_v1_descargar` | `cliente.caf.descargar()` | `$cliente->caf->descargar()` | `cliente.Caf.DescargarAsync()` | `cliente.caf.descargar()` |
  | `caf_v1_anulacion_masiva_anular` | `cliente.caf.anulacionMasivaAnular()` | `$cliente->caf->anulacionMasivaAnular()` | `cliente.Caf.AnulacionMasivaAnularAsync()` | `cliente.caf.anulacion_masiva_anular()` |
  | `certificaciones_v1_consultar` | `cliente.certificaciones.v1.consultar()` | `$cliente->certificaciones->v1->consultar()` | `cliente.Certificaciones.V1.ConsultarAsync()` | `cliente.certificaciones.v1.consultar()` |

- **Las opciones del cliente se llaman como en Node**, en la convención del lenguaje: `usuario`, `apikey`,
  `ambiente`, `urlBase`, `timeoutMs`, `maxReintentos`, `esperaMaximaMs`, `cabeceras`. Las de cada llamada:
  `timeoutMs`, `maxReintentos`, `cabeceras` y la cancelación del lenguaje (`signal` en Node).
- Revisar esta regla es la épica E1 (SDK 1.0), para todos los SDK a la vez.

## 2. `ambiente`

- **Obligatorio en toda operación que lo recibe.** Sin `ambiente` la API opera en producción, así que el SDK no
  envía el pedido sin él. Lo exige en toda operación con un parámetro `ambiente`, la marque el contrato con
  `x-sdk-ambiente-obligatorio` o no.
- **Solo acepta los números 0 (homologación) y 1 (producción).** Un texto (`"0"`, `"prod"`), un booleano u otro
  número es un error de configuración, venga de la llamada o del cliente.
- **Toma el de la llamada o, si falta, el del cliente.** El de la llamada gana.
- **Sin él, `ErrorDeConfiguracion`**, sin enviar el pedido. El mensaje dice dónde definirlo.
- Va donde el contrato lo pide: en la query (`?ambiente=0`) o como último segmento de la ruta
  (`empresas_v1_permisos`).
- Una operación que no recibe `ambiente` ignora el del cliente y rechaza el de la llamada como clave desconocida
  (decisión 3).

Vectores: [`vectors/ambiente.json`](vectors/ambiente.json).

## 3. Claves desconocidas

- Una clave de los parámetros que la operación no recibe es un **`ErrorDeConfiguracion`, sin enviar el pedido**.
  Una errata (`Ambiente`, `ambiete`) no puede perderse ni ir al cuerpo: sin `ambiente` la API opera en producción.
- **Los nombres distinguen mayúsculas y minúsculas.**
- **El error sugiere la clave conocida más parecida**, si la hay: la que difiere solo en mayúsculas o, si ninguna,
  la que está a **una edición** (un carácter de más, de menos o cambiado). Dos ediciones, también una
  transposición (`ambeinte`), no dan sugerencia. Entre varias candidatas gana la primera en orden ordinal (por código de carácter: las mayúsculas antes que las
  minúsculas).
- El mensaje nombra todas las claves desconocidas, sin caracteres de control y cortadas a 40 caracteres; nunca
  sus valores.
- Una clave sin valor (`undefined` en Node) se ignora. Un parámetro de ruta que falta, vacío, `.` o `..` también es
  `ErrorDeConfiguracion`.

### Ausente y nulo

Un lenguaje que no distingue «sin valor» de «nulo» (Python tiene solo `None`) tiene que dar lo mismo que Node, que sí
los distingue. Por eso `null` (`None` en Python) vale lo mismo que un parámetro ausente donde un parámetro ausente
tiene sentido:

- **En la query y en una cabecera, `null` es un parámetro ausente**: no se envía. Tampoco el valor `null` de una de
  las `cabeceras` de las opciones, que deja la del cliente si la llamada la anula.
- **En `ambiente`, `null` es un ambiente ausente**, en la llamada y en el cliente: se toma el otro y, si tampoco hay,
  falta ([decisión 2](#2-ambiente)). Nunca es «un valor inválido» ni deja salir el pedido sin ambiente.
- **En el cuerpo, `null` es el `null` de JSON**: la propiedad va, con ese valor.
- **En la ruta, `null` es un parámetro que falta**: `ErrorDeConfiguracion`.
- **Una clave desconocida con `null` sigue siendo desconocida**: `ErrorDeConfiguracion`, con su sugerencia. `null`
  no la vuelve ausente; solo `undefined` en Node, que Python no tiene.

### Cómo se escriben en la URL

- **Un booleano es `true` o `false`**, en minúsculas (no `True`). **Un número entero, sin parte decimal ni exponente**
  (`100`, no `100.0` ni `1e2`). Es lo que da `String()` en Node.
- **La ruta se codifica como `encodeURIComponent`**: quedan sin codificar las letras y los dígitos ASCII y
  `-_.!~*'()`; todo otro carácter va como los `%XX` de sus bytes UTF-8, con el hexadecimal en mayúsculas.
  `a b+ñ` es `a%20b%2B%C3%B1`.
- **La query se codifica como `URLSearchParams` de Node** (`application/x-www-form-urlencoded`): quedan sin codificar
  las letras y los dígitos ASCII y `*-._`; el espacio va como `+`; todo otro carácter, como los `%XX` de sus bytes
  UTF-8, en mayúsculas. `~` es `%7E` y `'` es `%27`. Un texto vacío va con el signo igual (`mensaje=`).
- El orden de los parámetros de la query no importa.

Los dos codificadores de la biblioteca estándar de casi todo lenguaje difieren en algo de esto (`~`, `*`, `!'()`, el
espacio): un SDK que no es el de Node escribe el suyo. Los vectores comparan la query y la ruta codificadas, desde
`vectors-v4` (`queryCodificada`).

Vectores: [`vectors/parametros.json`](vectors/parametros.json) y, para `ambiente` nulo,
[`vectors/ambiente.json`](vectors/ambiente.json).

## 4. Reintentos solo según el contrato

Cada operación trae en el contrato `x-idempotente` y `x-reintentable` (códigos `automatico`, `manual` y `nunca`).
Ante un intento fallido, **la primera regla que calza decide**:

1. **Sin respuesta** (falla de red o vence `timeoutMs`) **o HTTP 504 sin `X-Codigo-Error`**: se reintenta solo si la
   operación tiene `x-idempotente: true`. Cualquier otro valor (`false`, `"desconocido"`) es no: el primer intento
   pudo ejecutarse.
2. **HTTP 409 sin `X-Codigo-Error`** (el límite de pedidos): el pedido no se ejecutó, así que se puede repetir en
   cualquier operación, tras 60 s más hasta 10 s al azar. Esa espera supera `esperaMaximaMs` por omisión: **por
   omisión no se reintenta**. Con `esperaMaximaMs: 70000` sí.
3. **Un código en `manual` o en `nunca`**: no se reintenta.
4. **Un código en `automatico`, o el status en `automatico`** (por ejemplo `"429"`): se reintenta, **respetando
   `Retry-After`** (segundos enteros). El `"409"` de `automatico` es el límite de pedidos: un 409 con código lo
   decide su código.
5. **Un código que la operación no lista**: se reintenta solo si la respuesta trae `X-Reintentable: si` y la
   operación es idempotente.
6. Lo que no calzó en las reglas anteriores (un error sin código cuyo status la operación no lista, un 401, un
   error del framework) no se reintenta. Un 429 sin código sí se reintenta por la regla 4 si la operación lista
   `"429"`, aunque no sea idempotente (`caf_v1_descargar`): el pedido no se ejecutó.

Sobre esas reglas:

- **Límites.** No hay reintento si ya se hicieron `maxReintentos`, ni si la espera pedida supera `esperaMaximaMs`.
- **Espera sin `Retry-After`**: `500 · 2^(intento − 1)` ms, con tope de 8000 ms, por un factor al azar entre 0,75 y
  1,25.
- **Por omisión**: `maxReintentos` 2 (de 0 a 10, en el cliente o en la llamada), `esperaMaximaMs` 30000 (solo en el
  cliente) y `timeoutMs` 65000 por intento (en el cliente o en la llamada).
- **Lo que cancela quien llama** no se reintenta nunca.
- **`x-irreversible` no interviene**: decide `x-idempotente`. Una operación irreversible que no es idempotente
  (`caf_v1_anulacion_masiva_anular`) nunca se repite tras una falla de red o un 504. Pero `caf_v1_anular` es
  irreversible **e** idempotente en el contrato, y el SDK de Node la repite tras una falla de red; un 409 sin código
  también se repite en cualquier operación si `esperaMaximaMs` lo permite. Los vectores fijan ese comportamiento.
- **`caf_v1_descargar` no se repite** tras una falla de red, un `timeoutMs` vencido o un 504 sin código: el primer
  intento pudo timbrar folios. Sí se repite un `429` (`CAF_REQUEST_IN_PROGRESS`): ese pedido no se ejecutó.

Vectores: [`vectors/reintentos.json`](vectors/reintentos.json).

## 5. Errores

Misma jerarquía y mismos nombres en todos los lenguajes, sin sufijos (`ErrorDeNegocio`, no
`ErrorDeNegocioException`). Todo lo que lanza el SDK hereda de `EnrolamientoError`, también ante un argumento con
otra forma.

| Clase | Hereda de | Cuándo |
|---|---|---|
| `EnrolamientoError` | — (la raíz) | |
| `ErrorDeConfiguracion` | `EnrolamientoError` | El SDK no pudo armar el pedido y no llamó a la API: faltan credenciales o un parámetro, falta `ambiente` o no es 0 ni 1, una clave desconocida, una opción fuera de rango. También si falta el secreto de los webhooks. |
| `ErrorDeConexion` | `EnrolamientoError` | No llegó respuesta: falló la red, venció `timeoutMs` (`tiempoAgotado` verdadero) o se canceló (`tiempoAgotado` falso). Trae `operacion`. |
| `ErrorDeFirma` | `EnrolamientoError` | Un webhook no pasó la verificación. |
| `ErrorDeApi` | `EnrolamientoError` | La API respondió con un status que no es 2xx. La clase base, sin subclase, es además un 2xx cuyo cuerpo no es JSON ([abajo](#un-2xx-que-no-es-json)). |
| `ErrorDeNegocio` | `ErrorDeApi` | Un rechazo de negocio, con código o sin él; también lo que no calza en las otras familias. |
| `ErrorDeAutenticacion` | `ErrorDeApi` | HTTP 401. |
| `ErrorDeLimite` | `ErrorDeApi` | HTTP 409 sin `X-Codigo-Error`. Trae `reintentarEnMs` (60000). |
| `ErrorDeTiempoAgotado` | `ErrorDeApi` | HTTP 504 sin `X-Codigo-Error`. El pedido puede seguir en curso. |
| `ErrorDeFramework` | `ErrorDeApi` | Cuerpo JSON con `Message` de texto. |

Los campos de `ErrorDeApi` son `status`, `codigo`, `subcodigo`, `mensaje`, `reintentable`, `operacion` y
`urlDeAyuda`; Node agrega `cabeceras` y `cuerpo` (la respuesta completa), y cada SDK hace lo mismo con los tipos de
su lenguaje.

- `codigo`: la cabecera `X-Codigo-Error` o, sin ella, lo que abre el cuerpo `CODIGO:…`. `null` si no hay.
- `subcodigo`: el segundo segmento de `CODIGO:SUBCODIGO:mensaje`. `null` si no hay.
- `mensaje`: el texto para una persona; nunca vacío (si la API no lo da, uno por omisión) y nunca HTML
  ([abajo](#html)). Se decide por `codigo`, nunca por el mensaje.
- `reintentable`: la cabecera `X-Reintentable` (`si`, `no` o `desconocido`, sin importar mayúsculas ni espacios);
  `null` si no vino o trae otro valor.
- `operacion`: el `operationId`.
- `urlDeAyuda`: `https://developers.enrolamiento.cl/docs/errores-y-reintentos/#error-<codigo codificado>`, o la
  guía sin ancla si no hay código.

La clasificación sigue este orden: 409 sin código, 401, 504 sin código, código en cabecera, JSON con `Message`,
`CODIGO:` al comienzo del cuerpo, y el resto como `ErrorDeNegocio` sin código. La regla del 2xx que no es JSON va
antes de clasificar, porque un 2xx no es una respuesta de error.

### Un 2xx que no es JSON

El cuerpo de un 2xx tiene que ser JSON. La página HTML del SII o de un intermediario puede llegar con status 200, y un
SDK que la devuelve como éxito le entrega a quien integra basura donde esperaba, por ejemplo, un CAF.

- **Qué se ignora al leer el cuerpo:** un BOM (U+FEFF) al comienzo, uno solo, y el blanco de JSON: el espacio,
  `\t`, `\n` y `\r`. Nada más: U+00A0, NUL y U+2003, por ejemplo, no son blanco en esta regla.
- **Un 2xx cuyo cuerpo queda vacío sin esas dos cosas es «sin datos»**, no un error: `undefined` en Node, `null` en
  PHP, `None` en Python, o lo que use el lenguaje. También un cuerpo con solo un BOM. Vale **en toda operación,
  también en la que declara un tipo de respuesta**: un método tipado devuelve el «sin datos» de su tipo (`null` en
  .NET), no lanza. En Python y en PHP, «sin datos» y el JSON `null` dan lo mismo; en Node no.
- **Si no, el cuerpo sin ese BOM tiene que ser exactamente un valor JSON completo**, con blanco de JSON opcional
  alrededor, como ya lo permite la gramática de JSON. Si no lo es, es un `ErrorDeApi` de la clase base, no de una
  subclase:
  - `status`: el 2xx recibido;
  - `codigo`, `subcodigo` y `reintentable`: `null`;
  - `mensaje`: el texto fijo «2xx no JSON» ([abajo](#los-textos-fijos));
  - el cuerpo completo, sin recortar, se conserva en el error, como en todo `ErrorDeApi`.

  U+00A0 seguido de `{}` es entonces un 2xx que no es JSON: es lo que hace cualquier parser de JSON.
- **El cuerpo se decodifica con U1 y se lee en el orden de U2** ([abajo](#unicode-mal-formado)): siempre como UTF-8,
  con un U+FFFD por cada subparte maximal inválida; después se quita un solo BOM inicial, y recién entonces se decide
  entre «sin datos», JSON y «2xx no JSON». Un documento de hasta 64 niveles de anidación se lee en todo SDK; uno más
  profundo queda fuera del contrato.
- **Un valor JSON escalar es éxito**, no error: `"texto"`, `true`, `42` y `null` son valores JSON completos. Hay
  operaciones que responden un texto, un booleano o un entero.
- **Nunca se reintenta**, en ninguna operación, diga lo que diga la
  [decisión 4](#4-reintentos-solo-según-el-contrato): el status fue de éxito y la operación pudo realizarse.
  `caf_v1_descargar` pudo timbrar folios. El SDK envía un solo pedido y lanza el error.

### Unicode mal formado

Una respuesta puede traer bytes que no son UTF-8, o un escape `\uD800`–`\uDFFF` sin pareja. Todo SDK los lee igual, y
ninguno deja bytes inválidos en `mensaje`. Son cinco reglas.

- **U1. Decodificación.** El cuerpo se lee como UTF-8 una sola vez, al llegar, sea un 2xx o un error. Cada subparte
  maximal inválida se lee como un U+FFFD (Unicode, capítulo 3, «U+FFFD Substitution of Maximal Subparts», tabla 3-7).
  Es lo que hacen `TextDecoder`, el `UTF8Encoding` de .NET (Core) y `bytes.decode('utf-8', 'replace')` de Python.
  Donde la plataforma no lo garantiza, el SDK trae su propio decodificador: PHP, y .NET para `netstandard2.0` sobre
  .NET Framework. El `charset` del `Content-Type` se ignora: siempre UTF-8.

  | Bytes | Texto |
  |---|---|
  | `61 F1 80 80 E1 80 C2 62 80 63 80 BF 64` (la tabla 3-8 de Unicode) | `a`, tres U+FFFD, `b`, uno, `c`, dos, `d` |
  | `E2 82` (un `€` cortado) | un solo U+FFFD |
  | `C0 AF` (una `/` sobrelarga) | dos U+FFFD |
  | `ED A0 80` (un surrogate codificado) | tres U+FFFD |
  | `E9`, con `charset=iso-8859-1` | un U+FFFD, no `é` |

- **U2. El orden en un 2xx.**
  1. Decodificar (U1).
  2. Quitar un solo U+FEFF inicial.
  3. Si queda vacío o con solo blanco de JSON, es «sin datos».
  4. Si no, leer el JSON (U3 y U5). Si no es un valor JSON completo, es «2xx no JSON».

  Un BOM cortado (`EF BB`) es un U+FFFD, así que `EF BB 7B 7D` no es JSON. Dos BOM tampoco: el segundo queda, y
  U+FEFF no es blanco de JSON. Un byte inválido dentro de un texto del JSON es un U+FFFD en ese texto, y la respuesta
  es éxito; fuera de un texto, el cuerpo no es JSON.

- **U3. Surrogates escapados.** En un texto o una clave del JSON, cada `\uD800`–`\uDFFF` sin pareja se lee como un
  U+FFFD. Un par alto y bajo (`\uD83D\uDE00`) es su carácter. `"\\ud800"` (la barra escapada) es el texto literal
  `\ud800` y no cambia. Vale en el JSON de un 2xx y en la lectura del `Message` del framework. Nunca convierte un
  éxito en error ni cambia la familia del error. Sus vectores se fijan en `vectors-v3`, generados con el SDK de Node
  que la cumple.

- **U4. Clasificación.** La clasificación y la detección de HTML trabajan sobre el texto de U1: `mensaje`, `codigo`,
  `subcodigo` y `Message` nunca traen bytes inválidos. `A0 <head>` (un `A0` suelto) es U+FFFD seguido de `<head>`, y
  no es HTML: U+FFFD no es blanco. Con `C2 A0` (U+00A0, que sí es blanco) es HTML. `A0 <html>` también lo es, por la
  condición 2 ([abajo](#html)). El cuerpo del error es el texto de U1, salvo en PHP: ahí guarda los bytes tal como
  llegaron, porque un texto de PHP son bytes. Por eso los vectores no comparan el cuerpo del error.

- **U5. Lo que no es JSON en ningún SDK.** `NaN`, `Infinity` y `-Infinity`, solos o dentro de un valor, aunque el
  parser del lenguaje los acepte. Con una clave repetida gana la última, entera: `{"a":{"b":1},"a":{"c":2}}` es
  `{"a":{"c":2}}`. Python decodifica con U1 antes de `json.loads`: nunca le pasa bytes, porque `json.loads` detecta
  UTF-16 por su cuenta. Y rechaza las constantes con `parse_constant`.

#### Divergencias resueltas

Lo que hacían distinto los SDK publicados antes de estas reglas (Node 0.7.0, .NET 0.1.1 y PHP 0.1.1), y lo que vale
ahora:

| Caso | Antes | Ahora |
|---|---|---|
| Un `\uD800` suelto en un 2xx | Node: éxito, con el surrogate crudo. .NET: `ErrorDeApi` con un texto propio, o éxito si la clave no se lee. PHP: «2xx no JSON». | Éxito, con un U+FFFD (U3). |
| UTF-8 inválido | Node y .NET (Core): un U+FFFD por subparte maximal. PHP: uno por byte. | Uno por subparte maximal (U1). |
| Bytes inválidos en un error | PHP: los bytes crudos en `mensaje`, y un U+FFFD por byte en el `Message` del framework. | Ni `mensaje` ni `Message` traen bytes inválidos (U4), y van con un U+FFFD por subparte maximal (U1). |
| `NaN`, `Infinity` | Sin regla escrita. `json.loads` de Python los acepta. | No son JSON: «2xx no JSON» (U5). |
| Clave repetida | Sin regla escrita: decidía el parser de cada lenguaje. | Gana la última (U5). |

### HTML

`mensaje` es para una persona y nunca trae HTML: la página de un firewall o de un proxy no se lee, y puede nombrar
hosts internos. Si el texto que iba a quedar en `mensaje` es HTML o XML, en su lugar va un texto fijo, y el HTML sigue
entero en el cuerpo del error.

Un texto es HTML o XML si cumple una de dos condiciones:

1. **Al comienzo:** tras blanco opcional, empieza con `<!doctype`, `<?xml` o una etiqueta `html`, `head` o `body`.
2. **En cualquier parte:** tiene una etiqueta `html` o `body`.

La detección es la misma en todos los lenguajes, carácter por carácter:

- **Una etiqueta** es `<` seguido de su nombre y, justo después, uno de estos: un espacio ASCII (espacio, `\t`, `\n`,
  `\v`, `\f` o `\r`), `>`, `/` o el fin del texto. `<header>` y `<bodyguard>` no cuentan; `<body/>`,
  `<html lang="es">` y un `<html` cortado al final del texto sí. Un espacio que no es ASCII después del nombre no
  cierra la etiqueta.
- **Las mayúsculas no importan, solo en ASCII**: `<HTML>`, `<!DOCTYPE` y `<?XML` cuentan.
- **Blanco**, en la detección y en la clasificación, es el espacio, `\t`, `\n`, `\r`, `\v` (U+000B), `\f`
  (U+000C), NUL (U+0000), el espacio duro (U+00A0) y el BOM (U+FEFF), y ningún otro carácter. Es más amplio que el
  blanco de JSON de [«Un 2xx que no es JSON»](#un-2xx-que-no-es-json). Vale en la detección y en todo recorte que hace la
  clasificación de errores: la cabecera `X-Codigo-Error`, la cabecera `X-Reintentable`, el cuerpo y la revisión de
  un mensaje vacío. Se recorta con este conjunto, nunca con el `trim` del lenguaje: el `trim()` de JavaScript quita
  U+2003, y este conjunto no. U+2003 no es blanco: tras un U+2003 la condición 1 no se cumple y decide la 2. Con
  U+2003 delante, `<html>` es HTML y `<head><title>x</title></head>` no lo es.
- **Se revisa el mismo texto que quedaría en `mensaje` en esa rama**, como hoy en PHP: en el 409, el cuerpo recortado
  (sin el blanco de arriba, ni al comienzo ni al final); en el 401, el `Message` del framework si lo hay o, si no,
  el cuerpo recortado; en `ErrorDeFramework`, el `Message`; con código, el mensaje tras `CODIGO:` y, si lo hay,
  `SUBCODIGO:`, o el cuerpo entero si no empieza con el código; y en el resto, el cuerpo tal como llega.

Qué queda en `mensaje` cuando el texto es HTML:

| Caso | `mensaje` |
|---|---|
| 409 sin código | `Se excedió el número de pedidos permitido.`, el texto por omisión de siempre. |
| 401 | `La API rechazó las credenciales.`, si el `Message` o el texto es HTML. |
| 504 sin código | Su texto fijo de siempre, sin cambios. |
| Con código, en la cabecera o como `CODIGO:` en el cuerpo | El texto fijo «HTML con mensaje». |
| JSON con `Message` (`ErrorDeFramework`) | El texto fijo «HTML con mensaje». |
| El resto (`ErrorDeNegocio` sin código) | El texto fijo «HTML de intermediario». |

Un mensaje vacío, o con solo blanco, sigue dando el texto por omisión de su familia.

### Los textos fijos

Son **exactos**, sin comillas y con su puntuación, e iguales en todos los lenguajes: los vectores comparan el texto
completo. Ninguno nombra un campo del error, porque el nombre cambia con el lenguaje (`cuerpo` en Node y PHP, `Cuerpo`
en .NET).

- **«HTML con mensaje»**, para un HTML que escribió la API (con código, o en el `Message` del framework):

  ```text
  El mensaje del error viene en HTML y no se muestra aquí; la respuesta completa está en el error.
  ```

- **«HTML de intermediario»**, para un HTML sin código, que no escribió la API:

  ```text
  La API respondió con una página HTML y no con un error de la API; puede venir de un intermediario, como un firewall o un proxy.
  ```

- **«2xx no JSON»**, para un 2xx cuyo cuerpo no es JSON:

  ```text
  La API respondió con éxito (status 2xx), pero con un cuerpo que no es JSON. La operación pudo realizarse: verifique su resultado antes de repetirla, porque repetirla podría hacerla dos veces (por ejemplo, timbrar folios otra vez). El SDK no la reintenta. La respuesta completa está en el error.
  ```

Vectores: [`vectors/errores.json`](vectors/errores.json) y, para los 2xx que son éxito,
[`vectors/reintentos.json`](vectors/reintentos.json). Los casos del 2xx que no es JSON y del HTML están desde la
etiqueta `vectors-v2`; `vectors-v1` no los tiene. Los de Unicode mal formado llegan con `vectors-v3`, junto al corpus
de U1, [`vectors/utf8-corpus.json`](vectors/utf8-corpus.json).

## 6. Mensajes

- **Ningún mensaje repite el valor de un parámetro de texto ni una credencial.** De un texto se dice solo su largo
  (`string de 4 caracteres`); de un número, su valor; las claves sí se nombran.
- Lo que falla antes de la red sin ser del SDK (un valor que no se deja convertir) se lanza como
  `ErrorDeConfiguracion` con un mensaje fijo: el error original podría traer el valor.
- Una `urlBase` inválida se rechaza sin copiarla: podría traer credenciales.
- Los mensajes van en español, con trato de «usted», y dicen qué hacer.

Los vectores lo comprueban: en todo caso con error de `ambiente.json` y `parametros.json`, el mensaje no contiene
ningún valor de texto de `params`.

## 7. Webhooks

- **`verificar(cuerpoCrudo, cabeceras, { secreto, toleranciaMs = 300000 })`** devuelve el evento o lanza
  `ErrorDeFirma`. Node acepta además `ahora` (el reloj, en milisegundos desde 1970) para las pruebas; los vectores
  lo usan.
- **`firmar(cuerpo, secreto, fecha?)`** devuelve las dos cabeceras que `verificar` exige; `fecha`, por omisión, la
  hora actual en ISO 8601.
- **La firma**: `X-Enrolamiento-Firma: sha256=<hex>`, el HMAC-SHA256 de `<X-Enrolamiento-Fecha>.` seguido de los
  bytes exactos del cuerpo, con el secreto como texto UTF-8 (no se decodifica de hexadecimal).
- **La firma cubre los bytes crudos**, tal como llegaron: un BOM al comienzo es parte de lo firmado. Un cuerpo con BOM
  firmado sin él, o al revés, no pasa.
- **Comparación en tiempo constante.**
- **El orden**: secreto; cabeceras `X-Enrolamiento-Fecha` y `X-Enrolamiento-Firma` (sin importar mayúsculas);
  firma; fecha dentro de `toleranciaMs` hacia atrás o hacia adelante; recién entonces el cuerpo, que tiene que ser un
  objeto JSON con `evento` de texto.
- **La fecha** es `aaaa-mm-ddThh:mm:ss`, con fracción de segundo opcional, y `Z` o un desfase `±hh:mm`. Cada campo
  tiene que estar en su rango: el mes de 01 a 12; el día, hasta el último de su mes (el 29 de febrero, solo en un año
  bisiesto: divisible por 4, salvo los siglos que no son divisibles por 400); la hora de 00 a 23; los minutos y los
  segundos de 00 a 59; el desfase, de `-23:59` a `+23:59`. Una fecha fuera del calendario es una firma mal formada
  (`ErrorDeFirma`), aunque el lenguaje la corra a otra: `Date.parse` de JavaScript lee el 30 de febrero como el 2 de
  marzo y las `24:00` como el día siguiente.
- **El cuerpo**, después de la firma y la fecha:
  - se decodifica como **UTF-8 estricto**: un byte inválido rechaza la entrega. **U1 no se aplica**: un webhook
    viene firmado por la API, y lo mal formado no se repara, se rechaza;
  - se quita **un solo BOM inicial**; un segundo BOM, o uno después de un blanco, deja un cuerpo que no es JSON;
  - **U3 tampoco se aplica**: un escape `\uD800`–`\uDFFF` sin pareja, en cualquier parte del texto (en un valor, en
    una clave, también en una clave repetida que pierde), rechaza la entrega. Un par alto y bajo es su carácter, y
    `"\\ud800"` (la barra escapada) es el texto literal;
  - **U5 sí**: `NaN`, `Infinity` y `-Infinity` no son JSON, y con una clave repetida gana la última, entera.
- **Un `evento` desconocido se devuelve igual**: la API puede agregar eventos sin romper un SDK anterior.
- El cuerpo se recibe crudo (texto o bytes), nunca un objeto ya parseado.
- Sin secreto, ni en las opciones ni en el entorno, `ErrorDeConfiguracion`.

Vectores: [`vectors/webhooks.json`](vectors/webhooks.json).

## 8. Credenciales del entorno

- `ENROLAMIENTO_USUARIO` y `ENROLAMIENTO_APIKEY`, si no vienen en las opciones del cliente. Se leen **en el primer
  pedido**, no al importar ni al crear el cliente: el paquete se importa sin entorno. Sin ellas,
  `ErrorDeConfiguracion` sin enviar.
- `ENROLAMIENTO_WEBHOOK_SECRETO`, si `verificar` no recibe `secreto`. Se lee en cada verificación.
- La autenticación es Basic (`usuario:apikey` en base64).

## 9. Sandbox

- Cada SDK exporta la constante **`URL_DEL_SANDBOX`** (`https://sandbox.enrolamiento.cl`) para pasar como `urlBase` y
  probar sin cuenta, desde la versión del SDK que la agrega (Node: 0.6.0). Las versiones anteriores no la tienen.
- `urlBase` exige `https` (`http` solo hacia `localhost`, `127.0.0.1` o `[::1]`) y no admite credenciales, query
  ni fragmento.

## 10. Publicación

- **Sin tokens de larga vida.** Se publica con la publicación de confianza (OIDC) donde el registro la tenga.
- **Si no la tiene**, con un token de alcance mínimo guardado en un environment protegido de GitHub.
- **Aprobación humana antes de que la versión llegue a quien instala.** En npm, el flujo deja la versión en espera
  (`npm stage publish`) y un mantenedor la aprueba con su segundo factor en npmjs.com, pestaña **Staged Packages**.
  En un registro sin esa espera, la aprobación es la del environment protegido.
- **Un borrador de GitHub Release** con la sección de la versión del `CHANGELOG.md` como notas.

## 11. Versión del contrato

- Cada SDK exporta **`VERSION`** (la del paquete) y **`VERSION_DEL_CONTRATO`** (`info.version` del contrato del que
  se generó).
- **Su CI falla si regenerar desde el contrato da diff.** Una revisión periódica compara además la copia del
  contrato con la publicada.
- Cada pedido lleva `User-Agent: enrolamiento-<lenguaje>/<VERSION>` (`enrolamiento-node/0.5.0`), **siempre primero**.
  Si las `cabeceras` del cliente o de la llamada traen un `User-Agent` (el nombre sin importar mayúsculas), no lo
  reemplaza: va detrás, separado por un espacio (`enrolamiento-python/0.1.0 mi-erp/2.3`). El de la llamada gana al
  del cliente, como toda cabecera. Se le quitan el espacio y los tabuladores de los extremos, y si queda vacío no se
  agrega nada.
- Un valor de `cabeceras`, también el `User-Agent`, con un salto de línea, un carácter de control que no sea el
  tabulador, DEL o un carácter sobre U+00FF es un `ErrorDeConfiguracion`, sin enviar el pedido. El mensaje no copia
  el valor. Un carácter entre U+0080 y U+00FF (`ñ`) se envía como un byte en Latin-1, como lo hacen Node y el
  `http.client` de Python: es la codificación de los valores de cabecera de HTTP, no UTF-8.

Vectores: [`vectors/parametros.json`](vectors/parametros.json), los casos `User-Agent`.

## 12. Conformidad

- Cada SDK corre **todos los `vectors/*.json`** de este repositorio en su CI, **fijado a una etiqueta**
  (`vectors-v2`), nunca a `main`.
- Subir de etiqueta es un cambio del SDK como cualquier otro, con su entrada en el CHANGELOG.
- Cómo se lee cada archivo de vectores está en el [README](README.md#cómo-se-leen-los-vectores). Cada archivo trae su
  `version` de formato. `errores.json` está en el **formato 2**: un caso puede traer el cuerpo como bytes exactos
  (`cuerpoBase64`). Desde `vectors-v4`, `reintentos.json` está en el **formato 3**, que suma «sin datos»
  (`esperado.sinDatos`) a los datos devueltos (`esperado.datos`), y `parametros.json` en el **formato 2**, con las
  `cabeceras` de las opciones, la query codificada y el `User-Agent`.
- **El ejecutor de un SDK rechaza una `version` que no conoce y cualquier clave que no conoce en un caso**, en vez de
  ignorarlas. Un ejecutor del formato 1 que ignorara `cuerpoBase64` correría el caso con el cuerpo vacío, y podría
  pasar en verde sin probar nada. [`vectors/schema/`](vectors/schema/) trae el JSON Schema de cada archivo, con las
  mismas reglas.
- **Los nombres de los vectores son los del catálogo**, en `params` y en `entrada.metodo` (el de Node). Un parámetro
  de cabecera va por su clave de `enCabecera` (`consultarSii`). Un ejecutor cuyo SDK nombra algo distinto (un método
  en snake_case, una propiedad en PascalCase) lo traduce con la [decisión 1](#1-nombres) antes de llamar; los
  vectores no traen un nombre por lenguaje. Los nombres de las cabeceras HTTP de lo esperado van en minúsculas y se
  comparan sin importar mayúsculas.
- **El corpus de UTF-8** ([`vectors/utf8-corpus.json`](vectors/utf8-corpus.json), desde `vectors-v3`): 5000 cuerpos
  y el texto que da U1 para cada uno. El decodificador del SDK tiene que dar lo mismo en todos. Lo genera un oráculo
  independiente del SDK de Node ([`scripts/utf8_oracle.py`](scripts/utf8_oracle.py)), y la CI de este repositorio
  lo compara con `TextDecoder`.
