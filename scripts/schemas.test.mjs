// Cada archivo de vectors/ cumple su JSON Schema de vectors/schema/ (draft 2020-12), validado con Ajv, fijado por
// versión en package.json. Y los esquemas rechazan lo que un harness tiene que rechazar: una versión desconocida y
// cualquier clave desconocida en un caso.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';

const VECTORES = new URL('../vectors/', import.meta.url);
const ESQUEMAS = new URL('../vectors/schema/', import.meta.url);

async function leer(url) {
  return JSON.parse(await readFile(url, 'utf8'));
}

/** Un validador por archivo de vectores: `errores.json` → la función de `schema/errores.schema.json`. */
async function validadores() {
  // strict: un esquema con una palabra clave desconocida o mal usada es un error, no se ignora.
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  const porArchivo = new Map();
  for (const nombre of (await readdir(ESQUEMAS)).filter((n) => n.endsWith('.schema.json')).sort()) {
    porArchivo.set(nombre.replace(/\.schema\.json$/, '.json'), ajv.compile(await leer(new URL(nombre, ESQUEMAS))));
  }
  return porArchivo;
}

function errores(validar) {
  return JSON.stringify(validar.errors?.slice(0, 5), null, 1);
}

test('cada vectors/*.json tiene su esquema, y cada esquema su archivo', async () => {
  const archivos = (await readdir(VECTORES)).filter((n) => n.endsWith('.json')).sort();
  assert.deepEqual([...(await validadores()).keys()].sort(), archivos);
});

test('cada vectors/*.json cumple su esquema', async () => {
  for (const [archivo, validar] of await validadores()) {
    const datos = await leer(new URL(archivo, VECTORES));
    assert.ok(validar(datos), `vectors/${archivo}: ${errores(validar)}`);
  }
});

/** Una copia del archivo con un cambio en su primer caso (o en el caso que elige `elegir`). */
async function alterado(archivo, cambiar, elegir = () => true) {
  const datos = await leer(new URL(archivo, VECTORES));
  cambiar(datos, datos.casos.find(elegir));
  return datos;
}

