import db from '@adonisjs/lucid/services/db'
import { callbackTokenFor, callbackTokenMatches } from '#modules/logistics/internal/callback_token'
import { courierAccountFrom } from '#modules/logistics/providers/courier_accounts'
import { mapNcmLabel, normaliseLabel } from '#modules/logistics/providers/ncm_mapping'
import { isNcmCancelComment, ncmCallbackKeyEvent } from '#modules/logistics/providers/ncm'
import { courierProvider } from '#modules/logistics/providers/registry'
import { forCourier } from '#modules/logistics/providers/courier_provider'
import type {
  CourierBoundComment,
  CourierBookingOutcome,
  CourierBookingRequest,
  CourierCallback,
  CourierCancellationOutcome,
  CourierComment,
  CourierCommentNews,
  CourierCommentOutcome,
  CourierParcelDetail,
  CourierResult,
  CourierStatusReading,
} from '#modules/logistics/providers/courier_provider'

/*
 * The courier calls the modules above `logistics` make (docs/09 §2.3 rule 3):
 * the adapters are private to this module, so the `orders` jobs reach them
 * only through these functions. Each loads the account, builds the
 * `CourierAccount` whose credentials decrypt inside the call, and calls the
 * adapter outside any transaction (`PortAdapter.guard`). Nothing here writes.
 */

export { forCourier }

export type {
  CourierBookingOutcome,
  CourierBookingRequest,
  CourierBoundComment,
  CourierCallback,
  CourierCancellationOutcome,
  CourierComment,
  CourierParcelDetail,
  CourierResult,
  CourierStatusReading,
}

export type LabelMapping =
  | { kind: 'transition'; statuses: string[] }
  | { kind: 'none'; notice: 'record_returned_to_origin' | 'courier_refund' | null }
  | { kind: 'unmapped' }

async function loaded(accountId: string) {
  const row = await db.from('logistics_accounts').where('id', accountId).first()
  if (!row) return null
  const provider = courierProvider(row.provider_code)
  if (!provider) return null
  return {
    provider,
    account: courierAccountFrom({
      id: row.id,
      environment: row.environment,
      credentialsEnc: row.credentials_enc,
    }),
  }
}

const unavailable = <T>(): CourierResult<T> => ({
  ok: false,
  error: { code: 'not_configured', httpStatus: null, fields: [], retryable: false },
})

export async function bookWithCourier(
  accountId: string,
  request: CourierBookingRequest
): Promise<CourierBookingOutcome> {
  const target = await loaded(accountId)
  if (!target) {
    return {
      outcome: 'refused',
      error: { code: 'not_configured', httpStatus: null, fields: [], retryable: false },
    }
  }
  return target.provider.book(target.account, request)
}

// The courier's staff are asked to cancel the parcel (docs/05 §6.3); nothing is cancelled by this.
export async function askCourierToCancel(
  accountId: string,
  externalShipmentId: string,
  since: Date
): Promise<CourierCancellationOutcome> {
  const target = await loaded(accountId)
  if (!target) {
    return {
      outcome: 'refused',
      error: { code: 'not_configured', httpStatus: null, fields: [], retryable: false },
    }
  }
  return target.provider.requestCancellation(target.account, externalShipmentId, since)
}

// The comments on one parcel, oldest first (docs/05 §6.3 "Comments").
export async function readCourierComments(accountId: string, externalShipmentId: string) {
  const target = await loaded(accountId)
  return target
    ? target.provider.listComments(target.account, externalShipmentId)
    : unavailable<CourierComment[]>()
}

export async function readNewestCourierComments(accountId: string) {
  const target = await loaded(accountId)
  return target
    ? target.provider.listNewestComments(target.account)
    : unavailable<CourierCommentNews[]>()
}

// Posts what `forCourier` made of a comment meant for the courier; a note for the team has none.
export async function postCourierComment(
  accountId: string,
  externalShipmentId: string,
  comment: CourierBoundComment
): Promise<CourierCommentOutcome> {
  const target = await loaded(accountId)
  if (!target) {
    return {
      outcome: 'refused',
      error: { code: 'not_configured', httpStatus: null, fields: [], retryable: false },
    }
  }
  return target.provider.postComment(target.account, externalShipmentId, comment)
}

// Couriers whose staff read comments on a parcel (NCM's `POST /api/v1/comment`).
const READS_COMMENTS: ReadonlySet<string> = new Set(['ncm'])

