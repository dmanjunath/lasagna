import { describe, it, expect } from 'vitest';
import { loanDetailsBody, loanDetailsInitial } from '../loan-details';

const blank = { maturityDate: '', expectedPayoffDate: '', interestRate: '', minPayment: '', originationDate: '', repaymentPlanType: '', purchaseApr: '' };

describe('loanDetailsInitial', () => {
  it('prefills the rate on file and the minimum payment', () => {
    expect(loanDetailsInitial({ rateOnFile: 24.987, minPayment: 35 })).toEqual({
      ...blank, interestRate: '24.99', purchaseApr: '24.99', minPayment: '35',
    });
  });
  it('leaves a missing rate and a zero minimum empty', () => {
    expect(loanDetailsInitial({ rateOnFile: null, minPayment: 0 })).toEqual(blank);
  });
});

describe('loanDetailsBody sends only what changed', () => {
  const initial = loanDetailsInitial({ rateOnFile: 24.99, minPayment: 35 });

  it('sends nothing for prefilled values left as they are', () => {
    expect(loanDetailsBody('credit_card', initial, initial)).toEqual({ type: 'credit_card' });
  });
  it('sends a changed APR alone', () => {
    expect(loanDetailsBody('credit_card', { ...initial, purchaseApr: '19.5' }, initial)).toEqual({
      type: 'credit_card', aprs: [{ aprType: 'purchase_apr', aprPercentage: 19.5 }],
    });
  });
  it('sends a changed minimum alone', () => {
    expect(loanDetailsBody('credit_card', { ...initial, minPayment: '50' }, initial)).toEqual({
      type: 'credit_card', minimumPaymentAmount: 50,
    });
  });
  it('never sends a cleared field', () => {
    expect(loanDetailsBody('credit_card', { ...initial, purchaseApr: '' }, initial)).toEqual({ type: 'credit_card' });
  });
  it('sends the loan fields that changed', () => {
    const loan = loanDetailsInitial({ rateOnFile: 6.5, minPayment: 400 });
    expect(loanDetailsBody('other_loan', { ...loan, interestRate: '7', maturityDate: '2030-01-01' }, loan)).toEqual({
      type: 'other_loan', maturityDate: '2030-01-01', interestRatePercentage: 7,
    });
    expect(loanDetailsBody('mortgage', { ...loan, minPayment: '500' }, loan)).toEqual({ type: 'mortgage' });
    expect(loanDetailsBody('student_loan', { ...loan, repaymentPlanType: 'standard' }, loan)).toEqual({
      type: 'student_loan', repaymentPlanType: 'standard',
    });
  });
});
