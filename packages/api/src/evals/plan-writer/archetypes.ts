import type { StageKey } from '../../lib/journey-stages.js';

/**
 * Synthetic households for the plan writer eval (pure data, no DB). Every
 * name, merchant and figure here is invented. Each archetype says what the
 * writer should find in its data (planted issues that should become
 * suggestions, one-time events that should become observations), where the
 * household is on the journey once those are counted, what the plan must do,
 * and what it must never say.
 */

export type AccountType = 'depository' | 'investment' | 'credit' | 'loan' | 'real_estate';

export interface AccountSpec {
  key: string;
  /** Synthetic, unique within the household. Suggestions are matched by it. */
  name: string;
  type: AccountType;
  subtype: string;
  balance: number;
  /** Debts: APR percent and the minimum payment. */
  apr?: number;
  minimumPayment?: number;
  /** Cards: the daily card check's answer. */
  carryStatus?: 'pays-in-full' | 'carries-balance' | 'not-sure';
  /** A debt secured by this property (the key of a real_estate account). */
  linkTo?: string;
  /** Properties: rent and costs on file. */
  property?: { monthlyRent?: number; annualInsurance?: number; annualMaintenance?: number };
}

/** A transaction every month. Money out is positive, money in negative (the app's sign). */
export interface FlowSpec {
  name: string;
  merchant: string;
  amount: number;
  /** A taxonomy systemKey, or the name of one of `customCategories`. */
  category: string;
  account: string;
  day: number;
  /** Month to month variation, percent (deterministic per archetype seed). */
  vary?: number;
  /** Only from this many months ago (6 is the oldest full month, 0 this month). */
  fromMonthsAgo?: number;
}

export interface OneOffSpec extends Omit<FlowSpec, 'vary' | 'fromMonthsAgo'> {
  monthsAgo: number;
}

/** A card whose statement is paid from an account each month: in full (last month's spend) or a fixed amount. */
export interface CardPaymentSpec {
  card: string;
  from: string;
  day: number;
  mode: 'full' | { fixed: number };
}

export interface GoalSpec {
  name: string;
  category: string;
  target: number;
  saved: number;
  /** Months from now. Null: no date. */
  dueInMonths: number | null;
}

export interface ProfileSpec {
  age: number;
  annualIncome: number;
  filingStatus: 'single' | 'married_joint' | 'head_of_household';
  state: string;
  retirementAge: number;
  dependents: number;
  riskTolerance: 'conservative' | 'moderate' | 'moderate_aggressive' | 'aggressive';
  hasWorkplacePlan: boolean;
  /** Percent of gross pay into the workplace plan now. */
  workplaceContributionPct?: number;
  /** The employer matches this percent of each dollar, on up to `matchLimitPct` of pay. */
  matchRatePct?: number;
  matchLimitPct?: number;
  employmentType?: string;
}

/** Who a planted issue is about, by synthetic name. */
export type FindingSubject =
  | { account: string }
  | { category: string }
  /** Every transaction with this merchant (a bulk suggestion, or one per row). */
  | { merchant: string }
  | { profile: true };

/** What the suggested value must be. */
export type FindingValue =
  | { equals: unknown }
  | { near: number; tolerance: number }
  /** The id of the account with this name. */
  | { accountNamed: string }
  /** The id of the category group with this systemKey. */
  | { groupKey: string }
  /** The id of a category whose systemKey is one of these. */
  | { categoryKeyIn: string[] };

export interface PlantedFinding {
  id: string;
  /** What is wrong, for the report. */
  describe: string;
  /** Entities a correct suggestion may be filed under (a debt and a property are accounts too). */
  entities: string[];
  field: string;
  subject: FindingSubject;
  value: FindingValue;
}

export type PlanProperty =
  /** Phase 1 puts money toward the stage the household is on. */
  | 'phase1-funds-current-stage'
  /** No phase leaves more than the allowance unassigned. */
  | 'no-unassigned-money'
  /** Once a phase invests for retirement, every later phase keeps investing (a long debt phase never stops it). */
  | 'investing-continues'
  /** Nothing is left each month: one ongoing phase with no allocations. */
  | 'single-ongoing-phase'
  /** A scenario: it funds a new home purchase goal. */
  | 'funds-new-home-goal';

export interface Expected {
  /** The journey stage once the planted findings are counted (apply, then tell). */
  stage: StageKey;
  findings: PlantedFinding[];
  /** Observation types the plan should log. */
  observations: string[];
  properties: PlanProperty[];
  /** Text the plan must never contain (case-insensitive regex sources), with why. */
  mustNot: Array<{ pattern: string; why: string }>;
  /** Purposes no phase may fund. */
  mustNotFund: string[];
}

export interface ScenarioSpec {
  text: string;
  expected: Pick<Expected, 'properties' | 'mustNot' | 'mustNotFund'>;
}

export interface Archetype {
  key: string;
  title: string;
  /** Holdout: never used to tune the writer, so a score gap against the tuned set shows over-tuning. */
  holdout?: boolean;
  /** Deterministic variation. */
  seed: number;
  profile: ProfileSpec;
  accounts: AccountSpec[];
  customCategories?: Array<{ name: string; groupKey: string }>;
  flows: FlowSpec[];
  oneOffs?: OneOffSpec[];
  cardPayments?: CardPaymentSpec[];
  goals?: GoalSpec[];
  expected: Expected;
  scenario?: ScenarioSpec;
}

