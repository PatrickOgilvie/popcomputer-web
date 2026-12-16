import { Schema as S } from 'effect'
import { secret } from '@popcomputer/web/env'

export const STRIPE_SECRET = secret(S.String, { hosts: ['api.stripe.com'] })
