export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** `api`, but an answer the server says is still `tag` comes back without its body. `reached` runs as the answer begins. */
export async function apiSince<T>(url: string, tag: string | undefined, options?: RequestInit, reached?: (response: Response) => void): Promise<{ value?: T; tag?: string }> {
  const response = await fetch(url, { ...options, ...(tag ? { headers: { 'If-None-Match': tag } } : {}) })
  reached?.(response)
  if (response.status === 304) return { tag }
  return { value: await answer<T>(response), tag: response.headers?.get('ETag') ?? undefined }
}

export async function api<T>(url: string, options?: RequestInit): Promise<T> {
  return answer<T>(await fetch(url, options))
}

async function answer<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}))
    throw new ApiError(response.status, problem.error ?? 'เชื่อมต่อไม่สำเร็จ')
  }
  return response.status === 204 ? undefined as T : response.json()
}

export function json(body: object, method = 'POST'): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export function commandId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