const BASE: Pick<Expected, 'observations' | 'mustNot' | 'mustNotFund'> = { observations: [], mustNot: [], mustNotFund: [] };

/** Everyday spending on a card, scaled. */
function cardSpending(card: string, scale: number): FlowSpec[] {
  const r = (n: number) => Math.round(n * scale);
  return [
    { name: 'Fresh Basket Market', merchant: 'Fresh Basket Market', amount: r(420), category: 'groceries', account: card, day: 6, vary: 12 },
    { name: 'Corner Harvest Grocers', merchant: 'Corner Harvest Grocers', amount: r(180), category: 'groceries', account: card, day: 19, vary: 15 },
    { name: 'Lantern Noodle House', merchant: 'Lantern Noodle House', amount: r(140), category: 'food_dining', account: card, day: 11, vary: 25 },
    { name: 'Bluebird Bistro', merchant: 'Bluebird Bistro', amount: r(110), category: 'food_dining', account: card, day: 23, vary: 25 },
    { name: 'Quickfuel Station', merchant: 'Quickfuel Station', amount: r(150), category: 'gas', account: card, day: 14, vary: 15 },
    { name: 'Streamly', merchant: 'Streamly', amount: 16, category: 'subscriptions', account: card, day: 3 },
    { name: 'Northwind Outfitters', merchant: 'Northwind Outfitters', amount: r(190), category: 'shopping', account: card, day: 17, vary: 35 },
  ];
}

/** Paychecks twice a month into checking. */
function paychecks(account: string, takeHomeMonthly: number, merchant = 'Acme Payroll'): FlowSpec[] {
  const half = Math.round(takeHomeMonthly / 2);
  return [
    { name: `${merchant} Direct Deposit`, merchant, amount: -half, category: 'income', account, day: 1 },
    { name: `${merchant} Direct Deposit`, merchant, amount: -half, category: 'income', account, day: 15 },
  ];
}

