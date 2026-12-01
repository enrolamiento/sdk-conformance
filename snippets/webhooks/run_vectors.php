<?php
// Corre verificar.php contra vectors/webhooks.json. Uso: php run_vectors.php vectors/webhooks.json
require __DIR__ . '/verificar.php';

$casos = json_decode(file_get_contents($argv[1]), true, 512, JSON_THROW_ON_ERROR)['casos'];
$fallas = 0;
foreach ($casos as $caso) {
    $e = $caso['entrada'];
    $esperado = $caso['esperado'];
    $evento = verificar(base64_decode($e['cuerpoBase64'], true), $e['cabeceras'], $e['secreto'],
        $e['ahora'], $e['toleranciaMs'] ?? 300000);
    $bien = $esperado['valido'] ? $evento === $esperado['evento'] : $evento === null;
    $fallas += $bien ? 0 : 1;
    echo ($bien ? 'ok    ' : 'FALLA ') . $caso['nombre'] . "\n";
}
echo (count($casos) - $fallas) . '/' . count($casos) . " casos\n";
exit($fallas || !$casos ? 1 : 0);
