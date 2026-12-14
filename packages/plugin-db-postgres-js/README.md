# plugin-db-postgres-js

PostgreSQL (postgres.js): a [Mailflare](https://github.com/coworkinc/mailflare) plugin.

List it in Mailflare's `mailflare.config.json`; the build downloads it:

```json
{ "plugins": { "db-postgres-js": "1.0.0" } }
```

To work on it, clone this repository into `packages/plugin-db-postgres-js` of a Mailflare checkout (a folder with `.git` is never replaced). Tests run from Mailflare's folder with `npm test`.
