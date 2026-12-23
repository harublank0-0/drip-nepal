// T-SEC-026, the repository half of the dependency gates (docs/07 TM-26,
// docs/09 §10.2). `pnpm audit --prod --audit-level high` is the advisory
// half; CI runs both. Node built-ins and the `yaml` parser.
//
//   node scripts/check_dependency_policy.mjs [--root <dir>] [--base <git ref>] [--labels <a,b>]
//
// Fails:
// 1. on a `tarball:` resolution in pnpm-lock.yaml outside https://registry.npmjs.org/,
//    other than our own private package on GitHub Packages (OWN_PACKAGES below), which
//    must have an integrity hash; on a .npmrc that holds anything but the line that
//    names that registry, such as a token, or lacks it while the lockfile has the
//    package; on a registry set in pnpm-workspace.yaml, which would win over it; and on any git (`type: git`, `repo:`, `commit:`) or local folder
//    (`type: directory`, `directory:`) resolution;
// 2. on a components.json registry other than `@shadcnuikit` at
//    https://shadcnuikit.com/r/{name}.json, which is allowed only once VX-13
//    clears (SHADCNUIKIT_ALLOWED below), and whose headers, if any, hold
//    `${SHADCNUIKIT_API_KEY}` and never a literal value (ADR-0015);
// 3. with --base (a pull request): when pnpm-lock.yaml changed since the
//    merge base but neither package.json nor pnpm-workspace.yaml did, unless
//    --labels holds `dependencies`, the label of the update bot's pull
//    requests that only maintainers can set.
// `--root` points it at a fixture tree (tests/unit/scripts/check_dependency_policy.spec.ts).
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { parse } from 'yaml'

const { values: args } = parseArgs({
  options: {
    root: { type: 'string', default: '.' },
    base: { type: 'string' },
    labels: { type: 'string', default: '' },
  },
})
const root = resolve(args.root)

// VX-13 (risks register): the Shadcn UI Kit licence clarification. Set to
// true in the pull request that records VX-13 as cleared.
const SHADCNUIKIT_ALLOWED = false
const SHADCNUIKIT_URL = 'https://shadcnuikit.com/r/{name}.json'
const REGISTRY = 'https://registry.npmjs.org/'
// The packages that are not on npm: each by its exact name, with the only address its tarballs
// may have (docs/09 §10.2).
const OWN_PACKAGES = {
  '@harublank0-0/nest-sms-sdk': 'https://npm.pkg.github.com/download/@harublank0-0/nest-sms-sdk/',
}
// Without this line pnpm would ask npm for the scope, where anyone could publish that name.
const NPMRC_LINE = '@harublank0-0:registry=https://npm.pkg.github.com'
const EXEMPTION_LABEL = 'dependencies'

const problems = []

// 1. Package resolutions, read with a YAML parser so a resolution that
// Prettier wraps over several lines is read like a one-line one.
let hasOwnPackage = false
const lockfile = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')) ?? {}
for (const [name, entry] of Object.entries(lockfile.packages ?? {})) {
  const resolution = entry?.resolution ?? {}
  const packageName = name.slice(0, name.lastIndexOf('@'))
  const ownAddress = Object.hasOwn(OWN_PACKAGES, packageName) ? OWN_PACKAGES[packageName] : null
  if (ownAddress) {
    hasOwnPackage = true
    // Parsed first, so that `..` cannot lead to another package.
    const tarball = URL.parse(String(resolution.tarball))?.href ?? ''
    if (!tarball.startsWith(ownAddress) || !resolution.integrity) {
      problems.push(
        `pnpm-lock.yaml: ${name}: needs a tarball on ${ownAddress} and an integrity hash`
      )
    }
  } else if (resolution.tarball !== undefined && !String(resolution.tarball).startsWith(REGISTRY)) {
    problems.push(`pnpm-lock.yaml: ${name}: tarball ${resolution.tarball} is not on ${REGISTRY}`)
  }
  // A git or local-folder resolution bypasses the registry and its integrity hash.
  const keys = ['repo', 'commit', 'directory'].filter((key) => resolution[key] !== undefined)
  if (['git', 'directory'].includes(resolution.type) || keys.length > 0) {
    problems.push(
      `pnpm-lock.yaml: ${name}: a git or directory resolution is not allowed (${JSON.stringify(resolution)})`
    )
  }
}

