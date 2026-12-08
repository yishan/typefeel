/**
 * Computes a deterministic SHA-256 hash formatted as an ETag.
 */
export async function computeEtag(content) {
  const data = typeof content === 'string'
    ? new TextEncoder().encode(content)
    : content instanceof Uint8Array
      ? content
      : new TextEncoder().encode(JSON.stringify(content));

  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  return `W/"${hex.slice(0, 32)}"`;
}
