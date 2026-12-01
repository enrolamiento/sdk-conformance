import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Corre Verificar.java contra vectors/webhooks.json:
 *   javac -encoding UTF-8 -d /tmp/clases Verificar.java RunVectors.java
 *   java -Dfile.encoding=UTF-8 -cp /tmp/clases RunVectors vectors/webhooks.json
 * Java no trae un parser de JSON: el de abajo, mínimo, lee los vectores y hace con el cuerpo verificado lo que la
 * guía le pide al integrador con su librería (Jackson, Gson): parsearlo y exigir un objeto con `evento` de texto.
 */
public final class RunVectors {
    public static void main(String[] args) throws Exception {
        Map<?, ?> vectores = (Map<?, ?>) new Json(Files.readString(Path.of(args[0]))).leer();
        List<?> casos = (List<?>) vectores.get("casos");
        int fallas = 0;
        for (Object o : casos) {
            Map<?, ?> caso = (Map<?, ?>) o;
            Map<?, ?> e = (Map<?, ?>) caso.get("entrada");
            Map<?, ?> esperado = (Map<?, ?>) caso.get("esperado");
            Map<String, String> cabeceras = new LinkedHashMap<>();
            ((Map<?, ?>) e.get("cabeceras")).forEach((k, v) -> cabeceras.put((String) k, (String) v));
            Object tolerancia = e.containsKey("toleranciaMs") ? e.get("toleranciaMs") : 300_000.0;
            String texto = Verificar.verificar(Base64.getDecoder().decode((String) e.get("cuerpoBase64")), cabeceras,
                    (String) e.get("secreto"), ((Double) e.get("ahora")).longValue(), ((Double) tolerancia).longValue());
            Object evento = texto == null ? null : comoEvento(texto);
            boolean bien = Boolean.TRUE.equals(esperado.get("valido"))
                    ? esperado.get("evento").equals(evento)
                    : evento == null;
            if (!bien) fallas++;
            System.out.println((bien ? "ok    " : "FALLA ") + caso.get("nombre"));
        }
        System.out.println((casos.size() - fallas) + "/" + casos.size() + " casos");
        System.exit(fallas > 0 || casos.isEmpty() ? 1 : 0);
    }

    private static Map<?, ?> comoEvento(String texto) {
        try {
            Object json = new Json(texto).leer();
            return json instanceof Map<?, ?> m && m.get("evento") instanceof String ? m : null;
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }

    /** Parser de JSON mínimo y estricto: objetos, listas, textos, números (como Double), true, false y null. */
    private static final class Json {
        private final String s;
        private int i;

        Json(String s) { this.s = s; }

        Object leer() {
            Object v = valor();
            espacios();
            if (i != s.length()) throw error();
            return v;
        }

        private Object valor() {
            espacios();
            if (i >= s.length()) throw error();
            char c = s.charAt(i);
            if (c == '{') return objeto();
            if (c == '[') return lista();
            if (c == '"') return texto();
            if (s.startsWith("true", i)) { i += 4; return Boolean.TRUE; }
            if (s.startsWith("false", i)) { i += 5; return Boolean.FALSE; }
            if (s.startsWith("null", i)) { i += 4; return null; }
            return numero();
        }

        private Map<String, Object> objeto() {
            Map<String, Object> m = new LinkedHashMap<>();
            i++;
            espacios();
            if (consumir('}')) return m;
            do {
                espacios();
                if (i >= s.length() || s.charAt(i) != '"') throw error();
                String clave = texto();
                espacios();
                if (!consumir(':')) throw error();
                m.put(clave, valor());
                espacios();
            } while (consumir(','));
            if (!consumir('}')) throw error();
            return m;
        }

        private List<Object> lista() {
            List<Object> l = new ArrayList<>();
            i++;
            espacios();
            if (consumir(']')) return l;
            do {
                l.add(valor());
                espacios();
            } while (consumir(','));
            if (!consumir(']')) throw error();
            return l;
        }

        private String texto() {
            StringBuilder b = new StringBuilder();
            i++;
            while (i < s.length()) {
                char c = s.charAt(i++);
                if (c == '"') return b.toString();
                if (c < 0x20) throw error();
                if (c != '\\') { b.append(c); continue; }
                if (i >= s.length()) throw error();
                char x = s.charAt(i++);
                switch (x) {
                    case '"', '\\', '/' -> b.append(x);
                    case 'b' -> b.append('\b');
                    case 'f' -> b.append('\f');
                    case 'n' -> b.append('\n');
                    case 'r' -> b.append('\r');
                    case 't' -> b.append('\t');
                    case 'u' -> {
                        if (i + 4 > s.length()) throw error();
                        b.append((char) Integer.parseInt(s.substring(i, i + 4), 16));
                        i += 4;
                    }
                    default -> throw error();
                }
            }
            throw error();
        }

        private Double numero() {
            int inicio = i;
            while (i < s.length() && "+-0123456789.eE".indexOf(s.charAt(i)) >= 0) i++;
            String n = s.substring(inicio, i);
            if (!n.matches("-?(0|[1-9]\\d*)(\\.\\d+)?([eE][+-]?\\d+)?")) throw error();
            return Double.valueOf(n);
        }

        private void espacios() {
            while (i < s.length() && " \t\n\r".indexOf(s.charAt(i)) >= 0) i++;
        }

        private boolean consumir(char c) {
            if (i < s.length() && s.charAt(i) == c) { i++; return true; }
            return false;
        }

        private IllegalArgumentException error() {
            return new IllegalArgumentException("JSON inválido en la posición " + i);
        }
    }
}
