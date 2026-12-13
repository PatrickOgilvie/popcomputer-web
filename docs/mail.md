# Mail

An application declares its mail once: the binding it sends through, the var
that names its sender, and each kind of email it sends, with what the kind
takes and what it says for it.

```ts
// src/mail.ts
import { Schema as S } from 'effect'
import { defineMail, mail } from '@popcomputer/web/effect'
import { sensitive } from '@popcomputer/web/schema'

export const emails = defineMail({ binding: 'EMAIL', from: 'EMAIL_FROM' }, {
  // Its page proves an address. Whoever did not sign up is told to ignore it.
  confirmAddress: mail(S.Struct({ link: sensitive(S.String) }), ({ link }) => ({
    subject: 'Confirm your email address',
    text: `Confirm your email address to finish signing up:\n${link}\n\nThe page it opens asks for the password you chose when you signed up.\n\n` +
      'If you did not sign up, ignore this email: someone else entered your address, and it stays unconfirmed, ' +
      'with no way for them to sign in, unless the password they chose is typed on that page.',
  })),
  welcome: mail(S.Struct({ name: S.String }), ({ name }) => ({
    subject: 'Welcome',
    text: `Hello ${name}, your account is ready.`,
  })),
})
```

Give it to `setupWeb` as `mail: emails`, as the
[Quick start](setup.md#3-configure-the-application-once-and-register-it)
does, so [`web.toJson()`](application-json.md) lists each kind with what it
takes. `binding` is the name `wrangler.jsonc`'s `send_email` gives Cloudflare
Email Sending, `from` the var holding the sender's address, declared in
[`src/env.ts`](env.md), and an optional `name` is what a recipient sees
beside that address. An email is sent to one address, as plain text, and
as HTML too when its kind gives one, as [HTML](#html) shows.

`link` is `sensitive(...)` because a link that signs someone in or proves
an address is as good as a password to whoever holds it, so it must never
reach the observer that may record the emails an application sends.

## HTML

A kind with a design gives the same email as an HTML document in `html`,
beside its `text`. Mail apps that show HTML show it; the others, and the log
before the application has a sender, show the text, so the text says
everything the HTML does, links included. The application writes the HTML,
so it escapes every value the input holds, as a page does: whoever reads
the email trusts what it shows, and a name or a note someone typed into a
form must not become a link or a button.

```ts
import { Schema as S } from 'effect'
import { defineMail, mail } from '@popcomputer/web/effect'

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)

export const emails = defineMail({ binding: 'EMAIL', from: 'EMAIL_FROM' }, {
  welcome: mail(S.Struct({ name: S.String }), ({ name }) => ({
    subject: 'Welcome',
    text: `Hello ${name}, your account is ready.`,
    html: `<!doctype html><html><body><p>Hello ${escapeHtml(name)}, your account is ready.</p></body></html>`,
  })),
})
```

Write it as mail apps read it: tables for layout, styles inline on each
element, and pictures at an absolute `https` address with `alt` text, since
many mail apps drop `<style>`, flexbox and pictures.

## Sending

An action or a job sends a kind through the declaration, with what the kind
takes:

```ts
const { user } = yield* authorize()

yield* emails.send.welcome(user.email, { name: user.name })
```

The email goes out before the action goes on, so a page that says "check
your inbox" is true when it renders. To answer first and send after, hand
the send to [`background`](background.md#work-after-the-response):

```ts
const { user } = yield* authorize()

yield* background('mail.welcome', emails.send.welcome(user.email, { name: user.name }))
```

Code that runs outside an action has no services, only the request's
bindings. Better Auth's callbacks are such code, so `src/app.ts` can give
[`createAuth`](auth.md#better-auths-client) the same sends as promises,
`emails.sender(c.env)`, and the callback awaits one:

```ts
// What `createAuth` is given, from the request's bindings.
declare const send: ReturnType<typeof emails.sender>

await send.confirmAddress('ada@example.com', { link: 'https://app.example.com/verify-email?token=abc' })
```

Never call the mail binding yourself: an email sent around the declaration
has no kind, and nothing that reads the application sees it.

## Before the application has a sender

While the sender's var has no value, nothing is sent. Each email is written
to the log instead, which is how a developer follows a confirmation link
before Email Sending is set up:

```
Not emailed: EMAIL_FROM has no value, so here it is.
To: ada@example.com
Subject: Confirm your email address

Confirm your email address to finish signing up:
http://localhost:8787/verify-email?token=abc
```

Once the var has a value the Worker needs the binding: without it, a send is
a configuration error naming the binding.

## When a send fails

A provider that refuses an email fails the send with `MailSendError`, which
the error boundary answers with a 503, and the error observer sees it with
the kind's name and never the recipient. A value of a kind's type that its
schema refuses is a defect.

## What an email carries

Each email is sent with the header `X-Mail-Kind` holding its kind's name, so
whatever delivers or keeps the application's mail can tell a confirmation
from a receipt.

## Testing

`testMailbox()` from `@popcomputer/web/testing` is a mail binding that keeps
each email and sends none. Give it in the test's bindings under the
binding's name, with a value for the sender's var:

```ts
import { testEnv, testMailbox } from '@popcomputer/web/testing'

const mailbox = testMailbox()

await app.request('/register', { method: 'POST' }, testEnv({ ...testBindings, EMAIL: mailbox, EMAIL_FROM: 'hello@example.com' }))

const [sent] = mailbox.sent()

// sent: { kind: 'confirmAddress', to, from, fromName, subject, text, html? }
```

`mailbox.fail()` makes the sends after it reject, as a provider that is
unavailable does.
