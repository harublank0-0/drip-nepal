import { readFileSync } from 'node:fs'
import app from '@adonisjs/core/services/app'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { parse } from 'yaml'
import env from '#start/env'

/*
 * T-API-001 (docs/09 §4.5; docs/10 §3.4): every `/api/v1` response that a functional test receives
 * is checked against its operation in docs/openapi.yaml: the operation is there, the status and the
 * content type are ones it documents, and the body fits the schema. The schemas are closed, so a
 * field the contract does not name (a leaked column) fails, as a missing or mistyped one does.
 *
 * `checkApiResponses` puts the check into `fetch`, which every test client uses, so no test asks
 * for it: a response off the contract throws where the test received it. Routes a test registers
 * itself (`/api/v1/__test__/…`) are not part of the contract.
 */
type Responses = Record<string, { $ref?: string; content?: Record<string, unknown> }>
type Operation = {
  id: string
  method: string
  shape: RegExp
  pointer: string
  responses: Responses
}
type Spec = {
  paths: Record<string, Record<string, { operationId: string; responses: Responses }>>
  components: { responses: Record<string, { content?: Record<string, unknown> }> }
}

const PREFIX = '/api/v1/'
const TEST_ROUTES = '/api/v1/__test__/'
const PROBLEM = 'application/problem+json'
const METHODS = ['get', 'post', 'put', 'patch', 'delete']

const escapePointer = (part: string) => part.replaceAll('~', '~0').replaceAll('/', '~1')

export class Contract {
  #spec: Spec
  #operations: Operation[]
  #ajv = new Ajv2020({ strict: false, allErrors: true })
  #compiled = new Map<string, ValidateFunction>()

  constructor(yaml: string) {
    this.#spec = parse(yaml) as Spec
    addFormats.default(this.#ajv)
    this.#ajv.addSchema(this.#spec, 'openapi')
    this.#operations = Object.entries(this.#spec.paths)
      // `{` sorts after every letter and digit, so a fixed segment is tried before a parameter.
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([path, item]) =>
        METHODS.filter((method) => item[method]).map((method) => ({
          id: item[method].operationId,
          method: method.toUpperCase(),
          shape: new RegExp(`^${path.replaceAll(/\{[^}]+\}/g, '[^/]+')}$`),
          pointer: `#/paths/${escapePointer(path)}/${method}/responses`,
          responses: item[method].responses,
        }))
      )
  }

  #validate(pointer: string, body: unknown) {
    let validate = this.#compiled.get(pointer)
    if (!validate) {
      validate = this.#ajv.compile({ $ref: `openapi${pointer}` })
      this.#compiled.set(pointer, validate)
    }
    if (validate(body)) return null
    return (validate.errors ?? [])
      .slice(0, 5)
      .map((error) => {
        const more =
          'additionalProperty' in error.params ? ` "${error.params.additionalProperty}"` : ''
        return `${error.instancePath || '(body)'} ${error.message}${more}`
      })
      .join('; ')
  }

  // What is wrong with the response, or null.
  problemOf(
    method: string,
    path: string,
    response: { status: number; contentType: string | null; body: string }
  ): string | null {
    const type = response.contentType?.split(';')[0].trim() ?? null
    const json = () => JSON.parse(response.body) as unknown
    const operation = this.#operations.find(
      (item) => item.method === method && item.shape.test(path)
    )
    if (!operation) {
      // No such operation: the answer of an unknown path is a problem too.
      if (response.status < 400 || type !== PROBLEM) return 'no operation of the contract'
      return this.#validate('#/components/schemas/Problem', json())
    }
    const documented = operation.responses[String(response.status)]
    if (!documented) return `${operation.id} documents no ${response.status}`
    const shared = documented.$ref?.split('/').at(-1)
    const content = (shared ? this.#spec.components.responses[shared] : documented).content
    if (!content) return response.body === '' ? null : `${operation.id} documents no body`
    if (type === null || !(type in content)) {
      return `${operation.id} documents ${Object.keys(content).join(', ')}, not ${type}`
    }
    if (!type.endsWith('json')) return null
    const at = shared
      ? `#/components/responses/${shared}`
      : `${operation.pointer}/${response.status}`
    const wrong = this.#validate(`${at}/content/${escapePointer(type)}/schema`, json())
    return wrong && `${operation.id} ${response.status}: ${wrong}`
  }
}

let contract: Contract | null = null

export function apiContract() {
  contract ??= new Contract(readFileSync(app.makePath('docs/openapi.yaml'), 'utf8'))
  return contract
}

// A suite hook: checks every response of `fetch` from now on; returns the undo. Only the test
// server's: the app runs in the same process, and the courier's API has paths under `/api/v1` too.
export function checkApiResponses() {
  const original = globalThis.fetch
  const server = `${env.get('HOST')}:${env.get('PORT')}`
  globalThis.fetch = async (input, init) => {
    const response = await original(input, init)
    const { host, pathname } = new URL(input instanceof Request ? input.url : String(input))
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (host !== server || !pathname.startsWith(PREFIX)) return response
    if (pathname.startsWith(TEST_ROUTES)) return response
    if (!METHODS.includes(method.toLowerCase())) return response
    const contentType = response.headers.get('content-type')
    const body = contentType?.includes('json') ? await response.clone().text() : ''
    const wrong = apiContract().problemOf(method, pathname, {
      status: response.status,
      contentType,
      body,
    })
    if (wrong) throw new Error(`T-API-001 ${method} ${pathname}: ${wrong}`)
    return response
  }
  return () => {
    globalThis.fetch = original
  }
}
