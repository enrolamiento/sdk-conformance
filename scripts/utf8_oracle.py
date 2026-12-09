#!/usr/bin/env python3
"""El oráculo de UTF-8 de los vectores (GUIDELINES §5, regla U1) y el corpus que se genera con él.

    python3 scripts/utf8_oracle.py           escribe vectors/utf8-corpus.json
    python3 scripts/utf8_oracle.py --check   falla si el guardado no es el que se genera

Python 3.10 o posterior, solo la biblioteca estándar. El corpus es determinista: la semilla es fija y el generador
de números es SplitMix64, escrito aquí, porque `random` no garantiza la misma secuencia entre versiones de Python
salvo para `random()`.

El esperado de cada caso lo dan dos decodificadores que tienen que coincidir byte a byte, o el script falla:

- `decodificar`, una máquina de estados escrita desde la tabla 3-7 de Unicode («Well-Formed UTF-8 Byte Sequences»),
  que lee cada subparte maximal inválida como un U+FFFD («U+FFFD Substitution of Maximal Subparts», capítulo 3);
- `bytes.decode('utf-8', 'replace')`, que hace lo mismo.

La CI compara además el corpus con `TextDecoder` de Node (`scripts/utf8-corpus.test.mjs`). El corpus prueba solo U1:
el BOM del comienzo no se quita (eso es U2) y los bytes no son siempre JSON.
"""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

SEMILLA = 20261209
TOTAL = 5000
ALEATORIOS_HASTA = 3000  # los casos fijos y los aleatorios ocupan hasta aquí; el resto son JSON con bytes inválidos
FFFD = 0xFFFD
DESTINO = Path(__file__).resolve().parent.parent / 'vectors' / 'utf8-corpus.json'

# Los bytes que más estados tocan de la tabla 3-7: los bordes de cada rango de continuación y de cada byte inicial.
INTERESANTES = bytes.fromhex(
    '00 22 41 5C 7F 80 8F 90 9F A0 BB BF C0 C1 C2 DF E0 E1 EC ED EE EF F0 F1 F3 F4 F5 F7 F8 FB FC FE FF'
)
# Secuencias completas y bien formadas, de 1 a 4 bytes, también en los bordes de la tabla 3-7.
VALIDAS = [
    bytes.fromhex(h)
    for h in [
        'C3A9',  # é
        'C2A0',  # U+00A0
        'DFBF',  # U+07FF
        'E0A080',  # U+0800, el menor de 3 bytes
        'E282AC',  # €
        'ED9FBF',  # U+D7FF, justo antes de los surrogates
        'EE8080',  # U+E000, justo después
        'EFBBBF',  # U+FEFF, el BOM
        'EFBFBD',  # U+FFFD
        'F0908080',  # U+10000, el menor de 4 bytes
        'F09F9880',  # 😀
        'F48FBFBF',  # U+10FFFF, el último
    ]
]
# Secuencias mal formadas: una o más subpartes maximales cada una.
INVALIDAS = [
    bytes.fromhex(h)
    for h in [
        '80',  # continuación suelta
        'BF',
        '80BF',
        'C0',  # nunca válidos
        'C1',
        'C0AF',  # «/» sobrelarga
        'C1BF',
        'C2',  # inicio de 2 bytes sin continuación
        'DF',
        'E0',
        'E080',  # E0 exige A0–BF
        'E08080',
        'E09F80',
        'E0A0',  # inicio de 3 bytes cortado
        'E282',  # € cortado
        'ED',
        'EDA080',  # surrogate codificado: ED exige 80–9F
        'EDBFBF',
        'EF',
        'EFBB',  # BOM cortado
        'F0',
        'F08080',  # F0 exige 90–BF
        'F08F8080',
        'F09F98',  # 😀 cortado
        'F48F',
        'F4908080',  # mayor que U+10FFFF
        'F5',  # nunca válidos
        'F580',
        'F8888080',
        'FC',
        'FE',
        'FF',
    ]
]
# La tabla 3-8 de Unicode completa: 61 F1 80 80 E1 80 C2 62 80 63 80 BF 64 da a FFFD FFFD FFFD b FFFD c FFFD FFFD d.
TABLA_3_8 = bytes.fromhex('61 F1 80 80 E1 80 C2 62 80 63 80 BF 64')


