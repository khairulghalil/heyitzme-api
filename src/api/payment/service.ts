import { env } from 'cloudflare:workers';
import { createSupabaseClient } from '../../config/supabase';
import { AppError, logger } from '../../common';
import { ERROR_MESSAGES } from '../../constants';
import type { Env } from '../../types/env';

const workerEnv = env as unknown as Env;
const supabase = createSupabaseClient(workerEnv);

const PLAN_PRICES_CENTS = {
	basic: 3500,
	pro: 4500,
	premium: 5000,
} as const;

type PaidPlan = keyof typeof PLAN_PRICES_CENTS;

type BillplzBill = {
	id: string;
	url: string;
};

type BillplzGateway = {
	code: string;
	active: boolean;
	category: string;
};

let cachedGateways: { expiresAt: number; gateways: BillplzGateway[] } | null = null;

const isPaidPlan = (plan: unknown): plan is PaidPlan => typeof plan === 'string' && plan in PLAN_PRICES_CENTS;

const getBillplzBaseUrl = () => {
	let baseUrl: URL;
	try {
		baseUrl = new URL(workerEnv.BILLPLZ_BASE_URL);
	} catch {
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	if (baseUrl.protocol !== 'https:' || !/^(www\.)?billplz(-sandbox)?\.com$/.test(baseUrl.hostname)) {
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	return baseUrl.toString().replace(/\/$/, '');
};

const billplzRequest = async (path: string, init: RequestInit, version = 'v3') => {
	const baseUrl = getBillplzBaseUrl();
	const apiUrl = new URL(baseUrl);
	apiUrl.pathname = apiUrl.pathname.replace(/\/api\/v\d+\/?$/, `/api/${version}`);
	return fetch(`${apiUrl.toString().replace(/\/$/, '')}${path}`, {
		...init,
		headers: {
			Authorization: `Basic ${btoa(`${workerEnv.BILLPLZ_SECRET_KEY}:`)}`,
			...init.headers,
		},
	});
};

export const getAvailablePaymentGateways = async () => {
	if (cachedGateways && cachedGateways.expiresAt > Date.now()) {
		return cachedGateways.gateways;
	}

	let response: Response;
	try {
		response = await billplzRequest('/payment_gateways', { method: 'GET' }, 'v4');
	} catch {
		logger.error('Billplz request failed while fetching payment gateways');
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	if (!response.ok) {
		logger.error('Billplz rejected payment gateway lookup with status:', response.status);
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	const result = (await response.json().catch(() => null)) as { payment_gateways?: BillplzGateway[] } | null;
	if (!Array.isArray(result?.payment_gateways)) {
		logger.error('Billplz returned an invalid payment gateway response');
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	let gateways = result.payment_gateways.filter(
		(gateway) => gateway && typeof gateway.code === 'string' && gateway.active === true && typeof gateway.category === 'string',
	);
	cachedGateways = { gateways, expiresAt: Date.now() + 60 * 60 * 1000 };

	const sortedGateways = gateways.sort((a, b) => a.category.localeCompare(b.category));
	return sortedGateways;
};

export const createBillForUser = async (username: string, requestedPlan: unknown, requestedGatewayCode: unknown) => {
	if (!isPaidPlan(requestedPlan)) {
		throw new AppError(ERROR_MESSAGES.BAD_REQUEST);
	}
	if (typeof requestedGatewayCode !== 'string' || !requestedGatewayCode.trim()) {
		throw new AppError(ERROR_MESSAGES.BAD_REQUEST);
	}

	const gatewayCode = requestedGatewayCode.trim();
	const gateways = await getAvailablePaymentGateways();
	if (!gateways.some((gateway) => gateway.code === gatewayCode)) {
		throw new AppError(ERROR_MESSAGES.BAD_REQUEST);
	}

	const { data: profile, error: profileError } = await supabase
		.from('profiles')
		.select('name, registered_email')
		.eq('username', username)
		.single();

	if (profileError || !profile) {
		logger.error('Unable to fetch profile for payment checkout');
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	if (typeof profile.registered_email !== 'string' || !profile.registered_email.trim()) {
		throw new AppError(ERROR_MESSAGES.BAD_REQUEST);
	}

	const name = typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim().slice(0, 255) : username;
	const amount = PLAN_PRICES_CENTS[requestedPlan];
	const form = new URLSearchParams({
		collection_id: workerEnv.BILLPLZ_COLLECTION_ID,
		description: `YOUR PROFILE, ENDLESS CONNECTIONS`,
		email: profile.registered_email.trim(),
		name,
		amount: '3000',
		callback_url: workerEnv.BILLPLZ_CALLBACK_URL,
		reference_1_label: 'Bank Code',
		reference_1: gatewayCode,
		reference_2_label: 'Plan Selected',
		reference_2: requestedPlan.toUpperCase(),
		deliver: 'false',
	});

	if (workerEnv.BILLPLZ_REDIRECT_URL) {
		form.set('redirect_url', workerEnv.BILLPLZ_REDIRECT_URL);
	}

	let response: Response;
	try {
		response = await billplzRequest('/bills', {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: form.toString(),
		});
	} catch {
		logger.error('Billplz request failed while creating a bill');
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	if (!response.ok) {
		logger.error('Billplz rejected bill creation with status:', response.status);
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	const bill = (await response.json().catch(() => null)) as BillplzBill | null;
	if (!bill?.id || !bill.url) {
		logger.error('Billplz returned an invalid bill response');
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	let paymentUrl: URL;
	try {
		paymentUrl = new URL(bill.url);
	} catch {
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	if (paymentUrl.protocol !== 'https:' || !/^(www\.)?billplz(-sandbox)?\.com$/.test(paymentUrl.hostname)) {
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}

	// const { error: insertError } = await supabase.from('payment_orders').insert({
	// 	username,
	// 	billplz_bill_id: bill.id,
	// 	plan: requestedPlan,
	// 	amount,
	// 	status: 'pending',
	// });

	// if (insertError) {
	// 	logger.error('Unable to save Billplz payment record');
	// 	try {
	// 		await billplzRequest(`/bills/${encodeURIComponent(bill.id)}`, { method: 'DELETE' });
	// 	} catch {
	// 		logger.error('Unable to cancel untracked Billplz bill');
	// 	}
	// 	throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	// }

	paymentUrl.searchParams.set('auto_submit', 'true');
	return { billId: bill.id, paymentUrl: paymentUrl.toString(), amount, currency: 'MYR', plan: requestedPlan, gatewayCode };
};

const verifyBillplzSignature = async (payload: Record<string, unknown>) => {
	const signatureEntry = Object.entries(payload).find(([key]) => key.toLowerCase() === 'x_signature');
	if (!signatureEntry || typeof signatureEntry[1] !== 'string') {
		return false;
	}

	const source = Object.entries(payload)
		.filter(([key]) => key.toLowerCase() !== 'x_signature')
		.sort(([left], [right]) => {
			const normalizedLeft = left.toLowerCase();
			const normalizedRight = right.toLowerCase();
			return normalizedLeft < normalizedRight ? -1 : normalizedLeft > normalizedRight ? 1 : 0;
		})
		.map(([key, value]) => `${key}${value == null ? '' : String(value)}`)
		.join('|');

	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(workerEnv.BILLPLZ_X_SIGNATURE_KEY),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	);
	const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(source)));
	const expected = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
	const actual = signatureEntry[1].toLowerCase();
	if (actual.length !== expected.length) {
		return false;
	}

	let difference = 0;
	for (let index = 0; index < expected.length; index += 1) {
		difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
	}
	return difference === 0;
};

export const processBillplzCallback = async (payload: Record<string, unknown>) => {
	if (!(await verifyBillplzSignature(payload))) {
		throw new AppError(ERROR_MESSAGES.FORBIDDEN);
	}

	if (payload.collection_id !== workerEnv.BILLPLZ_COLLECTION_ID) {
		throw new AppError(ERROR_MESSAGES.FORBIDDEN);
	}

	if (payload.paid !== 'true' || payload.state !== 'paid') {
		return;
	}

	const billId = payload.id;
	const amount = Number(payload.amount);
	if (typeof billId !== 'string' || !billId || !Number.isSafeInteger(amount) || amount <= 0) {
		throw new AppError(ERROR_MESSAGES.BAD_REQUEST);
	}

	const paidAt =
		typeof payload.paid_at === 'string' && !Number.isNaN(Date.parse(payload.paid_at)) ? new Date(payload.paid_at).toISOString() : null;
	const { data: applied, error } = await supabase.rpc('apply_billplz_payment', {
		p_bill_id: billId,
		p_amount: amount,
		p_paid_at: paidAt,
	});

	if (error) {
		logger.error('Unable to apply Billplz payment callback');
		throw new Error('Payment update failed');
	}
	if (applied !== true) {
		throw new AppError(ERROR_MESSAGES.BAD_REQUEST);
	}
};

export const getPaymentForUser = async (username: string, billId: string) => {
	const { data: payment, error } = await supabase
		.from('payment_orders')
		.select('billplz_bill_id, plan, amount, status, created_at, paid_at')
		.eq('username', username)
		.eq('billplz_bill_id', billId)
		.maybeSingle();

	if (error) {
		logger.error('Unable to fetch payment status');
		throw new AppError(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
	}
	if (!payment) {
		throw new AppError(ERROR_MESSAGES.NOT_FOUND);
	}

	return payment;
};
