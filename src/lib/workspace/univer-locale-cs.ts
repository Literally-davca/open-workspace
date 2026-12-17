/**
 * Czech (cs-CZ) locale catalog for Univer Sheets.
 *
 * Univer ships no Czech locale and LocaleType is a closed enum without a
 * CS_CZ member. Registering a made-up "csCZ" locale would crash code that
 * reads LOCALE_META[currentLocale].tag without a guard (docs-ui header/footer
 * fields), so the sheets editor registers this catalog under the supported
 * LocaleType.SK_SK value instead: UI strings come from here, while number/date
 * formats follow Slovak conventions (decimal comma, d.m.yyyy), which match
 * Czech ones. The currency symbol Univer derives from the locale is therefore
 * EUR rather than CZK; Univer has no way to express CZK.
 *
 * Coverage: every UI string of @univerjs/preset-sheets-core (design, docs-ui,
 * sheets, sheets-formula, sheets-formula-ui, sheets-numfmt, sheets-numfmt-ui,
 * sheets-ui, ui) except the emoji picker names (ui.emojiPicker) and the
 * formula function descriptions (engine-formula.functionList), which stay
 * English via the deep-merge fallback over en-US in the sheets editor.
 * Function names stay English, as in Czech Excel/Google Sheets practice here.
 */
