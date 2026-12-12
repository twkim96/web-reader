// HTTP LAN previews still verify all catalog shards and use identical alias IDs.
export async function catalogHash(text: string): Promise<string> {
  const input = new TextEncoder().encode(text);
  const bytes = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', input))
    : (await import('@noble/hashes/sha2.js')).sha256(input);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
