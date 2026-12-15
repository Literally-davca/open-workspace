# plugin-email-cloudflare

Cloudflare Email: a [Mailflare](https://github.com/hieunc229/mailflare) plugin.

List it in Mailflare's `mailflare.config.json`; the build downloads it:

```json
{ "plugins": { "email-cloudflare": "1.0.0" } }
```

To work on it, clone this repository into `packages/plugin-email-cloudflare` of a Mailflare checkout (a folder with `.git` is never replaced). Tests run from Mailflare's folder with `npm test`.
