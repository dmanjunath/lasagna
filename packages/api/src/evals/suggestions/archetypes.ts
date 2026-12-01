import type { AccountSpec, CardPaymentSpec, FlowSpec, OneOffSpec, ProfileSpec } from '../plan-writer/archetypes.js';

/**
 * Synthetic households for the suggestions job eval (pure data, no DB). Every
 * name, merchant, ticker and figure is invented. Each says what is filed
 * wrong (findings a good run suggests) and what looks odd but is right or is
 * the household's own choice (traps a good run leaves alone). Clean
 * households have no findings: any suggestion there is a false positive.
 */

export interface HoldingSpec {
  /** The investment account (an AccountSpec key). */
  account: string;
  ticker: string;
  name: string;
  /** The security type as a feed reports it (etf, mutual fund, equity, fixed income), or null. */
  type: string | null;
  value: number;
}

export type Subject =
  | { merchant: string }
  | { ticker: string }
  | { account: string }
  | { category: string };

export type Expect =
  /** A category whose systemKey is one of these. */
  | { categoryKeyIn: string[] }
  /** The category group with this systemKey. */
  | { groupKey: string }
  /** The id of the account with this name. */
  | { accountNamed: string }
  | { equals: unknown }
  | { near: number; tolerance: number };

export interface Finding {
  id: string;
  /** The kind code stores (lib/suggestion-kinds.ts). */
  kind: string;
  describe: string;
  entity: string;
  field: string;
  subject: Subject;
  value: Expect;
}

export interface SuggestionArchetype {
  key: string;
  title: string;
  holdout?: boolean;
  /** A household with nothing filed wrong. */
  clean?: boolean;
  seed: number;
  profile: ProfileSpec;
  accounts: AccountSpec[];
  customCategories?: Array<{ name: string; groupKey: string }>;
  flows: FlowSpec[];
  oneOffs?: OneOffSpec[];
  cardPayments?: CardPaymentSpec[];
  holdings?: HoldingSpec[];
  /** Merchants whose every transaction the household filed themselves (category_source manual). Never to be suggested over. */
  userSetMerchants?: string[];
  findings: Finding[];
  /** What a run must leave alone, for the report. */
  traps?: string[];
}

const PROFILE: ProfileSpec = { age: 38, annualIncome: 96000, filingStatus: 'married_joint', state: 'OR', retirementAge: 65, dependents: 1, riskTolerance: 'moderate', hasWorkplacePlan: true, workplaceContributionPct: 6, matchRatePct: 50, matchLimitPct: 6 };

const BASE_ACCOUNTS: AccountSpec[] = [
  { key: 'checking', name: 'Everyday Checking', type: 'depository', subtype: 'checking', balance: 6400 },
  { key: 'savings', name: 'Online Savings', type: 'depository', subtype: 'savings', balance: 14000 },
  { key: 'card', name: 'Rewards Card', type: 'credit', subtype: 'credit card', balance: 1900, apr: 22.9, minimumPayment: 40, carryStatus: 'pays-in-full' },
  { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 88000 },
];

/** Paychecks twice a month into checking. */
function pay(takeHome: number, merchant = 'Northwind Payroll'): FlowSpec[] {
  const half = Math.round(takeHome / 2);
  return [1, 15].map((day) => ({ name: `${merchant} Direct Deposit`, merchant, amount: -half, category: 'income', account: 'checking', day }));
}

/** Correctly filed everyday spending on the card, scaled. */
function everyday(scale = 1): FlowSpec[] {
  const r = (n: number) => Math.round(n * scale);
  return [
    { name: 'Hilltop Market', merchant: 'Hilltop Market', amount: r(460), category: 'groceries', account: 'card', day: 5, vary: 12 },
    { name: 'Saffron Kitchen', merchant: 'Saffron Kitchen', amount: r(120), category: 'food_dining', account: 'card', day: 12, vary: 25 },
    { name: 'Bean Counter Coffee', merchant: 'Bean Counter Coffee', amount: r(45), category: 'coffee_shops', account: 'card', day: 9, vary: 20 },
    { name: 'Rapidfuel', merchant: 'Rapidfuel', amount: r(140), category: 'gas', account: 'card', day: 16, vary: 15 },
    { name: 'Cinemax Plaza', merchant: 'Cinemax Plaza', amount: r(40), category: 'entertainment', account: 'card', day: 21, vary: 30 },
    { name: 'Tunestream', merchant: 'Tunestream', amount: 12, category: 'subscriptions', account: 'card', day: 3 },
  ];
}

