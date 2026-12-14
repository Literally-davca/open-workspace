# plugin-email-smtp

SMTP: a [Mailflare](https://github.com/coworkinc/mailflare) plugin.

List it in Mailflare's `mailflare.config.json`; the build downloads it:

```json
{ "plugins": { "email-smtp": "1.0.0" } }
```

To work on it, clone this repository into `packages/plugin-email-smtp` of a Mailflare checkout (a folder with `.git` is never replaced). Tests run from Mailflare's folder with `npm test`.
