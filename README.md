# sdk-conformance

La base común de los SDK oficiales de la API de [Enrolamiento](https://developers.enrolamiento.cl): una guía de
diseño y los vectores de conformidad que cada SDK corre en su integración continua.

- [`GUIDELINES.md`](GUIDELINES.md): las doce decisiones que comparten todos los SDK (nombres, `ambiente`, claves
  desconocidas, reintentos, errores, mensajes, webhooks, credenciales, sandbox, publicación, versión del contrato y
  conformidad).
- [`vectors/`](vectors/): casos de entrada y resultado esperado, en JSON, independientes del lenguaje.
- [`scripts/generate-vectors.mjs`](scripts/generate-vectors.mjs): genera los vectores con el SDK de Node
  ([`enrolamiento`](https://www.npmjs.com/package/enrolamiento)), que es la referencia.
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

## Licencia

[MIT](LICENSE).
