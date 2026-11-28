import type { Request, Response } from 'express';
import { AppError } from '../../common';
import { ERROR_MESSAGES } from '../../constants';
import { createBillForUser, getAvailablePaymentGateways, getPaymentForUser, processBillplzCallback } from './service';

export const createCheckout = async (req: Request, res: Response) => {
	try {
		const result = await createBillForUser(req.user!.id, req.body?.plan, req.body?.gatewayCode);
		res.status(201).json({ success: true, data: result });
	} catch (err) {
		const message = err instanceof AppError ? err.message : 'An error occurred';
		const statusCode = err instanceof AppError ? err.statusCode : 500;
		res.status(statusCode).json({ success: false, message });
	}
};

export const listPaymentGateways = async (_req: Request, res: Response) => {
	try {
		const gateways = await getAvailablePaymentGateways();
		res.json({ success: true, data: gateways });
	} catch (err) {
		const message = err instanceof AppError ? err.message : 'An error occurred';
		const statusCode = err instanceof AppError ? err.statusCode : 500;
		res.status(statusCode).json({ success: false, message });
	}
};

export const receiveBillplzCallback = async (req: Request, res: Response) => {
	try {
		await processBillplzCallback(req.body ?? {});
		res.sendStatus(200);
	} catch (err) {
		const message = err instanceof AppError ? err.message : 'An error occurred';
		const statusCode = err instanceof AppError ? err.statusCode : 500;
		res.status(statusCode).json({ success: false, message });
	}
};

export const getPaymentStatus = async (req: Request, res: Response) => {
	try {
		const billId = req.params.billId;
		if (typeof billId !== 'string' || !billId) {
			throw new AppError(ERROR_MESSAGES.BAD_REQUEST);
		}

		const result = await getPaymentForUser(req.user!.id, billId);
		res.json({ success: true, data: result });
	} catch (err) {
		const message = err instanceof AppError ? err.message : 'An error occurred';
		const statusCode = err instanceof AppError ? err.statusCode : 500;
		res.status(statusCode).json({ success: false, message });
	}
};
