import { and, eq, inArray } from 'drizzle-orm'

import { db } from '@/db'
import { quotes, services } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { formatTw } from '@/lib/dates'
import { env, features } from '@/lib/env'
import { emailLayout, escapeHtml, sendMail } from '@/lib/mailer'
import { formatMoney } from '@/lib/money'
import { renderQuotePdf } from '@/lib/pdf/render'
import { isRenewalQuote, quoteSubjectName } from '@/lib/quote-display'
import { getSettings } from '@/lib/settings'
import type { ViolationType } from './actions/helpers'
import { quoteRecipients } from './queries'

/**
 * 把報價單寄給客戶。
 *
 * 這是系統唯一會主動對外送出東西的動作，呼叫端必須已經通過
 * 完整的授權檢查（LINE 簽章 + userId 白名單 + 一次性 token，
 * 或後台的登入 session）。這個函式本身不做授權判斷。
 *
 * 信件內文刻意精簡，細節全部放 PDF —— 這是台灣報價單的慣例，
 * 客戶通常會把 PDF 直接轉給會計。
 */

export type SendResult =
  | { ok: true; recipients: string[]; quoteNo: string; total: string }
  | { ok: false; error: string; violationType: ViolationType }

const SENDABLE = ['draft', 'pending_approval'] as const
type SendableStatus = (typeof SENDABLE)[number]

export type SendOptions = {
  /**
   * 允許從哪些狀態寄出。後台寄出 = 草稿、等你確認都可以（預設）；
   * LINE 確認只能是 ['pending_approval']：token 被消耗之後、搶佔之前，報價單可能剛被編輯
   * 並退回草稿（內容和 LINE 上看到的不同），這時絕不能寄出。
   */
  fromStatuses?: readonly SendableStatus[]
}

/**
 * 寄出流程：驗證 → 搶佔 → 產 PDF 寄信 → 推進服務項目狀態。
 *
 * 搶佔（R6）：先以條件式 UPDATE 把報價單改成 sent，影響 0 列代表另一個請求已經
 * 在寄了（連點兩下、後台與 LINE 同時按），這次直接回 QUOTE_ALREADY_SENT，
 * 不會寄出第二封。寄信失敗再把狀態還原，報價單維持原狀可以重寄。
 */
