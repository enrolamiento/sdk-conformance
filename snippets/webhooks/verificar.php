<?php
// Devuelve el evento (array) si el webhook viene firmado por Enrolamiento; si no, null.
// $cuerpoCrudo: file_get_contents('php://input'); $cabeceras: getallheaders() o los de PSR-7.
// No sirve $_SERVER, que cambia los nombres (HTTP_X_ENROLAMIENTO_FIRMA).
function verificar(string $cuerpoCrudo, array $cabeceras, string $secreto, ?int $ahoraMs = null, int $toleranciaMs = 300000): ?array
{
    if ($secreto === '') {
        throw new InvalidArgumentException('Falta el secreto de los webhooks');
    }
    $cab = array_change_key_case($cabeceras, CASE_LOWER);
    $leer = function (string $n) use ($cab): string {
        $v = $cab[$n] ?? '';
        return trim((string) (is_array($v) ? ($v[0] ?? '') : $v));
    };
    $fecha = $leer('x-enrolamiento-fecha');
    $firma = $leer('x-enrolamiento-firma');
    if ($fecha === '' || !str_starts_with($firma, 'sha256=')) {
        return null;
    }
    $esperada = hash_hmac('sha256', $fecha . '.' . $cuerpoCrudo, $secreto);
    if (!hash_equals($esperada, substr($firma, 7))) {
        return null;
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/D', $fecha)) {
        return null;
    }
    try {
        $instante = (int) (new DateTimeImmutable($fecha))->format('Uv');
    } catch (Exception) {
        return null;
    }
    if (abs(($ahoraMs ?? (int) (microtime(true) * 1000)) - $instante) > $toleranciaMs) {
        return null;
    }
    $evento = json_decode($cuerpoCrudo, true);
    return is_array($evento) && is_string($evento['evento'] ?? null) ? $evento : null;
}
