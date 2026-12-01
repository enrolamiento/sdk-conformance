import hashlib
import hmac
import json
import re
import time
from datetime import datetime

FECHA = re.compile(r'(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})', re.ASCII)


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
    esperada = hmac.new(secreto.encode(), fecha.encode() + b'.' + cuerpo_crudo, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(esperada.encode(), firma[7:].encode()):
        return None
    m = FECHA.fullmatch(fecha)
    if not m:
        return None
    try:
        instante = datetime.fromisoformat(m[1] + m[3].replace('Z', '+00:00'))
    except ValueError:
        return None
    ms = int(instante.timestamp()) * 1000 + int(((m[2] or '') + '000')[:3])
    ahora_ms = time.time() * 1000 if ahora_ms is None else ahora_ms
    if not abs(ahora_ms - ms) <= tolerancia_ms:  # así, un NaN rechaza
        return None
    try:
        evento = json.loads(cuerpo_crudo.decode('utf-8'))
    except ValueError:
        return None
    if not isinstance(evento, dict) or not isinstance(evento.get('evento'), str):
        return None
    return evento
