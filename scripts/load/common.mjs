// What the Node scripts of the load test share (T-PERF-001, docs/11 §13): where files go, the
// database and the arithmetic. The scripts read the database as the superuser the workflow names
// in PG* variables, whose connection is not one of the app's 22 (docs/11 §13.3).
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import pg from 'pg'

export const BASE = 'http://127.0.0.1:3333'
export const PEOPLE_PORT = 3400

// The containers of start_app.sh and start_postgres.sh.
export const CONTAINERS = ['load-web', 'load-worker', 'load-postgres']

const dir = process.env.LOAD_DIR
if (!dir) throw new Error('T-PERF-001: set LOAD_DIR')

export const loadFile = (name) => join(dir, name)
// The files of `out/` are the artifact: no cookie, token or key may go there.
export const outFile = (name) => join(dir, 'out', name)

export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

// The objects of a file with one JSON object per line; other lines are left out.
export function readJsonLines(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  const objects = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      objects.push(JSON.parse(line))
    } catch {
      // A line cut off by the end of the container.
    }
  }
  return objects
}

export async function database() {
  const client = new pg.Client()
  // A lost connection fails the next query; it must not end the process by itself.
  client.on('error', () => {})
  await client.connect()
  return client
}

const run = promisify(execFile)

export async function docker(...args) {
  const { stdout } = await run('docker', args, { maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

// The value below which `share` (0 to 1) of the values lie, by the nearest rank; null for none.
export function percentile(values, share) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]
}

export const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
