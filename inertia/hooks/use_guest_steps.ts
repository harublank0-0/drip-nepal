import { useReducer, useState } from 'react'
import {
  FIRST_STEPS,
  escapeTakenByStep,
  failureAfterStep,
  stepsAfter,
  type GuestStep,
} from '@shared/ui/guest_chat'

/*
 * The steps of a guest's window (docs/08 §3.1 "The guest's steps in the chat window"; docs/09
 * §13.12 rule 14; chat part C3): which step shows, and what the steps share while the window is
 * open (the name, one email and the box). The rules are `stepsAfter` of `shared/ui/guest_chat.ts`
 * (T-UI-075); this hook only holds the state. It lives in the window, so closing the window drops
 * it all, and nothing of it is written to storage.
 *
 * `busy` is whether a request of a step runs ("Sending…", "Checking…"): Back, "Continue that chat"
 * and Escape then do nothing until the answer is there, so a guest cannot go back and change a text
 * that is on its way, or be pulled out of a step by its answer. The close button works, because
 * the launcher keeps the question with its ID.
 */
export function useGuestSteps(busy: boolean) {
  const [steps, go] = useReducer(stepsAfter, FIRST_STEPS)

  const back = () => go({ type: 'back', busy })
  const continueChat = () => go({ type: 'continue', busy })

  // Escape in steps 2 to 4 is the steps': true when it took the key, so the dialog does not close.
  const escape = () => {
    if (!escapeTakenByStep(steps.step)) return false
    back()
    return true
  }

  return { ...steps, busy, go, back, continueChat, escape }
}

export type GuestSteps = ReturnType<typeof useGuestSteps>

/*
 * The failure a step shows above its button. It is for the step it was made in: a step change
 * clears it (`failureAfterStep`), so a notice of a request that is over is never there when the
 * guest comes back, and a new one replaces the old at once. Set from the handlers, as
 * `setFailure(null)` at the start of each request. State is adjusted while rendering, as React
 * documents for a value that follows a prop, so no effect sets state.
 */
export function useStepFailure<K extends string>(step: GuestStep) {
  const [failure, setFailure] = useState<K | null>(null)
  const [seen, setSeen] = useState(step)
  if (seen !== step) {
    setSeen(step)
    setFailure(failureAfterStep(failure, step))
  }
  return [failure, setFailure] as const
}
