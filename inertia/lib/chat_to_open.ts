import { createChatToOpen } from '@shared/ui/chat_link'

/*
 * The chat that opens by itself after an emailed link's press (docs/08 §3.1 "The pages of chat's
 * emails"; docs/09 §13.12 rule 14; chat part C4; T-UI-076). The page of the link calls `openNext`
 * with the conversation's ID before it visits `/messages`; the list of that page reads it with
 * `useSyncExternalStore` (`subscribeToChatToOpen`, `chatToOpen`) and calls `forgetChatToOpen` in
 * an effect. The ID is in this module's memory and nowhere else: no address, fragment, storage or
 * `return_to` ever holds it, so the browser's history cannot show it, and a reload opens nothing.
 *
 * Only a browser sets it, from a press, so the value that the server bundle holds is always empty
 * and no request can leave one for the next.
 */
export const {
  openNext,
  chatToOpen,
  forgetChatToOpen,
  subscribe: subscribeToChatToOpen,
} = createChatToOpen()
