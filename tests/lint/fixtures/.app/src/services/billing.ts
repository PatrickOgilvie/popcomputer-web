// A domain/service module must stay HTTP-free (Blood-inspired `no-http-in-services` boundary).
import { CookieService, json, redirect, RequestService, ResponseHeaders } from '@popcomputer/web/effect' // expect: no-http-in-services

export const leaked = [CookieService, RequestService, ResponseHeaders, json, redirect]
