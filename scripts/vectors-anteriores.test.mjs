// Anti-meta: un caso de una etiqueta publicada nunca cambia lo que espera (README, «Versiones y etiquetas»). Cada caso
// de vectors-v1 y de vectors-v2 sigue, idéntico y con el mismo nombre, en los vectores de este checkout. La versión
// del formato del archivo puede subir; los casos, no.
//
// Lee las etiquetas con `git show`: el checkout necesita las etiquetas (en la CI, `fetch-depth: 0`). Sin ellas, falla.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../', import.meta.url));
const ETIQUETAS = ['vectors-v1', 'vectors-v2'];

function git(...argumentos) {
  return execFileSync('git', argumentos, { cwd: RAIZ, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

for (const etiqueta of ETIQUETAS) {
  test(`cada caso de ${etiqueta} sigue idéntico`, async () => {
    const archivos = git('ls-tree', '--name-only', `${etiqueta}:vectors`)
      .split('\n')
      .filter((nombre) => nombre.endsWith('.json'));
    assert.ok(archivos.length >= 5, `${etiqueta}: no se leyeron sus vectores`);
    for (const archivo of archivos) {
      const anteriores = JSON.parse(git('show', `${etiqueta}:vectors/${archivo}`)).casos;
      const actuales = new Map(JSON.parse(await readFile(new URL(`../vectors/${archivo}`, import.meta.url), 'utf8')).casos.map((c) => [c.nombre, c]));
      for (const caso of anteriores) {
        assert.ok(actuales.has(caso.nombre), `${etiqueta}: falta «${caso.nombre}» en vectors/${archivo}`);
        assert.deepEqual(actuales.get(caso.nombre), caso, `${etiqueta}: cambió «${caso.nombre}» en vectors/${archivo}`);
      }
    }
  });
}
