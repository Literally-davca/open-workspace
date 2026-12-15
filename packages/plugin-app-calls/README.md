# plugin-app-calls

Calls: a [Mailflare](https://github.com/hieunc229/mailflare) plugin.

List it in Mailflare's `mailflare.config.json`; the build downloads it:

```json
{ "plugins": { "app-calls": "1.0.0" } }
```

To work on it, clone this repository into `external/app-calls` of a Mailflare checkout. Tests run from Mailflare's folder with `npm test`.