export async function sendQuoteToClient(
  quoteId: string,
  actor: string,
  options: SendOptions = {},
): Promise<SendResult> {
  const fromStatuses = options.fromStatuses ?? SENDABLE
  const notSendable = { ok: false, error: '這張報價單目前的狀態不能寄出。', violationType: 'INVALID_QUOTE_STATUS' } as const
  const alreadySent = { ok: false, error: '這張報價單已經寄出過了，沒有重複寄送。', violationType: 'QUOTE_ALREADY_SENT' } as const
  const noRecipient = {
    ok: false,
    error: '這個客戶沒有設定報價單收件人，請先到客戶頁面補上聯絡人 Email',
    violationType: 'NO_RECIPIENT',
  } as const

  // 預檢：只為了快速回覆明確的錯誤。這裡讀到的內容不拿來寄信（見下方搶佔後重讀）
  const precheck = await db.query.quotes.findFirst({
    where: eq(quotes.id, quoteId),
    columns: { status: true, sentAt: true, clientId: true },
  })
  if (!precheck) return { ok: false, error: '找不到這張報價單', violationType: 'NOT_FOUND' }
  if (precheck.status === 'sent' || precheck.sentAt) return alreadySent
  if (!(fromStatuses as readonly string[]).includes(precheck.status)) return notSendable
  if ((await quoteRecipients(precheck.clientId)).length === 0) return noRecipient
  if (!features.email) {
    return { ok: false, error: '尚未設定寄信服務（Resend），無法寄出。', violationType: 'MAIL_NOT_CONFIGURED' }
  }

  /**
   * 搶佔：只有一個請求能把這張單改成已寄出。
   * 在交易裡先 SELECT … FOR UPDATE：編輯（src/server/quotes/edit.ts）持有列鎖時會等它提交，
   * 讀到的是提交後的狀態——編輯把等你確認退回草稿時，LINE 路徑（只收 pending_approval）會撲空。
   */
  const claim = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ status: quotes.status, sentAt: quotes.sentAt })
      .from(quotes)
      .where(eq(quotes.id, quoteId))
      .for('update')
    if (!row) return { ok: false as const, error: notSendable }
    if (row.status === 'sent' || row.sentAt) return { ok: false as const, error: alreadySent }
    if (!(fromStatuses as readonly string[]).includes(row.status)) {
      return { ok: false as const, error: notSendable }
    }
    await tx
      .update(quotes)
      .set({ status: 'sent', sentAt: new Date(), updatedAt: new Date() })
      .where(eq(quotes.id, quoteId))
    return { ok: true as const, previousStatus: row.status as SendableStatus }
  })
  if (!claim.ok) return claim.error

  /**
   * 搶佔成功之後才讀報價單與收件人：搶佔前讀的可能是編輯（例如換客戶、改金額）提交前的舊資料，
   * 用它寄信會寄給舊客戶、內文是舊合計。狀態已是 sent，之後的編輯一律被擋，這裡讀到的就是最終內容。
   */
  const quote = (await db.query.quotes.findFirst({
    where: eq(quotes.id, quoteId),
    with: { client: true, site: true, project: true },
  }))!
  const previousStatus = claim.previousStatus

  const release = () =>
    db
      .update(quotes)
      .set({ status: previousStatus, sentAt: null, sentTo: null, updatedAt: new Date() })
      .where(eq(quotes.id, quoteId))

  const recipients = await quoteRecipients(quote.clientId)
  if (recipients.length === 0) {
    await release()
    return noRecipient
  }
  await db.update(quotes).set({ sentTo: recipients }).where(eq(quotes.id, quoteId))

  const settings = await getSettings()

  let pdf: { buffer: Buffer; filename: string }
  try {
    pdf = await renderQuotePdf(quoteId)
  } catch (error) {
    await release()
    return {
      ok: false,
      error: `產生 PDF 失敗：${error instanceof Error ? error.message : String(error)}`,
      violationType: 'MAIL_SEND_FAILED',
    }
  }

  const company = settings.companyName ?? ''
  const total = formatMoney(quote.total, quote.currency)
  const subject = quoteSubjectName(quote)
  // 專案報價不是續約，信件不寫「續約」
  const kind = isRenewalQuote(quote) ? '續約報價單' : '報價單'

  const mail = await sendMail({
    to: recipients,
    replyTo: settings.companyEmail ?? undefined,
    subject: `${quote.client.name} ${subject} ${kind}（${quote.quoteNo}）`,
    html: emailLayout(
      kind,
      `<p>${escapeHtml(quote.client.name)} 您好：</p>
<p>
  隨信附上「${escapeHtml(subject)}」的${kind}，
  合計 <strong>${total}</strong>，報價有效期限至
  <strong>${formatTw(quote.validUntil)}</strong>。
</p>
<p>詳細項目與服務期間請見附件 PDF。如有任何問題，歡迎直接回覆本信。</p>
<p style="margin-top:24px;color:#667085;">${escapeHtml(company)}</p>`,
    ),
    text: `${quote.client.name} 您好：

隨信附上「${subject}」的${kind}（${quote.quoteNo}），
合計 ${total}，報價有效期限至 ${formatTw(quote.validUntil)}。

詳細項目與服務期間請見附件 PDF。如有任何問題，歡迎直接回覆本信。

${company}`,
    attachments: [{ filename: pdf.filename, content: pdf.buffer }],
  })

  if (!mail.ok) {
    const reason =
      'skipped' in mail && mail.skipped ? mail.reason : 'error' in mail ? mail.error : '未知錯誤'
    await release()
    await logActivity(actor, 'quote.send_failed', 'quote', quoteId, {
      quoteNo: quote.quoteNo,
      reason,
    })
    return { ok: false, error: `寄送失敗：${reason}`, violationType: 'MAIL_SEND_FAILED' }
  }

  // 寄出時間在搶佔時、收件人在搶佔後寫入；這裡補上確認時間
  await db
    .update(quotes)
    .set({ approvedAt: new Date(), updatedAt: new Date() })
    .where(eq(quotes.id, quoteId))

  await db
    .update(services)
    .set({ renewalState: 'sent', updatedAt: new Date() })
    .where(eq(services.currentQuoteId, quoteId))

  await logActivity(actor, 'quote.sent', 'quote', quoteId, {
    quoteNo: quote.quoteNo,
    client: quote.client.name,
    recipients,
    total: quote.total,
  })

  return {
    ok: true,
    recipients,
    quoteNo: quote.quoteNo,
    total,
  }
}

/** 後台「取消這張報價單」可以取消的狀態（與報價單頁顯示按鈕的條件一致） */
export const CANCELLABLE = ['draft', 'pending_approval', 'sent', 'accepted'] as const

/** 取消報價單（後台按鈕或 LINE 取消）：作廢並把項目釋放回待處理 */
export async function cancelQuote(
  quoteId: string,
  actor: string,
  options: {
    /** LINE 的取消按鈕只能取消還在等你確認的單：['pending_approval'] */
    fromStatuses?: readonly (typeof CANCELLABLE)[number][]
  } = {},
): Promise<{ ok: true; quoteNo: string } | { ok: false; error: string; reason?: 'bad_state' }> {
  const quote = await db.query.quotes.findFirst({
    where: eq(quotes.id, quoteId),
  })
  if (!quote) return { ok: false, error: '找不到這張報價單' }
  const fromStatuses = options.fromStatuses ?? CANCELLABLE

  // 條件式 UPDATE：編輯持有列鎖時會等它提交，再以提交後的狀態判斷（等你確認被退回草稿 → LINE 取消撲空）
  const cancelled = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(quotes)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(quotes.id, quoteId), inArray(quotes.status, [...fromStatuses])))
      .returning({ id: quotes.id })
    if (!row) return false

    // 釋放項目，讓下一個週期能重新擬草稿
    await tx
      .update(services)
      .set({
        currentQuoteId: null,
        renewalState: 'upcoming',
        updatedAt: new Date(),
      })
      .where(eq(services.currentQuoteId, quoteId))
    return true
  })
  if (!cancelled) {
    return { ok: false, error: '這張報價單的狀態已經變更，沒有取消。', reason: 'bad_state' }
  }

  await logActivity(actor, 'quote.cancelled', 'quote', quoteId, {
    quoteNo: quote.quoteNo,
  })

  return { ok: true, quoteNo: quote.quoteNo }
}

export const APP_URL = env.APP_URL
