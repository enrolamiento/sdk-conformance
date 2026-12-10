import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.HexFormat;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

public final class Verificar {
    private static final Pattern FECHA = Pattern.compile("(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2})(\\.\\d+)?(Z|([+-])(\\d{2}):(\\d{2}))");
    /** Un escape de JSON: \\uXXXX con sus cuatro dígitos, o la barra seguida de otro carácter. */
    private static final Pattern ESCAPE = Pattern.compile("\\\\(?:u([0-9a-fA-F]{4})|[^u])");

    public static String verificar(byte[] cuerpoCrudo, Map<String, String> cabeceras, String secreto) throws GeneralSecurityException {
        return verificar(cuerpoCrudo, cabeceras, secreto, System.currentTimeMillis(), 300_000);
    }

    /**
     * Devuelve el cuerpo como texto, sin un BOM inicial, si el webhook viene firmado por Enrolamiento; si no, null.
     * Luego lea ese texto con Jackson o Gson y descarte la entrega si no es un objeto JSON con `evento` de texto
     * (Jackson y Gson rechazan NaN por omisión). Un byte que no es UTF-8 válido o un surrogate escapado sin pareja
     * rechazan la entrega aquí: esas librerías los aceptarían.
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
        Long instante = instanteMs(fecha);
        if (instante == null || Math.abs(ahoraMs - instante) > toleranciaMs) return null;
        String texto;
        try {
            texto = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(cuerpoCrudo)).toString();
        } catch (CharacterCodingException e) {
            return null;
        }
        if (texto.startsWith("\uFEFF")) texto = texto.substring(1);
        return surrogateSuelto(texto) ? null : texto;
    }

    /** La fecha en milisegundos desde 1970, o null si no tiene el formato o no es del calendario (30 de febrero, 24:00). */
    private static Long instanteMs(String fecha) {
        Matcher m = FECHA.matcher(fecha);
        if (!m.matches()) return null;
        int segundos = 0;
        if (m.group(4) != null) {
            int horas = Integer.parseInt(m.group(5)), minutos = Integer.parseInt(m.group(6));
            // ZoneOffset no pasa de 18 horas: el desfase se suma a mano, hasta 23:59.
            if (horas > 23 || minutos > 59) return null;
            segundos = (horas * 3600 + minutos * 60) * ("+".equals(m.group(4)) ? 1 : -1);
        }
        try {
            // LocalDateTime.parse es estricto: rechaza el 30 de febrero, las 24:00 y el segundo 60.
            long epoca = LocalDateTime.parse(m.group(1)).toEpochSecond(ZoneOffset.UTC) - segundos;
            String fraccion = m.group(2) == null ? "" : m.group(2).substring(1);
            return epoca * 1000 + Integer.parseInt((fraccion + "000").substring(0, 3));
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    /** true si el JSON trae, en cualquier parte, un escape \\uD800-\\uDFFF sin pareja. */
    private static boolean surrogateSuelto(String texto) {
        Matcher e = ESCAPE.matcher(texto);
        int altoHasta = -1;
        while (e.find()) {
            int codigo = e.group(1) == null ? -1 : Integer.parseInt(e.group(1), 16);
            boolean bajo = codigo >= 0xDC00 && codigo <= 0xDFFF;
            if (altoHasta != -1) {
                if (!(bajo && e.start() == altoHasta)) return true;
                altoHasta = -1;
            } else if (bajo) {
                return true;
            } else if (codigo >= 0xD800 && codigo <= 0xDBFF) {
                altoHasta = e.end();
            }
        }
        return altoHasta != -1;
    }
}
