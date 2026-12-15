# OpenMail Workspace

Otevřený e-mailový a pracovní prostor (Pošta, Kalendář, Úkoly, Kontakty a Poznámky).

## Sestavení projektu

```bash
npm install
npm run build
```

Statické soubory se vygenerují do složky `dist/`.

## Spuštění bez Craft Anything

Pro správné načítání skriptů a stylů obslužte složku `dist/` jakýmkoli statickým webovým serverem (otevření `index.html` přímo z disku nemusí v prohlížeči fungovat):

```bash
npx serve dist
```

## Režim ukázky

Zprávy a pracovní data jsou ukázková a ukládají se pouze v tomto prohlížeči. Odeslání zprávy je simulované: zpráva se objeví ve složce Odeslané, ale e-mail se nikam neposílá. Profily JMAP/IMAP se jen uloží jako místní nastavení; statická verze se k poštovnímu serveru nepřipojuje.
