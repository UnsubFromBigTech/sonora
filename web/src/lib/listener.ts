// HTTP cookies span ports. Use only the current local instance's marker, never its session cookie.
export function listener(): string | undefined {
  const prefix = location.protocol === 'https:' ? '__Host-' : `sonora_local_${location.port || '80'}_`;
  return document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix + 'listener='))
    ?.split('=')[1];
}