// The project's .npmrc is public, so the message never repeats what it found there.
const npmrcFile = join(root, '.npmrc')
const npmrcLines = (existsSync(npmrcFile) ? readFileSync(npmrcFile, 'utf8') : '')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith(';'))
if (npmrcLines.some((line) => line !== NPMRC_LINE)) {
  problems.push(
    `.npmrc: only the line ${NPMRC_LINE} is allowed; a token belongs in ~/.npmrc (docs/09 §10.2)`
  )
}
if (hasOwnPackage && !npmrcLines.includes(NPMRC_LINE)) {
  problems.push(`.npmrc: the line ${NPMRC_LINE} is missing (docs/09 §10.2)`)
}

// pnpm 11 also takes registries from pnpm-workspace.yaml, before the .npmrc's. A package from one
// can look like any other in the lockfile.
const workspaceFile = join(root, 'pnpm-workspace.yaml')
const workspace = existsSync(workspaceFile)
  ? (parse(readFileSync(workspaceFile, 'utf8')) ?? {})
  : {}
for (const key of Object.keys(workspace).filter((name) => /registr/i.test(name))) {
  problems.push(
    `pnpm-workspace.yaml: ${key} is not allowed; .npmrc names the only other registry (docs/09 §10.2)`
  )
}

// 2. components.json registries.
const componentsFile = join(root, 'components.json')
if (existsSync(componentsFile)) {
  const registries = JSON.parse(readFileSync(componentsFile, 'utf8')).registries ?? {}
  for (const [name, value] of Object.entries(registries)) {
    const url = typeof value === 'string' ? value : value?.url
    const headers = typeof value === 'string' ? {} : (value?.headers ?? {})
    if (name !== '@shadcnuikit' || url !== SHADCNUIKIT_URL) {
      problems.push(
        `components.json: registry ${name} (${url}) is not allowed; only @shadcnuikit at ${SHADCNUIKIT_URL} (ADR-0015)`
      )
      continue
    }
    if (!SHADCNUIKIT_ALLOWED) {
      problems.push(
        'components.json: the @shadcnuikit registry is allowed only once VX-13 clears (ADR-0015)'
      )
    }
    for (const [header, headerValue] of Object.entries(headers)) {
      if (!String(headerValue).includes('${SHADCNUIKIT_API_KEY}')) {
        problems.push(
          `components.json: header ${header} of @shadcnuikit must use \${SHADCNUIKIT_API_KEY}, never a literal value`
        )
      }
    }
  }
}

// 3. Lockfile-only changes in a pull request.
if (args.base) {
  const changed = execFileSync('git', ['diff', '--name-only', `${args.base}...HEAD`], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
  const labels = args.labels.split(',').map((label) => label.trim())
  if (
    changed.includes('pnpm-lock.yaml') &&
    !changed.includes('package.json') &&
    !changed.includes('pnpm-workspace.yaml') &&
    !labels.includes(EXEMPTION_LABEL)
  ) {
    problems.push(
      `pnpm-lock.yaml changed without package.json or pnpm-workspace.yaml; only a pull request labelled "${EXEMPTION_LABEL}" may do that (docs/09 §10.2)`
    )
  }
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`)
  process.exit(1)
}
process.stdout.write(
  `Lockfile tarballs come from ${REGISTRY}, or are our own package; components.json registries follow ADR-0015${args.base ? '; the lockfile change rule holds' : ''}\n`
)
