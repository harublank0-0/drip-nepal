import type { Problem } from '@shared/api/problem'
import type { GuestValues, Quote } from '@shared/ui/checkout_review'

/*
 * The types the checkout page's parts share (R1-S part 4g-ii), in a module of
 * their own so the screen can name them without importing the forms: the forms
 * load on demand (`lazy_forms.tsx`) and stay out of the page's initial
 * JavaScript (T-UI-012).
 */

// The `account` prop: the two facts the page needs before it asks anything (`checkoutAccountJson`).
export type CheckoutAccount = {
  email_verified: boolean
  has_phone: boolean
  full_name: string | null
  phone_last4: string | null
}

// A guest's step-1 values, with the names of the places they chose, which the review shows.
export type GuestDetails = {
  values: GuestValues
  names: { province: string; district: string; local_level: string }
  // What the form holds when it is asked, which may have been corrected since `values` were sent.
  current: () => GuestValues
}

/*
 * Who the order is for and where it goes, as the review step shows it: for a
 * signed-in customer the saved address (the phone as its last four digits only,
 * 07 §5.5), for a guest what they typed. `district` is the name the review puts
 * in "Not deliverable to {district}".
 */
export type DeliverySummary = {
  name: string
  phone: string
  email: string | null
  place: string
  district: string
}

/*
 * How a step-1 quote ended, for the form that asked: `fields` hands a guest's 422 back to its
 * fields. A quote for details that were changed meanwhile is `stopped`: step 1 stays and says so.
 */
export type QuoteAnswer =
  | { kind: 'quoted'; quote: Quote }
  | { kind: 'fields'; problem: Problem }
  | { kind: 'stopped' }

// A failed quote or order call that step 1 shows above its button: a problem, offline, or details
// changed while the quote of the earlier ones was on its way (`edited`).
export type DeliveryFailure = { problem: Problem | null; offline: boolean; edited?: boolean }

// The address book after an address was saved: here, on its way, or not to be had.
export type AddressBookRead = 'read' | 'reading' | 'failed'