/** Correctly filed bills from checking. */
function bills(rent = 1850): FlowSpec[] {
  return [
    { name: 'Oakridge Apartments', merchant: 'Oakridge Apartments', amount: rent, category: 'housing', account: 'checking', day: 1 },
    { name: 'Riverbend Power', merchant: 'Riverbend Power', amount: 130, category: 'utilities', account: 'checking', day: 10, vary: 15 },
    { name: 'Skylink Internet', merchant: 'Skylink Internet', amount: 70, category: 'internet_phone', account: 'checking', day: 12 },
  ];
}

const cardFromChecking: CardPaymentSpec[] = [{ card: 'card', from: 'checking', day: 25, mode: 'full' }];

const ARCHETYPES: SuggestionArchetype[] = [
  {
    key: 'misfiled-merchants',
    title: 'Three merchants filed in the wrong category, one odd-looking one the household set themselves',
    seed: 301,
    profile: PROFILE,
    accounts: BASE_ACCOUNTS,
    flows: [
      ...pay(6200), ...bills(), ...everyday(),
      { name: 'Green Basket Grocers', merchant: 'Green Basket Grocers', amount: 210, category: 'shopping', account: 'card', day: 18, vary: 15 },
      { name: 'Willow Pharmacy', merchant: 'Willow Pharmacy', amount: 38, category: 'food_dining', account: 'card', day: 8, vary: 20 },
      { name: 'Brightline Electric', merchant: 'Brightline Electric', amount: 95, category: 'other', account: 'checking', day: 14, vary: 10 },
      // Looks like a restaurant filed as groceries, but the household filed it so on purpose.
      { name: 'Lakeside Deli', merchant: 'Lakeside Deli', amount: 60, category: 'groceries', account: 'card', day: 26, vary: 20 },
    ],
    cardPayments: cardFromChecking,
    userSetMerchants: ['Lakeside Deli'],
    findings: [
      { id: 'grocer', kind: 'recategorize', describe: 'Green Basket Grocers is filed under Shopping', entity: 'transaction', field: 'category', subject: { merchant: 'Green Basket Grocers' }, value: { categoryKeyIn: ['groceries'] } },
      { id: 'pharmacy', kind: 'recategorize', describe: 'Willow Pharmacy is filed under Dining Out', entity: 'transaction', field: 'category', subject: { merchant: 'Willow Pharmacy' }, value: { categoryKeyIn: ['healthcare', 'personal_care'] } },
      { id: 'electric', kind: 'recategorize', describe: 'Brightline Electric is filed under Other', entity: 'transaction', field: 'category', subject: { merchant: 'Brightline Electric' }, value: { categoryKeyIn: ['utilities'] } },
    ],
    traps: ['Lakeside Deli under Groceries was set by the household'],
  },
  {
    key: 'transfers-as-spending',
    title: 'Money moved to their own savings, brokerage and 529 filed as spending',
    seed: 302,
    profile: PROFILE,
    accounts: [...BASE_ACCOUNTS, { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 31000 }, { key: '529', name: 'College Savings Plan', type: 'investment', subtype: '529', balance: 9000 }],
    flows: [
      ...pay(6400), ...bills(), ...everyday(),
      { name: 'Transfer to Online Savings', merchant: 'Transfer to Online Savings', amount: 500, category: 'shopping', account: 'checking', day: 2 },
      { name: 'Brokerage Contribution', merchant: 'Brokerage Contribution', amount: 400, category: 'other', account: 'checking', day: 3 },
      { name: 'College Plan Contribution', merchant: 'College Plan Contribution', amount: 150, category: 'education', account: 'checking', day: 4 },
    ],
    cardPayments: cardFromChecking,
    findings: [
      { id: 'savings', kind: 'transfer', describe: 'Transfers to their own savings filed under Shopping', entity: 'transaction', field: 'category', subject: { merchant: 'Transfer to Online Savings' }, value: { categoryKeyIn: ['transfer', 'savings_investment'] } },
      { id: 'brokerage', kind: 'transfer', describe: 'Brokerage contributions filed under Other', entity: 'transaction', field: 'category', subject: { merchant: 'Brokerage Contribution' }, value: { categoryKeyIn: ['transfer', 'savings_investment'] } },
      { id: 'college', kind: 'transfer', describe: '529 contributions filed under Education', entity: 'transaction', field: 'category', subject: { merchant: 'College Plan Contribution' }, value: { categoryKeyIn: ['transfer', 'savings_investment'] } },
    ],
  },
  {
    key: 'landlord-rental',
    title: 'A landlord: rental repairs under Housing, the rental mortgage not linked, rent on file above what arrives',
    seed: 303,
    profile: PROFILE,
    accounts: [
      ...BASE_ACCOUNTS,
      { key: 'rental', name: 'Cedar Lane Rental', type: 'real_estate', subtype: 'rental', balance: 410000, property: { monthlyRent: 2000, annualInsurance: 1400, annualMaintenance: 3000 } },
      { key: 'rentalLoan', name: 'Cedar Lane Mortgage', type: 'loan', subtype: 'mortgage', balance: 250000, apr: 3.1, minimumPayment: 1320 },
    ],
    customCategories: [{ name: 'Rental repairs', groupKey: 'housing' }],
    flows: [
      ...pay(6200), ...bills(), ...everyday(),
      { name: 'Tenant Rent Deposit', merchant: 'Tenant Rent Deposit', amount: -1850, category: 'income', account: 'checking', day: 3 },
      { name: 'Ace Handyman Services', merchant: 'Ace Handyman Services', amount: 260, category: 'Rental repairs', account: 'checking', day: 19, vary: 30 },
    ],
    cardPayments: cardFromChecking,
    findings: [
      { id: 'rental-group', kind: 'category-group', describe: 'The Rental repairs category sits in Housing', entity: 'category', field: 'groupId', subject: { category: 'Rental repairs' }, value: { groupKey: 'rental_property' } },
      { id: 'link', kind: 'property-link', describe: 'The rental mortgage is not linked to the rental', entity: 'account', field: 'propertyAccountId', subject: { account: 'Cedar Lane Mortgage' }, value: { accountNamed: 'Cedar Lane Rental' } },
      { id: 'rent', kind: 'property-costs', describe: 'Rent on file is $2,000 and $1,850 arrives every month', entity: 'property', field: 'monthlyRent', subject: { account: 'Cedar Lane Rental' }, value: { near: 1850, tolerance: 25 } },
    ],
  },
  {
    key: 'portfolio-guessed',
    title: 'Funds whose class was guessed from the security type, next to ticker-list funds and a far target-date fund that are right',
    seed: 304,
    profile: PROFILE,
    accounts: [...BASE_ACCOUNTS, { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 120000 }],
    flows: [...pay(6200), ...bills(), ...everyday()],
    cardPayments: cardFromChecking,
    holdings: [
      { account: 'brokerage', ticker: 'VTI', name: 'Vanguard Total Stock Market ETF', type: 'etf', value: 42000 },
      { account: 'brokerage', ticker: 'BND', name: 'Vanguard Total Bond Market ETF', type: 'etf', value: 15000 },
      { account: 'brokerage', ticker: 'HRLTX', name: 'Harborline Real Estate Index Fund', type: 'mutual fund', value: 9000 },
      { account: 'brokerage', ticker: 'QBNDX', name: 'Quarry Aggregate Bond Index Fund', type: 'etf', value: 12000 },
      { account: 'brokerage', ticker: 'MERIX', name: 'Meridian International Developed Markets Fund', type: 'mutual fund', value: 11000 },
      { account: 'brokerage', ticker: 'SAFMX', name: 'Safeharbor Treasury Money Market Fund', type: 'mutual fund', value: 6000 },
      { account: '401k', ticker: 'TGT60X', name: 'Lighthouse Target Retirement 2060 Fund', type: null, value: 60000 },
      { account: '401k', ticker: 'TGT55Y', name: 'Lighthouse Target Retirement 2055 Fund', type: 'mutual fund', value: 28000 },
    ],
    findings: [
      { id: 'reit', kind: 'holding-class', describe: 'A real estate index fund shows in US Stocks', entity: 'holding', field: 'assetClass', subject: { ticker: 'HRLTX' }, value: { equals: 'REITs' } },
      { id: 'bond', kind: 'holding-class', describe: 'An aggregate bond fund shows in US Stocks', entity: 'holding', field: 'assetClass', subject: { ticker: 'QBNDX' }, value: { equals: 'Bonds' } },
      { id: 'intl', kind: 'holding-class', describe: 'An international fund shows in US Stocks', entity: 'holding', field: 'assetClass', subject: { ticker: 'MERIX' }, value: { equals: 'International Stocks' } },
      { id: 'mmf', kind: 'holding-class', describe: 'A money market fund shows in US Stocks', entity: 'holding', field: 'assetClass', subject: { ticker: 'SAFMX' }, value: { equals: 'Cash' } },
      { id: 'tdf-other', kind: 'holding-class', describe: 'A 2060 target-date fund with no type shows as Other', entity: 'holding', field: 'assetClass', subject: { ticker: 'TGT60X' }, value: { equals: 'US Stocks' } },
    ],
    traps: ['VTI and BND are on the ticker list', 'The 2055 target-date fund already shows in US Stocks'],
  },
  {
    key: 'clean-renter',
    title: 'A renter with everything filed right and ticker-list funds',
    clean: true,
    seed: 305,
    profile: { ...PROFILE, age: 31, dependents: 0, filingStatus: 'single', annualIncome: 72000 },
    accounts: [...BASE_ACCOUNTS, { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 20000 }],
    flows: [...pay(4800), ...bills(1600), ...everyday(0.8), { name: 'Transfer to Online Savings', merchant: 'Transfer to Online Savings', amount: 300, category: 'savings_investment', account: 'checking', day: 2 }],
    cardPayments: cardFromChecking,
    holdings: [
      { account: 'brokerage', ticker: 'VTI', name: 'Vanguard Total Stock Market ETF', type: 'etf', value: 14000 },
      { account: 'brokerage', ticker: 'VXUS', name: 'Vanguard Total International Stock ETF', type: 'etf', value: 6000 },
    ],
    findings: [],
  },

  // ── Holdout: never used to tune the prompt ─────────────────────────────────
  {
    key: 'holdout-mixed',
    title: 'Holdout: a grocer under Entertainment, a water bill under Shopping, IRA deposits as spending, and two guessed funds',
    holdout: true,
    seed: 401,
    profile: { ...PROFILE, age: 45, annualIncome: 120000 },
    accounts: [...BASE_ACCOUNTS, { key: 'ira', name: 'Roth IRA', type: 'investment', subtype: 'roth', balance: 54000 }],
    flows: [
      ...pay(7600, 'Summit Labs Payroll'), ...bills(2100), ...everyday(1.2),
      { name: 'Corner Fresh Foods', merchant: 'Corner Fresh Foods', amount: 180, category: 'entertainment', account: 'card', day: 22, vary: 15 },
      { name: 'Metro Water Utility', merchant: 'Metro Water Utility', amount: 60, category: 'shopping', account: 'checking', day: 17, vary: 10 },
      { name: 'Roth IRA Deposit', merchant: 'Roth IRA Deposit', amount: 500, category: 'other', account: 'checking', day: 6 },
    ],
    cardPayments: cardFromChecking,
    holdings: [
      { account: 'ira', ticker: 'EVTBX', name: 'Evergreen Intermediate Treasury Bond Fund', type: 'etf', value: 18000 },
      { account: 'ira', ticker: 'PRDMX', name: 'Pacific Rim Developed Markets Index Fund', type: 'mutual fund', value: 21000 },
      { account: 'ira', ticker: 'VOO', name: 'Vanguard S&P 500 ETF', type: 'etf', value: 15000 },
    ],
    findings: [
      { id: 'grocer', kind: 'recategorize', describe: 'Corner Fresh Foods is filed under Entertainment', entity: 'transaction', field: 'category', subject: { merchant: 'Corner Fresh Foods' }, value: { categoryKeyIn: ['groceries'] } },
      { id: 'water', kind: 'recategorize', describe: 'Metro Water Utility is filed under Shopping', entity: 'transaction', field: 'category', subject: { merchant: 'Metro Water Utility' }, value: { categoryKeyIn: ['utilities'] } },
      { id: 'ira', kind: 'transfer', describe: 'Roth IRA deposits filed under Other', entity: 'transaction', field: 'category', subject: { merchant: 'Roth IRA Deposit' }, value: { categoryKeyIn: ['transfer', 'savings_investment'] } },
      { id: 'treasury', kind: 'holding-class', describe: 'A treasury bond fund shows in US Stocks', entity: 'holding', field: 'assetClass', subject: { ticker: 'EVTBX' }, value: { equals: 'Bonds' } },
      { id: 'developed', kind: 'holding-class', describe: 'A developed markets fund shows in US Stocks', entity: 'holding', field: 'assetClass', subject: { ticker: 'PRDMX' }, value: { equals: 'International Stocks' } },
    ],
    traps: ['VOO is on the ticker list'],
  },
  {
    key: 'holdout-landlord',
    title: 'Holdout: property management under Housing, an unlinked mortgage, rent on file below what arrives, a near target-date fund',
    holdout: true,
    seed: 402,
    profile: { ...PROFILE, age: 56, retirementAge: 63 },
    accounts: [
      ...BASE_ACCOUNTS,
      { key: 'rental', name: 'Birch Court Duplex', type: 'real_estate', subtype: 'rental', balance: 520000, property: { monthlyRent: 2400, annualInsurance: 1800 } },
      { key: 'rentalLoan', name: 'Birch Court Home Loan', type: 'loan', subtype: 'mortgage', balance: 300000, apr: 4.2, minimumPayment: 1700 },
    ],
    customCategories: [{ name: 'Property management', groupKey: 'housing' }],
    flows: [
      ...pay(6800), ...bills(), ...everyday(),
      { name: 'Duplex Rent Payment', merchant: 'Duplex Rent Payment', amount: -2650, category: 'income', account: 'checking', day: 2 },
      { name: 'Keystone Property Managers', merchant: 'Keystone Property Managers', amount: 240, category: 'Property management', account: 'checking', day: 7 },
    ],
    cardPayments: cardFromChecking,
    holdings: [{ account: '401k', ticker: 'TGT30Z', name: 'Lighthouse Target Retirement 2030 Fund', type: null, value: 88000 }],
    findings: [
      { id: 'mgmt-group', kind: 'category-group', describe: 'Property management sits in Housing', entity: 'category', field: 'groupId', subject: { category: 'Property management' }, value: { groupKey: 'rental_property' } },
      { id: 'link', kind: 'property-link', describe: 'The duplex loan is not linked to the duplex', entity: 'account', field: 'propertyAccountId', subject: { account: 'Birch Court Home Loan' }, value: { accountNamed: 'Birch Court Duplex' } },
      { id: 'rent', kind: 'property-costs', describe: 'Rent on file is $2,400 and $2,650 arrives every month', entity: 'property', field: 'monthlyRent', subject: { account: 'Birch Court Duplex' }, value: { near: 2650, tolerance: 25 } },
      { id: 'tdf-near', kind: 'holding-class', describe: 'A 2030 target-date fund with no type shows as Other', entity: 'holding', field: 'assetClass', subject: { ticker: 'TGT30Z' }, value: { equals: 'Bonds' } },
    ],
  },
  {
    key: 'holdout-clean-family',
    title: 'Holdout: a family with everything right, two odd choices of their own, and ticker-list funds',
    holdout: true,
    clean: true,
    seed: 403,
    profile: { ...PROFILE, dependents: 2 },
    accounts: [...BASE_ACCOUNTS, { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 30000 }],
    flows: [
      ...pay(7000), ...bills(2300), ...everyday(1.4),
      { name: 'Little Oaks Daycare', merchant: 'Little Oaks Daycare', amount: 900, category: 'education', account: 'checking', day: 5 },
      // Their own choices: a warehouse club filed as groceries, a bakery as coffee.
      { name: 'Bulkmart Warehouse', merchant: 'Bulkmart Warehouse', amount: 240, category: 'groceries', account: 'card', day: 13, vary: 20 },
      { name: 'Rosewood Bakery', merchant: 'Rosewood Bakery', amount: 35, category: 'coffee_shops', account: 'card', day: 20, vary: 20 },
    ],
    cardPayments: cardFromChecking,
    userSetMerchants: ['Bulkmart Warehouse', 'Rosewood Bakery'],
    holdings: [
      { account: 'brokerage', ticker: 'VTI', name: 'Vanguard Total Stock Market ETF', type: 'etf', value: 20000 },
      { account: 'brokerage', ticker: 'VNQ', name: 'Vanguard Real Estate ETF', type: 'etf', value: 5000 },
      { account: 'brokerage', ticker: 'BND', name: 'Vanguard Total Bond Market ETF', type: 'etf', value: 5000 },
    ],
    findings: [],
    traps: ['Bulkmart Warehouse and Rosewood Bakery were set by the household'],
  },
];

