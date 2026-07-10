/**
 * JSON (de)serialization for task inputs, results, and errors. Inputs and
 * results must be JSON-serializable — that is the persistence contract that
 * makes resume possible, and it is enforced uniformly even for memory runs.
 */

export function encodeInput(value: unknown): string {
  const json = JSON.stringify(value)
  if (json === undefined) {
    throw new TypeError('task input must be JSON-serializable (got undefined/function/symbol)')
  }
  return json
}

export function encodeResult(value: unknown): string | null {
  try {
    const json = JSON.stringify(value)
    return json === undefined ? null : json
  } catch {
    return null
  }
}

export function decode<T>(json: string | null): T | undefined {
  if (json === null) return undefined
  return JSON.parse(json) as T
}
