import { registry } from '@generated/registry'
import { createTuyau } from '@tuyau/core/client'
import { API_RETRY } from '@shared/api/retry'

export const client = createTuyau({
  baseUrl: '/',
  registry,
  retry: API_RETRY,
})

export const urlFor = client.urlFor
