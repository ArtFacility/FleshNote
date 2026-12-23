const DEFAULT_PLATFORM_BASE = 'https://app.fleshnote.org'

/**
 * Returns the platform welcome URL and opens it in the system browser when an
 * API response reports `birth_date_required` or `handle_required`.
 * @param {{ code?: string } | null | undefined} res
 * @param {string | null | undefined} baseUrl
 * @returns {string | null}
 */
export function maybeOpenPlatformAction(res, baseUrl) {
  if (!res || (res.code !== 'birth_date_required' && res.code !== 'handle_required')) {
    return null
  }
  const base = (baseUrl || DEFAULT_PLATFORM_BASE).replace(/\/+$/, '')
  const url = `${base}/welcome`
  window.api?.platformOpenUrl?.(url)
  return url
}