export const univerLocaleCs: Record<string, unknown> = {
	"design": {
		"Accessibility": {
			"clearInput": "Vymazat vstup",
			"closeBadge": "Zavřít štítek",
			"close": "Zavřít",
			"menu": "Nabídka",
			"previous": "Předchozí",
			"next": "Další",
			"imageGallery": "Galerie obrázků",
			"image": "Obrázek {0} z {1}",
			"zoomIn": "Přiblížit",
			"zoomOut": "Oddálit",
			"resetZoom": "Obnovit přiblížení",
			"increment": "zvýšit",
			"decrement": "snížit"
		},
		"Confirm": {
			"cancel": "zrušit",
			"confirm": "ok"
		},
		"CascaderList": {
			"empty": "Žádné"
		},
		"Calendar": {
			"year": "",
			"weekDays": [
				"ne",
				"po",
				"út",
				"st",
				"čt",
				"pá",
				"so"
			],
			"months": [
				"led",
				"úno",
				"bře",
				"dub",
				"kvě",
				"čvn",
				"čvc",
				"srp",
				"zář",
				"říj",
				"lis",
				"pro"
			],
			"ariaLabels": {
				"previousMonth": "Předchozí měsíc",
				"nextMonth": "Další měsíc",
				"selectYear": "Vybrat rok",
				"selectMonth": "Vybrat měsíc"
			}
		},
		"ColorPicker": {
			"more": "Další barvy",
			"cancel": "zrušit",
			"confirm": "ok"
		},
		"GradientColorPicker": {
			"add": "Přidat zarážku přechodu",
			"linear": "Lineární",
			"radial": "Radiální",
			"angular": "Úhlový",
			"diamond": "Kosočtvercový",
			"offset": "Posun",
			"angle": "Úhel",
			"delete": "Odstranit",
			"transparency": "Průhlednost"
		}
	},
	"docs-ui": {
		"pasteOptions": {
			"special": "Vložit jinak",
			"title": "Možnosti vložení",
			"source": "Zachovat formátování zdroje",
			"destination": "Přizpůsobit formátování cíle",
			"text": "Zachovat pouze text",
			"useKeyboard": "Přístup ke schránce není k dispozici. Stisknutím {0} vložte obsah a poté změňte formát pomocí Možností vložení.",
			"useSystemPaste": "Přístup ke schránce není k dispozici. Použijte akci vložení na zařízení nebo klávesnici a poté změňte formát pomocí Možností vložení.",
			"failed": "Formát vložení se nepodařilo změnit."
		},
		"outline": {
			"title": "Osnova"
		},
		"objectPermission": {
			"paragraphPermission": "Oprávnění",
			"title": "Oprávnění",
			"paragraph": "Odstavec",
			"section": "Oddíl"
		},
		"mobile": {
			"insert": "Vložit",
			"edit": "Upravit",
			"done": "Hotovo",
			"more": "Další",
			"back": "Zpět",
			"close": "Zavřít",
			"format": "Formát",
			"layout": "Rozložení",
			"keyboard": "Zobrazit klávesnici",
			"hideKeyboard": "Skrýt klávesnici",
			"expand": "Rozbalit nástroje",
			"collapse": "Sbalit nástroje"
		},
		"layout": {
			"progress": "Rozvrhování dokumentu…",
			"recovering": "Obnovování rozložení dokumentu…"
		},
		"toolbar": {
			"zoom": "Přiblížení",
			"fullscreen": "Celá obrazovka",
			"font": "Písmo",
			"fontSize": "Velikost písma",
			"bold": "Tučné",
			"italic": "Kurzíva",
			"strikethrough": "Přeškrtnuté",
			"subscript": "Dolní index",
			"superscript": "Horní index",
			"underline": "Podtržení",
			"textColor": {
				"main": "Barva textu"
			},
			"fillColor": {
				"main": "Barva pozadí textu"
			},
			"table": {
				"main": "Tabulka",
				"insert": "Vložit tabulku",
				"colCount": "Počet sloupců",
				"rowCount": "Počet řádků"
			},
			"resetColor": "Obnovit",
			"order": "Číslovaný seznam",
			"unorder": "Seznam s odrážkami",
			"checklist": "Seznam úkolů",
			"alignLeft": "Zarovnat vlevo",
			"alignCenter": "Zarovnat na střed",
			"alignRight": "Zarovnat vpravo",
			"alignJustify": "Zarovnat do bloku",
			"horizontalLine": "Vodorovná čára",
			"headerFooter": "Záhlaví a zápatí",
			"pageSetup": "Vzhled stránky",
			"breaks": "Konce",
			"columnBreak": "Konec sloupce",
			"sectionBreakNextPage": "Konec oddílu (další stránka)",
			"sectionBreakContinuous": "Konec oddílu (průběžný)",
			"sectionBreakNextColumn": "Konec oddílu (další sloupec)",
			"sectionBreakEvenPage": "Konec oddílu (sudá stránka)",
			"sectionBreakOddPage": "Konec oddílu (lichá stránka)",
			"heading": {
				"tooltip": "Nadpis",
				"normal": "Normální text",
				"leading1": "Nadpis 1",
				"leading2": "Nadpis 2",
				"leading3": "Nadpis 3",
				"leading4": "Nadpis 4",
				"leading5": "Nadpis 5",
				"title": "Název",
				"subTitle": "Podtitul"
			}
		},
		"table": {
			"insert": "Vložit",
			"insertRowAbove": "Vložit řádek nad",
			"insertRowBelow": "Vložit řádek pod",
			"insertColumnLeft": "Vložit sloupec vlevo",
			"insertColumnRight": "Vložit sloupec vpravo",
			"delete": "Odstranění tabulky",
			"deleteRows": "Odstranit řádek",
			"deleteColumns": "Odstranit sloupec",
			"deleteTable": "Odstranit tabulku"
		},
		"headerFooter": {
			"navigation": "Navigace",
			"options": "Možnosti",
			"position": "Umístění",
			"refreshFields": "Aktualizovat pole",
			"pageNumber": "Číslo stránky",
			"currentPage": "Aktuální stránka",
			"totalPages": "Celkový počet stránek",
			"dateTime": "Datum a čas",
			"updateAutomatically": "Aktualizovat automaticky",
			"insertFailed": "Dokument se změnil nebo jej nelze upravit. Zavřete toto dialogové okno a zkuste to znovu.",
			"goToHeader": "Přejít na záhlaví",
			"goToFooter": "Přejít na zápatí",
			"header": "Záhlaví",
			"footer": "Zápatí",
			"panel": "Nastavení záhlaví a zápatí",
			"linkToPrevious": "Propojit s předchozím",
			"firstPageCheckBox": "Jiné na první stránce",
			"oddEvenCheckBox": "Jiné na lichých a sudých stránkách",
			"headerTopMargin": "Horní okraj záhlaví (px)",
			"footerBottomMargin": "Dolní okraj zápatí (px)",
			"closeHeaderFooter": "Zavřít záhlaví a zápatí",
			"disableText": "Nastavení záhlaví a zápatí je zakázáno"
		},
		"statistics": {
			"title": "Statistika dokumentu",
			"open": "Zobrazit statistiku dokumentu",
			"document": "Celý dokument",
			"selection": "Aktuální výběr",
			"wordCount": "{0} slov",
			"selectedWords": "{0} z {1} slov",
			"currentPage": "Stránka {0}",
			"currentPageOfTotal": "Stránka {0} z {1}",
			"pages": "Stránky",
			"words": "Slova",
			"charactersWithoutSpaces": "Znaky (bez mezer)",
			"charactersWithSpaces": "Znaky (včetně mezer)",
			"paragraphs": "Odstavce",
			"lines": "Řádky",
			"nonAsianWords": "Neasijská slova",
			"asianCharactersAndKoreanWords": "Asijské znaky a korejská slova"
		},
		"placeholder": {
			"heading1": "Nadpis 1",
			"heading2": "Nadpis 2",
			"heading3": "Nadpis 3",
			"heading4": "Nadpis 4",
			"heading5": "Nadpis 5",
			"normalText": "Zadejte text nebo stiskněte \"/\" pro příkazy",
			"listItem": "Položka"
		},
		"doc": {
			"blockMenu": {
				"dragBlock": "Přetáhnout blok"
			},
			"menu": {
				"paragraphSetting": "Nastavení odstavce",
				"sectionSetting": "Nastavení oddílu"
			},
			"slider": {
				"paragraphSetting": "Nastavení odstavce",
				"sectionSetting": "Nastavení oddílu"
			},
			"paragraphSetting": {
				"wordWrap": "Povolit zalomení latinského textu uprostřed slova",
				"alignment": "Zarovnání",
				"indentation": "Odsazení",
				"left": "Vlevo",
				"right": "Vpravo",
				"firstLine": "První řádek",
				"hanging": "Předsazený",
				"spacing": "Řádkování",
				"before": "Před",
				"after": "Po",
				"lineSpace": "Rozestup řádků",
				"multiSpace": "Násobek",
				"atLeast": "Nejméně (px)",
				"exactly": "Přesně (px)"
			},
			"sectionSetting": {
				"selectedSections": "Vybráno oddílů: {0}",
				"multipleValues": "Více hodnot",
				"columnCount": "Počet sloupců",
				"columnGap": "Mezera mezi sloupci",
				"columnSeparator": "Oddělovač",
				"none": "Žádný",
				"betweenColumns": "Mezi sloupci",
				"sectionStart": "Začátek oddílu",
				"unspecified": "Neurčeno",
				"continuous": "Průběžný",
				"nextColumn": "Další sloupec",
				"nextPage": "Další stránka",
				"evenPage": "Sudá stránka",
				"oddPage": "Lichá stránka",
				"pageSetup": "Vzhled stránky",
				"pageWidth": "Šířka stránky",
				"pageHeight": "Výška stránky",
				"pageNumberStart": "Počáteční číslo stránky"
			}
		},
		"rightClick": {
			"copy": "Kopírovat",
			"cut": "Vyjmout",
			"paste": "Vložit",
			"select": "Vybrat",
			"selectAll": "Vybrat vše",
			"delete": "Odstranit",
			"bulletList": "Seznam s odrážkami",
			"orderList": "Číslovaný seznam",
			"checkList": "Seznam úkolů",
			"insertBellow": "Vložit pod"
		},
		"paragraphMenu": {
			"alignAndIndent": "Zarovnání a odsazení",
			"align": "Zarovnat",
			"indent": "Odsadit",
			"color": "Barvy",
			"increase": "Zvětšit",
			"decrease": "Zmenšit",
			"increaseIndent": "Zvětšit odsazení",
			"decreaseIndent": "Zmenšit odsazení",
			"defaultTextColor": "Výchozí barva textu",
			"noBackground": "Bez pozadí"
		},
		"heading": {
			"collapse": "Sbalit",
			"expand": "Rozbalit"
		},
		"page-settings": {
			"document-setting": "Vzhled stránky",
			"modern-width": "Šířka obsahu",
			"modern-width-narrow": "Úzká",
			"modern-width-medium": "Střední",
			"modern-width-wide": "Široká",
			"paper-size": "Velikost papíru",
			"page-size": {
				"main": "Velikost papíru",
				"a4": "A4",
				"a3": "A3",
				"a5": "A5",
				"b4": "B4",
				"b5": "B5",
				"letter": "Letter",
				"legal": "Legal",
				"tabloid": "Tabloid",
				"statement": "Statement",
				"executive": "Executive",
				"folio": "Folio"
			},
			"orientation": "Orientace",
			"portrait": "Na výšku",
			"landscape": "Na šířku",
			"custom-paper-size": "Vlastní velikost papíru",
			"top": "Nahoru",
			"bottom": "Dolů",
			"left": "Vlevo",
			"right": "Vpravo",
			"cancel": "Zrušit",
			"confirm": "Potvrdit"
		}
	},
	"sheets": {
		"tabs": {
			"sheetCopy": "(Kopie{0})",
			"sheet": "List"
		},
		"info": {
			"overlappingSelections": "Tento příkaz nelze použít na překrývající se výběry",
			"acrossMergedCell": "Přes sloučenou buňku",
			"partOfCell": "Je vybrána pouze část sloučené buňky",
			"hideSheet": "Po skrytí tohoto listu nezůstane žádný viditelný list"
		},
		"definedName": {
			"nameEmpty": "Název nesmí být prázdný",
			"nameDuplicate": "Název již existuje",
			"nameInvalid": "Název je neplatný",
			"nameSheetConflict": "Název je v konfliktu s názvem listu",
			"formulaOrRefStringEmpty": "Vzorec nebo odkaz nesmí být prázdný",
			"nameConflict": "Název je v konfliktu s názvem funkce",
			"defaultName": "DefinedName"
		},
		"permission": {
			"dialog": {
				"autoFillErr": "Oblast je chráněná a nemáte oprávnění k automatickému vyplňování. Chcete-li automatické vyplňování použít, obraťte se na tvůrce.",
				"editErr": "Oblast je chráněná a nemáte oprávnění k úpravám. Chcete-li ji upravit, obraťte se na tvůrce.",
				"formulaErr": "Oblast nebo odkazovaná oblast je chráněná a nemáte oprávnění k úpravám. Chcete-li ji upravit, obraťte se na tvůrce.",
				"insertOrDeleteMoveRangeErr": "Vkládaná nebo odstraňovaná oblast zasahuje do chráněné oblasti a tato operace zatím není podporována.",
				"insertRowColErr": "Oblast je chráněná a nemáte oprávnění vkládat řádky a sloupce. Chcete-li řádky a sloupce vložit, obraťte se na tvůrce.",
				"manageProtectionErr": "Nemáte oprávnění spravovat ochranu listu nebo oblasti. Chcete-li ochranu spravovat, obraťte se na tvůrce.",
				"moveRangeErr": "Oblast je chráněná a nemáte oprávnění přesouvat výběr. Chcete-li výběr přesunout, obraťte se na tvůrce.",
				"moveRowColErr": "Oblast je chráněná a nemáte oprávnění přesouvat řádky a sloupce. Chcete-li řádky a sloupce přesunout, obraťte se na tvůrce.",
				"operatorSheetErr": "Nemáte oprávnění pracovat s listem. Chcete-li s listem pracovat, obraťte se na tvůrce.",
				"removeRowColErr": "Oblast je chráněná a nemáte oprávnění odstraňovat řádky a sloupce. Chcete-li řádky a sloupce odstranit, obraťte se na tvůrce.",
				"setRowColStyleErr": "Oblast je chráněná a nemáte oprávnění nastavovat styly řádků a sloupců. Chcete-li styly řádků a sloupců nastavit, obraťte se na tvůrce.",
				"setStyleErr": "Oblast je chráněná a nemáte oprávnění nastavovat styly. Chcete-li styly nastavit, obraťte se na tvůrce.",
				"workbookEditErr": "Nemáte oprávnění upravovat sešit. Chcete-li sešit upravit, obraťte se na tvůrce."
			}
		},
		"autoFill": {
			"copy": "Kopírovat buňku",
			"series": "Vyplnit řadu",
			"formatOnly": "Pouze formátování",
			"noFormat": "Bez formátování"
		},
		"merge": {
			"confirm": {
				"title": "Pokračováním ve slučování se zachová pouze hodnota levé horní buňky a ostatní hodnoty se zahodí. Opravdu chcete pokračovat?",
				"cancel": "Zrušit slučování",
				"confirm": "Pokračovat ve slučování",
				"warning": "Varování"
			}
		}
	},
	"sheets-formula": {
		"progress": {
			"analyzing": "Analýza vzorců...",
			"calculating": "Výpočet vzorců...",
			"array-analysis": "Analýza maticových vzorců...",
			"array-calculation": "Výpočet maticových vzorců...",
			"done": "Hotovo"
		}
	},
	"sheets-formula-ui": {
		"calculation": {
			"circularTitle": "Cyklický odkaz",
			"title": "Možnosti výpočtu",
			"enable": "Povolit iterativní výpočet",
			"iterations": "Maximální počet iterací (1–{0})",
			"change": "Maximální změna",
			"workbook": "Tato nastavení platí pro aktuální sešit.",
			"invalidIterations": "Maximální počet iterací musí být celé číslo od 1 do {0}.",
			"invalidChange": "Maximální změna musí být kladné konečné číslo.",
			"cancel": "Zrušit",
			"confirm": "OK",
			"circular": "Tento vzorec obsahuje cyklický odkaz. Otevřete Možnosti výpočtu a povolte iterativní výpočet.",
			"action": "Iterativní výpočet"
		},
		"shortcut": {
			"quick-sum": "Rychlý součet"
		},
		"insert": {
			"tooltip": "Funkce",
			"common": "Běžné funkce"
		},
		"prompt": {
			"helpExample": "PŘÍKLAD",
			"helpAbstract": "O FUNKCI",
			"required": "Povinné.",
			"optional": "Volitelné."
		},
		"error": {
			"title": "Chyba",
			"divByZero": "Chyba dělení nulou",
			"name": "Chyba neplatného názvu",
			"value": "Chyba hodnoty",
			"num": "Chyba čísla",
			"na": "Chyba nedostupné hodnoty",
			"cycle": "Chyba cyklického odkazu",
			"ref": "Chyba neplatného odkazu na buňku",
			"spill": "Oblast přetečení není prázdná",
			"calc": "Chyba výpočtu",
			"error": "Chyba",
			"connect": "Načítání dat",
			"null": "Chyba null"
		},
		"functionType": {
			"financial": "Finanční",
			"date": "Datum a čas",
			"math": "Matematické a trigonometrické",
			"statistical": "Statistické",
			"lookup": "Vyhledávací a referenční",
			"database": "Databázové",
			"text": "Textové",
			"logical": "Logické",
			"information": "Informační",
			"engineering": "Technické",
			"cube": "Krychlové",
			"compatibility": "Kompatibilita",
			"web": "Webové",
			"array": "Maticové",
			"univer": "Univer",
			"user": "Uživatelské",
			"definedname": "Definovaný název"
		},
		"moreFunctions": {
			"confirm": "Potvrdit",
			"prev": "Předchozí",
			"next": "Další",
			"searchFunctionPlaceholder": "Hledat funkci",
			"allFunctions": "Všechny funkce",
			"syntax": "SYNTAXE"
		},
		"mobileFunction": {
			"title": "Vložit funkci",
			"recommended": "Doporučené",
			"recent": "Nedávné",
			"details": "Podrobnosti",
			"insert": "Vložit funkci",
			"empty": "Žádné funkce",
			"close": "Zavřít"
		},
		"operation": {
			"copyFormulaOnly": "Kopírovat pouze vzorec",
			"pasteFormula": "Vložit vzorec"
		},
		"rangeSelector": {
			"title": "Vyberte oblast dat",
			"addAnotherRange": "Přidat oblast",
			"buttonTooltip": "Vybrat oblast dat",
			"placeHolder": "Vyberte oblast nebo ji zadejte.",
			"confirm": "Potvrdit",
			"cancel": "Zrušit"
		}
	},
	"sheets-numfmt": {
		"permission": {
			"setStyleErr": "Oblast je chráněná a nemáte oprávnění nastavovat styly. Chcete-li styly nastavit, obraťte se na tvůrce."
		}
	},
	"sheets-numfmt-ui": {
		"title": "Formát čísla",
		"numfmtType": "Typy formátů",
		"cancel": "Zrušit",
		"confirm": "Potvrdit",
		"general": "Obecný",
		"accounting": "Účetní",
		"text": "Text",
		"number": "Číslo",
		"percent": "Procenta",
		"scientific": "Vědecký",
		"currency": "Měna",
		"date": "Datum",
		"time": "Čas",
		"thousandthPercentile": "Oddělovač tisíců",
		"dateTime": "Datum a čas",
		"decimalLength": "Desetinná místa",
		"currencyType": "Symbol měny",
		"moreFmt": "Formáty",
		"financialValue": "Finanční hodnota",
		"roundingCurrency": "Zaokrouhlování měny",
		"timeDuration": "Doba trvání",
		"currencyDes": "Formát měny slouží k vyjádření obecných peněžních hodnot. Účetní formát zarovnává sloupec hodnot podle desetinných čárek.",
		"accountingDes": "Účetní formát čísla zarovnává sloupec hodnot podle symbolů měny a desetinných čárek.",
		"dateType": "Typ data",
		"dateDes": "Formát data zobrazuje hodnoty řady datumu a času jako hodnoty data.",
		"negType": "Typ záporného čísla",
		"generalDes": "Obecný formát neobsahuje žádný konkrétní formát čísla.",
		"thousandthPercentileDes": "Formát s oddělovačem tisíců slouží k vyjádření běžných čísel. Formáty měny a účetní formát poskytují specializované formátování pro výpočty peněžních hodnot.",
		"addDecimal": "Přidat desetinná místa",
		"subtractDecimal": "Odebrat desetinná místa",
		"customFormat": "Vlastní formát",
		"customFormatDes": "Vytvořte vlastní formáty čísla na základě stávajících formátů.",
		"info": {
			"error": "Chyba",
			"forceStringInfo": "Číslo uložené jako text",
			"convertToNumber": "Převést na číslo"
		}
	},
	"sheets-ui": {
		"toolbar": {
			"formatPainter": "Kopírovat formát",
			"font": "Písmo",
			"fontSize": "Velikost písma",
			"fontSizeIncrease": "Zvětšit písmo",
			"fontSizeDecrease": "Zmenšit písmo",
			"bold": "Tučné",
			"italic": "Kurzíva",
			"strikethrough": "Přeškrtnuté",
			"underline": "Podtržené",
			"textColor": {
				"main": "Barva textu"
			},
			"resetColor": "Obnovit",
			"fillColor": {
				"main": "Barva výplně"
			},
			"border": {
				"main": "Ohraničení"
			},
			"mergeCell": {
				"main": "Sloučit buňky"
			},
			"horizontalAlignMode": {
				"main": "Vodorovné zarovnání"
			},
			"verticalAlignMode": {
				"main": "Svislé zarovnání"
			},
			"textWrapMode": {
				"main": "Zalamování textu"
			},
			"shrinkToFit": "Přizpůsobit buňce",
			"textRotateMode": {
				"main": "Otočení textu"
			},
			"toggleGridlines": "Zobrazit/skrýt mřížku",
			"zoom": "Lupa",
			"fullscreen": "Celá obrazovka"
		},
		"align": {
			"left": "vlevo",
			"center": "na střed",
			"right": "vpravo",
			"top": "nahoře",
			"middle": "uprostřed",
			"bottom": "dole"
		},
		"button": {
			"confirm": "OK",
			"cancel": "Zrušit"
		},
		"borderStyle": {
			"thin": "Tenká",
			"hair": "Velmi tenká",
			"dotted": "Tečkovaná",
			"dashed": "Čárkovaná",
			"dashDot": "Čerchovaná",
			"dashDotDot": "Čerchovaná se dvěma tečkami",
			"medium": "Střední",
			"mediumDashed": "Střední čárkovaná",
			"mediumDashDot": "Střední čerchovaná",
			"mediumDashDotDot": "Střední čerchovaná se dvěma tečkami",
			"thick": "Silná",
			"double": "Dvojitá"
		},
		"borderLine": {
			"borderTop": "Horní ohraničení",
			"borderBottom": "Dolní ohraničení",
			"borderLeft": "Levé ohraničení",
			"borderRight": "Pravé ohraničení",
			"borderNone": "Bez ohraničení",
			"borderAll": "Všechna ohraničení",
			"borderOutside": "Vnější ohraničení",
			"borderInside": "Vnitřní ohraničení",
			"borderHorizontal": "Vodorovná ohraničení",
			"borderVertical": "Svislá ohraničení",
			"borderTlbr": "Úhlopříčné ohraničení dolů",
			"borderTlbcTlmr": "Dvojité úhlopříčné ohraničení dolů",
			"borderTlbrTlbcTlmr": "Trojité úhlopříčné ohraničení dolů",
			"borderBlTr": "Úhlopříčné ohraničení nahoru",
			"borderMltrBctr": "Dvojité úhlopříčné ohraničení nahoru"
		},
		"merge": {
			"all": "Sloučit vše",
			"vertical": "Sloučit svisle",
			"horizontal": "Sloučit vodorovně",
			"cancel": "Zrušit sloučení",
			"confirm": {
				"warning": "Upozornění",
				"dismantleMergeCellWarning": "Tato operace zruší sloučení buněk. Pokračovat?"
			}
		},
		"filter": {
			"confirm": {
				"error": "Operaci nelze provést",
				"notAllowedToInsertRange": "Tato operace není povolena, protože oblast obsahuje filtrované řádky."
			}
		},
		"textWrap": {
			"overflow": "Přetékat",
			"wrap": "Zalamovat",
			"clip": "Oříznout"
		},
		"textRotate": {
			"none": "Žádné",
			"angleUp": "Naklonit nahoru",
			"angleDown": "Naklonit dolů",
			"vertical": "Svislý text",
			"rotationUp": "Otočit nahoru",
			"rotationDown": "Otočit dolů"
		},
		"mobile": {
			"insert": "Vložit",
			"operation": "Akce",
			"style": "Styl",
			"openTools": "Otevřít nástroje listu",
			"closeTools": "Zavřít nástroje listu",
			"addSheet": "Přidat list",
			"sheetMenu": "Otevřít nabídku listu",
			"borderColor": "Barva ohraničení",
			"borderStyle": "Styl ohraničení",
			"recentColors": "Nedávné barvy",
			"customColor": "Vlastní barva",
			"applyColor": "Použít barvu",
			"back": "Zpět",
			"formula": "Vzorec",
			"collapseEditor": "Sbalit editor",
			"confirm": "Potvrdit",
			"customFormatDescription": "Vytvořte vlastní formáty čísel na základě stávajících formátů."
		},
		"sheetConfig": {
			"sheetTabs": "Karty listů",
			"delete": "Odstranit",
			"copy": "Kopírovat",
			"rename": "Přejmenovat",
			"changeColor": "Změnit barvu",
			"hide": "Skrýt",
			"unhide": "Zobrazit",
			"sheetNameErrorTitle": "Vyskytl se problém",
			"sheetNameSpecCharError": "Název nesmí přesáhnout 31 znaků, nesmí začínat ani končit znakem ' a nesmí obsahovat: [ ] : \\ ? * /",
			"sheetNameCannotIsEmptyError": "Název listu nesmí být prázdný.",
			"sheetNameAlreadyExistsError": "List s tímto názvem již existuje. Zadejte jiný název.",
			"deleteSheet": "Odstranit list",
			"deleteSheetContent": "Opravdu chcete odstranit tento list?",
			"deleteLargeSheetContent": "Potvrďte odstranění tohoto listu. Po odstranění jej nebude možné obnovit. Opravdu jej chcete odstranit?",
			"addProtectSheet": "Zamknout list",
			"removeProtectSheet": "Odemknout list",
			"changeSheetPermission": "Změnit oprávnění listu",
			"viewAllProtectArea": "Zobrazit všechny zamknuté oblasti"
		},
		"rightClick": {
			"copy": "Kopírovat",
			"cut": "Vyjmout",
			"paste": "Vložit",
			"copySpecial": "Kopírovat jinak",
			"pasteSpecial": "Vložit jinak",
			"pasteValue": "Vložit hodnoty",
			"pasteFormat": "Vložit formát",
			"pasteColWidth": "Vložit šířku sloupce",
			"pasteBesidesBorder": "Vložit kromě stylů ohraničení",
			"pasteFormula": "Vložit vzorce",
			"insert": "Vložit",
			"insertRow": "Vložit řádek",
			"insertRowBefore": "Vložit řádek před",
			"insertRowsAfter": "Vložit",
			"insertRowsAbove": "Vložit",
			"insertRowsAfterSuffix": "řádků za",
			"insertRowsAboveSuffix": "řádků před",
			"insertColumn": "Vložit sloupec",
			"insertColumnBefore": "Vložit sloupec před",
			"insertColsLeft": "Vložit",
			"insertColsRight": "Vložit",
			"insertColsLeftSuffix": "sloupců vlevo",
			"insertColsRightSuffix": "sloupců vpravo",
			"delete": "Odstranit",
			"deleteSelectedRow": "Odstranit vybraný řádek",
			"deleteSelectedColumn": "Odstranit vybraný sloupec",
			"hideSelectedRow": "Skrýt vybraný řádek",
			"showHideRow": "Zobrazit skrytý řádek",
			"rowHeight": "Výška řádku",
			"hideSelectedColumn": "Skrýt vybraný sloupec",
			"showHideColumn": "Zobrazit skrytý sloupec",
			"columnWidth": "Šířka sloupce",
			"moveLeft": "Přesunout doleva",
			"moveUp": "Přesunout nahoru",
			"moveRight": "Přesunout doprava",
			"moveDown": "Přesunout dolů",
			"clearSelection": "Vymazat",
			"clearContent": "Vymazat obsah",
			"clearFormat": "Vymazat formáty",
			"clearAll": "Vymazat vše",
			"fitContent": "Přizpůsobit datům",
			"freeze": "Zmrazit",
			"freezeCell": "Zmrazit po aktivní buňku (řádek {0}, sloupec {1})",
			"freezeCol": "Zmrazit po sloupec {0}",
			"freezeRow": "Zmrazit po řádek {0}",
			"freezeFirstCol": "Zmrazit první sloupec",
			"freezeFirstRow": "Zmrazit první řádek",
			"cancelFreeze": "Zrušit zmrazení",
			"deleteAllRowsAlert": "Nelze odstranit všechny řádky listu",
			"deleteAllColumnsAlert": "Nelze odstranit všechny sloupce listu",
			"hideAllRowsAlert": "Nelze skrýt všechny řádky listu",
			"hideAllColumnsAlert": "Nelze skrýt všechny sloupce listu",
			"protectRange": "Zamknout řádky a sloupce",
			"editProtectRange": "Nastavit zamknutou oblast",
			"removeProtectRange": "Odebrat zamknutou oblast",
			"turnOnProtectRange": "Přidat zamknutou oblast",
			"viewAllProtectArea": "Zobrazit všechny zamknuté oblasti",
			"textToNumber": "Převést text na číslo"
		},
		"info": {
			"problem": "Vyskytl se problém",
			"error": "Chyba",
			"forceStringInfo": "Číslo uložené jako text",
			"convertToNumber": "Převést na číslo",
			"overwriteCellContent": "V cílové oblasti již jsou data. Tato akce stávající data přepíše. Chcete pokračovat?"
		},
		"clipboard": {
			"paste": {
				"exceedMaxCells": "Počet vkládaných buněk překračuje maximální počet buněk",
				"overlappingMergedCells": "Oblast vložení se překrývá se sloučenými buňkami"
			},
			"shortCutNotify": {
				"title": "Vložte prosím pomocí klávesové zkratky.",
				"useShortCutInstead": "Zjištěn obsah z Excelu. K vložení použijte klávesovou zkratku."
			}
		},
		"statusbar": {
			"sum": "Součet",
			"average": "Průměr",
			"min": "Minimum",
			"max": "Maximum",
			"count": "Počet čísel",
			"countA": "Počet"
		},
		"shortcut": {
			"sheet-view": "Zobrazení listu",
			"sheet-edit": "Úpravy listu",
			"sheet": {
				"zoom-in": "Přiblížit",
				"zoom-out": "Oddálit",
				"reset-zoom": "Obnovit úroveň přiblížení",
				"select-below-cell": "Vybrat buňku níže",
				"select-up-cell": "Vybrat buňku výše",
				"select-left-cell": "Vybrat buňku vlevo",
				"select-right-cell": "Vybrat buňku vpravo",
				"select-next-cell": "Vybrat další buňku",
				"select-previous-cell": "Vybrat předchozí buňku",
				"select-up-value-cell": "Vybrat buňku výše s hodnotou",
				"select-below-value-cell": "Vybrat buňku níže s hodnotou",
				"select-left-value-cell": "Vybrat buňku vlevo s hodnotou",
				"select-right-value-cell": "Vybrat buňku vpravo s hodnotou",
				"expand-selection-down": "Rozšířit výběr dolů",
				"expand-selection-up": "Rozšířit výběr nahoru",
				"expand-selection-left": "Rozšířit výběr doleva",
				"expand-selection-right": "Rozšířit výběr doprava",
				"expand-selection-to-left-gap": "Rozšířit výběr k mezeře vlevo",
				"expand-selection-to-below-gap": "Rozšířit výběr k mezeře níže",
				"expand-selection-to-right-gap": "Rozšířit výběr k mezeře vpravo",
				"expand-selection-to-up-gap": "Rozšířit výběr k mezeře výše",
				"select-all": "Vybrat vše",
				"toggle-editing": "Zapnout/vypnout úpravy",
				"delete-and-start-editing": "Vymazat a začít upravovat",
				"abort-editing": "Zrušit úpravy",
				"break-line": "Zalomení řádku",
				"set-bold": "Zapnout/vypnout tučné",
				"start-editing": "Zahájit úpravy (výběr do editoru)",
				"repeat-last-action": "Opakovat poslední akci",
				"set-italic": "Zapnout/vypnout kurzívu",
				"set-underline": "Zapnout/vypnout podtržení",
				"set-strike-through": "Zapnout/vypnout přeškrtnutí"
			}
		},
		"definedName": {
			"managerTitle": "Správce názvů",
			"managerDescription": "Vytvořte definovaný název výběrem buněk nebo vzorců a zadáním požadovaného názvu do textového pole.",
			"addButton": "Přidat definovaný název",
			"featureTitle": "Definované názvy",
			"ratioRange": "Oblast",
			"ratioFormula": "Vzorec",
			"confirm": "Potvrdit",
			"cancel": "Zrušit",
			"scopeWorkbook": "Sešit",
			"inputNamePlaceholder": "Zadejte název (bez mezer)",
			"inputCommentPlaceholder": "Zadejte komentář",
			"formulaOrRefStringInvalid": "Neplatný vzorec nebo odkaz",
			"defaultName": "DefinedName",
			"updateButton": "Aktualizovat",
			"deleteButton": "Odstranit",
			"deleteConfirmText": "Opravdu chcete odstranit tento definovaný název?"
		},
		"data-validation": {
			"alert": {
				"ok": "OK"
			},
			"list": {
				"edit": "Upravit",
				"dropdown": "Vyberte položku"
			},
			"listMultiple": {
				"dropdown": "Vyberte položky"
			}
		},
		"permission": {
			"toolbarMenu": "Zamknutí",
			"panel": {
				"title": "Zamknout řádky a sloupce",
				"protectedRange": "Zamknutá oblast",
				"permissionDirection": "Popis oprávnění",
				"permissionDirectionPlaceholder": "Zadejte popis oprávnění",
				"editPermission": "Oprávnění k úpravám",
				"onlyICanEdit": "Upravovat mohu jen já",
				"designedUserCanEdit": "Upravovat mohou určení uživatelé",
				"viewPermission": "Oprávnění k zobrazení",
				"othersCanView": "Ostatní mohou zobrazit",
				"noOneElseCanView": "Nikdo jiný nemůže zobrazit",
				"designedPerson": "Určené osoby",
				"addPerson": "Přidat osobu",
				"canEdit": "Může upravovat",
				"delete": "Odstranit",
				"currentSheet": "Aktuální list",
				"allSheet": "Všechny listy",
				"edit": "Upravit",
				"Copy": "Kopírovat",
				"SetCellStyle": "Nastavit styl buňky",
				"SetCellValue": "Nastavit hodnotu buňky",
				"Sort": "Seřadit",
				"Filter": "Filtrovat",
				"PivotTable": "Kontingenční tabulka",
				"created": "Vytvořeno",
				"iCanEdit": "Mohu upravovat",
				"iCanNotEdit": "Nemohu upravovat",
				"iCanView": "Mohu zobrazit",
				"iCanNotView": "Nemohu zobrazit",
				"emptyRangeError": "Oblast nesmí být prázdná",
				"rangeOverlapError": "Oblasti se nesmějí překrývat",
				"rangeOverlapOverPermissionError": "Oblast se nesmí překrývat s oblastí se stejným oprávněním",
				"InsertHyperlink": "Vložit hypertextový odkaz",
				"SetRowStyle": "Nastavit styl řádku",
				"SetColumnStyle": "Nastavit styl sloupce",
				"InsertColumn": "Vložit sloupec",
				"InsertRow": "Vložit řádek",
				"DeleteRow": "Odstranit řádek",
				"DeleteColumn": "Odstranit sloupec",
				"EditExtraObject": "Upravit další objekt"
			},
			"dialog": {
				"allowedPermissionType": "Povolené typy oprávnění",
				"alert": "Upozornění",
				"search": "Hledat",
				"ownerInherit": "Vlastník dokumentu, dědění oprávnění zapnuto",
				"ownerWithoutInherit": "Vlastník dokumentu, dědění oprávnění vypnuto",
				"alertContent": "Tato oblast je zamknutá a momentálně nemáte oprávnění k úpravám. Pokud potřebujete oblast upravit, obraťte se na jejího tvůrce.",
				"userEmpty": "Nejsou vybráni žádní editoři.",
				"listEmpty": "Žádná pravidla zamknutí",
				"listEmptyDescription": "Nastavte oprávnění k úpravám pro list nebo konkrétní oblast.",
				"candidatesEmpty": "Nejsou k dispozici žádné osoby k přidání",
				"searchEmpty": "Nenalezeny žádné odpovídající osoby",
				"searchEmptyDescription": "Zkuste jiný název nebo vymažte hledání.",
				"commonErr": "Oblast je zamknutá a k této operaci nemáte oprávnění. Pokud ji potřebujete upravit, obraťte se na jejího tvůrce.",
				"editErr": "Oblast je zamknutá a nemáte oprávnění k úpravám. Pokud ji potřebujete upravit, obraťte se na jejího tvůrce.",
				"operatorSheetErr": "Nemáte oprávnění pracovat s tímto listem. Pokud s ním potřebujete pracovat, obraťte se na jeho tvůrce.",
				"pasteErr": "Oblast je zamknutá a nemáte oprávnění k vkládání. Pokud do ní potřebujete vložit data, obraťte se na jejího tvůrce.",
				"setStyleErr": "Oblast je zamknutá a nemáte oprávnění nastavovat styly. Pokud styly potřebujete nastavit, obraťte se na jejího tvůrce.",
				"copyErr": "Oblast je zamknutá a nemáte oprávnění ke kopírování. Pokud oblast potřebujete zkopírovat, obraťte se na jejího tvůrce.",
				"cutErr": "Oblast je zamknutá a nemáte oprávnění k vyjmutí. Pokud oblast potřebujete vyjmout, obraťte se na jejího tvůrce.",
				"workbookCopyErr": "Sešit je zamknutý a nemáte oprávnění ke kopírování. Pokud jej potřebujete zkopírovat, obraťte se na jeho tvůrce.",
				"setRowColStyleErr": "Oblast je zamknutá a nemáte oprávnění nastavovat styly řádků a sloupců. Pokud styly potřebujete nastavit, obraťte se na jejího tvůrce."
			},
			"button": {
				"confirm": "Potvrdit",
				"cancel": "Zrušit",
				"addNewPermission": "Přidat nové oprávnění",
				"clearSearch": "Vymazat hledání"
			}
		}
	},
	"ui": {
		"clearFormatting": "Vymazat formátování",
		"formatPainter": "Kopírovat formát",
		"accessibility": {
			"menu": "Nabídka",
			"zoom": "Přiblížení",
			"zoomIn": "Přiblížit",
			"zoomOut": "Oddálit",
			"resetZoom": "Obnovit přiblížení"
		},
		"objectPermission": {
			"operationDenied": "Tento obsah je chráněný. Tato akce není povolena.",
			"remove": "Odebrat ochranu",
			"roleOwner": "Vlastník souboru",
			"roleEditor": "Editor souboru",
			"selectedCount": "Vybráno: {0}",
			"searchPeople": "Hledat osoby",
			"noMatchingPeople": "Žádné odpovídající osoby",
			"loadMore": "Načíst další",
			"fileHint": "Sdílení souboru určuje členství. Tato nastavení omezují akce v rámci tohoto členství.",
			"documentParent": "Na tento oddíl se vztahují také omezení úprav dokumentu.",
			"paragraphParent": "Na tento odstavec se vztahují také omezení úprav dokumentu a obsahujícího oddílu.",
			"documentObjectParent": "Úpravy mohou omezovat také dokument a oddíly a odstavce, které tento objekt obsahují nebo ukotvují.",
			"slideParent": "Vztahují se také omezení úprav prezentace.",
			"slideObjectParent": "Vztahují se také omezení úprav prezentace a obsahující stránky nebo předlohy.",
			"baseParent": "Vztahují se také omezení úprav v Base.",
			"baseObjectParent": "Vztahují se také omezení úprav v Base a v obsahující tabulce.",
			"recordParent": "Stále platí omezení Base a tabulky. Úprava hodnoty vyžaduje také oprávnění k jejímu poli.",
			"boardParent": "Na tento objekt se vztahují také omezení úprav nástěnky.",
			"ownerInherit": "Vlastník souboru, zděděný přístup",
			"peopleError": "Osoby se nepodařilo načíst. Zkuste to prosím znovu.",
			"document": "Dokument",
			"section": "Oddíl",
			"paragraph": "Odstavec",
			"entity": "Objekt",
			"presentation": "Prezentace",
			"page": "Snímek",
			"master": "Zobrazení předlohy",
			"base": "Base",
			"table": "Tabulka",
			"field": "Pole",
			"record": "Záznam",
			"view": "Zobrazení",
			"board": "Nástěnka",
			"objectName": "{0}: {1}",
			"search": "Hledat objekty",
			"empty": "Žádné odpovídající objekty",
			"more": "Zobrazeno prvních 100 objektů. Seznam zúžíte vyhledáváním.",
			"title": "Oprávnění",
			"cancel": "Zrušit",
			"save": "Uložit",
			"saving": "Ukládání…",
			"loading": "Načítání…",
			"conflict": "Oprávnění se změnila. Před uložením je znovu načtěte.",
			"error": "Oprávnění se nepodařilo načíst ani uložit. Vaše změny byly zachovány.",
			"reload": "Znovu načíst",
			"denied": "Oprávnění k tomuto objektu nemůžete spravovat.",
			"edit": "Kdo může upravovat",
			"all": "Všichni editoři souboru",
			"owner": "Pouze vlastník objektu",
			"members": "Vybraní členové",
			"copy": "Povolit editorům kopírování",
			"print": "Povolit editorům tisk",
			"export": "Povolit editorům export",
			"comment": "Povolit editorům komentování",
			"parentHint": "Stále platí omezení souboru a nadřazeného objektu."
		},
		"featureSearch": {
			"title": "Hledání funkcí",
			"placeholder": "Zadejte název funkce nebo nabídky…",
			"empty": "Nebyly nalezeny žádné dostupné funkce",
			"ribbon": "Pás karet",
			"contextMenu": "Místní nabídka"
		},
		"symbolPicker": {
			"mathematics": "Matematika",
			"greek": "Řecké",
			"common": "Běžné"
		},
		"toolbar": {
			"heading": {
				"1": "Nadpis 1",
				"2": "Nadpis 2",
				"3": "Nadpis 3",
				"4": "Nadpis 4",
				"5": "Nadpis 5",
				"normal": "Normální",
				"title": "Název",
				"subTitle": "Podtitul"
			}
		},
		"ribbon": {
			"start": "Domů",
			"startDesc": "Zahajte práci s listem a nastavte základní parametry.",
			"insert": "Vložení",
			"insertDesc": "Vkládejte řádky, sloupce, grafy a různé další prvky.",
			"formulas": "Vzorce",
			"formulasDesc": "Používejte funkce a vzorce k výpočtům s daty.",
			"data": "Data",
			"dataDesc": "Spravujte data včetně importu, řazení a filtrování.",
			"view": "Zobrazení",
			"viewDesc": "Přepínejte režimy zobrazení a upravujte vzhled zobrazení.",
			"others": "Ostatní",
			"othersDesc": "Další funkce a nastavení.",
			"more": "Další",
			"groups": {
				"clipboard": "Schránka",
				"font": "Písmo",
				"layout": "Zarovnání a rozložení",
				"number": "Formát čísla",
				"tools": "Nástroje",
				"editing": "Úpravy",
				"media": "Média",
				"cells": "Buňky",
				"formulas": "Vzorce",
				"rules": "Pravidla",
				"organization": "Organizace dat",
				"analysis": "Analýza dat",
				"display": "Zobrazení",
				"visibility": "Viditelnost"
			}
		},
		"fontFamily": {
			"not-supported": "Písmo nebylo v systému nalezeno, použije se výchozí písmo."
		},
		"shortcut-panel": {
			"title": "Zkratky"
		},
		"shortcut": {
			"undo": "Zpět",
			"redo": "Znovu",
			"cut": "Vyjmout",
			"copy": "Kopírovat",
			"paste": "Vložit",
			"shortcut-panel": "Přepnout panel zkratek"
		},
		"common-edit": "Běžné zkratky pro úpravy",
		"toggle-shortcut-panel": "Přepnout panel zkratek",
		"navigation": {
			"back": "Zpět",
			"previous": "Předchozí",
			"next": "Další"
		},
		"sidebar": {
			"panel": "Postranní panel",
			"resize": "Změnit velikost postranního panelu",
			"close": "Zavřít postranní panel"
		},
		"beforeClose": {
			"title": "Některé změny nejsou uložené"
		},
		"clipboard": {
			"authentication": {
				"title": "Oprávnění odepřeno",
				"content": "Povolte prosím aplikaci Univer přístup ke schránce."
			}
		},
		"rangeSelector": {
			"cancel": "Zrušit"
		},
		"global-shortcut": "Globální zkratka",
		"row": "Řádek",
		"column": "Sloupec"
	},
	// Excel ribbon tabs we add ourselves (Rozložení stránky, Revize): the
	// tab row resolves a title-less schema node as t(tabKey), i.e.
	// t("ribbon.pageLayout") / t("ribbon.review"). See sheets-ribbon.ts.
	"ribbon": {
		"pageLayout": "Rozložení stránky",
		"review": "Revize"
	}
};
