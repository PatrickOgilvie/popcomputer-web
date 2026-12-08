# The application as JSON

`web.toJson()` gives everything an application declares as JSON: what
`setupWeb` was given, every table, queue, schedule, and route's row. Whatever
sits outside the application reads it in place of importing its modules: the
platform that hosts it, a review, an agent, or a script that compares two
versions. It holds what is declared, so no var's or secret's value, and
nothing an action decides.

```ts
// scripts/declared.ts
import { web } from '../src/app'
import '../src/routes'

const declared = web.toJson()

// What someone has to set before the Worker serves.
const toSet = declared.env?.filter((entry) => !entry.optional && !entry.generated).map((entry) => entry.name) ?? []
// Every form, by the route that takes it.
const forms = declared.routes.filter((route) => route.input !== undefined).map((route) => route.id)

process.stdout.write(`${JSON.stringify({ toSet, forms, declared }, null, 2)}\n`)
```

It reads the route table as it stands, so call it once the modules that
register routes are imported, as the Worker's entry and this script import
them.

## What it holds

| Field | From | Holds |
| --- | --- | --- |
| `format` | | `1`. It rises when a field goes or changes what it means. |
| `framework` | | The `@popcomputer/web` package version that produced it. |
| `env` | `setupWeb`'s `env` | Each var and secret by `name`: its `kind`, whether it is `optional`, whether the application makes its value (`generated`), and the `schema` of the string the Worker receives. |
| `paths` | `paths` | Each path by its name, with its placeholders. |
| `pages` | `pages` | Each page's `name`, and its `props` as the browser receives them. |
| `shared`, `flash` | `shared`, `flash` | The props every page receives besides `auth`, and the values handed to the next page. |
| `ai` | [`ai`](ai.md) | The binding the AI tasks are asked through, the var naming the model, and each task by `name`, with the `input` it takes, the `output` it gives back, and `inputSensitiveFields` / `outputSensitiveFields` when any are sensitive. |
| `mail` | [`mail`](mail.md) | The binding the mail goes out through, the var naming its sender, and each kind of email by `name`, with the `input` it takes and `sensitiveFields` when any are sensitive. |
| `tables` | `schema`, `bindings`, `auth` | Each Drizzle SQLite or Postgres table (`key`, `name`, `dialect`, `columns`, `primaryKey`, `unique`, `ownedBy`, and Better Auth `role`). |
| `queues` | `routes.queue`, `queues` | Each queue (`binding`, message `schema`, and whether a consumer is `consumed: true`). |
| `schedules` | `routes.scheduled` | Each named Cron Trigger (`name`, `cron`). |
| `auth` | `auth` | `signInPath`, `homePath`, `signInLimits`, and `usersTable` without secrets or closures. |
| `workflows` | `routes.workflow` | Each registered workflow state machine (`id`, `initial`, `input`, `states`, and `edges`). |
| `routes` | each registration | Every route's row, in the order registered. |

A vocabulary the application does not declare is left out, as it is left
open: without `pages`, `render` takes any page, and `toJson()` has no
`pages`.

## A route's row

Each row is the one [`routes.toJson()`](route-table.md) gives, with what
that row leaves to other calls. For
`routes.provide(RequireAuthLayer).put(paths.project, updateProject)`, whose
action declares `form(UpdateProject)`, the row also has:

```json
{
  "id": "put /projects/{project}",
  "access": { "signedOut": "sign-in", "owner": "reaches", "stranger": "not-found" },
  "input": {
    "fields": ["name", "description"],
    "schema": {
      "type": "object",
      "properties": {
        "name": { "type": "string", "minLength": 1 },
        "description": { "anyOf": [{ "type": "string" }, { "type": "null" }] }
      },
      "required": ["name"],
      "additionalProperties": true
    }
  }
}
```

- `id`: the route's name, or its method and path without one. Give a route
  a `name` when something outside the application keeps a record by it,
  such as a workflow that runs when its form is sent: the name survives a
  change to its path.
- `access`: what a signed-out visitor, the owner of the records its path
  names and another member get before the action runs, as
  [`routes.access()`](route-table.md#who-reaches-each-route) says.
- `input.schema`: the fields its action's `form(Schema)` decodes, as a JSON
  client sends them. A form's post sends the same fields as strings.
- `input.sensitiveFields`: field paths marked with `sensitive(...)` (including
  `password(...)`, `currentPassword` and any `S.Redacted` or
  `S.RedactedFromValue` field), omitted when none are sensitive. An array's
  items share its path, and a record's values are `*`:
  `accounts.*.password`.
  Sensitive values are stripped before optional host observer events leave
  the framework.
- `contract`: for a route registered with `routes.endpoint(...)`, its
  [contract](endpoints.md): `summary`, `auth`, the `query`, `body` and
  `headers` a client sends, the `success` body and its `status`, and each
  declared failure in `errors` by `status` and `tag`.

## The schemas

Each schema is JSON Schema, draft 2020-12, and stands alone: the
definitions its `$ref`s name lie under its own `$defs`. A page's props, a
success and a failure are described as they leave the server, so a `Date`
is a string; a form's fields and an endpoint's input as a JSON client sends
them.

A schema says no more than JSON Schema can. A check it has no keyword for,
such as `S.isPattern(...)`, is left out, and a string's `minLength` is half
its schema's, since JSON Schema counts characters where the schema counts
UTF-16 code units. So a value its JSON Schema accepts may still be refused:
the application's own schema decides.
