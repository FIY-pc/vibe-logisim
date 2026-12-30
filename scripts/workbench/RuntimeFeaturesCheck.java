import java.nio.charset.Charset;
import java.nio.file.spi.FileSystemProvider;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;
import javax.tools.ToolProvider;

/** Exercise providers that are invisible to static analysis of the bridge. */
public final class RuntimeFeaturesCheck {
    public static void main(String[] args) {
        var languages = Arrays.stream(Locale.getAvailableLocales())
                .map(Locale::getLanguage).collect(Collectors.toSet());
        if (!languages.containsAll(Set.of("de", "el", "en", "es", "fr", "it", "pt", "ru", "zh"))
                || languages.contains("ja"))
            throw new AssertionError("Unexpected locale selection: " + languages);
        if (!Charset.isSupported("x-windows-950") || !Charset.isSupported("GB18030"))
            throw new AssertionError("Missing character set provider");
        if (ToolProvider.getSystemJavaCompiler() == null)
            throw new AssertionError("Missing compiler implementation");
        if (FileSystemProvider.installedProviders().stream().noneMatch(p -> p.getScheme().equals("jar")))
            throw new AssertionError("Missing ZIP filesystem provider");
    }
}
