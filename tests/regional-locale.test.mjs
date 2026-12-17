import assert from "node:assert/strict";
import test from "node:test";
import { decimalSeparator, regionalLocale } from "../src/lib/i18n/regional-locale.ts";

test("bare English follows the device region instead of defaulting to US formats", () => {
	assert.equal(regionalLocale("en", ["cs-CZ", "en-US"]), "cs-CZ");
	assert.equal(regionalLocale("en", ["en-GB"]), "en-GB");
	assert.equal(regionalLocale("en", ["en-US"]), "en-US");
	assert.equal(regionalLocale("en", []), "en-GB");
	assert.equal(regionalLocale(undefined, []), "en-GB");
});

test("a UI language with its own conventions keeps them", () => {
	assert.equal(regionalLocale("cs", ["en-US"]), "cs-CZ");
	assert.equal(regionalLocale("de", ["en-US"]), "de");
	assert.equal(regionalLocale("pt-BR", ["en-US"]), "pt-BR");
});

test("decimal separator matches the regional locale", () => {
	assert.equal(decimalSeparator(regionalLocale("en", ["cs-CZ"])), ",");
	assert.equal(decimalSeparator(regionalLocale("cs", ["en-US"])), ",");
	assert.equal(decimalSeparator(regionalLocale("en", ["en-US"])), ".");
	assert.equal(decimalSeparator("not a locale!!"), ".");
});
