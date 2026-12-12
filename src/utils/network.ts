const RAW_SERVER_URL = (import.meta.env.VITE_SERVER_URL || '').trim().replace(/\/+$/, '');

export function getServerBaseUrl(): string {
  return RAW_SERVER_URL;
}

export function getApiUrl(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (RAW_SERVER_URL) {
    return `${RAW_SERVER_URL}${cleanPath}`;
  }
  return cleanPath;
}

export function getWsUrl(path = '/ws'): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (RAW_SERVER_URL) {
    try {
      const parsed = new URL(RAW_SERVER_URL);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${parsed.host}${cleanPath}`;
    } catch {
      // fall back to window.location
    }
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${cleanPath}`;
}

export function resolveMediaUrl(url?: string): string | undefined {
  if (!url) return url;
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('blob:') || url.startsWith('data:')) {
    return url;
  }
  if (RAW_SERVER_URL && url.startsWith('/')) {
    return `${RAW_SERVER_URL}${url}`;
  }
  return url;
}
