import {expect, it} from 'vitest';
import {cardPayload, type CardForm} from '../src/lib/card-form';

it('saves a monthly extra payment, and clears it on blank or full payoff', () => {
  const form: CardForm = {
    cardId: 'a',
    name: 'Card',
    aprRaw: '',
    limitRaw: '1000',
    balanceRaw: '',
    balanceTouched: false,
    dueRaw: '',
    minPayRaw: '25',
    payInFull: false,
    rewards: [],
    rewardRateRaw: '',
    rewardCatRaw: '',
    promoOn: false,
    promoAprRaw: '',
    promoMonthsRaw: '',
    extraPayRaw: '30.20',
  };
  expect(cardPayload(form).extraPay).toBe(30.2);
  expect(cardPayload({...form, extraPayRaw: ''}).extraPay).toBe(0);
  expect(cardPayload({...form, payInFull: true}).extraPay).toBe(0);
});
