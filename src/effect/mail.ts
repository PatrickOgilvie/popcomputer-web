/**
 * The application's mail, declared once: the binding it sends through, the
 * var that names its sender, and each kind of email it sends, with what the
 * kind takes and what it says for it. An action or a job sends through the
 * declaration; code outside one, such as Better Auth's callbacks, sends
 * through `mail.sender(bindings)`. `setupWeb`'s `mail` takes the declaration,
 * so `web.toJson()` lists each kind.
 */

import { Effect, Predicate, Schema as S } from 'effect'
import { afterCommit } from './commit.js'
import { ConfigurationError, MailSendError } from './errors.js'
import { observeMailSent } from './observer.js'
import { BindingsService } from './services.js'

/** What one email says: its words as plain text, and the same email as HTML when the kind designs one. */
export interface MailContent {
  readonly subject: string
  /** The words as plain text. Every email carries them, for mail apps that show no HTML, and the log shows them. */
  readonly text: string
  /**
   * The same email as an HTML document, for mail apps that show one. The
   * application writes it, so it escapes every value the input holds, as a
   * page does: whoever reads the email trusts what it shows.
   */
  readonly html?: string
}

/** One kind of email: what it takes, and what it says for it. */
export interface MailKind<A, I> {
  /** What the kind takes. `web.toJson()` gives it as JSON Schema. */
  readonly schema: S.Codec<A, I, never, never>
  /** What an email of the kind says, for one value of what it takes. */
  readonly compose: (input: A) => MailContent
  /** Sends one email of the kind, named as its declaration names it. */
  readonly deliver: (
    mailer: Mailer,
    name: string,
    to: string,
    input: A
  ) => Effect.Effect<void, MailSendError | ConfigurationError, BindingsService>
}

/** Where an application's mail goes out, and who it is from. */
export interface Mailer {
  /** The Worker's binding the mail is sent through, as `wrangler.jsonc`'s `send_email` names it. */
  readonly binding: string
  /**
   * The var that holds the sender's address. While it has no value, nothing
   * is sent: each email is written to the log.
   */
  readonly from: string
  /** The name a recipient sees beside the sender's address. */
  readonly name?: string
}

/** The kinds a declaration holds, by name. */
export type MailKinds = Readonly<
  Record<
    string,
    {
      readonly schema: S.Top
      readonly compose: (input: never) => MailContent
      readonly deliver: (
        mailer: Mailer,
        name: string,
        to: string,
        input: never
      ) => Effect.Effect<void, MailSendError | ConfigurationError, BindingsService>
    }
  >
>

/** What one of a declaration's kinds takes. */
export type MailInput<Kind> = Kind extends {
  readonly compose: (input: infer Input) => MailContent
}
  ? Input
  : never

/** An application's mail, as `defineMail` declares it. */
export interface MailDeclaration<Kinds extends MailKinds> extends Mailer {
  /** Each kind, by the name it was declared under. */
  readonly kinds: Kinds
  /** Send one email of a kind to an address, from an action or a job: `yield* mail.send.welcome(to, input)`. */
  readonly send: {
    readonly [Name in keyof Kinds]: (
      to: string,
      input: MailInput<Kinds[Name]>
    ) => Effect.Effect<void, MailSendError | ConfigurationError, BindingsService>
  }
  /**
   * The same sends as promises, for code that runs outside an action with
   * the request's bindings in hand, such as Better Auth's callbacks:
   * `mail.sender(c.env).welcome(to, input)`.
   */
  readonly sender: (bindings: object) => {
    readonly [Name in keyof Kinds]: (to: string, input: MailInput<Kinds[Name]>) => Promise<void>
  }
}

/** The header an email carries its kind's name in, so whatever delivers it can tell the kinds apart. */
export const MAIL_KIND_HEADER = 'X-Mail-Kind'

interface MailBinding {
  send(message: {
    readonly to: string
    readonly from: string | { readonly email: string; readonly name: string }
    readonly subject: string
    readonly text: string
    readonly html?: string
    readonly headers: Readonly<Record<string, string>>
  }): Promise<unknown>
}

const isMailBinding = (value: unknown): value is MailBinding =>
  Predicate.hasProperty(value, 'send') && Predicate.isFunction(value.send)

/** An email nothing sends, since the sender's address has no value: its words, for the log. */
const unsent = (mailer: Mailer, to: string, content: MailContent): string =>
  [
    `Not emailed: ${mailer.from} has no value, so here it is.`,
    `To: ${to}`,
    `Subject: ${content.subject}`,
    '',
    content.text,
  ].join('\n')

