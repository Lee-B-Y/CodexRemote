/** Shared-owner RPC stays on this machine and never carries URL credentials. */
export function loopbackAppServerUrl(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "ws:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || url.username || url.password || url.search || url.hash || url.pathname !== "/" || !url.port)
      throw Error();
    return url.href;
  } catch { throw Error("CMR_APP_SERVER_WS_URL must be a loopback ws://IP:PORT URL without credentials, query, or fragment."); }
}
