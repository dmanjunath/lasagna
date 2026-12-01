import { tool } from "ai";
import { z } from "zod";
import { getInflation as loadInflation, getInterestRates as loadInterestRates } from "../../lib/market-data.js";

/**
 * Read-only live market data (lib/market-data.ts): Treasury yields and CPI
 * inflation, each with its as-of date and source. Shared by chat and the plan writer.
 */
export const GET_INTEREST_RATES_DESCRIPTION =
  "Get the latest US Treasury par yields, in percent per year, from the US Treasury daily yield curve: 1 month, 3 month, 6 month, 1 year, 2 year, 5 year, 10 year and 30 year, with the date they are for. Use it as the current risk-free benchmark, for example to judge a high-yield savings or CD rate against the 3-month bill, or to compare paying down a loan against a safe return. Updated each business day. If the result says stale, give its date. If it says unavailable, say the live rate is unavailable and do not guess one.";

export const GET_INFLATION_DESCRIPTION =
  "Get the latest US CPI inflation rate: the year-over-year change in CPI-U (all items, US city average, not seasonally adjusted) from the Bureau of Labor Statistics, with the month it is for and the index levels. Use it for the current inflation figure, for an inflation assumption in a plan, or to say whether a savings rate beats inflation. Published monthly, about two weeks after the month ends. If the result says stale, give its month. If it says unavailable, say the live figure is unavailable and do not guess one.";

export const getInterestRatesInput = z.object({});
export const getInflationInput = z.object({});

export function getInterestRates(_input: z.infer<typeof getInterestRatesInput> = {}) {
  return loadInterestRates();
}

export function getInflation(_input: z.infer<typeof getInflationInput> = {}) {
  return loadInflation();
}

export function createMarketTools() {
  return {
    get_interest_rates: tool({ description: GET_INTEREST_RATES_DESCRIPTION, inputSchema: getInterestRatesInput, execute: getInterestRates }),
    get_inflation: tool({ description: GET_INFLATION_DESCRIPTION, inputSchema: getInflationInput, execute: getInflation }),
  };
}
