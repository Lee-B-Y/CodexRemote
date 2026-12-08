package dev.codexmobile.remote;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.HttpsURLConnection;

/** Independent of Bridge, pairing and Desktop; all network URLs are fixed or strictly allowlisted. */
@CapacitorPlugin(name = "AppUpdates")
public class AppUpdatesPlugin extends Plugin {
    static final String PACKAGE_NAME = "dev.codexmobile.remote";
    static final String MANIFEST_URL = "https://codex.hitlee.de5.net/updates/android/latest.json";
    private static final long MAX_APK_BYTES = 160L * 1024 * 1024;
    private static final int MAX_MANIFEST_BYTES = 32 * 1024;
    private final AtomicBoolean downloading = new AtomicBoolean(false);

    @PluginMethod
    public void getVersion(PluginCall call) {
        try {
            PackageInfo current = currentPackage();
            JSObject version = new JSObject();
            version.put("packageName", current.packageName);
            version.put("versionCode", versionCode(current));
            version.put("versionName", current.versionName);
            call.resolve(version);
        } catch (Exception error) {
            reject(call, error);
        }
    }

    @PluginMethod
    public void checkForUpdate(PluginCall call) {
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                long deadline = SystemClock.elapsedRealtime() + 25_000;
                connection = open(MANIFEST_URL, MAX_MANIFEST_BYTES);
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                try (InputStream input = connection.getInputStream()) {
                    copyBounded(input, output, MAX_MANIFEST_BYTES, deadline);
                }
                JSObject manifest = new JSObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
                validateManifest(manifest);
                JSObject result = new JSObject();
                result.put("manifest", manifest);
                call.resolve(result);
            } catch (Exception error) {
                reject(call, error);
            } finally {
                if (connection != null) connection.disconnect();
            }
        }, "codex-update-check").start();
    }

    /** Only called by the explicit download/install button; never invoked during startup/checking. */
    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        JSObject manifest = call.getObject("manifest");
        try {
            validateManifest(manifest);
            if (manifest.getLong("versionCode") <= versionCode(currentPackage())) {
                throw new IllegalArgumentException("拒绝安装相同或更低版本");
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
                getActivity().runOnUiThread(() -> {
                    try {
                        Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + getContext().getPackageName()));
                        getActivity().startActivity(intent);
                        resolveStatus(call, "permissionRequired");
                    } catch (Exception error) {
                        reject(call, error);
                    }
                });
                return;
            }
        } catch (Exception error) {
            reject(call, error);
            return;
        }
        if (!downloading.compareAndSet(false, true)) {
            call.reject("已有更新正在下载，请等待完成");
            return;
        }
        new Thread(() -> downloadOnWorker(call, manifest), "codex-update-download").start();
    }

    private void downloadOnWorker(PluginCall call, JSObject manifest) {
        HttpURLConnection connection = null;
        File partial = null;
        try {
            String expectedHash = manifest.getString("sha256").toLowerCase(Locale.ROOT);
            File directory = new File(getContext().getCacheDir(), "app-updates");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IllegalStateException("无法创建更新缓存");
            File apk = new File(directory, "update-" + manifest.getLong("versionCode") + "-" + expectedHash + ".apk");
            if (!apk.isFile() || !expectedHash.equals(sha256(apk))) {
                long deadline = SystemClock.elapsedRealtime() + 180_000;
                connection = open(manifest.getString("apkUrl"), MAX_APK_BYTES);
                partial = File.createTempFile("download-", ".part", directory);
                try (InputStream input = connection.getInputStream(); OutputStream output = new FileOutputStream(partial)) {
                    copyBounded(input, output, MAX_APK_BYTES, deadline);
                }
                if (!expectedHash.equals(sha256(partial))) throw new IllegalArgumentException("安装包 SHA256 校验失败");
                validateApk(partial, manifest);
                if (apk.exists() && !apk.delete()) throw new IllegalStateException("无法替换更新缓存");
                if (!partial.renameTo(apk)) throw new IllegalStateException("无法保存更新缓存");
                partial = null;
            }
            // Re-validate cached files and the currently installed version before every installer launch.
            validateApk(apk, manifest);
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
            getActivity().runOnUiThread(() -> {
                try {
                    Intent installer = new Intent(Intent.ACTION_VIEW);
                    installer.setDataAndType(uri, "application/vnd.android.package-archive");
                    installer.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    getActivity().startActivity(installer);
                    resolveStatus(call, "installerOpened");
                } catch (Exception error) {
                    reject(call, error);
                } finally {
                    downloading.set(false);
                }
            });
        } catch (Exception error) {
            downloading.set(false);
            reject(call, error);
        } finally {
            if (connection != null) connection.disconnect();
            if (partial != null) partial.delete();
        }
    }

    static void validateManifest(JSONObject manifest) throws Exception {
        if (manifest == null || !(manifest.opt("schemaVersion") instanceof Number)
                || !"1".equals(manifest.opt("schemaVersion").toString())
                || !PACKAGE_NAME.equals(manifest.opt("packageName"))) {
            throw new IllegalArgumentException("更新清单格式、版本或包名无效");
        }
        Object code = manifest.opt("versionCode");
        if (!(code instanceof Number) || !code.toString().matches("[1-9][0-9]{0,9}")
                || ((Number) code).longValue() > 2_100_000_000L) throw new IllegalArgumentException("更新版本号无效");
        Object versionName = manifest.opt("versionName");
        if (!(versionName instanceof String) || ((String) versionName).trim().isEmpty()
                || ((String) versionName).length() > 80) throw new IllegalArgumentException("更新版本名称无效");
        Object hash = manifest.opt("sha256");
        if (!(hash instanceof String) || !((String) hash).matches("[A-Fa-f0-9]{64}")) {
            throw new IllegalArgumentException("更新 SHA256 无效");
        }
        if (manifest.has("notes") && (!(manifest.opt("notes") instanceof String)
                || manifest.getString("notes").length() > 8000)) throw new IllegalArgumentException("更新说明无效");
        Object url = manifest.opt("apkUrl");
        if (!(url instanceof String) || !isTrustedApkUrl((String) url)) throw new IllegalArgumentException("更新地址不在可信目录");
    }

    static boolean isTrustedApkUrl(String url) {
        return url != null && url.matches("https://codex\\.hitlee\\.de5\\.net/updates/android/[A-Za-z0-9][A-Za-z0-9._-]*\\.apk");
    }

    private static HttpURLConnection open(String url, long maxBytes) throws Exception {
        if (!MANIFEST_URL.equals(url) && !isTrustedApkUrl(url)) throw new IllegalArgumentException("不可信的更新地址");
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        if (!(connection instanceof HttpsURLConnection)) throw new IllegalArgumentException("更新必须通过 HTTPS");
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(15_000);
        connection.setUseCaches(false);
        connection.setRequestProperty("Cache-Control", "no-cache");
        try {
            int status = connection.getResponseCode();
            // Reject every redirect, including same-origin redirects, to keep the policy auditable.
            if (status != 200) throw new IllegalStateException("更新下载失败（HTTP " + status + "）");
            if (connection.getContentLengthLong() > maxBytes) throw new IllegalArgumentException("更新文件超过大小限制");
            return connection;
        } catch (Exception error) {
            connection.disconnect();
            throw error;
        }
    }

    private static void copyBounded(InputStream input, OutputStream output, long maximum, long deadline) throws Exception {
        byte[] buffer = new byte[64 * 1024];
        long total = 0;
        int size;
        while ((size = input.read(buffer)) != -1) {
            total += size;
            if (total > maximum) throw new IllegalArgumentException("更新文件超过大小限制");
            if (SystemClock.elapsedRealtime() > deadline) throw new IllegalStateException("更新下载超时，请重试");
            output.write(buffer, 0, size);
        }
        if (total == 0) throw new IllegalArgumentException("更新文件为空");
        output.flush();
    }

    @SuppressWarnings("deprecation")
    private PackageInfo currentPackage() throws PackageManager.NameNotFoundException {
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), flags);
    }

    @SuppressWarnings("deprecation")
    private void validateApk(File apk, JSONObject manifest) throws Exception {
        PackageManager manager = getContext().getPackageManager();
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo candidate = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        PackageInfo current = currentPackage();
        if (candidate == null || !PACKAGE_NAME.equals(current.packageName) || !current.packageName.equals(candidate.packageName)
                || versionCode(candidate) != manifest.getLong("versionCode")
                || versionCode(candidate) <= versionCode(current)
                || !manifest.getString("versionName").equals(candidate.versionName)) {
            throw new IllegalArgumentException("安装包包名或版本校验失败，拒绝覆盖安装");
        }
        Set<String> installedSigners = signerHashes(current);
        if (installedSigners.isEmpty() || !installedSigners.equals(signerHashes(candidate))) {
            throw new IllegalArgumentException("安装包签名与当前 App 不一致");
        }
    }

    @SuppressWarnings("deprecation")
    private static Set<String> signerHashes(PackageInfo info) throws Exception {
        Signature[] signatures = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners()
                : info.signatures;
        Set<String> result = new HashSet<>();
        if (signatures != null) {
            for (Signature signature : signatures) result.add(hex(MessageDigest.getInstance("SHA-256").digest(signature.toByteArray())));
        }
        return result;
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new java.io.FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int size;
            while ((size = input.read(buffer)) != -1) digest.update(buffer, 0, size);
        }
        return hex(digest.digest());
    }

    private static String hex(byte[] bytes) {
        StringBuilder value = new StringBuilder(bytes.length * 2);
        for (byte item : bytes) value.append(String.format(Locale.ROOT, "%02x", item & 0xff));
        return value.toString();
    }

    private static void resolveStatus(PluginCall call, String status) {
        JSObject result = new JSObject();
        result.put("status", status);
        call.resolve(result);
    }

    private static void reject(PluginCall call, Exception error) {
        call.reject(error.getMessage() == null ? "应用更新失败，请重试" : error.getMessage(), error);
    }
}
