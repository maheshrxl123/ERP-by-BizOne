export function extractBillShareTokenFromUrl(pathname: string, search: string): string {
  try {
    const params = new URLSearchParams(search || '');
    const queryToken = params.get('share')?.trim() || '';
    if (queryToken) return queryToken;
  } catch {
    // Ignore malformed query string
  }

  const cleanPath = String(pathname || '/').replace(/\/+$/, '');
  const match = /^\/(?:ERP\/)?share\/([^/]+)$/i.exec(cleanPath);
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }
  return '';
}

export function buildBillShareUrl(origin: string, token: string): string {
  const cleanOrigin = String(origin || '').replace(/\/+$/, '');
  return `${cleanOrigin}/?share=${encodeURIComponent(token)}`;
}

export function isBillShareRequest(
  reqPath: string,
  query?: Record<string, unknown>
): boolean {
  const clean = (reqPath || '/').split('?')[0];
  if (/^\/(?:erp\/)?share\/[^/]+\/?$/i.test(clean)) {
    return true;
  }
  const rawShare = query?.share;
  const shareVal = Array.isArray(rawShare) ? rawShare[0] : rawShare;
  return typeof shareVal === 'string' && shareVal.trim().length > 0;
}
