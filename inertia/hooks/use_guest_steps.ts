import { useReducer } from 'react'
import { FIRST_STEPS, escapeTakenByStep, stepsAfter } from '@shared/ui/guest_chat'

/*
 * The steps of a guest's window (docs/08 §3.1 "The guest's steps in the chat window"; docs/09
 * §13.12 rule 14; chat part C3): which step shows, and what the steps share while the window is
 * open (the name, one email and the box). The rules are `stepsAfter` of `shared/ui/guest_chat.ts`
 * (T-UI-075); this hook only holds the state. It lives in the window, so closing the window drops
 * it all, and nothing of it is written to storage.
 *
 * `busy` is whether a request of a step runs ("Sending…", "Checking…"): Back and Escape then do
 * nothing until the answer is there, so a guest cannot go back and change a text that is on its
 * way. The close button works, because the launcher keeps the question with its ID.
 */
export function useGuestSteps(busy: boolean) {
  const [steps, go] = useReducer(stepsAfter, FIRST_STEPS)

  const back = () => go({ type: 'back', busy })

  // Escape in steps 2 to 4 is the steps': true when it took the key, so the dialog does not close.
  const escape = () => {
    if (!escapeTakenByStep(steps.step)) return false
    back()
    return true
  }

  return { ...steps, busy, go, back, escape }
}

export type GuestSteps = ReturnType<typeof useGuestSteps>