class SplitMix64:
    """El generador SplitMix64 (Steele, Lea y Flood, 2014): 64 bits por paso, el mismo en cualquier versión."""

    MASCARA = (1 << 64) - 1

    def __init__(self, semilla: int) -> None:
        self.estado = semilla & self.MASCARA

    def siguiente(self) -> int:
        self.estado = (self.estado + 0x9E3779B97F4A7C15) & self.MASCARA
        z = self.estado
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & self.MASCARA
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & self.MASCARA
        return z ^ (z >> 31)

    def hasta(self, n: int) -> int:
        """Un entero de 0 a n − 1. El sesgo del módulo es despreciable con 64 bits y no importa aquí."""
        return self.siguiente() % n

    def elegir(self, opciones):
        return opciones[self.hasta(len(opciones))]


def decodificar(datos: bytes) -> list[int]:
    """UTF-8 a code points según la tabla 3-7, con un U+FFFD por subparte maximal. Lineal, sin expresiones regulares."""
    puntos: list[int] = []
    i, n = 0, len(datos)
    while i < n:
        b = datos[i]
        if b < 0x80:
            puntos.append(b)
            i += 1
            continue
        # Cuántas continuaciones exige el byte inicial y el rango de la primera (las demás van de 80 a BF).
        if 0xC2 <= b <= 0xDF:
            faltan, bajo, alto, punto = 1, 0x80, 0xBF, b & 0x1F
        elif b == 0xE0:
            faltan, bajo, alto, punto = 2, 0xA0, 0xBF, b & 0x0F
        elif 0xE1 <= b <= 0xEC or 0xEE <= b <= 0xEF:
            faltan, bajo, alto, punto = 2, 0x80, 0xBF, b & 0x0F
        elif b == 0xED:
            faltan, bajo, alto, punto = 2, 0x80, 0x9F, b & 0x0F
        elif b == 0xF0:
            faltan, bajo, alto, punto = 3, 0x90, 0xBF, b & 0x07
        elif 0xF1 <= b <= 0xF3:
            faltan, bajo, alto, punto = 3, 0x80, 0xBF, b & 0x07
        elif b == 0xF4:
            faltan, bajo, alto, punto = 3, 0x80, 0x8F, b & 0x07
        else:
            # 80–C1 y F5–FF nunca empiezan una secuencia: el byte solo es la subparte maximal.
            puntos.append(FFFD)
            i += 1
            continue
        j = i + 1
        while faltan > 0 and j < n and bajo <= datos[j] <= alto:
            punto = (punto << 6) | (datos[j] & 0x3F)
            j += 1
            faltan -= 1
            bajo, alto = 0x80, 0xBF
        # Completa, es su carácter; si no, lo leído hasta el primer byte que no calza es una subparte maximal.
        puntos.append(punto if faltan == 0 else FFFD)
        i = j
    return puntos


def esperado(datos: bytes) -> list[int]:
    """El esperado de un caso: los dos decodificadores tienen que coincidir."""
    propio = decodificar(datos)
    de_python = [ord(c) for c in datos.decode('utf-8', 'replace')]
    if propio != de_python:
        raise AssertionError(f'la tabla 3-7 y bytes.decode difieren en {datos.hex(" ")}: {propio} != {de_python}')
    return propio


def casos_fijos() -> list[tuple[str, bytes]]:
    fijos = [('fijo', TABLA_3_8)]
    fijos += [('fijo', s) for s in INVALIDAS]
    fijos += [('fijo', s) for s in VALIDAS]
    # Cada inválida entre dos letras, y seguida de una válida: la subparte termina antes del byte que no calza.
    fijos += [('fijo', b'a' + s + b'b') for s in INVALIDAS]
    fijos += [('fijo', s + VALIDAS[4]) for s in INVALIDAS]
    return fijos