export const courierReadsComments = (providerCode: string) => READS_COMMENTS.has(providerCode)

/*
 * Words a courier's staff act on (NCM: a comment "cancel" cancels the parcel, docs/05 §6.3), so
 * they are never posted as a comment: `cancelCourierBooking` is how a parcel is cancelled, and it
 * keeps the parcel's state here in step.
 */
export function isCourierCommand(providerCode: string, body: string) {
  return providerCode === 'ncm' && isNcmCancelComment(body)
}

export async function readParcelHistory(accountId: string, externalShipmentId: string) {
  const target = await loaded(accountId)
  return target
    ? target.provider.getStatusHistory(target.account, externalShipmentId)
    : unavailable<CourierStatusReading[]>()
}

export async function readParcelDetail(accountId: string, externalShipmentId: string) {
  const target = await loaded(accountId)
  return target
    ? target.provider.getParcel(target.account, externalShipmentId)
    : unavailable<CourierParcelDetail>()
}

export async function readParcelStatuses(accountId: string, externalShipmentIds: string[]) {
  const target = await loaded(accountId)
  return target
    ? target.provider.getStatuses(target.account, externalShipmentIds)
    : unavailable<{ statuses: Map<string, string>; unanswered: string[] }>()
}

/*
 * The account's assigned pickup branches for the booking form (docs/06
 * §13.8), cached per account and version for 15 minutes [A-58], so the form
 * does not spend the courier's daily reads. The request decrypts the
 * credentials inside this call only, which docs/07 §5.5 allows (decided
 * 2026-11-21, C-07). Null when the courier did not answer.
 */
const ASSIGNED_TTL_MS = 15 * 60_000
const assignedCache = new Map<string, { at: number; names: string[] }>()

export async function assignedPickupBranches(accountId: string): Promise<string[] | null> {
  const row = await db.from('logistics_accounts').where('id', accountId).select('version').first()
  if (!row) return null
  const key = `${accountId}:${row.version}`
  const cached = assignedCache.get(key)
  if (cached && Date.now() - cached.at < ASSIGNED_TTL_MS) return cached.names
  const target = await loaded(accountId)
  if (!target) return null
  const result = await target.provider.listAssignedBranches(target.account)
  if (!result.ok) return null
  assignedCache.set(key, { at: Date.now(), names: result.value })
  return result.value
}

// Tests only.
export function clearAssignedBranchCache() {
  assignedCache.clear()
}

export function parseCourierCallback(
  providerCode: string,
  rawBody: string
): CourierCallback | null {
  return courierProvider(providerCode)?.parseCallback(rawBody) ?? null
}

// The event part of a callback's inbox key: a documented event or `unknown`, never the body.
export function callbackKeyEvent(providerCode: string, event: string | null) {
  return providerCode === 'ncm' ? ncmCallbackKeyEvent(event ?? '') : 'unknown'
}

/*
 * A courier label mapped for a shipment's current status (docs/05 §6.3): zero,
 * one or two statuses, a notice, or unmapped. NCM is R1's only mapping.
 */
export function mapCourierLabel(
  providerCode: string,
  label: string,
  currentStatus: string
): LabelMapping {
  if (providerCode !== 'ncm') return { kind: 'unmapped' }
  return mapNcmLabel(label, currentStatus) as LabelMapping
}

// A label that says the parcel is on its way back or back (NCM's return stages, docs/05 §6.3).
const RETURN_STAGES: Record<string, readonly string[]> = {
  ncm: ['order marked return', 'sent to vendor', 'send to vendor', 'rtv delivered'],
}

export function isReturnStage(providerCode: string, label: string) {
  return (RETURN_STAGES[providerCode] ?? []).includes(normaliseLabel(label))
}

export function courierCallbackToken(accountId: string) {
  return callbackTokenFor(accountId)
}

export function courierCallbackTokenMatches(accountId: string, token: string | null | undefined) {
  return callbackTokenMatches(accountId, token)
}

// The services a courier books (docs/05 §6.3; NCM's `delivery_type`, VX-16).
const SERVICES: Record<string, readonly string[]> = {
  ncm: ['Door2Door', 'Branch2Door', 'Door2Branch', 'Branch2Branch'],
}

export function courierServices(providerCode: string): readonly string[] {
  return SERVICES[providerCode] ?? []
}

export function courierCapabilitiesOf(providerCode: string) {
  return courierProvider(providerCode)?.capabilities ?? null
}
