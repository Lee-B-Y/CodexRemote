package dev.codexmobile.remote;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class AppUpdatesPluginTest {
    private JSONObject release() throws Exception {
        return new JSONObject()
                .put("schemaVersion", 1)
                .put("packageName", "dev.codexmobile.remote")
                .put("versionCode", 1204)
                .put("versionName", "0.3.8-lee.4")
                .put("apkUrl", "https://codex.hitlee.de5.net/updates/android/codexremote-1204.apk")
                .put("sha256", "a".repeat(64));
    }

    @Test
    public void acceptsCanonicalManifestWithOptionalPlainTextNotes() throws Exception {
        AppUpdatesPlugin.validateManifest(release());
        AppUpdatesPlugin.validateManifest(release().put("notes", "独立应用更新"));
    }

    @Test
    public void rejectsMalformedVersionsPackageHashesAndNotesBeforeDownload() throws Exception {
        assertThrows(Exception.class, () -> AppUpdatesPlugin.validateManifest(null));
        for (Object code : new Object[] { 0, -1, 1204.5, "1204", 2_100_000_001L }) {
            assertThrows(Exception.class, () -> AppUpdatesPlugin.validateManifest(release().put("versionCode", code)));
        }
        assertThrows(Exception.class, () -> AppUpdatesPlugin.validateManifest(release().put("schemaVersion", 2)));
        assertThrows(Exception.class, () -> AppUpdatesPlugin.validateManifest(release().put("packageName", "dev.other.app")));
        assertThrows(Exception.class, () -> AppUpdatesPlugin.validateManifest(release().put("sha256", "z".repeat(64))));
        assertThrows(Exception.class, () -> AppUpdatesPlugin.validateManifest(release().put("notes", JSONObject.NULL)));
        assertThrows(Exception.class, () -> AppUpdatesPlugin.validateManifest(release().put("notes", "a".repeat(8001))));
    }

    @Test
    public void rejectsUrlConfusionBeforeOpeningAnyConnection() {
        assertTrue(AppUpdatesPlugin.isTrustedApkUrl("https://codex.hitlee.de5.net/updates/android/codexremote-1204.apk"));
        for (String url : new String[] {
                "http://codex.hitlee.de5.net/updates/android/app.apk",
                "https://evil.example/updates/android/app.apk",
                "https://codex.hitlee.de5.net.evil.example/updates/android/app.apk",
                "https://user@codex.hitlee.de5.net/updates/android/app.apk",
                "https://codex.hitlee.de5.net:444/updates/android/app.apk",
                "https://codex.hitlee.de5.net/updates/android/../app.apk",
                "https://codex.hitlee.de5.net/updates/android/%2e%2e/app.apk",
                "https://codex.hitlee.de5.net/updates/android/app.apk?redirect=evil",
                "https://codex.hitlee.de5.net/updates/android/app.apk#fragment"
        }) assertFalse(url, AppUpdatesPlugin.isTrustedApkUrl(url));
    }
}
