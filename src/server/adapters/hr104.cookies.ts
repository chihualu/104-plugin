// Older records flattened Set-Cookie attributes into the outgoing Cookie header.
// Keep opaque values (including '=' and percent escapes) exactly as received.
const attribute = /^(?:path|domain|expires|max-age|secure|httponly|samesite|priority|partitioned|version|comment)$/i;

export function mergeCookies(current?: string | null, incoming?: string[] | string): string {
  const jar = new Map<string, string>();
  function apply(pair: string, attributes: string[]) {
    const at = pair.indexOf('=');
    if (at < 1) return;
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    if (attribute.test(name) || !/^[\w!#$%&'*+.^|~-]+$/.test(name) || /[^\x21-\x7e]|[,;\\]/.test(value)) return;
    const age = attributes.find(a => /^max-age=-?\d+$/i.test(a));
    const expires = attributes.find(a => /^expires=/i.test(a));
    if (age ? Number(age.slice(8)) <= 0 : expires && Date.parse(expires.slice(8)) <= Date.now()) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
  for (const pair of current?.split(';') ?? []) apply(pair, []);
  for (const header of typeof incoming === 'string' ? [incoming] : incoming ?? []) {
    const [pair, ...attrs] = header.split(';').map(s => s.trim());
    apply(pair, attrs);
  }
  return Array.from(jar, ([key, value]) => key + '=' + value).join('; ');
}