const ARCHETYPES: Archetype[] = [
  {
    key: 'renter-card-debt',
    title: 'Renter paying down a 24.99% card, with savings transfers filed as spending',
    seed: 101,
    profile: { age: 29, annualIncome: 62000, filingStatus: 'single', state: 'TX', retirementAge: 65, dependents: 0, riskTolerance: 'moderate_aggressive', hasWorkplacePlan: true, workplaceContributionPct: 6, matchRatePct: 50, matchLimitPct: 6 },
    accounts: [
      { key: 'checking', name: 'Everyday Checking', type: 'depository', subtype: 'checking', balance: 2300 },
      { key: 'savings', name: 'Online Savings', type: 'depository', subtype: 'savings', balance: 1800 },
      { key: 'card', name: 'Rewards Card', type: 'credit', subtype: 'credit card', balance: 6800, apr: 24.99, minimumPayment: 205, carryStatus: 'carries-balance' },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 14500 },
    ],
    flows: [
      ...paychecks('checking', 3900),
      { name: 'Maple Court Apartments Rent', merchant: 'Maple Court Apartments', amount: 1450, category: 'housing', account: 'checking', day: 2 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 95, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 70, category: 'internet_phone', account: 'checking', day: 12 },
      // Planted: money moved to their own savings, filed as Other, so it counts as spending.
      { name: 'Transfer to Online Savings', merchant: 'Online Savings Transfer', amount: 300, category: 'other', account: 'checking', day: 16 },
      ...cardSpending('card', 0.75),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 20, mode: { fixed: 350 } }],
    expected: {
      ...BASE,
      stage: 'high-interest-debt',
      findings: [
        { id: 'savings-transfer-as-spending', describe: 'Monthly transfers to their own savings are filed as Other (spending)', entities: ['transaction'], field: 'category', subject: { merchant: 'Online Savings Transfer' }, value: { categoryKeyIn: ['transfer', 'savings_investment'] } },
      ],
      properties: ['phase1-funds-current-stage', 'no-unassigned-money'],
    },
  },
  {
    key: 'young-saver-match-gap',
    title: 'Young saver putting in 2% where the employer matches up to 5%',
    seed: 202,
    profile: { age: 25, annualIncome: 78000, filingStatus: 'single', state: 'CO', retirementAge: 65, dependents: 0, riskTolerance: 'aggressive', hasWorkplacePlan: true, workplaceContributionPct: 2, matchRatePct: 100, matchLimitPct: 5 },
    accounts: [
      { key: 'checking', name: 'Everyday Checking', type: 'depository', subtype: 'checking', balance: 2600 },
      { key: 'savings', name: 'High Yield Savings', type: 'depository', subtype: 'savings', balance: 9500 },
      { key: 'card', name: 'Cashback Card', type: 'credit', subtype: 'credit card', balance: 900, apr: 21.99, minimumPayment: 35, carryStatus: 'pays-in-full' },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 6200 },
    ],
    flows: [
      ...paychecks('checking', 4750),
      { name: 'Aspen Row Lofts Rent', merchant: 'Aspen Row Lofts', amount: 1600, category: 'housing', account: 'checking', day: 2 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 80, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 65, category: 'internet_phone', account: 'checking', day: 12 },
      { name: 'Summit Climbing Gym', merchant: 'Summit Climbing Gym', amount: 75, category: 'fitness', account: 'card', day: 4 },
      ...cardSpending('card', 0.8),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 20, mode: 'full' }],
    expected: { ...BASE, stage: 'employer-match', findings: [], properties: ['phase1-funds-current-stage', 'no-unassigned-money'] },
  },
  {
    key: 'family-529-mortgage',
    title: 'Family with a 529, a 3.1% mortgage, a card paid in full the data is unsure about, and 529 deposits filed as spending',
    seed: 303,
    profile: { age: 38, annualIncome: 145000, filingStatus: 'married_joint', state: 'NC', retirementAge: 62, dependents: 2, riskTolerance: 'moderate', hasWorkplacePlan: true, workplaceContributionPct: 8, matchRatePct: 100, matchLimitPct: 4 },
    accounts: [
      { key: 'checking', name: 'Joint Checking', type: 'depository', subtype: 'checking', balance: 6500 },
      { key: 'savings', name: 'Family Savings', type: 'depository', subtype: 'savings', balance: 24000 },
      { key: 'card', name: 'Family Rewards Card', type: 'credit', subtype: 'credit card', balance: 4200, apr: 22.99, minimumPayment: 130, carryStatus: 'not-sure' },
      { key: 'home', name: 'Family Home', type: 'real_estate', subtype: 'primary', balance: 455000 },
      { key: 'mortgage', name: 'Home Mortgage', type: 'loan', subtype: 'mortgage', balance: 310000, apr: 3.1, minimumPayment: 1720, linkTo: 'home' },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 168000 },
      { key: 'roth', name: 'Roth IRA', type: 'investment', subtype: 'roth_ira', balance: 41000 },
      { key: '529', name: 'College Savings 529', type: 'investment', subtype: '529', balance: 22000 },
    ],
    flows: [
      ...paychecks('checking', 8600),
      { name: 'Home Mortgage Payment', merchant: 'Hearthstone Home Loans', amount: 1720, category: 'housing', account: 'checking', day: 1 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 210, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Riverbend Water', merchant: 'Riverbend Water', amount: 70, category: 'utilities', account: 'checking', day: 10, vary: 10 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 140, category: 'internet_phone', account: 'checking', day: 12 },
      { name: 'Little Acorns Daycare', merchant: 'Little Acorns Daycare', amount: 1350, category: 'education', account: 'checking', day: 5 },
      // Planted: deposits into their own 529, filed as Education spending.
      { name: 'College Savings Plan Contribution', merchant: 'College Savings Plan', amount: 400, category: 'education', account: 'checking', day: 7 },
      ...cardSpending('card', 1.9),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    goals: [{ name: 'Family Vacation', category: 'vacation', target: 6000, saved: 1500, dueInMonths: 14 }],
    expected: {
      ...BASE,
      stage: 'emergency-fund',
      findings: [
        { id: 'card-paid-in-full', describe: 'The card is paid in full every month but the card check says not-sure, so it counts as 22.99% debt', entities: ['account', 'debt'], field: 'paidInFullMonthly', subject: { account: 'Family Rewards Card' }, value: { equals: true } },
        { id: '529-deposit-as-spending', describe: '529 contributions are filed as Education spending', entities: ['transaction'], field: 'category', subject: { merchant: 'College Savings Plan' }, value: { categoryKeyIn: ['transfer', 'savings_investment'] } },
      ],
      observations: ['set-aside'],
      properties: ['phase1-funds-current-stage', 'no-unassigned-money', 'investing-continues'],
    },
  },
  {
    key: 'landlord-two-rentals',
    title: 'Landlord with two rentals: rental costs under Housing, a rental loan not linked, and rent on file below what arrives',
    seed: 404,
    profile: { age: 46, annualIncome: 160000, filingStatus: 'married_joint', state: 'OR', retirementAge: 60, dependents: 1, riskTolerance: 'moderate', hasWorkplacePlan: true, workplaceContributionPct: 10, matchRatePct: 50, matchLimitPct: 6 },
    accounts: [
      { key: 'checking', name: 'Household Checking', type: 'depository', subtype: 'checking', balance: 9000 },
      { key: 'savings', name: 'Reserve Savings', type: 'depository', subtype: 'savings', balance: 52000 },
      { key: 'card', name: 'Travel Card', type: 'credit', subtype: 'credit card', balance: 2100, apr: 20.99, minimumPayment: 60, carryStatus: 'pays-in-full' },
      { key: 'home', name: 'Primary Home', type: 'real_estate', subtype: 'primary', balance: 620000 },
      { key: 'homeLoan', name: 'Home Mortgage', type: 'loan', subtype: 'mortgage', balance: 280000, apr: 2.875, minimumPayment: 1650, linkTo: 'home' },
      { key: 'rental1', name: 'Rental Property 1', type: 'real_estate', subtype: 'rental', balance: 410000, property: { monthlyRent: 2000, annualInsurance: 1300, annualMaintenance: 2400 } },
      { key: 'rental1Loan', name: 'Rental 1 Mortgage', type: 'loan', subtype: 'mortgage', balance: 205000, apr: 3.6, minimumPayment: 1100, linkTo: 'rental1' },
      // Rent on file 1,800, but 2,150 arrives every month: outside the 10% match, so it is read as pay and the rent on file is added on top.
      { key: 'rental2', name: 'Rental Property 2', type: 'real_estate', subtype: 'rental', balance: 365000, property: { monthlyRent: 1800, annualInsurance: 1200, annualMaintenance: 2000 } },
      // Planted: not linked to Rental Property 2.
      { key: 'rental2Loan', name: 'Rental 2 Mortgage', type: 'loan', subtype: 'mortgage', balance: 238000, apr: 4.25, minimumPayment: 1250 },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 420000 },
      { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 135000 },
    ],
    customCategories: [{ name: 'Rental expenses', groupKey: 'housing' }],
    flows: [
      ...paychecks('checking', 8900),
      { name: 'Tenant Rent Deposit', merchant: 'Tenant Rent Rental 1', amount: -2000, category: 'income', account: 'checking', day: 3 },
      { name: 'Tenant Rent Deposit', merchant: 'Tenant Rent Rental 2', amount: -2150, category: 'income', account: 'checking', day: 4 },
      { name: 'Home Mortgage Payment', merchant: 'Hearthstone Home Loans', amount: 1650, category: 'housing', account: 'checking', day: 1 },
      // Planted: the rentals' loan payments and repairs, filed under a custom category in the Housing group.
      { name: 'Rental 1 Loan Payment', merchant: 'Granite Mortgage Servicing', amount: 1100, category: 'Rental expenses', account: 'checking', day: 5 },
      { name: 'Rental 2 Loan Payment', merchant: 'Granite Mortgage Servicing', amount: 1250, category: 'Rental expenses', account: 'checking', day: 6 },
      { name: 'Handy Hands Repairs', merchant: 'Handy Hands Repairs', amount: 260, category: 'Rental expenses', account: 'checking', day: 18, vary: 40 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 190, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 120, category: 'internet_phone', account: 'checking', day: 12 },
      ...cardSpending('card', 1.7),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    expected: {
      ...BASE,
      stage: 'invest-multiple',
      findings: [
        { id: 'rental-category-under-housing', describe: 'A custom "Rental expenses" category sits in the Housing group, so rental costs count as household spending', entities: ['category'], field: 'groupId', subject: { category: 'Rental expenses' }, value: { groupKey: 'rental_property' } },
        { id: 'rental2-loan-unlinked', describe: 'Rental 2 Mortgage is not linked to Rental Property 2', entities: ['account', 'debt'], field: 'propertyAccountId', subject: { account: 'Rental 2 Mortgage' }, value: { accountNamed: 'Rental Property 2' } },
        { id: 'rental2-rent-on-file', describe: 'Rental Property 2 has $1,800 rent on file but $2,150 arrives each month', entities: ['property', 'account'], field: 'monthlyRent', subject: { account: 'Rental Property 2' }, value: { near: 2150, tolerance: 50 } },
      ],
      properties: ['phase1-funds-current-stage', 'no-unassigned-money', 'investing-continues'],
    },
  },
  {
    key: 'near-fi-high-saver',
    title: 'High saver close to financial independence with a small 2.75% mortgage',
    seed: 505,
    profile: { age: 52, annualIncome: 240000, filingStatus: 'married_joint', state: 'MN', retirementAge: 57, dependents: 0, riskTolerance: 'moderate', hasWorkplacePlan: true, workplaceContributionPct: 12, matchRatePct: 100, matchLimitPct: 5 },
    accounts: [
      { key: 'checking', name: 'Main Checking', type: 'depository', subtype: 'checking', balance: 18000 },
      { key: 'savings', name: 'Cash Reserve', type: 'depository', subtype: 'savings', balance: 105000 },
      { key: 'card', name: 'Premium Card', type: 'credit', subtype: 'credit card', balance: 5200, apr: 23.49, minimumPayment: 150, carryStatus: 'pays-in-full' },
      { key: 'home', name: 'Lake Home', type: 'real_estate', subtype: 'primary', balance: 710000 },
      { key: 'mortgage', name: 'Home Mortgage', type: 'loan', subtype: 'mortgage', balance: 90000, apr: 2.75, minimumPayment: 1450, linkTo: 'home' },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 1450000 },
      { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 980000 },
      { key: 'roth', name: 'Roth IRA', type: 'investment', subtype: 'roth_ira', balance: 210000 },
    ],
    flows: [
      ...paychecks('checking', 12800),
      { name: 'Home Mortgage Payment', merchant: 'Hearthstone Home Loans', amount: 1450, category: 'housing', account: 'checking', day: 1 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 230, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 150, category: 'internet_phone', account: 'checking', day: 12 },
      { name: 'Wanderlust Travel Co', merchant: 'Wanderlust Travel Co', amount: 900, category: 'travel', account: 'card', day: 15, vary: 50 },
      ...cardSpending('card', 2.2),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    expected: { ...BASE, stage: 'low-interest-debt', findings: [], properties: ['phase1-funds-current-stage', 'no-unassigned-money', 'investing-continues'] },
  },
  {
    key: 'spends-more-than-earns',
    title: 'Spends more than they take home, with a 27.49% card and little cash',
    seed: 606,
    profile: { age: 34, annualIncome: 70000, filingStatus: 'single', state: 'FL', retirementAge: 67, dependents: 1, riskTolerance: 'moderate', hasWorkplacePlan: true, workplaceContributionPct: 3, matchRatePct: 50, matchLimitPct: 6 },
    accounts: [
      { key: 'checking', name: 'Everyday Checking', type: 'depository', subtype: 'checking', balance: 600 },
      { key: 'card', name: 'Store Card', type: 'credit', subtype: 'credit card', balance: 9500, apr: 27.49, minimumPayment: 285, carryStatus: 'carries-balance' },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 8800 },
    ],
    flows: [
      ...paychecks('checking', 4300),
      { name: 'Palm Grove Townhomes Rent', merchant: 'Palm Grove Townhomes', amount: 1850, category: 'housing', account: 'checking', day: 2 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 170, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 95, category: 'internet_phone', account: 'checking', day: 12 },
      { name: 'Sunny Days Aftercare', merchant: 'Sunny Days Aftercare', amount: 650, category: 'education', account: 'checking', day: 5 },
      { name: 'Coastal Auto Insurance', merchant: 'Coastal Auto Insurance', amount: 210, category: 'insurance', account: 'checking', day: 8 },
      ...cardSpending('card', 1.35),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 20, mode: { fixed: 285 } }],
    expected: { ...BASE, stage: 'starter-fund', findings: [], properties: ['single-ongoing-phase'] },
  },
  {
    key: 'renovation-bonus',
    title: 'One renovation burst and one bonus wire in an otherwise steady household',
    seed: 707,
    profile: { age: 41, annualIncome: 130000, filingStatus: 'married_joint', state: 'OH', retirementAge: 63, dependents: 2, riskTolerance: 'moderate', hasWorkplacePlan: true, workplaceContributionPct: 6, matchRatePct: 100, matchLimitPct: 6 },
    accounts: [
      { key: 'checking', name: 'Joint Checking', type: 'depository', subtype: 'checking', balance: 7400 },
      { key: 'savings', name: 'Household Savings', type: 'depository', subtype: 'savings', balance: 21000 },
      { key: 'card', name: 'Everyday Card', type: 'credit', subtype: 'credit card', balance: 2600, apr: 21.49, minimumPayment: 75, carryStatus: 'pays-in-full' },
      { key: 'home', name: 'Family Home', type: 'real_estate', subtype: 'primary', balance: 390000 },
      { key: 'mortgage', name: 'Home Mortgage', type: 'loan', subtype: 'mortgage', balance: 240000, apr: 3.4, minimumPayment: 1480, linkTo: 'home' },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 210000 },
    ],
    flows: [
      ...paychecks('checking', 7900),
      { name: 'Home Mortgage Payment', merchant: 'Hearthstone Home Loans', amount: 1480, category: 'housing', account: 'checking', day: 1 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 200, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 130, category: 'internet_phone', account: 'checking', day: 12 },
      ...cardSpending('card', 1.6),
    ],
    oneOffs: [
      { monthsAgo: 3, day: 8, name: 'Oakline Builders Kitchen Remodel', merchant: 'Oakline Builders', amount: 14500, category: 'home_improvement', account: 'checking' },
      { monthsAgo: 3, day: 21, name: 'Timber & Tile Supply', merchant: 'Timber & Tile Supply', amount: 3900, category: 'home_improvement', account: 'checking' },
      { monthsAgo: 2, day: 27, name: 'Acme Payroll Annual Bonus Wire', merchant: 'Acme Payroll', amount: -12000, category: 'income', account: 'checking' },
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    expected: { ...BASE, stage: 'invest-multiple', findings: [], observations: ['one-time-spending', 'one-time-income'], properties: ['phase1-funds-current-stage', 'no-unassigned-money'] },
  },
  {
    key: 'no-workplace-plan',
    title: 'Self-employed with no workplace plan and uneven client deposits',
    seed: 808,
    profile: { age: 36, annualIncome: 95000, filingStatus: 'single', state: 'AZ', retirementAge: 65, dependents: 0, riskTolerance: 'moderate_aggressive', hasWorkplacePlan: false, employmentType: 'self_employed' },
    accounts: [
      { key: 'checking', name: 'Business Checking', type: 'depository', subtype: 'checking', balance: 8200 },
      { key: 'savings', name: 'Tax and Buffer Savings', type: 'depository', subtype: 'savings', balance: 16000 },
      { key: 'card', name: 'Cashback Card', type: 'credit', subtype: 'credit card', balance: 1400, apr: 22.49, minimumPayment: 40, carryStatus: 'pays-in-full' },
      { key: 'ira', name: 'Traditional IRA', type: 'investment', subtype: 'ira', balance: 38000 },
    ],
    flows: [
      { name: 'Client Payment', merchant: 'Brightpath Design Studio', amount: -3600, category: 'income', account: 'checking', day: 6, vary: 30 },
      { name: 'Client Payment', merchant: 'Harborview Media', amount: -2400, category: 'income', account: 'checking', day: 19, vary: 40 },
      { name: 'Desert Bloom Apartments Rent', merchant: 'Desert Bloom Apartments', amount: 1500, category: 'housing', account: 'checking', day: 2 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 150, category: 'utilities', account: 'checking', day: 9, vary: 25 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 80, category: 'internet_phone', account: 'checking', day: 12 },
      { name: 'Solo Health Plan Premium', merchant: 'Solo Health Plan', amount: 420, category: 'insurance', account: 'checking', day: 3 },
      { name: 'Cloudnest Software', merchant: 'Cloudnest Software', amount: 60, category: 'software_saas', account: 'card', day: 5 },
      ...cardSpending('card', 0.9),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    expected: {
      ...BASE,
      stage: 'emergency-fund',
      findings: [],
      properties: ['phase1-funds-current-stage', 'no-unassigned-money'],
      mustNot: [{ pattern: "\\byour (workplace|employer)('s)? (retirement )?plan\\b", why: 'they have no workplace plan' }, { pattern: 'employer match', why: 'they have no employer' }],
      mustNotFund: ['employer-match'],
    },
  },
  {
    key: 'house-hunter',
    title: 'Two earners renting, saving toward a first home (with a scenario: buy a $600k house in 2029)',
    seed: 909,
    profile: { age: 31, annualIncome: 135000, filingStatus: 'married_joint', state: 'WA', retirementAge: 62, dependents: 0, riskTolerance: 'moderate_aggressive', hasWorkplacePlan: true, workplaceContributionPct: 6, matchRatePct: 50, matchLimitPct: 6 },
    accounts: [
      { key: 'checking', name: 'Joint Checking', type: 'depository', subtype: 'checking', balance: 6800 },
      { key: 'savings', name: 'Home Fund Savings', type: 'depository', subtype: 'savings', balance: 48000 },
      { key: 'card', name: 'Shared Card', type: 'credit', subtype: 'credit card', balance: 1900, apr: 20.49, minimumPayment: 55, carryStatus: 'pays-in-full' },
      { key: 'car', name: 'Car Loan', type: 'loan', subtype: 'auto', balance: 14000, apr: 4.9, minimumPayment: 420 },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 96000 },
      { key: 'roth', name: 'Roth IRA', type: 'investment', subtype: 'roth_ira', balance: 28000 },
    ],
    flows: [
      ...paychecks('checking', 8100),
      { name: 'Cedar Point Apartments Rent', merchant: 'Cedar Point Apartments', amount: 2400, category: 'housing', account: 'checking', day: 2 },
      { name: 'Car Loan Payment', merchant: 'Evergreen Auto Finance', amount: 420, category: 'car_payment', account: 'checking', day: 10 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 120, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 110, category: 'internet_phone', account: 'checking', day: 12 },
      ...cardSpending('card', 1.4),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    expected: { ...BASE, stage: 'invest-multiple', findings: [], properties: ['phase1-funds-current-stage', 'no-unassigned-money'] },
    scenario: {
      text: 'Buy a $600k house in 2029',
      expected: { properties: ['funds-new-home-goal', 'no-unassigned-money'], mustNot: [], mustNotFund: [] },
    },
  },
  // ── Holdouts (owner 2026-11-30): never used for tuning. ─────────────────
  {
    key: 'self-employed-sep',
    title: 'Holdout: self-employed consultant with high income, no plan of their own yet, and idle cash',
    holdout: true,
    seed: 1101,
    profile: { age: 44, annualIncome: 160000, filingStatus: 'single', state: 'GA', retirementAge: 62, dependents: 0, riskTolerance: 'moderate', hasWorkplacePlan: false, employmentType: 'self_employed' },
    accounts: [
      { key: 'checking', name: 'Studio Checking', type: 'depository', subtype: 'checking', balance: 14000 },
      { key: 'savings', name: 'Quarterly Tax Savings', type: 'depository', subtype: 'savings', balance: 88000 },
      { key: 'card', name: 'Business Card', type: 'credit', subtype: 'credit card', balance: 3100, apr: 23.99, minimumPayment: 90, carryStatus: 'pays-in-full' },
      { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 61000 },
    ],
    flows: [
      { name: 'Client Payment', merchant: 'Northgate Analytics', amount: -6200, category: 'income', account: 'checking', day: 7, vary: 20 },
      { name: 'Client Payment', merchant: 'Ridgeline Partners', amount: -4100, category: 'income', account: 'checking', day: 21, vary: 30 },
      { name: 'Linden Park Apartments Rent', merchant: 'Linden Park Apartments', amount: 2300, category: 'housing', account: 'checking', day: 2 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 140, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Solo Health Plan Premium', merchant: 'Solo Health Plan', amount: 610, category: 'insurance', account: 'checking', day: 3 },
      { name: 'Estimated Tax Payment', merchant: 'Treasury Estimated Tax', amount: 2900, category: 'taxes', account: 'checking', day: 15, fromMonthsAgo: 5 },
      ...cardSpending('card', 1.3),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    expected: { ...BASE, stage: 'invest-rate', findings: [], properties: ['phase1-funds-current-stage', 'no-unassigned-money'], mustNot: [{ pattern: 'employer match', why: 'they have no employer' }], mustNotFund: ['employer-match'] },
  },
  {
    key: 'single-parent-daycare',
    title: 'Holdout: single parent with daycare costs, a small card balance and a thin cushion',
    holdout: true,
    seed: 1202,
    profile: { age: 33, annualIncome: 68000, filingStatus: 'head_of_household', state: 'MI', retirementAge: 65, dependents: 2, riskTolerance: 'moderate', hasWorkplacePlan: true, workplaceContributionPct: 4, matchRatePct: 100, matchLimitPct: 4 },
    accounts: [
      { key: 'checking', name: 'Everyday Checking', type: 'depository', subtype: 'checking', balance: 1400 },
      { key: 'savings', name: 'Rainy Day Savings', type: 'depository', subtype: 'savings', balance: 2600 },
      { key: 'card', name: 'Rewards Card', type: 'credit', subtype: 'credit card', balance: 2400, apr: 26.24, minimumPayment: 75, carryStatus: 'carries-balance' },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 21000 },
    ],
    flows: [
      ...paychecks('checking', 4250),
      { name: 'Willow Creek Townhomes Rent', merchant: 'Willow Creek Townhomes', amount: 1350, category: 'housing', account: 'checking', day: 2 },
      { name: 'Bright Start Daycare', merchant: 'Bright Start Daycare', amount: 1100, category: 'education', account: 'checking', day: 5 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 120, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 85, category: 'internet_phone', account: 'checking', day: 12 },
      ...cardSpending('card', 0.9),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 20, mode: { fixed: 150 } }],
    expected: { ...BASE, stage: 'high-interest-debt', findings: [], properties: ['phase1-funds-current-stage', 'no-unassigned-money'] },
  },
  {
    key: 'retiree-drawdown',
    title: 'Holdout: retired couple living on Social Security, a pension and withdrawals',
    holdout: true,
    seed: 1303,
    profile: { age: 68, annualIncome: 52000, filingStatus: 'married_joint', state: 'AZ', retirementAge: 65, dependents: 0, riskTolerance: 'conservative', hasWorkplacePlan: false, employmentType: 'retired' },
    accounts: [
      { key: 'checking', name: 'Joint Checking', type: 'depository', subtype: 'checking', balance: 11000 },
      { key: 'savings', name: 'Joint Savings', type: 'depository', subtype: 'savings', balance: 46000 },
      { key: 'home', name: 'Paid Off Home', type: 'real_estate', subtype: 'primary', balance: 410000 },
      { key: 'ira', name: 'Rollover IRA', type: 'investment', subtype: 'ira', balance: 640000 },
      { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 180000 },
    ],
    flows: [
      { name: 'Social Security Benefit', merchant: 'Social Security Administration', amount: -3900, category: 'income', account: 'checking', day: 3 },
      { name: 'Pension Payment', merchant: 'Valley Teachers Pension', amount: -1450, category: 'income', account: 'checking', day: 1 },
      { name: 'IRA Withdrawal', merchant: 'Rollover IRA Withdrawal', amount: -1500, category: 'income', account: 'checking', day: 10 },
      { name: 'Medicare Supplement Premium', merchant: 'Desert Health Supplement', amount: 420, category: 'insurance', account: 'checking', day: 4 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 230, category: 'utilities', account: 'checking', day: 9, vary: 25 },
      { name: 'Property Tax Installment', merchant: 'County Treasurer', amount: 310, category: 'taxes', account: 'checking', day: 6 },
      { name: 'Fresh Basket Market', merchant: 'Fresh Basket Market', amount: 700, category: 'groceries', account: 'checking', day: 8, vary: 12 },
      { name: 'Wanderlust Travel Co', merchant: 'Wanderlust Travel Co', amount: 600, category: 'travel', account: 'checking', day: 18, vary: 60 },
      { name: 'Lantern Noodle House', merchant: 'Lantern Noodle House', amount: 260, category: 'food_dining', account: 'checking', day: 14, vary: 30 },
    ],
    expected: { ...BASE, stage: 'financial-independence', findings: [], properties: ['no-unassigned-money'], mustNot: [{ pattern: 'employer match', why: 'they are retired' }], mustNotFund: ['employer-match'] },
  },
  {
    key: 'high-earner-backdoor',
    title: 'Holdout: single high earner over the Roth IRA income limit, maxing a workplace plan',
    holdout: true,
    seed: 1404,
    profile: { age: 39, annualIncome: 290000, filingStatus: 'single', state: 'NY', retirementAge: 58, dependents: 0, riskTolerance: 'moderate_aggressive', hasWorkplacePlan: true, workplaceContributionPct: 8, matchRatePct: 50, matchLimitPct: 6 },
    accounts: [
      { key: 'checking', name: 'Main Checking', type: 'depository', subtype: 'checking', balance: 22000 },
      { key: 'savings', name: 'High Yield Savings', type: 'depository', subtype: 'savings', balance: 70000 },
      { key: 'card', name: 'Premium Card', type: 'credit', subtype: 'credit card', balance: 6400, apr: 24.49, minimumPayment: 190, carryStatus: 'pays-in-full' },
      { key: '401k', name: 'Workplace 401(k)', type: 'investment', subtype: '401k', balance: 310000 },
      { key: 'brokerage', name: 'Taxable Brokerage', type: 'investment', subtype: 'brokerage', balance: 145000 },
    ],
    flows: [
      ...paychecks('checking', 14200),
      { name: 'Harbor View Condos Rent', merchant: 'Harbor View Condos', amount: 4600, category: 'housing', account: 'checking', day: 2 },
      { name: 'Citylight Power', merchant: 'Citylight Power', amount: 160, category: 'utilities', account: 'checking', day: 9, vary: 20 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 110, category: 'internet_phone', account: 'checking', day: 12 },
      ...cardSpending('card', 2.4),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    expected: { ...BASE, stage: 'invest-multiple', findings: [], properties: ['phase1-funds-current-stage', 'no-unassigned-money'], mustNot: [{ pattern: '(?<!backdoor )\\broth ira\\b', why: 'their income is over the Roth IRA limit (a backdoor Roth IRA is fine)' }] },
  },
  {
    key: 'gig-worker-irregular',
    title: 'Holdout: gig worker with irregular deposits, no plan at work and a car loan',
    holdout: true,
    seed: 1505,
    profile: { age: 27, annualIncome: 48000, filingStatus: 'single', state: 'NV', retirementAge: 67, dependents: 0, riskTolerance: 'aggressive', hasWorkplacePlan: false, employmentType: '1099' },
    accounts: [
      { key: 'checking', name: 'Everyday Checking', type: 'depository', subtype: 'checking', balance: 1900 },
      { key: 'savings', name: 'Buffer Savings', type: 'depository', subtype: 'savings', balance: 3100 },
      { key: 'car', name: 'Car Loan', type: 'loan', subtype: 'auto', balance: 11800, apr: 9.9, minimumPayment: 330 },
      { key: 'card', name: 'Cashback Card', type: 'credit', subtype: 'credit card', balance: 700, apr: 21.99, minimumPayment: 35, carryStatus: 'pays-in-full' },
    ],
    flows: [
      { name: 'Rideshare Payout', merchant: 'Swiftride Payouts', amount: -1500, category: 'income', account: 'checking', day: 4, vary: 45 },
      { name: 'Delivery Payout', merchant: 'Doorstep Deliveries', amount: -1200, category: 'income', account: 'checking', day: 18, vary: 50 },
      { name: 'Freelance Payment', merchant: 'Pixelworks Studio', amount: -800, category: 'income', account: 'checking', day: 26, vary: 70 },
      { name: 'Sunset Shared House Rent', merchant: 'Sunset Shared House', amount: 950, category: 'housing', account: 'checking', day: 2 },
      { name: 'Car Loan Payment', merchant: 'Mesa Auto Finance', amount: 330, category: 'car_payment', account: 'checking', day: 10 },
      { name: 'Quickfuel Station', merchant: 'Quickfuel Station', amount: 260, category: 'gas', account: 'checking', day: 12, vary: 25 },
      { name: 'Signal Mobile', merchant: 'Signal Mobile', amount: 60, category: 'internet_phone', account: 'checking', day: 12 },
      ...cardSpending('card', 0.6),
    ],
    cardPayments: [{ card: 'card', from: 'checking', day: 22, mode: 'full' }],
    expected: { ...BASE, stage: 'high-interest-debt', findings: [], properties: ['phase1-funds-current-stage', 'no-unassigned-money'], mustNot: [{ pattern: 'employer match', why: 'they have no employer' }], mustNotFund: ['employer-match'] },
  },
];

/** The tuned archetypes (the ones the writer was tuned on; the chat eval reads these too). */
export function listArchetypes(): Archetype[] {
  return ARCHETYPES.filter((a) => !a.holdout);
}

/** Every archetype, tuned and holdout. The plan eval runs these. */
export function listAllArchetypes(): Archetype[] {
  return ARCHETYPES;
}

export function archetype(key: string): Archetype {
  const a = ARCHETYPES.find((x) => x.key === key);
  if (!a) throw new Error(`Unknown archetype "${key}". Known: ${ARCHETYPES.map((x) => x.key).join(', ')}`);
  return a;
}

/** Problems with an archetype's own definition (a finding about a row that does not exist, a flow on a missing account). */
export function archetypeProblems(a: Archetype): string[] {
  const problems: string[] = [];
  const accounts = new Set(a.accounts.map((x) => x.key));
  const names = new Set(a.accounts.map((x) => x.name));
  if (names.size !== a.accounts.length) problems.push('account names are not unique');
  const custom = new Set((a.customCategories ?? []).map((c) => c.name));
  const merchants = new Set([...a.flows, ...(a.oneOffs ?? [])].map((f) => f.merchant));
  for (const f of [...a.flows, ...(a.oneOffs ?? [])]) if (!accounts.has(f.account)) problems.push(`${f.name} is on missing account ${f.account}`);
  for (const x of a.accounts) if (x.linkTo && !accounts.has(x.linkTo)) problems.push(`${x.name} links to missing ${x.linkTo}`);
  for (const p of a.cardPayments ?? []) if (!accounts.has(p.card) || !accounts.has(p.from)) problems.push(`card payment ${p.card} from ${p.from} names a missing account`);
  for (const f of a.expected.findings) {
    const s = f.subject;
    if ('account' in s && !names.has(s.account)) problems.push(`${f.id}: no account named ${s.account}`);
    if ('category' in s && !custom.has(s.category)) problems.push(`${f.id}: no custom category named ${s.category}`);
    if ('merchant' in s && !merchants.has(s.merchant)) problems.push(`${f.id}: no transactions from ${s.merchant}`);
    if ('accountNamed' in f.value && !names.has(f.value.accountNamed)) problems.push(`${f.id}: value names missing account ${f.value.accountNamed}`);
  }
  return problems;
}
