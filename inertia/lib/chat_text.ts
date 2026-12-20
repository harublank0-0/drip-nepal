import chat from '@lang/en/chat.json'
import { createTranslator } from '@shared/i18n/translator'

/*
 * `t(key, values)` for the chat window, its message list, composer and item card (docs/08 §4.3,
 * §10.1; docs/09 §13.12 rule 9; chat part C2). The chat catalog is imported here, and only here,
 * so it is in the chunk the window loads on its first open, in the customer's Messages page
 * (which draws `ItemCard`, and its own words are in this catalog), in the seller's Messages page
 * and in the two pages that chat's emails link (`storefront/chat_link`, `chat_emails`, chat part
 * C4), not in the JavaScript of any other storefront page (T-UI-012, the 250 KB storefront
 * budget): the launcher's own words are in `common.json`. This module imports `chat.json` and
 * nothing else, as `track_text.ts` does, so the base catalog stays in the shared vendor chunk.
 */
export const t = createTranslator({ chat })
