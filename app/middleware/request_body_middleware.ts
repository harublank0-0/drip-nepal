import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { DomainError } from '#exceptions/domain_error'

/*
 * Request body shape and size (docs/06 §9.2), in the router stack right
 * after the body parser and before the session, so a refused request
 * writes no session row and is refused whatever its CSRF token.
 *
 * - Multipart bodies are refused on every route (RF-35, ADR-0013): no R1
 *   operation accepts file bytes, and config/bodyparser.ts never processes
 *   them, so without this check the route would run with an empty body.
 *   06 §3.5 proposes a 400 code for this; until it is adopted the answer is
 *   422 `VALIDATION_FAILED` with the item code `unsupported_media_type`.
 * - A body the parser read (`request.raw()`) may be at most 256 KB, or the
 *   larger limit of its operation below; past it, 413 `PAYLOAD_TOO_LARGE`.
 *   The JSON, form and text parsers' own limit (512 KB, config/bodyparser.ts)
 *   refuses anything larger from its Content-Length, before reading it.
 * - A JSON body is an object (06 §3.5), on every `/api/v1` operation, one that
 *   takes no body included, except the two webhook receivers (from the array check
 *   only: the parser's strict mode refuses a scalar on them too), whose raw
 *   provider payloads 06 §12.4 and §12.6 check in their own order. The body
 *   parser (strict mode) already refuses a string, a number, `true`, `false` and
 *   `null` as 422 `malformed_json` (`to_problem.ts`); it lets an array through,
 *   and every operation then ignored it. This answers the same 422 for an array,
 *   before the validator and the session. 06 §3.5 proposes a 400 code for this;
 *   until it is adopted the answer is 422 `VALIDATION_FAILED` with the item code
 *   `malformed_json` (09 §5.4).
 * - On the same operations no text in the body, nor the name of a member, holds a
 *   NUL or half of a surrogate pair (06 §3.5): PostgreSQL stores no NUL, and
 *   neither of them in `jsonb`, so one that reached a query was a 500. 422
 *   `VALIDATION_FAILED` with `invalid_character` on each field.
 */

const KB = 1024

export const DEFAULT_BODY_LIMIT_BYTES = 256 * KB

// Operations allowed more, by route name, which is the operationId (docs/09 §3.3).
export const BODY_LIMIT_BYTES_BY_OPERATION: Readonly<Record<string, number>> = {
  createProduct: 512 * KB,
  updateProduct: 512 * KB,
  replaceProductVariants: 512 * KB,
}

// The operations whose body is the provider's own payload, checked by the receiver (06 §12.4, §12.6).
export const RAW_BODY_OPERATIONS: ReadonlySet<string> = new Set([
  'receivePaymentWebhook',
  'receiveCourierCallback',
])

function mediaType(ctx: HttpContext) {
  return (ctx.request.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
}

export function bodyLimitFor(routeName: string | undefined) {
  if (routeName && Object.hasOwn(BODY_LIMIT_BYTES_BY_OPERATION, routeName)) {
    return BODY_LIMIT_BYTES_BY_OPERATION[routeName]
  }
  return DEFAULT_BODY_LIMIT_BYTES
}

function isApiOperation(ctx: HttpContext) {
  const route = ctx.route
  return (
    route !== undefined &&
    route.pattern.startsWith('/api/v1/') &&
    !(route.name !== undefined && RAW_BODY_OPERATIONS.has(route.name))
  )
}

// What the parser leaves for a request without a body is `{}`; an array is what it lets through.
function isPlainObject(body: unknown) {
  return body === undefined || (body !== null && typeof body === 'object' && !Array.isArray(body))
}

const isStorable = (text: string) => text.isWellFormed() && !text.includes('\u0000')

// The longest `field` of a problem's item (docs/openapi.yaml `ProblemErrorItem`).
const MAX_FIELD = 200

/*
 * The path of each text of the body that PostgreSQL cannot store (`variants.1.sku`), and null for
 * a member whose own name it cannot or whose path is too long to name. Without recursion, so no
 * nesting of the body can exhaust the stack.
 */
function unstorableFields(body: unknown) {
  const fields: (string | null)[] = []
  const open: { value: unknown; path: string | null }[] = [{ value: body, path: '' }]
  for (let next = open.pop(); next; next = open.pop()) {
    const { value, path } = next
    if (typeof value === 'string') {
      if (!isStorable(value)) fields.push(path)
      continue
    }
    if (value === null || typeof value !== 'object') continue
    for (const [name, member] of Object.entries(value)) {
      const child = path === '' ? name : `${path}.${name}`
      const named = path !== null && isStorable(name) && child.length <= MAX_FIELD
      if (!isStorable(name)) fields.push(null)
      open.push({ value: member, path: named ? child : null })
    }
  }
  return fields
}

export default class RequestBodyMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (mediaType(ctx).startsWith('multipart/')) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some fields need attention.',
        errors: [
          {
            field: null,
            code: 'unsupported_media_type',
            message: 'File uploads are not accepted here. Send JSON.',
          },
        ],
      })
    }

    const raw = ctx.request.raw()
    if (raw && Buffer.byteLength(raw, 'utf8') > bodyLimitFor(ctx.route?.name)) {
      throw new DomainError('PAYLOAD_TOO_LARGE', { detail: 'The request is too large.' })
    }

    if (isApiOperation(ctx) && !isPlainObject(ctx.request.body())) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some fields need attention.',
        errors: [
          {
            field: null,
            code: 'malformed_json',
            message: 'The request body must be a JSON object.',
          },
        ],
      })
    }

    const unstorable = isApiOperation(ctx) ? unstorableFields(ctx.request.body()) : []
    if (unstorable.length > 0) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some fields need attention.',
        errors: unstorable.map((field) => ({
          field,
          code: 'invalid_character',
          message: 'This text holds a character that cannot be stored.',
        })),
      })
    }

    return next()
  }
}
