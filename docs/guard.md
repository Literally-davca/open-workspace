# OpenGuard (DLP)

OpenGuard watches outbound content for sensitive data — payment cards, IBANs,
Czech birth numbers (rodné číslo), e-mail addresses, API keys/secrets,
passwords in text, plus admin-defined keywords and regexes — and applies a
per-rule action. It is a workspace module (`guard`), **off by default**; an
admin enables it in Admin → Modules. Until then every hook is a no-op and the
`/guard` page and `/api/guard/*` routes answer as if the module did not exist.

## Rules

Admins manage rules in Admin → OpenGuard (`/guard`); it is an admin
setting, not an app, so it never appears in the launcher/apps menu, and
the test scan there is admin-only too. A rule has:

- **Detectors** — payment card (Luhn), IBAN (mod-97 + country length), Czech
  birth number (date validity incl. the +50/+20/+70 month offsets, 10-digit
  form divisible by 11 with the historical remainder-10 exception, 9-digit
  pre-1954 form), e-mail, API keys/secrets (known token shapes, private-key
  headers, JWTs, labelled assignments), password in text (`heslo:` /
  `password =` / `heslo je …`), custom keyword (case-insensitive), custom
  regex.
- **Scope** — `mail`, `drive`, `chat`, `forms`, or `all`.
- **Action** — `monitor` (**the default**: record an incident, let it through),
  `warn`, `block`, or `quarantine`.
- **Minimum findings** before the rule fires.

Custom regexes are gated against ReDoS: pattern ≤ 200 chars, only `i`/`m`/`s`
flags, no backreferences or lookbehind, no nested quantifiers (`(a+)+`), no
quantified alternation groups (`(a|aa)*`), repeat bounds ≤ 1000. Scans are
capped at 200 000 characters and 200 matches per detector. This is a
heuristic gate, not a proof — keep patterns simple.

## Where it enforces

- **Mail send** (`src/lib/email/send.ts`): subject + body and each
  non-inline attachment with loaded content are scanned before anything is
  stored. Block/quarantine refuses the send with an explanatory error.
  Automatic replies are not scanned. This API has no warning channel back to
  the composer, so `warn` is recorded and the send proceeds.
- **Drive share links** (`createShareLink` in `src/lib/drive/share-links.ts`):
  the file is scanned before a public link is created. Folders and files
  over 20 MB cannot be scanned at this hook and go through the unscannable
  decision below. Direct user-to-user sharing and upload are not hooked yet.
- **Chat** (`POST /api/workspace/chat/messages`): block/quarantine refuses
  the post (403), warn posts and adds `guardWarning: true` to the response.

`forms` scope rules exist and can be test-scanned, but no Forms submission
hook is wired yet.

**Quarantine** holds the content back (the send/share/post does not happen)
and marks the incident `quarantined` for admin review. The content itself is
**not stored** — after resolving the incident, the user sends/shares again.

## Incidents and privacy

One incident per matched rule (`ep_guard_incidents`), listed at `/guard` for
admins, resolvable/reopenable with a note. Findings are stored **masked
only** (e.g. `**** **** **** 4242`, `CZ65 **** **** 5399`, `j***@example.cz`)
with a masked context excerpt and the SHA-256 of the normalised value, so
repeat occurrences of the same value can be correlated without storing it.
The excerpt masks every overlapping match, not just its own.

## Files and OCR

File scans (mail attachments, Drive share, test scan upload) extract text
from plain text, Office/OpenDocument formats, and PDFs. Images and scanned
PDFs go through the existing OCR abstraction (`src/lib/workspace/forms-ai.ts`),
in David's chain order:

```
paddleocr-rapidocr-onnx (optional profile) -> tesseract -> PDF text layer
```

No OCR engine is bundled and no models are downloaded. To enable OCR, run
the RapidOCR/ONNX sidecar (PP-OCR models, e.g. a compose profile `ocr` that
stays off by default, like ClamAV scanning) and/or a Tesseract sidecar, then
set `OCR_PROFILE`, `OCR_ENDPOINT` / `OCR_TESSERACT_ENDPOINT`, `OCR_LANGUAGES`
(e.g. `cs+en`), optionally `OCR_TIMEOUT_MS`, `OCR_MAX_PAGES`,
`OCR_PREFER_TEXT_LAYER=1`. The sidecar contract is
`POST {endpoint}/ocr?languages=&maxPages=` with the file bytes, answering
JSON `{text, pages}`.

When content **cannot be scanned** (image/scanned PDF without an OCR
profile, unsupported type, oversized file, folder share), OpenGuard never
silently passes it:

- a `block`/`quarantine` rule for the scope **fails closed** (refused),
- a `warn` rule warns,
- `monitor` rules only record a skip incident (`ocr_status` says why,
  e.g. `skipped-no-ocr`, zero findings).

## Limits

- Internal guard errors fail open (logged): a DLP bug must not take mail
  down. The deliberate exception is the unscannable-content rule above.
- Scans cover a 200 000-character prefix; files over 20 MB are unscannable.
- Detectors are pattern/checksum based: they catch well-formed values, not
  paraphrased or split-up secrets, and a checksum-valid number is not proof
  of a real card/account/person.
- Tables `ep_guard_rules` / `ep_guard_incidents` are created lazily
  (epoch-ms `BIGINT` timestamps), like the other `ep_*` modules.
