import { useState } from 'react'
import { menuShows, type BlockRow } from '@shared/ui/chat_block'
import { guestPress, stillOpen, type ChatClosed } from '@shared/ui/guest_chat'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { pressIo } from '~/lib/guest_press'

/*
 * The calls of the ⋮ menu in the chat window, and of "Unblock" under the note of an own block
 * (docs/08 §3.1 "The ⋮ menu, blocks and emails in chat"; docs/09 §13.12 rule 16; chat part C6):
 * `setConversationEmails`, `blockConversation` and `unblockConversation`. `useChatConversation` is
 * its only caller. Like `useChatSend` it looks at the open conversation and never sets it: what an
 * answer said goes to `answered`, `dropChat` and the others.
 *
 * - They have a mutation of their own, so a send on its way and a call here do not wait for each
 *   other; one of them runs at a time.
 * - A guest's are presses (`guestPress`, rule 14): the 403 of a stale page makes one read and the
 *   call goes once more, and a 401 means that the chat is gone.
 * - Nothing shows before the answer. One that comes when its chat was dropped, or another took its
 *   place, changes nothing.
 */
const WRITE_TIMEOUT_MS = 30_000

type MenuCall = 'emails' | 'block' | 'unblock'

// What a refused call leaves above the composer: "That didn't work. …", or the line with "Get a code".
type MenuNotice = 'failed' | 'show_address'

export function useChatMenu(input: {
  shopSlug: string
  signedIn: boolean
  // The conversation on the screen: the notice goes with it.
  conversationId: string | null
  // Set by the reads and only looked at here.
  session: { readonly current: AbortController | null }
  openId: { readonly current: string | null }
  answered: (change: Partial<BlockRow>) => void
  signedOut: () => void
  setClosed: (closed: ChatClosed) => void
  // The chat is not this browser's any more.
  lost: () => void
}) {
  const { shopSlug, signedIn, conversationId, session, openId } = input
  const { answered, signedOut, setClosed, lost } = input
  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  const [running, setRunning] = useState<MenuCall | null>(null)
  const [notice, setNotice] = useState<{ kind: MenuNotice; conversationId: string } | null>(null)
  // Adjusted while rendering, so that the notice is not there again when the same chat opens later.
  if (notice !== null && notice.conversationId !== conversationId) setNotice(null)

  async function press(what: {
    call: MenuCall
    request: (id: string) => Promise<unknown>
    change: Partial<BlockRow>
    // Said politely once it is done; a block says nothing, since its note does.
    done: string | null
  }) {
    const { call, request, change, done } = what
    const asked = session.current
    const id = openId.current
    if (asked === null || id === null) return
    const send = () => request(id)
    const pressed = signedIn
      ? null
      : guestPress({ call: 'menu', send, io: pressIo(shopSlug, () => asked.signal.aborted) })
    const outcome = await mutation.run(() => {
      // Only a press that is really sent takes the notice of the last one away.
      setRunning(call)
      setNotice(null)
      return pressed ? pressed.run() : send()
    })
    if (outcome === null || asked.signal.aborted || !stillOpen(openId.current, id)) return
    if (outcome.ok) {
      answered(change)
      if (done !== null) announce(done)
      return
    }
    const answer = 'problem' in outcome ? outcome.problem : 'offline'
    const shows = menuShows({ answer, guest: !signedIn })
    if (shows === 'signed_out') signedOut()
    else if (shows === 'lost') lost()
    else if (shows === 'paused') setClosed('paused')
    // A 429 says how long to wait by itself (`retryIn`).
    else if (shows !== 'wait') setNotice({ kind: shows, conversationId: id })
  }

  const setEmails = (stopped: boolean) =>
    press({
      call: 'emails',
      request: (id) =>
        client.request('setConversationEmails', {
          params: { conversationId: id },
          body: { stopped },
          timeout: WRITE_TIMEOUT_MS,
        }),
      change: { emails_stopped: stopped },
      done: stopped ? t('chat.menu.emails_stopped') : t('chat.menu.emails_started'),
    })

  const block = () =>
    press({
      call: 'block',
      request: (id) =>
        client.request('blockConversation', {
          params: { conversationId: id },
          timeout: WRITE_TIMEOUT_MS,
        }),
      change: { blocked_by_customer: true },
      done: null,
    })

  const unblock = () =>
    press({
      call: 'unblock',
      request: (id) =>
        client.request('unblockConversation', {
          params: { conversationId: id },
          timeout: WRITE_TIMEOUT_MS,
        }),
      change: { blocked_by_customer: false },
      done: t('chat.block.unblocked_shop'),
    })

  return {
    // The items and "Unblock" do nothing while a call runs or a 429's wait does.
    waits: mutation.pending || mutation.retryIn > 0,
    unblocking: mutation.pending && running === 'unblock',
    retryIn: mutation.retryIn,
    notice: notice === null ? null : notice.kind,
    clearNotice: () => setNotice(null),
    setEmails: (stopped: boolean) => void setEmails(stopped),
    block: () => void block(),
    unblock: () => void unblock(),
  }
}