function deliver(
  mailer: Mailer,
  kind: string,
  to: string,
  schema: S.Top,
  encodedInput: unknown,
  content: MailContent
): Effect.Effect<void, MailSendError | ConfigurationError, BindingsService> {
  return Effect.flatMap(
    BindingsService,
    (bindings): Effect.Effect<void, MailSendError | ConfigurationError> => {
    const from = Object.getOwnPropertyDescriptor(bindings, mailer.from)?.value

    // A developer reads the email here until the application has a sender.
    if (typeof from !== 'string' || from === '') {
      return Effect.sync(() => console.log(unsent(mailer, to, content)))
    }

    const target = Object.getOwnPropertyDescriptor(bindings, mailer.binding)?.value

    if (!isMailBinding(target)) {
      return Effect.fail(ConfigurationError.mailBindingMissing(mailer.binding, mailer.from))
    }

    return Effect.tryPromise({
      try: () =>
        target.send({
          to,
          from: mailer.name === undefined ? from : { email: from, name: mailer.name },
          subject: content.subject,
          text: content.text,
          ...(content.html === undefined ? {} : { html: content.html }),
          headers: { [MAIL_KIND_HEADER]: kind },
        }),
      catch: (cause) => new MailSendError({ binding: mailer.binding, kind, cause }),
    }).pipe(
      Effect.andThen(
        afterCommit(
          observeMailSent({
            kind,
            to,
            schema,
            input: encodedInput,
            subject: content.subject,
          })
        )
      )
    )
  })
}

/**
 * One kind of email, for `defineMail`: the schema of what it takes, and what
 * it says for a value of it.
 *
 * @example
 * welcome: mail(S.Struct({ name: S.String }), ({ name }) => ({ subject: 'Welcome', text: `Hello ${name}` }))
 *
 * A kind with a design gives its HTML beside the text, each value escaped by the application's own helper:
 * ({ name }) => ({ subject: 'Welcome', text: `Hello ${name}`, html: `<p>Hello ${escapeHtml(name)}</p>` })
 */
export function mail<A, I>(
  schema: S.Codec<A, I, never, never>,
  compose: (input: A) => MailContent
): MailKind<A, I> {
  const json = S.toCodecJson(schema)

  return {
    schema,
    compose,
    deliver: (mailer, name, to, input) =>
      // A value of the schema's type that its checks refuse is a bug, not a failure to answer.
      Effect.flatMap(S.encodeEffect(json)(input).pipe(Effect.orDie), (encoded) =>
        deliver(mailer, name, to, schema as S.Top, encoded, compose(input))
      ).pipe(
        Effect.withSpan('Web.mailSend', { attributes: { binding: mailer.binding, kind: name } })
      ),
  }
}

/**
 * Declare the application's mail once, in `src/mail.ts`: the binding it
 * sends through, the var that names the sender, and each kind of email, by
 * name. Give the declaration to `setupWeb` as `mail`. An action or a job
 * sends with `yield* mail.send.welcome(to, input)`, and code outside one
 * with `mail.sender(bindings).welcome(to, input)`. While the sender's var
 * has no value, an email is written to the log and not sent. A provider that
 * refuses an email fails the send with `MailSendError`, which the error
 * boundary answers with a 503; a binding the Worker does not have is a
 * configuration error.
 *
 * @example
 * export const mail = defineMail({ binding: 'EMAIL', from: 'EMAIL_FROM' }, {
 *   welcome: mail(S.Struct({ name: S.String }), ({ name }) => ({ subject: 'Welcome', text: `Hello ${name}` })),
 * })
 *
 * yield* mail.send.welcome(user.email, { name: user.name })
 */
export function defineMail<const Kinds extends MailKinds>(
  mailer: Mailer,
  kinds: Kinds
): MailDeclaration<Kinds> {
  const sends = Object.entries(kinds).map(
    ([name, kind]) => [name, (to: string, input: never) => kind.deliver(mailer, name, to, input)] as const
  )
  const send = Object.fromEntries(sends)

  const sender = (bindings: object) =>
    Object.fromEntries(
      sends.map(([name, sendKind]) => [
        name,
        // SAFETY: a send reads the bindings it is given by name, as unknown values, whatever type the application registered.
        (to: string, input: never) =>
          Effect.runPromise(
            Effect.provideService(sendKind(to, input), BindingsService, bindings as never)
          ),
      ])
    )

  return {
    ...mailer,
    kinds,
    // SAFETY: each entry sends through its own kind's deliver, whose input the mapped types read from that kind's compose.
    send: send as MailDeclaration<Kinds>['send'],
    sender: sender as MailDeclaration<Kinds>['sender'],
  }
}
