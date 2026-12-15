# OpenDrive — Otevřený pracovní prostor

Otevřená webová náhrada za Google Drive postavená v React + TypeScript + Vite s lokálním ukládáním v prohlížeči (IndexedDB + LocalStorage), vestavěnými editory dokumentů, tabulek a prezentací a plným exportem záloh do JSON.

## Sestavení projektu

Z adresáře `app/` spusťte:

```bash
npm install
npm run build
```

Výsledné statické soubory se vygenerují do složky `dist/`.

## Spuštění bez Craft Anything

Složku `dist/` naservírujte libovolným statickým webovým serverem (otevření `index.html` přímo z disku přes `file://` nemusí fungovat správně kvůli omezením ES modulů v prohlížeči):

```bash
npx serve dist
```
