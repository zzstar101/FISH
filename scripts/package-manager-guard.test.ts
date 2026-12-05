import { expect, test } from 'bun:test'
import { packageManagerError } from './package-manager-guard'

test('package-manager guard 只放行 Bun', () => {
  expect(packageManagerError('bun/1.4.4 npm/? node/v24.0.0 darwin arm64', true)).toBeNull()
  expect(packageManagerError(undefined, true)).toBeNull()
  expect(packageManagerError('bun/1.4.4 npm/? node/v24.0.0', false)).toContain('Bun')
  expect(packageManagerError('npm/10.8.2 node/v24.0.0', true)).toContain('npm')
  expect(packageManagerError('npm/10.8.2 node/v24.0.0 darwin arm64', false)).toContain('npm')
  expect(packageManagerError('pnpm/9.0.0 npm/? node/v24.0.0', false)).toContain('pnpm')
  expect(packageManagerError('yarn/1.22.22 npm/? node/v24.0.0', false)).toContain('yarn')
  expect(packageManagerError(undefined, false)).toContain('Bun')
})
