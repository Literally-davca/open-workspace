# plugin-storage-r2

Cloudflare R2: a [Mailflare](https://github.com/hieunc229/mailflare) plugin.

List it in Mailflare's `mailflare.config.json`; the build downloads it:

```json
{ "plugins": { "storage-r2": "1.0.0" } }
```

To work on it, clone this repository into `external/storage-r2` of a Mailflare checkout. Tests run from Mailflare's folder with `npm test`.
