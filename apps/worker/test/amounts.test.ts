import { expect, it } from "vite-plus/test";
import { toMinor } from "../src/core/money.ts";

it.each([
	["2000", "EUR", 200000],
	["2000.5", "EUR", 200050],
	["12,50", "EUR", 1250],
	["2,5", "EUR", 250],
	["2000,50", "EUR", 200050],
	["2,000.50", "EUR", 200050],
	["2.000,50", "EUR", 200050],
	["2 000,50", "EUR", 200050],
	["1,000,000", "EUR", 100000000],
	["1.000.000", "EUR", 100000000],
	["2,000", "JPY", 2000],
	["2.000", "KWD", 2000],
])("reads %s %s", (amount, currency, minor) => {
	expect(toMinor(amount, currency)).toBe(minor);
});

it.each([
	["2,000", "EUR", "two ways"],
	["2,000", "KWD", "two ways"],
	["2.000", "EUR", "2 decimals at most"],
	["12,50", "JPY", "no decimals"],
	["1,2,3", "EUR", "isn't an amount"],
	["1,00,000", "EUR", "isn't an amount"],
	["0,00", "EUR", "more than zero"],
])("refuses %s %s", (amount, currency, message) => {
	expect(() => toMinor(amount, currency)).toThrow(message);
});
