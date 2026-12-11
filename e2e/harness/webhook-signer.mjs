import crypto from 'node:crypto';
import Stripe from 'stripe';

function uniqueId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
}

export function signStripePayload(payloadOrObject, secret, options = {}) {
  const rawBody = typeof payloadOrObject === 'string' ? payloadOrObject : JSON.stringify(payloadOrObject);
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret,
    timestamp: options.timestamp,
  });
  return { rawBody, signature };
}

export function verifyStripePayload(rawBody, signature, secret) {
  const stripe = new Stripe('sk_test_webhook_verifier_dummy');
  return stripe.webhooks.constructEvent(rawBody, signature, secret);
}

export function buildCheckoutSessionCompleted({
  sessionId,
  paymentIntentId = uniqueId('pi_test_e2e'),
  dealId,
  milestoneId,
  userId = 'user_e2e',
  amountTotal = 10000,
  currency = 'usd',
  paymentStatus = 'paid',
  eventId = uniqueId('evt_e2e'),
} = {}) {
  return {
    id: eventId,
    object: 'event',
    api_version: '2025-01-27.acacia',
    created: Math.floor(Date.now() / 1000),
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: {
        id: sessionId,
        object: 'checkout.session',
        payment_intent: paymentIntentId,
        payment_status: paymentStatus,
        status: 'complete',
        amount_total: amountTotal,
        currency: currency.toLowerCase(),
        metadata: {
          dealId,
          milestoneId,
          userId,
        },
      },
    },
  };
}

export function buildCheckoutSessionAsyncSucceeded(params = {}) {
  const evt = buildCheckoutSessionCompleted(params);
  evt.type = 'checkout.session.async_payment_succeeded';
  evt.data.object.payment_status = 'paid';
  return evt;
}

export function buildCheckoutSessionExpired({
  sessionId,
  dealId,
  milestoneId,
  userId = 'user_e2e',
  amountTotal = 10000,
  currency = 'usd',
  eventId = uniqueId('evt_e2e'),
} = {}) {
  return {
    id: eventId,
    object: 'event',
    api_version: '2025-01-27.acacia',
    created: Math.floor(Date.now() / 1000),
    type: 'checkout.session.expired',
    livemode: false,
    data: {
      object: {
        id: sessionId,
        object: 'checkout.session',
        payment_status: 'unpaid',
        status: 'expired',
        amount_total: amountTotal,
        currency: currency.toLowerCase(),
        metadata: {
          dealId,
          milestoneId,
          userId,
        },
      },
    },
  };
}

export function buildCheckoutSessionAsyncFailed({
  sessionId,
  paymentIntentId = uniqueId('pi_test_e2e'),
  dealId,
  milestoneId,
  userId = 'user_e2e',
  amountTotal = 10000,
  currency = 'usd',
  eventId = uniqueId('evt_e2e'),
} = {}) {
  return {
    id: eventId,
    object: 'event',
    api_version: '2025-01-27.acacia',
    created: Math.floor(Date.now() / 1000),
    type: 'checkout.session.async_payment_failed',
    livemode: false,
    data: {
      object: {
        id: sessionId,
        object: 'checkout.session',
        payment_intent: paymentIntentId,
        payment_status: 'unpaid',
        status: 'complete',
        amount_total: amountTotal,
        currency: currency.toLowerCase(),
        metadata: {
          dealId,
          milestoneId,
          userId,
        },
      },
    },
  };
}

export function buildPaymentIntentFailed({
  paymentIntentId = uniqueId('pi_test_e2e'),
  dealId,
  milestoneId,
  userId = 'user_e2e',
  amount = 10000,
  currency = 'usd',
  failureMessage = 'Your card has insufficient funds.',
  failureCode = 'card_declined',
  declineCode = 'insufficient_funds',
  includeLastPaymentError = true,
  eventId = uniqueId('evt_e2e'),
} = {}) {
  const obj = {
    id: paymentIntentId,
    object: 'payment_intent',
    amount,
    currency: currency.toLowerCase(),
    status: 'requires_payment_method',
    metadata: {
      dealId,
      milestoneId,
      userId,
    },
  };

  if (includeLastPaymentError) {
    obj.last_payment_error = {
      code: failureCode,
      decline_code: declineCode,
      message: failureMessage,
      type: 'card_error',
    };
  }

  return {
    id: eventId,
    object: 'event',
    api_version: '2025-01-27.acacia',
    created: Math.floor(Date.now() / 1000),
    type: 'payment_intent.payment_failed',
    livemode: false,
    data: {
      object: obj,
    },
  };
}

export function buildCustomerCreated({
  customerId = uniqueId('cus_e2e'),
  eventId = uniqueId('evt_e2e'),
} = {}) {
  return {
    id: eventId,
    object: 'event',
    api_version: '2025-01-27.acacia',
    created: Math.floor(Date.now() / 1000),
    type: 'customer.created',
    livemode: false,
    data: {
      object: {
        id: customerId,
        object: 'customer',
      },
    },
  };
}
