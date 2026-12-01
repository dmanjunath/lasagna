/**
 * The Debt page's card and loan details form. It opens on what is already on
 * file (as the iOS form does), and Save sends only the fields the user changed,
 * so a prefilled value is never written back as a manual edit.
 */

export type LoanType = 'mortgage' | 'student_loan' | 'credit_card' | 'other_loan';

export interface LoanDetailsValues {
  maturityDate: string;
  expectedPayoffDate: string;
  interestRate: string;
  minPayment: string;
  originationDate: string;
  repaymentPlanType: string;
  purchaseApr: string;
}

export function loanDetailsInitial(debt: { rateOnFile: number | null; minPayment: number }): LoanDetailsValues {
  const rate = debt.rateOnFile != null ? String(Math.round(debt.rateOnFile * 100) / 100) : '';
  return {
    maturityDate: '',
    expectedPayoffDate: '',
    interestRate: rate,
    minPayment: debt.minPayment > 0 ? String(debt.minPayment) : '',
    originationDate: '',
    repaymentPlanType: '',
    purchaseApr: rate,
  };
}

/** The PATCH body: `type` plus each changed, non-empty field this loan type has. */
export function loanDetailsBody(
  loanType: LoanType,
  values: LoanDetailsValues,
  initial: LoanDetailsValues,
): Record<string, unknown> {
  const changed = (k: keyof LoanDetailsValues) => values[k] !== '' && values[k] !== initial[k];
  const body: Record<string, unknown> = { type: loanType };
  const rate = () => { if (changed('interestRate')) body.interestRatePercentage = parseFloat(values.interestRate); };
  const minimum = () => { if (changed('minPayment')) body.minimumPaymentAmount = parseFloat(values.minPayment); };
  if (loanType === 'mortgage') {
    if (changed('maturityDate')) body.maturityDate = values.maturityDate;
    rate();
    if (changed('originationDate')) body.originationDate = values.originationDate;
  } else if (loanType === 'student_loan') {
    if (changed('expectedPayoffDate')) body.expectedPayoffDate = values.expectedPayoffDate;
    rate();
    minimum();
    if (changed('repaymentPlanType')) body.repaymentPlanType = values.repaymentPlanType;
  } else if (loanType === 'credit_card') {
    minimum();
    if (changed('purchaseApr'))
      body.aprs = [{ aprType: 'purchase_apr', aprPercentage: parseFloat(values.purchaseApr) }];
  } else {
    if (changed('maturityDate')) body.maturityDate = values.maturityDate;
    rate();
    minimum();
    if (changed('originationDate')) body.originationDate = values.originationDate;
  }
  return body;
}
