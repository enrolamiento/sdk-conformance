"""Corre verificar.py contra vectors/webhooks.json. Uso: python3 run_vectors.py vectors/webhooks.json"""
import base64
import json
import sys

from verificar import verificar

casos = json.load(open(sys.argv[1], encoding='utf-8'))['casos']
fallas = 0
for caso in casos:
    e, esperado = caso['entrada'], caso['esperado']
    evento = verificar(base64.b64decode(e['cuerpoBase64']), e['cabeceras'], e['secreto'],
                       e['ahora'], e.get('toleranciaMs', 300_000))
    bien = evento == esperado['evento'] if esperado['valido'] else evento is None
    fallas += not bien
    print(('ok    ' if bien else 'FALLA ') + caso['nombre'])
print(f'{len(casos) - fallas}/{len(casos)} casos')

# Un NaN en el reloj o en la tolerancia rechaza, como en Node: no abre la ventana contra entregas repetidas.
e = next(c['entrada'] for c in casos if c['esperado']['valido'])
for nombre, ahora, tolerancia in (('ahora_ms NaN', float('nan'), 300_000), ('tolerancia_ms NaN', e['ahora'], float('nan'))):
    bien = verificar(base64.b64decode(e['cuerpoBase64']), e['cabeceras'], e['secreto'], ahora, tolerancia) is None
    fallas += not bien
    print(('ok    ' if bien else 'FALLA ') + nombre)
sys.exit(1 if fallas or not casos else 0)
