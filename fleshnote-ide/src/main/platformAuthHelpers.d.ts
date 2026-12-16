export const DEFAULT_PLATFORM_URL: string

export function normalizePlatformUrl(raw: string | undefined): string

export function generatePkcePair(): { verifier: string; challenge: string }

export function generateState(): string

export function sanitizeDeviceLabel(hostname: string | undefined): string

export function buildAppAuthUrl(params: {
  baseUrl: string
  redirectUri: string
  codeChallenge: string
  state: string
  deviceName?: string
}): string

export function buildMultipartFile(params: {
  fieldName: string
  filename: string
  contentType?: string
  data: Buffer | Uint8Array
}): { contentType: string; body: Buffer }
