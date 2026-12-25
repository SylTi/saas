/**
 * A billing request that cannot be carried out for a reason the customer can act on. Its message
 * is shown to the customer; the message of any other error is not.
 */
export class BillingRequestError extends Error {
  /** Value of the `error` field in the API response */
  readonly type: string
  readonly status: 400 | 409

  constructor(type: string, message: string, status: 400 | 409 = 400) {
    super(message)
    this.name = 'BillingRequestError'
    this.type = type
    this.status = status
  }
}