test('los esquemas rechazan una versión desconocida y las claves desconocidas en un caso', async () => {
  const v = await validadores();
  const rechaza = async (archivo, cambiar, elegir) => {
    const datos = await alterado(archivo, cambiar, elegir);
    assert.equal(v.get(archivo)(datos), false, `${archivo}: aceptó ${cambiar.toString()}`);
  };
  for (const archivo of v.keys()) {
    await rechaza(archivo, (d) => {
      d.version = 99;
    });
    await rechaza(archivo, (d) => {
      d.otra = 1;
    });
  }
  for (const archivo of ['webhooks.json', 'ambiente.json', 'parametros.json', 'errores.json', 'reintentos.json']) {
    await rechaza(archivo, (_, c) => {
      c.otra = 1;
    });
    await rechaza(archivo, (_, c) => {
      c.entrada.otra = 1;
    });
    await rechaza(archivo, (_, c) => {
      c.esperado.otra = 1;
    });
  }
  // errores.json y reintentos.json son del formato 2: un harness del formato 1 no puede leerlos.
  await rechaza('errores.json', (d) => {
    d.version = 1;
  });
  await rechaza('reintentos.json', (d) => {
    d.version = 1;
  });
  // cuerpo o cuerpoBase64, uno de los dos; y el esperado de errores no trae el cuerpo (U4).
  await rechaza('errores.json', (_, c) => {
    c.entrada.respuesta.cuerpoBase64 = 'gA==';
  });
  await rechaza('errores.json', (_, c) => {
    delete c.entrada.respuesta.cuerpo;
  });
  await rechaza('errores.json', (_, c) => {
    c.esperado.cuerpo = '';
  });
  await rechaza('errores.json', (_, c) => {
    c.entrada.respuesta.cuerpoBase64 = 'no es base64!';
    delete c.entrada.respuesta.cuerpo;
  });
  await rechaza(
    'reintentos.json',
    (_, c) => {
      c.entrada.respuestas[0].cuerpoBase64 = 'gA==';
    },
    (c) => !c.entrada.respuestas[0].red,
  );
  await rechaza(
    'reintentos.json',
    (_, c) => {
      c.entrada.respuestas[0].status = 200;
    },
    (c) => c.entrada.respuestas[0].red,
  );
  // datos solo en una llamada que terminó bien.
  await rechaza(
    'reintentos.json',
    (_, c) => {
      c.esperado.datos = {};
    },
    (c) => c.esperado.lanza,
  );
  // Desde vectors-v4: parametros.json en el formato 2 y reintentos.json en el 3.
  await rechaza('parametros.json', (d) => {
    d.version = 1;
  });
  await rechaza('reintentos.json', (d) => {
    d.version = 2;
  });
  const conOpciones = (c) => c.entrada.opcionesDelCliente !== undefined;
  await rechaza('parametros.json', (_, c) => {
    c.entrada.opcionesDelCliente.timeoutMs = 1;
  }, conOpciones);
  await rechaza('parametros.json', (_, c) => {
    c.entrada.opcionesDelCliente.cabeceras['X-Uno'] = 1;
  }, conOpciones);
  await rechaza('parametros.json', (_, c) => {
    c.esperado.queryCodificada = { a: 1 };
  }, (c) => c.esperado.envia);
  await rechaza('parametros.json', (_, c) => {
    c.esperado.userAgentDelIntegrador = 1;
  }, (c) => c.esperado.envia);
  const sinDatos = (c) => c.esperado.sinDatos;
  for (const cambiar of [
    (_, c) => {
      c.esperado.sinDatos = false;
    },
    (_, c) => {
      c.esperado.lanza = 'ErrorDeApi';
    },
    (_, c) => {
      c.esperado.datos = null;
    },
  ]) {
    await rechaza('reintentos.json', cambiar, sinDatos);
  }
  // El corpus: ni un surrogate ni un code point fuera de Unicode en lo esperado, y ninguna clave de más.
  await rechaza('utf8-corpus.json', (_, c) => {
    c.esperado = [0xd800];
  });
  await rechaza('utf8-corpus.json', (_, c) => {
    c.esperado = [0x110000];
  });
  await rechaza('utf8-corpus.json', (_, c) => {
    c.otra = 1;
  });
});

test('los esquemas aceptan lo que permiten el formato 2 de parametros.json y el 3 de reintentos.json', async () => {
  const v = await validadores();
  const acepta = async (archivo, cambiar, elegir) => {
    const datos = await alterado(archivo, cambiar, elegir);
    assert.ok(v.get(archivo)(datos), `${archivo}: ${errores(v.get(archivo))}`);
  };
  await acepta('parametros.json', (_, c) => {
    c.entrada.opcionesDeLlamada = { cabeceras: { 'User-Agent': null } };
    c.esperado.queryCodificada = {};
    c.esperado.userAgentDelIntegrador = null;
  }, (c) => c.esperado.envia);
  await acepta('reintentos.json', (_, c) => {
    c.esperado.sinDatos = true;
  }, (c) => !c.esperado.lanza && !Object.hasOwn(c.esperado, 'datos'));
});

test('los esquemas aceptan lo que el formato 2 permite', async () => {
  const v = await validadores();
  const acepta = async (archivo, cambiar, elegir) => {
    const datos = await alterado(archivo, cambiar, elegir);
    assert.ok(v.get(archivo)(datos), `${archivo}: ${errores(v.get(archivo))}`);
  };
  await acepta('errores.json', (_, c) => {
    delete c.entrada.respuesta.cuerpo;
    c.entrada.respuesta.cuerpoBase64 = 'gA==';
  });
  await acepta(
    'reintentos.json',
    (_, c) => {
      c.esperado.datos = null;
    },
    (c) => !c.esperado.lanza,
  );
});
