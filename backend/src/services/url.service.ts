export interface ParsedUrlResult {
  raw: string;
  normalizedUrl: string | null;
  status: 'valid' | 'invalid' | 'duplicate_in_input';
  reason?: string;
}

const ALLOWED_TIKTOK_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
]);

export function normalizeTikTokUrl(rawInput: string): {
  normalizedUrl: string | null;
  reason?: string;
} {
  const cleaned = rawInput.trim().replace(/^["'<]+|["'>,;]+$/g, '');
  if (!cleaned) {
    return { normalizedUrl: null, reason: 'Empty line' };
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return { normalizedUrl: null, reason: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { normalizedUrl: null, reason: 'URL must use http or https' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_TIKTOK_HOSTS.has(host)) {
    return { normalizedUrl: null, reason: 'URL must be a TikTok link' };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (!normalizedPath || normalizedPath === '/') {
    return { normalizedUrl: null, reason: 'Missing TikTok video path' };
  }

  // Canonicalize protocol & host for consistent duplicate detection while keeping video path.
  const canonicalHost = host === 'm.tiktok.com' ? 'www.tiktok.com' : host;
  return {
    normalizedUrl: `https://${canonicalHost}${normalizedPath}`,
  };
}

function stitchWrappedUrlLines(lines: string[]): string[] {
  const stitched: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const prev = stitched[stitched.length - 1];
    const isWrappedQueryContinuation =
      prev !== undefined &&
      !/^https?:\/\//i.test(trimmed) &&
      (prev.endsWith('?') || prev.endsWith('&') || /^[a-z0-9_]+=[^/]+$/i.test(trimmed) || trimmed.includes('='));

    if (isWrappedQueryContinuation) {
      stitched[stitched.length - 1] = `${prev}${trimmed}`;
    } else {
      stitched.push(trimmed);
    }
  }

  return stitched;
}

export function parseBulkUrls(input: string | string[]): ParsedUrlResult[] {
  const rawSplit = Array.isArray(input)
    ? input
    : input
        .split(/[\r\n\s]+/)
        .map((line) => line.trim())
        .filter(Boolean);

  const rawLines = Array.isArray(input) ? rawSplit : stitchWrappedUrlLines(rawSplit);

  const seen = new Set<string>();
  const results: ParsedUrlResult[] = [];

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const { normalizedUrl, reason } = normalizeTikTokUrl(trimmed);
    if (!normalizedUrl) {
      results.push({
        raw: trimmed,
        normalizedUrl: null,
        status: 'invalid',
        reason,
      });
      continue;
    }

    if (seen.has(normalizedUrl)) {
      results.push({
        raw: trimmed,
        normalizedUrl,
        status: 'duplicate_in_input',
        reason: 'Duplicate within pasted list',
      });
      continue;
    }

    seen.add(normalizedUrl);
    results.push({
      raw: trimmed,
      normalizedUrl,
      status: 'valid',
    });
  }

  return results;
}
