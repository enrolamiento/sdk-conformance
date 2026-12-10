import hashlib
import hmac
import json
import re
import time
from datetime import datetime, timedelta, timezone

FECHA = re.compile(r'(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2}):(\d{2}))', re.ASCII)
# Un escape de JSON: \uXXXX con sus cuatro dígitos, o la barra seguida de otro carácter.
ESCAPE = re.compile(r'\\(?:u([0-9a-fA-F]{4})|[^u])', re.ASCII)


def _instante_ms(fecha):
    """La fecha en milisegundos desde 1970, o None si no tiene el formato o no es del calendario (30 de febrero, 24:00)."""
    m = FECHA.fullmatch(fecha)
    if not m:
        return None
    anno, mes, dia, hora, minuto, segundo = (int(g) for g in m.group(1, 2, 3, 4, 5, 6))
    desfase = timedelta(0)
    if m[8]:
        horas, minutos = int(m[9]), int(m[10])
        if horas > 23 or minutos > 59:
            return None
        desfase = (1 if m[8] == '+' else -1) * timedelta(hours=horas, minutes=minutos)
    try:  # datetime rechaza el mes 13, el 30 de febrero, las 24:00 y el segundo 60
        instante = datetime(anno, mes, dia, hora, minuto, segundo, tzinfo=timezone(desfase))
    except ValueError:
        return None
    return int(instante.timestamp()) * 1000 + int(((m[7] or '') + '000')[:3])


def _surrogate_suelto(texto):
    """True si el JSON trae, en cualquier parte, un escape \\uD800-\\uDFFF sin pareja."""
    alto_hasta = -1
    for e in ESCAPE.finditer(texto):
        codigo = int(e[1], 16) if e[1] else -1
        bajo = 0xDC00 <= codigo <= 0xDFFF
        if alto_hasta != -1:
            if not (bajo and e.start() == alto_hasta):
                return True
            alto_hasta = -1
        elif bajo:
            return True
        elif 0xD800 <= codigo <= 0xDBFF:
            alto_hasta = e.end()
    return alto_hasta != -1


def _no_es_json(constante):
    raise ValueError(constante)


def verificar(cuerpo_crudo: bytes, cabeceras, secreto: str, ahora_ms=None, tolerancia_ms=300_000):
    """Devuelve el evento (dict) si el webhook viene firmado por Enrolamiento; si no, None.

    cuerpo_crudo: los bytes exactos recibidos (Flask: request.get_data()).
    cabeceras: request.headers (Flask, Django); no sirve request.META, que cambia los nombres.
    """
    if not secreto:
        raise ValueError('Falta el secreto de los webhooks')
    cab = {k.lower(): v.strip() for k, v in cabeceras.items()}
    fecha = cab.get('x-enrolamiento-fecha', '')
    firma = cab.get('x-enrolamiento-firma', '')
    if not fecha or not firma.startswith('sha256='):
        return None
    # La firma cubre los bytes crudos, también un BOM.
    esperada = hmac.new(secreto.encode(), fecha.encode() + b'.' + cuerpo_crudo, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(esperada.encode(), firma[7:].encode()):
        return None
    ms = _instante_ms(fecha)
    ahora_ms = time.time() * 1000 if ahora_ms is None else ahora_ms
    if ms is None or not abs(ahora_ms - ms) <= tolerancia_ms:  # así, un NaN rechaza
        return None
    try:
        texto = cuerpo_crudo.decode('utf-8')  # estricto: un byte inválido rechaza
        if texto.startswith('﻿'):
            texto = texto[1:]  # un solo BOM
        if _surrogate_suelto(texto):
            return None
        evento = json.loads(texto, parse_constant=_no_es_json)  # NaN e Infinity no son JSON
    except ValueError:
        return None
    if not isinstance(evento, dict) or not isinstance(evento.get('evento'), str):
        return None
    return evento
