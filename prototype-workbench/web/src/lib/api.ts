export async function api<T = unknown>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: options?.body ? { 'Content-Type': 'application/json', ...(options.headers || {}) } : options?.headers,
  });
  if (!res.ok) throw new Error(`请求失败 (${res.status})`);
  return res.json() as Promise<T>;
}

export function apiPost<T = unknown>(url: string, body: unknown): Promise<T> {
  return api<T>(url, { method: 'POST', body: JSON.stringify(body) });
}

export function apiPatch<T = unknown>(url: string, body: unknown): Promise<T> {
  return api<T>(url, { method: 'PATCH', body: JSON.stringify(body) });
}

export function apiDelete<T = unknown>(url: string): Promise<T> {
  return api<T>(url, { method: 'DELETE' });
}
