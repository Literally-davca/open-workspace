# OpenWorkspace

Otevřená webová kancelářská sada v češtině (Dokumenty, Tabulky, Prezentace, Formuláře, Keep a Úkoly) s lokálním ukládáním dat v prohlížeči a exportem záloh do JSON.

## Sestavení projektu

Ve složce `app/` spusťte:

```bash
npm install
npm run build
```

Výsledné statické soubory se vygenerují do složky `dist/`.

## Spuštění bez Craft Anything

Složku `dist/` naservírujte libovolným statickým webovým serverem, například:

```bash
npx serve dist
```

(Přímé otevření `index.html` z disku přes `file://` nemusí v moderních prohlížečích načíst ES moduly.)
