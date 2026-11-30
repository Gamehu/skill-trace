/** Session ids are agent-prefixed single path segments; keep their colon intact for wouter's decodeURI. */
export function sessionPath(id: string): string {
  return `/sessions/${id}`
}

/** Builds the detail API URL using the same id contract as sessionPath. */
export function sessionApiPath(id: string, query: string): string {
  return `/api/sessions/${id}${query ? `?q=${encodeURIComponent(query)}` : ''}`
}
