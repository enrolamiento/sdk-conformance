import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.HexFormat;
import java.util.Map;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

public final class Verificar {
    private static final Pattern FECHA = Pattern.compile("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})");

    public static String verificar(byte[] cuerpoCrudo, Map<String, String> cabeceras, String secreto) throws GeneralSecurityException {
        return verificar(cuerpoCrudo, cabeceras, secreto, System.currentTimeMillis(), 300_000);
    }

    /**
     * Devuelve el cuerpo como texto si el webhook viene firmado por Enrolamiento; si no, null. Luego lea ese texto
     * con Jackson o Gson y descarte la entrega si no es un objeto JSON con `evento` de texto.
     */
    public static String verificar(byte[] cuerpoCrudo, Map<String, String> cabeceras, String secreto,
            long ahoraMs, long toleranciaMs) throws GeneralSecurityException {
        if (secreto == null || secreto.isEmpty()) throw new IllegalArgumentException("Falta el secreto de los webhooks");
        String fecha = "", firma = "";
        for (Map.Entry<String, String> c : cabeceras.entrySet()) {
            String v = c.getValue() == null ? "" : c.getValue().trim();
            if ("X-Enrolamiento-Fecha".equalsIgnoreCase(c.getKey())) fecha = v;
            if ("X-Enrolamiento-Firma".equalsIgnoreCase(c.getKey())) firma = v;
        }
        if (fecha.isEmpty() || !firma.startsWith("sha256=")) return null;
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secreto.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        mac.update((fecha + ".").getBytes(StandardCharsets.UTF_8));
        byte[] esperada = HexFormat.of().formatHex(mac.doFinal(cuerpoCrudo)).getBytes(StandardCharsets.UTF_8);
        if (!MessageDigest.isEqual(esperada, firma.substring(7).getBytes(StandardCharsets.UTF_8))) return null;
        if (!FECHA.matcher(fecha).matches()) return null;
        try {
            long instante = OffsetDateTime.parse(fecha).toInstant().toEpochMilli();
            if (Math.abs(ahoraMs - instante) > toleranciaMs) return null;
            return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(cuerpoCrudo)).toString();
        } catch (DateTimeParseException | CharacterCodingException e) {
            return null;
        }
    }
}