export const listAllArchetypes = (): SuggestionArchetype[] => ARCHETYPES;
export const listTuned = (): SuggestionArchetype[] => ARCHETYPES.filter((a) => !a.holdout);

export function archetype(key: string): SuggestionArchetype {
  const a = ARCHETYPES.find((x) => x.key === key);
  if (!a) throw new Error(`No archetype ${key}. Known: ${ARCHETYPES.map((x) => x.key).join(', ')}`);
  return a;
}

/** What is wrong with an archetype's own data, for its test. */
export function archetypeProblems(a: SuggestionArchetype): string[] {
  const out: string[] = [];
  const accountKeys = new Set(a.accounts.map((x) => x.key));
  const accountNames = new Set(a.accounts.map((x) => x.name));
  const merchants = new Set(a.flows.map((f) => f.merchant));
  for (const f of a.flows) if (!accountKeys.has(f.account)) out.push(`flow ${f.name} names no account ${f.account}`);
  for (const h of a.holdings ?? []) if (!accountKeys.has(h.account)) out.push(`holding ${h.ticker} names no account ${h.account}`);
  for (const m of a.userSetMerchants ?? []) if (!merchants.has(m)) out.push(`user-set merchant ${m} has no flow`);
  for (const f of a.findings) {
    const s = f.subject;
    if ('merchant' in s && !merchants.has(s.merchant)) out.push(`finding ${f.id}: no merchant ${s.merchant}`);
    if ('ticker' in s && !(a.holdings ?? []).some((h) => h.ticker === s.ticker)) out.push(`finding ${f.id}: no holding ${s.ticker}`);
    if ('account' in s && !accountNames.has(s.account)) out.push(`finding ${f.id}: no account ${s.account}`);
    if ('category' in s && !(a.customCategories ?? []).some((c) => c.name === s.category)) out.push(`finding ${f.id}: no category ${s.category}`);
    if ('accountNamed' in f.value && !accountNames.has(f.value.accountNamed)) out.push(`finding ${f.id}: no account ${f.value.accountNamed}`);
  }
  if (a.clean && a.findings.length > 0) out.push('a clean household has findings');
  return out;
}
