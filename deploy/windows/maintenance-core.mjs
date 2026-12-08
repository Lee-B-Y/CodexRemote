import { createHash, verify } from "node:crypto";

export const UPDATE_BASE = "https://codex.hitlee.de5.net/updates/windows/";
export const MAX_ARTIFACT = 160 * 1024 * 1024;
export const MAX_MANIFEST = 32 * 1024;

function decode(value) {
  if (typeof value !== "string" || !value || Buffer.from(value, "base64").toString("base64") !== value)
    throw Error("Invalid signature envelope");
  return Buffer.from(value, "base64");
}

export function validateManifest(bytes, publicKey) {
  if (bytes.length > MAX_MANIFEST) throw Error("Manifest too large");
  const envelope = JSON.parse(bytes.toString("utf8"));
  if (Object.keys(envelope).sort().join(",") !== "signature,signed") throw Error("Invalid signature envelope");
  const raw = decode(envelope.signed);
  const signature = decode(envelope.signature);
  if (signature.length !== 64 || !verify(null, raw, publicKey, signature)) throw Error("Invalid release signature");
  const release = JSON.parse(raw.toString("utf8"));
  if (Object.keys(release).sort().join(",") !== "artifact,bytes,product,schemaVersion,sequence,sha256,version"
    || release.schemaVersion !== 1 || release.product !== "codexremote-windows"
    || !Number.isSafeInteger(release.sequence) || release.sequence < 1 || release.sequence > 2100000000
    || typeof release.version !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/.test(release.version)
    || !Number.isSafeInteger(release.bytes) || release.bytes < 1 || release.bytes > MAX_ARTIFACT
    || typeof release.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(release.sha256)) throw Error("Invalid release manifest");
  if (release.artifact !== `codexremote-windows-${release.sequence}-${release.sha256.slice(0, 12)}.zip`)
    throw Error("Invalid release artifact");
  return release;
}

export function validateArtifact(release, bytes) {
  if (bytes.length !== release.bytes || createHash("sha256").update(bytes).digest("hex") !== release.sha256)
    throw Error("Release size or hash mismatch");
}

export function chooseMaintenance({ release, highest, desktopClosed, quiet, ownerDrift }) {
  if (!desktopClosed || !quiet) return [];
  return [...(ownerDrift ? ["appserver"] : []), ...(release?.sequence > highest ? ["bridge"] : [])];
}

export async function applyRelease(state, sequence, { save, switchTo, verify }) {
  const pending = { active: state.active, highest: sequence, pending: sequence };
  save(pending);
  try {
    await switchTo(sequence);
    await verify(sequence);
    save({ active: sequence, highest: sequence });
  } catch (error) {
    // Keep the pending journal if recovery fails. The next run retries recovery.
    await switchTo(state.active);
    save({ active: state.active, highest: sequence });
    throw error;
  }
}
