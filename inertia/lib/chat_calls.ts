import { mergeMessages, type ChatMessage, type Page } from '@shared/ui/chat_thread'
import { client } from '~/client'
import { apiCall } from '~/lib/api'

/*
 * The three reads and the read mark of the chat window (docs/09 §13.12 rule 8; chat part C2),
 * which `useChatConversation` calls through `apiCall`, and the page they make of an answer. They
 * are here so that the hook is only what the window does with them, not how they are asked.
 */
export const READ_TIMEOUT_MS = 15_000

// `listMyConversations` takes `shop_slug` in its query, which its generated type leaves out (the
// controller reads the query itself), so the arguments are a variable: only a literal is checked
// for members the type lacks.
export function listConversations(shopSlug: string, signal: AbortSignal) {
  const args = { query: { shop_slug: shopSlug }, signal, timeout: READ_TIMEOUT_MS }
  return apiCall(() => client.request('listMyConversations', args))
}

// The same for `cursor` of `listConversationMessages`.
export function listMessages(conversationId: string, cursor: string | null, signal: AbortSignal) {
  const args = {
    params: { conversationId },
    query: cursor === null ? {} : { cursor },
    signal,
    timeout: READ_TIMEOUT_MS,
  }
  return apiCall(() => client.request('listConversationMessages', args))
}

export function markRead(conversationId: string, messageId: string) {
  return apiCall(() =>
    client.request('markConversationRead', {
      params: { conversationId },
      body: { last_message_id: messageId },
      // The page sent this by itself: it never counts as a seller's activity (docs/07 §3.4).
      headers: { 'X-Poll': '1' },
      timeout: READ_TIMEOUT_MS,
    })
  )
}

// The server answers newest first; the thread is oldest first.
export function pageOf(answer: {
  data: ChatMessage[]
  meta: { next_cursor: string | null }
}): Page {
  return { messages: mergeMessages<ChatMessage>([], answer.data), next: answer.meta.next_cursor }
}
