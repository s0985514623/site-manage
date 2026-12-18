import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'

import { bearerToken, verifyApiToken } from '@/server/api-tokens'
import { contextFromToken } from './context'
import type { AnyToolDef } from './registry'
import { createMcpServer } from './server'

/**
 * /api/mcp 的處理流程（route.ts 只轉呼叫這裡；測試可注入工具清單）。
 *
 *   POST → 驗證 Bearer 權杖（失敗回 401，不解析 body）→ 檢查大小 → 新建 server + transport 處理
 *   其他 → 405
 *
 * stateless + JSON 回應：不發 session id、不開 SSE 串流，每個請求獨立。
 */

/** 近況文字 5000 字 + 報價明細綽綽有餘；之後開放圖片再調 */
export const MAX_BODY_BYTES = 256 * 1024

function jsonRpcError(status: number, code: number, message: string, headers?: HeadersInit) {
  return Response.json(
    { jsonrpc: '2.0', error: { code, message }, id: null },
    { status, headers: { 'Cache-Control': 'no-store', ...headers } },
  )
}

export function methodNotAllowed(): Response {
  return jsonRpcError(405, -32000, 'Method not allowed.', { Allow: 'POST' })
}

function tooLarge(): Response {
  return jsonRpcError(413, -32000, 'Request body too large.')
}

/**
 * 邊讀邊累計位元組，超過上限立即中止讀取並回 null。
 * Content-Length 可以謊報或不帶（chunked），所以不能只看 header，也不能先整包讀完再量。
 */
export async function readBodyWithLimit(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function handleMcpPost(request: Request, tools?: readonly AnyToolDef[]): Promise<Response> {
  const token = await verifyApiToken(bearerToken(request))
  if (!token) return jsonRpcError(401, -32001, 'Unauthorized')

  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > MAX_BODY_BYTES) return tooLarge()
  const body = await readBodyWithLimit(request, MAX_BODY_BYTES)
  if (body === null) return tooLarge()
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return jsonRpcError(400, -32700, 'Parse error')
  }

  const server = createMcpServer(contextFromToken(token), tools)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  try {
    await server.connect(transport)
    return await transport.handleRequest(request, { parsedBody: parsed })
  } finally {
    // JSON 模式下 handleRequest 回來時回應已經組好
    void transport.close()
    void server.close()
  }
}
