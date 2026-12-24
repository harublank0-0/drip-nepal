import { SETTING_LIMITS } from '../constants/limits.js'

/*
 * The changes the settings page offers (docs/08 §3.1 "Settings"; docs/06
 * §13.6 `updatePlatformSetting`), each with the key and value it sends and
 * whether its dialog shows the code field from the start (docs/07 §3.10:
 * turning checkout on needs a code in the body, turning it off never does).
 * The dialog's words are `settings.<change>.*` in admin.json.
 */
export const SETTING_CHANGES = {
  checkout_off: { key: 'checkout_enabled', value: false, asksCode: false },
  checkout_on: { key: 'checkout_enabled', value: true, asksCode: true },
  chat_off: { key: 'chat_enabled', value: false, asksCode: false },
  chat_on: { key: 'chat_enabled', value: true, asksCode: false },
  order_sms_off: { key: 'order_sms_enabled', value: false, asksCode: false },
  order_sms_on: { key: 'order_sms_enabled', value: true, asksCode: false },
  // The text customers read while checkout is off; its value is typed in the dialog.
  banner: { key: 'maintenance_banner', value: null, asksCode: false },
} as const

export type SettingChange = keyof typeof SETTING_CHANGES

// The two dialogs with the message to customers in them.
export const hasMessage = (change: SettingChange) =>
  change === 'checkout_off' || change === 'banner'

export type SettingRequest = { key: string; value: boolean | string }

/*
 * What a confirmed dialog sends, in order. Checkout is turned off first and its
 * message saved second, so nothing about the message can delay the stop. A
 * message that did not change is not sent, and neither is a request that an
 * earlier press of the same dialog already got through (`done`).
 */
export function requestsFor(
  change: SettingChange,
  message: { typed: string; stored: string },
  done: ReadonlySet<string>
): SettingRequest[] {
  const { key, value } = SETTING_CHANGES[change]
  const requests: SettingRequest[] = value === null ? [] : [{ key, value }]
  const typed = message.typed.trim().normalize('NFC')
  if (hasMessage(change) && typed !== message.stored) {
    requests.push({ key: 'maintenance_banner', value: typed })
  }
  return requests.filter((request) => !done.has(request.key))
}

/*
 * Whether the dialog itself refuses the message for its length. Not while
 * checkout is still to be turned off: the switch goes first whatever the text
 * is, and the server then refuses the text alone (docs/11 §10.9 step 2).
 */
export const refusesMessage = (change: SettingChange, text: string, checkoutIsOff: boolean) =>
  (change === 'banner' || checkoutIsOff) && messageLength(text) > SETTING_LIMITS.banner.max

// Code points after NFC, as the server and `char_length` count them (docs/04 §2.8).
export const messageLength = (text: string) => [...text.trim().normalize('NFC')].length
