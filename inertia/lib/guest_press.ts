import { TuyauHTTPError } from '@tuyau/core/client'
import { problemFrom, type Problem } from '@shared/api/problem'
import type { PressIo } from '@shared/ui/guest_chat'
import { client } from '~/client'
import { apiCall } from '~/lib/api'

/*
 * What a press of a guest's button needs from the browser (docs/09 §13.12 rule 14; chat part C3):
 * the problem an error of the typed client carries, the one read that brings a fresh token after a
 * 403 `FORBIDDEN`, and a wait. The rules of the press are `guestPress` of `shared/ui/guest_chat.ts`;
 * this module only hands it the I/O, for the chat window, for the guest's Messages page and for
 * the two pages that chat's emails link (chat part C4).
 */
const READ_TIMEOUT_MS = 15_000

// The problem of an error that is an answer; null for one that is none (the network, a timeout).
export const chatProblemOf = (error: unknown): Problem | null =>
  error instanceof TuyauHTTPError ? problemFrom(error.response, error.status) : null

/*
 * One read of the guest's list, with the shop's slug when there is one. It answers 200 or 401 and
 * brings a fresh session and token either way, so both are a yes; a 429, a 5xx or no answer is a no.
 */
export async function listAnswered(shopSlug: string | undefined): Promise<boolean> {
  // A variable, since the generated type leaves `shop_slug` out and only a literal is checked for it.
  const args = {
    query: shopSlug === undefined ? {} : { shop_slug: shopSlug },
    timeout: READ_TIMEOUT_MS,
  }
  const outcome = await apiCall(() => client.request('listMyConversations', args))
  return outcome.ok || ('problem' in outcome && outcome.problem.code === 'UNAUTHENTICATED')
}

export function pressIo(shopSlug: string | undefined, stopped: () => boolean): PressIo {
  return {
    problemOf: chatProblemOf,
    refresh: () => listAnswered(shopSlug),
    wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
    stopped,
  }
}
