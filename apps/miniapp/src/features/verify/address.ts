import { CAMPUS_EMAIL_DOMAIN } from '@fish/contracts/auth/verification'

export function campusAddress(value: string): string {
  const address = value.trim()
  return address && !address.includes('@') ? address + CAMPUS_EMAIL_DOMAIN : address
}