def aleatorio(rng: SplitMix64) -> bytes:
    """De 1 a 16 bytes: cualquier byte, uno de los interesantes, o una secuencia válida entera o cortada."""
    largo = 1 + rng.hasta(16)
    salida = bytearray()
    while len(salida) < largo:
        tipo = rng.hasta(10)
        if tipo < 4:
            salida.append(rng.hasta(256))
        elif tipo < 8:
            salida.append(rng.elegir(INTERESANTES))
        else:
            valida = rng.elegir(VALIDAS)
            salida += valida[: 1 + rng.hasta(len(valida))]
    return bytes(salida[:largo])


def texto_con_invalidas(rng: SplitMix64, al_menos_una: bool) -> bytes:
    """El contenido de un texto JSON: palabras ASCII, caracteres válidos y secuencias inválidas, en cualquier orden."""
    partes = []
    for _ in range(1 + rng.hasta(4)):
        tipo = rng.hasta(3)
        if tipo == 0:
            partes.append(rng.elegir([b'a', b'Hola', b'X', b'caf', b'1-2', b' ', b'\\n', b'\\u00e9']))
        elif tipo == 1:
            partes.append(rng.elegir(VALIDAS))
        else:
            partes.append(rng.elegir(INVALIDAS))
    if al_menos_una:
        partes.insert(rng.hasta(len(partes) + 1), rng.elegir(INVALIDAS))
    return b''.join(partes)


def json_con_invalidas(rng: SplitMix64) -> bytes:
    """Un JSON válido salvo por bytes inválidos dentro de sus textos: en un valor, en una clave o en un arreglo."""
    plantilla = rng.hasta(4)
    t = lambda al_menos_una=False: texto_con_invalidas(rng, al_menos_una)  # noqa: E731
    if plantilla == 0:
        return b'"' + t(True) + b'"'
    if plantilla == 1:
        return b'{"Comentario":"' + t(True) + b'"}'
    if plantilla == 2:
        return b'{"' + t(True) + b'":1,"b":"' + t() + b'"}'
    return b'{"a":["' + t(True) + b'",2,{"c":"' + t() + b'"}],"d":null}'


def generar() -> dict:
    rng = SplitMix64(SEMILLA)
    entradas = casos_fijos()
    while len(entradas) < ALEATORIOS_HASTA:
        entradas.append(('aleatorio', aleatorio(rng)))
    while len(entradas) < TOTAL:
        entradas.append(('json', json_con_invalidas(rng)))
    casos = [
        {
            'id': numero,
            'tipo': tipo,
            'bytesBase64': base64.b64encode(datos).decode('ascii'),
            'esperado': esperado(datos),
        }
        for numero, (tipo, datos) in enumerate(entradas, start=1)
    ]
    return {'version': 1, 'semilla': SEMILLA, 'casos': casos}


def serializar(corpus: dict) -> str:
    """Un caso por línea, para que un diff se lea; JSON sin espacios dentro de cada caso y `\\n` al final."""
    compacto = lambda v: json.dumps(v, ensure_ascii=True, separators=(',', ':'))  # noqa: E731
    lineas = ',\n'.join(f'    {compacto(caso)}' for caso in corpus['casos'])
    return f'{{\n  "version": {corpus["version"]},\n  "semilla": {corpus["semilla"]},\n  "casos": [\n{lineas}\n  ]\n}}\n'


def main(argv: list[str]) -> int:
    if sys.version_info < (3, 10):
        print('utf8_oracle.py necesita Python 3.10 o posterior', file=sys.stderr)
        return 2
    texto = serializar(generar())
    if '--check' in argv:
        guardado = DESTINO.read_text(encoding='utf-8') if DESTINO.exists() else None
        if guardado != texto:
            print('vectors/utf8-corpus.json no coincide con lo que genera el oráculo: corra scripts/utf8_oracle.py', file=sys.stderr)
            return 1
        print(f'vectors/utf8-corpus.json: {TOTAL} casos, sin diferencias')
        return 0
    DESTINO.write_text(texto, encoding='utf-8', newline='\n')
    print(f'vectors/utf8-corpus.json: {TOTAL} casos')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
