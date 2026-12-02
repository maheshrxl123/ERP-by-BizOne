import type { Request, Response, NextFunction } from 'express';
import { getSupabaseAdmin } from './config.ts';
import { extractRequestIp } from './rateLimit.ts';

const STAFF_API_PREFIXES = [
  '/api/erp',
  '/api/admin',
  '/api/store-admin',
  '/api/integrations',
  '/api/files',
  '/api/backup',
  '/api/ai',
  '/api/messaging',
  '/api/einvoice',
  '/api/setup',
  '/api/locations',
  '/api/accounting',
  '/api/gst-returns',
  '/api/pos',
  '/api/online-payments',
  '/api/email-notifications',
  '/api/online-store',
  '/api/language',
];

export function isErpRequestPath(rawPath: string): boolean {
  const pathOnly = String(rawPath || '').split('?')[0].toLowerCase();
  if (pathOnly === '/api/integrations/google-drive/callback') {
    return false;
  }
  if (pathOnly === '/erp' || pathOnly.startsWith('/erp/') || pathOnly === '/erp.html') {
    return true;
  }
  return STAFF_API_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`)
  );
}

export interface IpAccessEvaluationInput {
  path: string;
  clientIp: string;
  allowedIps: string[];
  bypassEnv?: string;
  breakGlassTokenEnv?: string;
  breakGlassTokenHeader?: string;
  breakGlassIpEnv?: string;
}

export interface IpAccessEvaluationResult {
  allowed: boolean;
  isErpRequest: boolean;
  clientIp: string;
  reason: 'public_path' | 'env_bypass' | 'break_glass_token' | 'loopback' | 'break_glass_ip' | 'allowlist_empty' | 'allowlist_match' | 'blocked';
}

function normalizeIp(rawIp: string): string {
  let ip = String(rawIp || '').trim();
  if (!ip) return '';
  if (ip.toLowerCase().startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (parseIpv4ToUint32(mapped) !== null) {
      ip = mapped;
    }
  }
  return ip.toLowerCase();
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const oct = Number(part);
    if (!Number.isInteger(oct) || oct < 0 || oct > 255) return null;
    num = ((num << 8) | oct) >>> 0;
  }
  return num >>> 0;
}

function isIpv4InCidr(ipNum: number, networkNum: number, prefixLen: number): boolean {
  if (prefixLen === 0) return true;
  const mask = (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipNum & mask) >>> 0 === (networkNum & mask) >>> 0;
}

function isLoopbackOrPrivateIp(rawIp: string): boolean {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost' || ip === '::ffff:127.0.0.1') {
    return true;
  }
  const num = parseIpv4ToUint32(ip);
  if (num === null) return false;

  // 127.0.0.0/8 (loopback)
  if (isIpv4InCidr(num, 0x7f000000, 8)) return true;
  // 10.0.0.0/8 (RFC1918)
  if (isIpv4InCidr(num, 0x0a000000, 8)) return true;
  // 172.16.0.0/12 (RFC1918: 172.16.0.0 - 172.31.255.255)
  if (isIpv4InCidr(num, 0xac100000, 12)) return true;
  // 192.168.0.0/16 (RFC1918)
  if (isIpv4InCidr(num, 0xc0a80000, 16)) return true;
  // 100.64.0.0/10 (RFC6598 CGNAT / Tailscale: 100.64.0.0 - 100.127.255.255)
  if (isIpv4InCidr(num, 0x64400000, 10)) return true;

  return false;
}

function matchesAllowlistEntry(clientIp: string, entry: string): boolean {
  const normClient = normalizeIp(clientIp);
  const normEntry = normalizeIp(entry);
  if (!normClient || !normEntry) return false;
  if (normClient === normEntry) return true;

  const slashIdx = normEntry.indexOf('/');
  if (slashIdx <= 0) return false;

  const netStr = normEntry.slice(0, slashIdx).trim();
  const prefixStr = normEntry.slice(slashIdx + 1).trim();
  if (!/^\d{1,2}$/.test(prefixStr)) return false;
  const prefixLen = Number(prefixStr);
  if (prefixLen < 1 || prefixLen > 32) return false;

  const clientNum = parseIpv4ToUint32(normClient);
  const netNum = parseIpv4ToUint32(netStr);
  if (clientNum === null || netNum === null) return false;

  return isIpv4InCidr(clientNum, netNum, prefixLen);
}

export function evaluateIpAccess(input: IpAccessEvaluationInput): IpAccessEvaluationResult {
  const isErpRequest = isErpRequestPath(input.path);
  const clientIp = normalizeIp(input.clientIp) || '127.0.0.1';

  if (!isErpRequest) {
    return { allowed: true, isErpRequest: false, clientIp, reason: 'public_path' };
  }

  if (input.bypassEnv === 'true') {
    return { allowed: true, isErpRequest: true, clientIp, reason: 'env_bypass' };
  }

  if (
    input.breakGlassTokenEnv &&
    input.breakGlassTokenHeader &&
    input.breakGlassTokenHeader.trim() === input.breakGlassTokenEnv.trim()
  ) {
    return { allowed: true, isErpRequest: true, clientIp, reason: 'break_glass_token' };
  }

  if (isLoopbackOrPrivateIp(clientIp)) {
    return { allowed: true, isErpRequest: true, clientIp, reason: 'loopback' };
  }

  if (input.breakGlassIpEnv && clientIp === normalizeIp(input.breakGlassIpEnv)) {
    return { allowed: true, isErpRequest: true, clientIp, reason: 'break_glass_ip' };
  }

  const normalizedList = Array.isArray(input.allowedIps)
    ? input.allowedIps.map((ip) => normalizeIp(String(ip))).filter(Boolean)
    : [];

  if (normalizedList.length === 0 || normalizedList.includes('*') || normalizedList.includes('0.0.0.0')) {
    return { allowed: true, isErpRequest: true, clientIp, reason: 'allowlist_empty' };
  }

  if (normalizedList.some((entry) => matchesAllowlistEntry(clientIp, entry))) {
    return { allowed: true, isErpRequest: true, clientIp, reason: 'allowlist_match' };
  }

  return { allowed: false, isErpRequest: true, clientIp, reason: 'blocked' };
}

export async function requireIpAllowlist(req: Request, res: Response, next: NextFunction): Promise<void> {
  const path = req.originalUrl || req.path || req.url;
  if (!isErpRequestPath(path)) {
    next();
    return;
  }

  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  const clientIp = extractRequestIp(req);
  const preCheck = evaluateIpAccess({
    path,
    clientIp,
    allowedIps: [],
    bypassEnv: process.env.BYPASS_IP_ALLOWLIST,
    breakGlassTokenEnv: process.env.DECORBIZ_BREAKGLASS_TOKEN,
    breakGlassTokenHeader:
      typeof req.headers['x-break-glass-token'] === 'string'
        ? req.headers['x-break-glass-token']
        : undefined,
    breakGlassIpEnv: process.env.DECORBIZ_BREAKGLASS_IP,
  });

  if (
    preCheck.reason === 'env_bypass' ||
    preCheck.reason === 'break_glass_token' ||
    preCheck.reason === 'loopback' ||
    preCheck.reason === 'break_glass_ip'
  ) {
    next();
    return;
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    next();
    return;
  }

  try {
    const { data: biz, error: bizErr } = await admin
      .from('business')
      .select('allowed_ips')
      .eq('id', 1)
      .maybeSingle();

    if (bizErr) {
      res.status(503).json({
        error: 'Unable to verify IP allowlist policy. Please retry shortly or use break-glass recovery.',
      });
      return;
    }

    const allowedIps: string[] = Array.isArray(biz?.allowed_ips) ? biz.allowed_ips : [];
    const evaluation = evaluateIpAccess({
      path,
      clientIp,
      allowedIps,
      bypassEnv: process.env.BYPASS_IP_ALLOWLIST,
      breakGlassTokenEnv: process.env.DECORBIZ_BREAKGLASS_TOKEN,
      breakGlassTokenHeader:
        typeof req.headers['x-break-glass-token'] === 'string'
          ? req.headers['x-break-glass-token']
          : undefined,
      breakGlassIpEnv: process.env.DECORBIZ_BREAKGLASS_IP,
    });

    if (evaluation.allowed) {
      next();
      return;
    }

    // Fallback: if request carries a valid Bearer token for an active ERP staff member, permit access
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      try {
        const { data: userData } = await admin.auth.getUser(token);
        const u = userData?.user;
        const isCustomerToken =
          u?.app_metadata?.user_type === 'customer' ||
          u?.user_metadata?.user_type === 'customer' ||
          u?.user_metadata?.role === 'customer';
        if (u && !isCustomerToken) {
          const { data: profile } = await admin
            .from('profiles')
            .select('is_active')
            .eq('id', u.id)
            .maybeSingle();
          if (profile?.is_active) {
            next();
            return;
          }
        }
      } catch {
        // Ignore auth check error and fall through to 403
      }
    }

    res.status(403).json({
      error: `Access denied. IP address "${clientIp}" is not allowed in Settings > Security.`,
      clientIp,
    });
  } catch {
    res.status(503).json({
      error: 'Unable to verify IP allowlist policy. Please retry shortly or use break-glass recovery.',
    });
  }
}
