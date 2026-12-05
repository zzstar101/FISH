import { ACCOUNT_DELETION_PENDING_MESSAGE } from '../account-deletion/write-policy'

export class GrowthAccountUnavailable extends Error {
  constructor() {
    super(ACCOUNT_DELETION_PENDING_MESSAGE)
  }
}
