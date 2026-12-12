# shared/

Code that both packages compile: the frontend (`frontend/`) and the Worker
(`worker/`). Each package imports it by relative path, so there is nothing to
build or publish here.

| File | What it holds | Who uses it |
| --- | --- | --- |
| `report.ts` | The core of error reporting in the Sentry event format: the flood limit, redaction, frame parsing, DSN parsing and the envelope | `frontend/src/lib/reporter.ts`, `worker/src/errors.ts` |
| `auditActions.ts` | Every action the activity log records, and what each keeps | `frontend/src/types.ts`, `worker/src/audit.ts` |
| `csv.ts` | The CSV parser and the header aliases of the product import | `frontend/src/lib/csvPreview.ts`, `worker/src/csv.ts` |

The rule for anything added here: it must run unchanged in a browser and in a
Worker, and be type-checked by both — so no DOM, no Hono, no `import.meta`, no
Worker-only bindings. Anything that needs one side stays on that side.

There are no tests of its own; both packages' suites cover it through the
modules that use it. It is linted by the Worker's `npm run lint`.
